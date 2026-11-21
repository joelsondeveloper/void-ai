import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { MainAgent, pointsAtToolOutput, withResearchSources, type MainMessage } from "../src/agents/MainAgent.js";
import { ResearchAgent } from "../src/agents/ResearchAgent.js";
import { SQLiteConversationStore } from "../src/conversation/ConversationStore.js";
import { claimsResearch, honesty } from "../src/conversation/honesty.js";
import { SQLiteCheckpointStore } from "../src/governance/CheckpointStore.js";
import { ExecutionGovernance } from "../src/governance/ExecutionGovernance.js";
import { ModelRouter } from "../src/models/ModelRouter.js";
import type { PageReader } from "../src/research/pageFetcher.js";
import type { SearchProvider } from "../src/research/searchProviders.js";
import { AgentRegistry } from "../src/runtime/AgentRegistry.js";
import { AgentRuntime } from "../src/runtime/AgentRuntime.js";
import type { ModelRequest, ModelToolCall } from "../src/types/model.js";
import type { ResearchReport } from "../src/types/research.js";

const providerId = "test-local";
type Reply = string | { content?: string; toolCalls?: ModelToolCall[] };
let ids = 0;
const call = (name: string, args: object): ModelToolCall => ({ id: `c${++ids}`, name, arguments: JSON.stringify(args) });
const isResearch = (request: ModelRequest) => request.model === "research";
const toolResults = (request: ModelRequest) => request.messages.filter(({ role }) => role === "tool").length;

const search: SearchProvider = { id: "fake", async search() {
  return [{ title: "Tabela oficial", url: "https://oficial.example.com/precos", snippet: "R$ 20", published: "2026-11-01" }];
} };

