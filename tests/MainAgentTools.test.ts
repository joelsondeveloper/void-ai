import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { DevAgent } from "../src/agents/DevAgent.js";
import { MainAgent, type MainAgentOptions, type MainMessage } from "../src/agents/MainAgent.js";
import { ResearchAgent } from "../src/agents/ResearchAgent.js";
import { SqlConversationStore } from "../src/conversation/ConversationStore.js";
import { resolvePersona } from "../src/conversation/persona.js";
import { SqlCheckpointStore } from "../src/governance/CheckpointStore.js";
import { ExecutionGovernance } from "../src/governance/ExecutionGovernance.js";
import { ModelRouter } from "../src/models/ModelRouter.js";
import { AgentRegistry } from "../src/runtime/AgentRegistry.js";
import { AgentRuntime } from "../src/runtime/AgentRuntime.js";
import type { AgentContext } from "../src/types/context.js";
import { ExecutionError } from "../src/types/failure.js";
import type { ModelRequest, ModelToolCall } from "../src/types/model.js";

const providerId = "test-local";
const permissions = ["code-analysis", "comparative-analysis"];
const context = (allowed = permissions): AgentContext =>
  ({ executionId: "session", signal: new AbortController().signal, permissions: new Set(allowed), budgetLimit: 0, metadata: {} });

type Reply = string | { content?: string; toolCalls?: ModelToolCall[] };
const askDev = (task = "Revise esta função"): ModelToolCall =>
  ({ id: "call_1", name: "ask_dev", arguments: JSON.stringify({ task }) });
const hasToolResult = (request: ModelRequest) => request.messages.some(({ role }) => role === "tool");

function fixture(t: TestContext, handle: (request: ModelRequest) => Reply | Promise<Reply>,
  overrides: Partial<MainAgentOptions> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "void-tools-"));
  const filename = join(directory, "chat.sqlite");
  const requests: ModelRequest[] = [];
  const checkpoints = new SqlCheckpointStore(filename);
  const conversations = new SqlConversationStore(filename);
  const router = new ModelRouter([{ id: providerId, async generate(request) {
    requests.push(request);
    const reply = await handle(request);
    const { content = "", toolCalls } = typeof reply === "string" ? { content: reply } : reply;
    return { model: request.model, content, ...(toolCalls ? { toolCalls } : {}), usage: { inputTokens: 2, outputTokens: 1 } };
  } }]);
  // Registered before constructing the agent, so a constructor that throws still cleans up.
  t.after(async () => {
    await checkpoints.close();
    await conversations.close();
    rmSync(filename, { force: true });
    rmdirSync(directory);
  });
  const registry = new AgentRegistry();
  registry.register(new DevAgent(router, { providerId, model: "dev" }));
  registry.register(new ResearchAgent(router, { providerId, model: "research" }));
  const runtime = new AgentRuntime(registry);
  const governance = new ExecutionGovernance(runtime, checkpoints, { trustedLocalProviders: [providerId] });
  const main = new MainAgent(router, registry, governance, conversations, {
    providerId, model: "main", conversationMode: "tools",
    specialist: (task, agentContext, maxDelegations) => runtime.execute(task, agentContext, maxDelegations),
    ...overrides,
  });
  return { main, conversations, requests };
}

async function ask(main: MainAgent, message: string, extra: Partial<Parameters<MainAgent["run"]>[0]> = {}) {
  const messages: MainMessage[] = [];
  const result = await main.run({ sessionId: "s", message, context: context(), ...extra }, (m) => { messages.push(m); });
  return { result, messages };
}

test("a conversation turn is free text: no JSON envelope, the v3 personality, and the specialists offered as tools", async (t) => {
  const reply = "Bom dia. O que a gente resolve hoje?";
  const { main, conversations, requests } = fixture(t, () => reply);
  const { result, messages } = await ask(main, "bom dia");
  assert.equal(result.kind, "direct");
  assert.deepEqual(messages, [{ type: "final", text: reply }]);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request?.responseFormat, undefined);
  assert.deepEqual(request?.tools?.map(({ name }) => name), ["ask_dev", "ask_research"]);
  assert.equal(request?.toolChoice, "auto");
  const system = request?.messages[0]?.content ?? "";
  // v3 (0.2): the personality file (src/conversation/personality.md) opens the prompt, without its HTML comments.
  assert.match(system, /^Você é o VOID\. Esta é a sua ficha\.[\s\S]*\nESSÊNCIA\n/);
  // Layers 2 and 3: the situation's examples and the reminder come after the history, right before the message.
  const late = request?.messages.at(-2);
  assert.equal(late?.role, "system");
  assert.match(late?.content ?? "", /^Agora: [^\n]+\n\nExemplos de ESTILO, não de texto[\s\S]*Usuário: (?:bom dia|oi void|e aí, tudo certo\?|boa noite|olá)[\s\S]*Lembrete: /);
  // The clock is there too: in the system prompt it would undo the prompt cache every minute.
  assert.doesNotMatch(system, /<!--|Agora: /);
  // 0.2: every paid candidate answered code reviews itself; the rule says when to delegate.
  assert.match(system, /revisar, depurar ou escrever código .*chame ask_dev com o código inteiro/);
  assert.match(system, /pedir para pesquisar, procurar ou buscar .*chame ask_research, mesmo que o assunto seja estável/);
  assert.match(system, /Comece toda resposta com o tom dela entre colchetes: \[tom:neutro\], \[tom:calmo\], \[tom:animado\], \[tom:serio\]/);
  // \bmode\b: the JSON envelope's field, not "moderação" in the character sheet.
  assert.doesNotMatch(system, /VOID_DECISION|\bmode\b|JSON/);
  assert.deepEqual((await conversations.history("s", 1)).map(({ content }) => content), ["bom dia", reply]);
});

test("the model calls a specialist as a tool and answers in its own voice with the result", async (t) => {
  const final = "Teste o caso limite antes de mexer na função.";
  const { main, conversations, requests } = fixture(t, (request) => {
    if (request.model === "dev") return "Cheque o caso limite.";
    return hasToolResult(request) ? final : { toolCalls: [askDev()] };
  });
  const { result, messages } = await ask(main, "revisa essa função pra mim");
  assert.equal(result.kind, "direct");
  assert.deepEqual(messages, [{ type: "final", text: final }]);
  assert.deepEqual(requests.map(({ model }) => model), ["main", "dev", "main"]);
  assert.match(requests[1]?.messages.at(-1)?.content ?? "", /^Revise esta função$/);
  const followUp = requests[2]?.messages ?? [];
  assert.deepEqual(followUp.at(-2)?.toolCalls, [askDev()]);
  assert.deepEqual({ role: followUp.at(-1)?.role, id: followUp.at(-1)?.toolCallId, content: followUp.at(-1)?.content },
    { role: "tool", id: "call_1", content: "Cheque o caso limite." });
  assert.deepEqual((await conversations.history("s", 1)).map(({ content }) => content), ["revisa essa função pra mim", final]);
  assert.equal((await main.pending("s")).length, 0);
});

test("while streaming, the draft shows which specialist is being consulted", async (t) => {
  const { main } = fixture(t, (request) => {
    if (request.model === "dev") return "ok";
    return hasToolResult(request) ? "Pronto." : { toolCalls: [askDev()] };
  });
  const { messages } = await ask(main, "revisa", { stream: true });
  assert.deepEqual(messages.filter(({ type }) => type === "draft").map(({ text }) => text), ["Consultando Dev Agent…"]);
  assert.deepEqual(messages.at(-1), { type: "final", text: "Pronto." });
});

test("specialists the session may not use are not offered", async (t) => {
  const { main, requests } = fixture(t, () => "ok");
  await main.run({ sessionId: "s", message: "oi", context: context(["comparative-analysis"]) }, () => {});
  assert.deepEqual(requests[0]?.tools?.map(({ name }) => name), ["ask_research"]);
  const none = fixture(t, () => "ok");
  await none.main.run({ sessionId: "s", message: "oi", context: context([]) }, () => {});
  assert.equal(none.requests[0]?.tools, undefined);
  assert.match(none.requests[0]?.messages[0]?.content ?? "", /Nenhuma ferramenta está autorizada/);
});