function pages(delayMs = 0): PageReader & { aborted: boolean } {
  const reader = { aborted: false, async fetch(url: string, signal: AbortSignal) {
    if (delayMs) await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, delayMs);
      signal.addEventListener("abort", () => { reader.aborted = true; clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
    return { url, finalUrl: url, status: 200, contentType: "text/html", title: "Preços oficiais", text: "O plano custa R$ 20 por mês.",
      bytes: 50, truncated: false, redirects: 0, ms: 3 };
  } };
  return reader;
}

function fixture(t: TestContext, handle: (request: ModelRequest) => Reply, reader: PageReader = pages()) {
  const directory = mkdtempSync(join(tmpdir(), "void-research-"));
  const filename = join(directory, "chat.sqlite");
  const requests: ModelRequest[] = [];
  const checkpoints = new SQLiteCheckpointStore(filename);
  const conversations = new SQLiteConversationStore(filename);
  t.after(() => { checkpoints.close(); conversations.close(); rmSync(directory, { recursive: true, force: true }); });
  const router = new ModelRouter([{ id: providerId, async generate(request) {
    requests.push(request);
    const reply = handle(request);
    const { content = "", toolCalls } = typeof reply === "string" ? { content: reply } : reply;
    return { model: request.model, content, ...(toolCalls ? { toolCalls } : {}), usage: { inputTokens: 2, outputTokens: 1 } };
  } }]);
  const registry = new AgentRegistry();
  registry.register(new ResearchAgent(router, { providerId, model: "research" }, { search, pages: reader, now: () => new Date(2026, 10, 14) }));
  const runtime = new AgentRuntime(registry);
  const governance = new ExecutionGovernance(runtime, checkpoints, { trustedLocalProviders: [providerId] });
  const main = new MainAgent(router, registry, governance, conversations, {
    providerId, model: "main", conversationMode: "tools",
    specialist: (task, context, maxDelegations) => runtime.execute(task, context, maxDelegations),
  });
  return { main, requests, permissions: registry.capabilities() };
}

async function ask(main: MainAgent, permissions: ReadonlySet<string>, message: string, options: { stream?: boolean; signal?: AbortSignal; effort?: "low" | "medium" } = {}) {
  const messages: MainMessage[] = [];
  const result = await main.run({ sessionId: "s", message, ...(options.stream ? { stream: true } : {}), ...(options.effort ? { effort: options.effort } : {}),
    context: { executionId: "x", signal: options.signal ?? new AbortController().signal, permissions, budgetLimit: 0, metadata: {} } },
  (m) => { messages.push(m); });
  return { result, messages, final: messages.find(({ type }) => type === "final")?.text ?? "" };
}

/** The researcher searches, reads the page, answers with [1]. The conversation then answers. */
const researchScript = (mainFinal: string) => (request: ModelRequest): Reply => {
  if (isResearch(request)) {
    const done = toolResults(request);
    return done === 0 ? { toolCalls: [call("web_search", { query: "preço plano" })] }
      : done === 1 ? { toolCalls: [call("fetch_page", { url: "https://oficial.example.com/precos" })] }
        : "O plano custa R$ 20 por mês [1].";
  }
  return toolResults(request) ? mainFinal : { toolCalls: [call("ask_research", { task: "Quanto custa o plano hoje?" })] };
};

test("the Void delegates to ask_research, gets a short result back, and without a vault the source list still reaches the user", async (t) => {
  const { main, requests, permissions } = fixture(t, researchScript("Pesquisei: o plano custa R$ 20 por mês [1]."));
  const { result, final } = await ask(main, permissions, "quanto custa o plano hoje?");
  assert.equal(result.kind, "direct");
  assert.deepEqual(requests.map(({ model }) => model), ["main", "research", "research", "research", "main"]);
  // The conversation reads the compact result: summary and key facts, never the essay, no links.
  const delivered = requests[4]?.messages.at(-1)?.content ?? "";
  assert.match(delivered, /RESUMO:\nO plano custa R\$ 20 por mês\.\nFatos-chave:\n- O plano custa R\$ 20 por mês\.\nFontes guardadas: 1\./);
  assert.doesNotMatch(delivered, /https?:\/\/|\[1\]/);
  // No vault here (nowhere to fetch the sources later): the host still appends the code-built list. "Pesquisei" stays.
  assert.match(final, /^Pesquisei: o plano custa R\$ 20 por mês \[1\]\.\n\nFontes:\n\[1\] Preços oficiais — https:\/\/oficial\.example\.com\/precos \(publicado em 2026-11-01; acesso em 2026-11-14\)$/);
});

test("the tool description tells the Void when to use the researcher and the prompt asks for a short answer without sources", async (t) => {
  const { main, requests, permissions } = fixture(t, () => "Oi.");
  await ask(main, permissions, "oi");
  const spec = requests[0]?.tools?.find(({ name }) => name === "ask_research");
  assert.match(spec?.description ?? "", /fatos atuais, preços, versões, notícias/);
  assert.match(spec?.description ?? "", /web-research/);
  assert.match(requests[0]?.messages[0]?.content ?? "", /Responda com isso em 2 a 5 frases, na sua voz\. Não liste fontes, não escreva \[n\] nem links/);
  assert.match(requests[0]?.messages[0]?.content ?? "", /Nunca descreva como a pesquisa foi feita/);
  assert.match(requests[0]?.messages[0]?.content ?? "", /Curto por padrão\. Pergunta simples: uma ou duas frases\. Assunto maior: até cinco\./);
  assert.match(requests[0]?.messages[0]?.content ?? "", /Nunca diga que pesquisou/);
  // Measured live: without today's date the conversation model replaced fresh sources with what it remembered.
  assert.match(requests[0]?.messages[0]?.content ?? "", new RegExp(`Hoje é ${new Date().toLocaleDateString("sv-SE")}\\.`));
  assert.match(requests[0]?.messages[0]?.content ?? "", /O que o pesquisador trouxe foi lido na data indicada/);
});

test("while streaming, the interface sees the researcher's own status lines", async (t) => {
  const { main, permissions } = fixture(t, researchScript("O plano custa R$ 20 [1]."));
  const { messages } = await ask(main, permissions, "quanto custa o plano?", { stream: true });
  assert.deepEqual(messages.filter(({ type }) => type === "draft").map(({ text }) => text),
    ["Consultando Research Agent…", "Pesquisando…", "Lendo oficial.example.com…"]);
});

test("the research loop respects the turn budget: at low effort the whole turn makes at most five calls", async (t) => {
  const { main, requests, permissions } = fixture(t, (request) => {
    if (isResearch(request)) return request.toolChoice === "none" ? "Encontrei isto [1]." : { toolCalls: [call("web_search", { query: `q${requests.length}` })] };
    return toolResults(request) ? "A pesquisa achou isto [1]." : { toolCalls: [call("ask_research", { task: "pesquise tudo" })] };
  });
  const { final } = await ask(main, permissions, "pesquisa a fundo");
  assert.equal(requests.length, 5);
  assert.equal(requests.at(-1)?.model, "main");
  assert.equal(requests.filter(isResearch).at(-1)?.toolChoice, "none");
  assert.match(final, /^A pesquisa achou isto \[1\]\./);
});

// ---------- problem 2: "Pronto. O resumo já está acima." ----------

const rewriteAsked = (request: ModelRequest) => /^O usuário NÃO vê o resultado das ferramentas/.test(request.messages.at(-1)?.content ?? "");

test("a reply that only points 'acima' after research is regenerated once with the content", async (t) => {
  const summary = "O plano custa R$ 20 por mês [1], segundo a tabela oficial lida hoje.";
  const script = researchScript("Pronto. O resumo já está acima.");
  const { main, requests, permissions } = fixture(t, (request) => !isResearch(request) && rewriteAsked(request) ? summary : script(request));
  // Medium effort: the low budget (5 calls) is spent by the turn itself; that case is the next test.
  const { final } = await ask(main, permissions, "lê esta página e resume", { effort: "medium" });
  assert.equal(requests.filter(rewriteAsked).length, 1);
  assert.equal(requests.filter(rewriteAsked)[0]?.tools, undefined, "the rewrite offers no tools");
  assert.match(final, /^O plano custa R\$ 20 por mês \[1\], segundo a tabela oficial lida hoje\.\n\nFontes:\n\[1\] Preços oficiais/);
  assert.doesNotMatch(final, /acima/);
});

test("when the rewrite is empty too, or there is no call left for it, the researcher's summary is what the user gets", async (t) => {
  for (const effort of ["medium", "low"] as const) {
    const { main, permissions } = fixture(t, researchScript("Feito, veja acima."));
    const { final } = await ask(main, permissions, "lê esta página e resume", { effort });
    assert.match(final, /^O plano custa R\$ 20 por mês\.\n\nFontes:\n\[1\] Preços oficiais — https:\/\/oficial\.example\.com\/precos/, effort);
    assert.doesNotMatch(final, /RESUMO:|Pesquisa concluída/, "never the compact block meant for the model");
    assert.doesNotMatch(final, /acima/);
  }
});

test("the tools-mode prompt says the user does not see tool results", async (t) => {
  const { main, requests, permissions } = fixture(t, () => "Oi.");
  await ask(main, permissions, "oi");
  const system = requests[0]?.messages[0]?.content ?? "";
  assert.match(system, /O usuário NÃO vê o resultado das ferramentas, só a sua resposta/);
  assert.doesNotMatch(system, /Nunca cole a saída crua/);
});

test("pointsAtToolOutput tells a pointer from a real answer", () => {
  for (const reply of ["Pronto. O resumo já está acima.", "Feito, veja acima.\n\nFontes:\n[1] A — https://a.com (acesso em 2026-11-15)",
    "Pronto.", "Conforme acima, é isso. Quer mais alguma coisa?", "A resposta está acima, com as fontes."]) {
    assert.equal(pointsAtToolOutput(reply), true, reply);
  }
  for (const reply of ["O Node.js é um runtime JavaScript assíncrono orientado a eventos, mantido pela OpenJS Foundation [1].",
    "O preço subiu para R$ 22 em dezembro, acima dos R$ 20 anteriores [1]. Vale assinar o anual se for usar o ano todo."]) {
    assert.equal(pointsAtToolOutput(reply), false, reply);
  }
});

test("a reply that claims research that never happened is corrected by the honesty lock", async (t) => {
  const { main, requests, permissions } = fixture(t, () => "Pesquisei na web e o dólar está em R$ 5,10. Posso ajudar em algo mais?");
  const { final } = await ask(main, permissions, "quanto tá o dólar?");
  assert.equal(requests.length, 1);
  assert.equal(final, `${honesty.research} Posso ajudar em algo mais?`);
});

test("cancelling the turn aborts the researcher's page read in progress", async (t) => {
  const reader = pages(5_000);
  const controller = new AbortController();
  const { main, permissions } = fixture(t, researchScript("x"), reader);
  setTimeout(() => controller.abort(), 100);
  const { result, messages } = await ask(main, permissions, "quanto custa?", { signal: controller.signal });
  assert.equal(result.kind, "error");
  const error = messages.find(({ type }) => type === "error");
  assert.equal(error?.type === "error" ? error.failure.category : undefined, "cancelled");
  assert.equal(reader.aborted, true);
});

// ---------- the honesty patterns and the source guard ----------

test("claimsResearch recognizes web claims and leaves recalls, negations and plans alone", () => {
  for (const reply of ["Pesquisei e o preço é R$ 20.", "Busquei na web: custa R$ 20.", "Segundo a pesquisa, custa R$ 20.",
    "Consultei a internet e achei isso.", "Fiz uma pesquisa rápida.", "Procurei em sites oficiais.", "De acordo com minha pesquisa, sim.",
    "Vi na internet que sim.", "Encontrei online a resposta.", "Conforme as buscas, não há data."]) {
    assert.equal(claimsResearch(reply), true, reply);
  }
  // The user may paste sources or a page: talking about them is not a claim of research.
  for (const reply of ["Não pesquisei isso.", "Busquei na memória e você trabalha na Florarte.", "Posso pesquisar se quiser.",
    "Quer que eu pesquise?", "Você pesquisou bem.", "Vi no histórico que você perguntou isso.", "Nunca pesquisei esse tema.",
    "Segundo as fontes que você mandou, custa R$ 20.", "Li a página que você colou.", "Segundo a pesquisa que você citou, sim.",
    "Encontrei nas fontes que você passou."]) {
    assert.equal(claimsResearch(reply), false, reply);
  }
});

test("withResearchSources keeps a reply that already has every link and restores a dropped list", () => {
  const report: ResearchReport = { searches: 1, pagesRead: 1, searchAvailable: true, sources: [
    { n: 1, title: "A", url: "https://a.com/x", accessed: "2026-11-14", read: true }] };
  assert.equal(withResearchSources("Ok [1] (https://a.com/x).", [report]), "Ok [1] (https://a.com/x).");
  assert.equal(withResearchSources("Ok [1].\n\nFontes:\n1. https://inventado.com", [report]),
    "Ok [1].\n\nFontes:\n[1] A — https://a.com/x (acesso em 2026-11-14)");
  assert.equal(withResearchSources("Ok.", []), "Ok.");
  assert.equal(withResearchSources("Ok.", [{ ...report, sources: [] }]), "Ok.");
});