test("a failing specialist reaches the model as an error result without leaking internals", async (t) => {
  const final = "O Dev Agent falhou, mas dá pra seguir sem ele.";
  const { main, requests } = fixture(t, (request) => {
    if (request.model === "dev") throw new Error("segredo: /home/joelson/.env");
    return hasToolResult(request) ? final : { toolCalls: [askDev()] };
  });
  const { result, messages } = await ask(main, "revisa");
  assert.equal(result.kind, "direct");
  assert.deepEqual(messages, [{ type: "final", text: final }]);
  const toolMessage = requests.at(-1)?.messages.at(-1);
  assert.equal(toolMessage?.role, "tool");
  assert.match(toolMessage?.content ?? "", /^Erro: /);
  assert.doesNotMatch(toolMessage?.content ?? "", /segredo|joelson/);
});

test("the per-turn call budget reserves the last call for the answer and disables tools on it", async (t) => {
  const { main, requests } = fixture(t, (request) =>
    request.toolChoice === "none" ? "Sem o especialista, minha leitura é esta." : { toolCalls: [askDev()] });
  const { result, messages } = await ask(main, "revisa", { limits: { calls: 2 } });
  assert.equal(result.kind, "direct");
  assert.deepEqual(messages, [{ type: "final", text: "Sem o especialista, minha leitura é esta." }]);
  // The specialist never ran: only the two conversation calls were made.
  assert.deepEqual(requests.map(({ model }) => model), ["main", "main"]);
  assert.deepEqual(requests.map(({ toolChoice }) => toolChoice), ["auto", "none"]);
  assert.match(requests[1]?.messages.at(-1)?.content ?? "", /^Erro: O limite de chamadas deste turno acabou/);
});

test("a model without tool support falls back to the strict-JSON coordinator and says so once", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { main, requests } = fixture(t, (request) => {
    if (request.tools) throw new ExecutionError({ category: "permission_denied", code: "tools_unsupported",
      message: "Sem suporte a ferramentas.", retryable: false });
    return JSON.stringify({ mode: "direct", response: "Resposta pelo caminho antigo." });
  });
  const { result, messages } = await ask(main, "oi");
  assert.equal(result.kind, "direct");
  assert.deepEqual(messages, [{ type: "final", text: "Resposta pelo caminho antigo." }]);
  assert.equal(requests.length, 2);
  assert.equal(requests[1]?.responseFormat, "json_object");
  assert.match(requests[1]?.messages[0]?.content ?? "", /^VOID_DECISION/);
  await ask(main, "de novo");
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /o modelo main não suporta tools/);
});

test("other model failures are reported, not silently retried on the old path", async (t) => {
  const { main, requests } = fixture(t, () => { throw new ExecutionError({ category: "rate_limited",
    message: "Limite atingido.", retryable: true }); });
  const { result, messages } = await ask(main, "oi");
  assert.equal(result.kind, "error");
  assert.equal(messages.at(-1)?.type, "error");
  assert.equal(requests.length, 1);
});

test("a voice turn may be answered with the silence marker, which is neither shown nor remembered", async (t) => {
  const { main, conversations, requests } = fixture(t, () => "<ignore/>");
  const { result, messages } = await ask(main, "fala ao fundo", { source: "voice", stream: true });
  assert.equal(result.kind, "ignored");
  assert.deepEqual(messages, []);
  assert.match(requests[0]?.messages[0]?.content ?? "", /transcrição de fala[\s\S]*<ignore\/>/);
  assert.deepEqual(await conversations.history("s", 1), []);
});

test("a reply that will be read aloud is asked for spoken style: voice turns and spoken text turns, not plain text", async (t) => {
  const { main, requests } = fixture(t, () => "Oi.");
  await ask(main, "oi", { source: "voice" });
  await ask(main, "oi de novo", { spoken: true });
  await ask(main, "e agora");
  const [voice, spoken, plain] = requests.map((request) => request.messages[0]?.content ?? "");
  for (const prompt of [voice, spoken]) assert.match(prompt ?? "", /lida em voz alta[\s\S]*Sem listas, tabelas[\s\S]*Números curtos por extenso/);
  assert.doesNotMatch(plain ?? "", /lida em voz alta/);
  // The silence marker stays a voice-turn rule only.
  assert.match(voice ?? "", /<ignore\/>/);
  assert.doesNotMatch(spoken ?? "", /<ignore\/>/);
});

/** A model that writes its reply in pieces, as a streaming provider does. */
const streamed = (pieces: string[]) => (request: ModelRequest) => {
  let text = "";
  for (const piece of pieces) { text += piece; request.onText?.(text); }
  return text;
};
const speech = (messages: { type: string; text: string }[]) => messages.filter(({ type }) => type === "speech").map(({ text }) => text);

test("a spoken reply starts speaking its first complete sentence early, once", async (t) => {
  const { main } = fixture(t, streamed(["Olá, tudo", " certo. Hoje", " vamos falar de voz. E mais."]));
  const spoken = await ask(main, "oi", { spoken: true, stream: true });
  assert.deepEqual(speech(spoken.messages), ["Olá, tudo certo."]);
  const voice = await ask(main, "oi", { source: "voice", stream: true });
  assert.deepEqual(speech(voice.messages), ["Olá, tudo certo."]);
  const plain = await ask(main, "oi", { stream: true });
  assert.deepEqual(speech(plain.messages), [], "nothing is spoken ahead when the reply is not read aloud");
  const unstreamed = await ask(main, "oi", { spoken: true });
  assert.deepEqual(speech(unstreamed.messages), []);
});

test("nothing is spoken ahead when an honesty lock could rewrite it, after a tool, or for an unfinished sentence", async (t) => {
  const claims = fixture(t, streamed(["Anotei que você mora em Recife.", " Mais alguma coisa?"]));
  assert.deepEqual(speech((await ask(claims.main, "moro em Recife", { spoken: true, stream: true })).messages), [],
    "a memory claim waits for the lock");
  const research = fixture(t, streamed(["Pesquisei na web e encontrei três fontes.", " A primeira diz isto."]));
  assert.deepEqual(speech((await ask(research.main, "o que há de novo", { spoken: true, stream: true })).messages), []);
  const unfinished = fixture(t, streamed(["Uma frase sem fim"]));
  assert.deepEqual(speech((await ask(unfinished.main, "oi", { spoken: true, stream: true })).messages), []);
  const abbreviation = fixture(t, streamed(["O Sr. Silva chegou. Pronto."]));
  assert.deepEqual(speech((await ask(abbreviation.main, "oi", { spoken: true, stream: true })).messages), []);
  const tool = fixture(t, (request) => {
    if (request.model === "dev") return "Cheque o caso limite.";
    return hasToolResult(request) ? streamed(["Teste o caso limite. Depois mexa."])(request) : { toolCalls: [askDev()] };
  });
  assert.deepEqual(speech((await ask(tool.main, "revisa essa função", { spoken: true, stream: true })).messages), [],
    "after a tool the reply may still be corrected");
  const silence = fixture(t, streamed(["<ignore/>"]));
  assert.deepEqual(speech((await ask(silence.main, "hm", { source: "voice", stream: true })).messages), []);
});

test("the silence marker is only described to the model on voice turns", async (t) => {
  const { main, requests } = fixture(t, () => "Oi.");
  await ask(main, "oi");
  assert.doesNotMatch(requests[0]?.messages[0]?.content ?? "", /<ignore\/>/);
});

test("earlier turns are sent as history, with a longer window than the JSON mode", async (t) => {
  const { main, requests } = fixture(t, (request) => `resposta ${request.messages.length}`);
  for (const message of ["um", "dois", "três"]) await ask(main, message);
  const roles = requests[2]?.messages.map(({ role }) => role);
  // The per-turn guidance (examples and reminder, void-v3) sits after the history, before the new message.
  assert.deepEqual(roles, ["system", "user", "assistant", "user", "assistant", "system", "user"]);
});

test("the persona can be switched off, leaving a neutral base prompt", async (t) => {
  const { main, requests } = fixture(t, () => "ok", { persona: "off" });
  await ask(main, "oi");
  const system = requests[0]?.messages[0]?.content ?? "";
  assert.match(system, /^Você é o VOID, um assistente conversacional/);
  assert.doesNotMatch(system, /Exemplos do tom/);
  assert.deepEqual(requests[0]?.messages.map(({ role }) => role), ["system", "user"], "no per-turn personality guidance");
});

test("invalid mode and persona settings are rejected at construction", (t) => {
  assert.throws(() => fixture(t, () => "ok", { conversationMode: "stream" as never }), /VOID_CONVERSATION_MODE/);
  assert.throws(() => resolvePersona("void-v9"), /void-v1, void-v2, void-v3 ou off/);
});

test("the default mode is unchanged: the strict-JSON coordinator, without tools", async (t) => {
  const { main, requests } = fixture(t, () => JSON.stringify({ mode: "direct", response: "Pelo coordenador." }),
    { conversationMode: "decision" });
  const { messages } = await ask(main, "oi");
  assert.deepEqual(messages, [{ type: "final", text: "Pelo coordenador." }]);
  assert.equal(requests[0]?.tools, undefined);
  assert.equal(requests[0]?.responseFormat, "json_object");
});

// ---------- Tone (0.2): chosen with the reply, removed by the host, sent with the turn ----------

test("the tone marker never reaches the screen, the voice, the history or the text; the tone goes with the turn", async (t) => {
  const full = "[tom:serio] Sinto muito pelo seu cachorro. Se quiser conversar, tô aqui.";
  const { main, conversations } = fixture(t, (request) => {
    for (const piece of ["[", "[tom:se", "[tom:serio]", "[tom:serio] Sinto muito", full]) request.onText?.(piece);
    return full;
  });
  const { messages } = await ask(main, "meu cachorro morreu hoje", { stream: true, spoken: true });
  for (const message of messages) assert.doesNotMatch(message.text ?? "", /\[|tom:/, JSON.stringify(message));
  assert.ok(messages.some(({ type }) => type === "speech"), "spoke ahead without the marker");
  assert.deepEqual(messages.find(({ type }) => type === "final"),
    { type: "final", text: "Sinto muito pelo seu cachorro. Se quiser conversar, tô aqui.", tone: "serio" });
  const turn = (await conversations.turns("s")).at(-1);
  assert.equal(turn?.response, "Sinto muito pelo seu cachorro. Se quiser conversar, tô aqui.");
  assert.equal(turn?.tone, "serio");
  assert.deepEqual((await conversations.history("s", 1)).map(({ content }) => content).at(-1), "Sinto muito pelo seu cachorro. Se quiser conversar, tô aqui.");
});

test("no marker or an unknown tone: the reply is untouched and no tone is sent", async (t) => {
  for (const reply of ["Bom dia. O que a gente resolve hoje?", "[tom:furioso] Bom dia."]) {
    const { main, conversations } = fixture(t, () => reply);
    const { messages } = await ask(main, "bom dia");
    const final = messages.find(({ type }) => type === "final");
    assert.equal(final?.type === "final" && final.tone, undefined, reply);
    assert.equal(final?.text, reply);
    assert.equal((await conversations.turns("s")).at(-1)?.tone, null);
  }
});

test("personality layers 3 and 4: a guard cleans the reply and the next turn's reminder names what it corrected", async (t) => {
  let replies = 0;
  const { main, requests, conversations } = fixture(t, () => replies++ === 0 ? "[tom:animado] Aprovado!! Mandou bem! 🎉" : "[tom:neutro] Certo.");
  const { messages } = await ask(main, "passei na prova de direção!!");
  assert.equal(messages.find(({ type }) => type === "final")?.text, "Aprovado! Mandou bem.");
  assert.equal((await conversations.turns("s")).at(-1)?.response, "Aprovado! Mandou bem.");
  await ask(main, "e agora?");
  assert.match(requests.at(-1)?.messages.at(-2)?.content ?? "", /Lembrete: sem emoji; exclamações demais; afirme com calma\.$/);
  await ask(main, "ok");
  assert.match(requests.at(-1)?.messages.at(-2)?.content ?? "", /Lembrete: mantenha a voz do VOID/, "a clean reply clears the drift");
});
