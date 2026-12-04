import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { MainAgent, withRefusals, type MainMessage } from "../src/agents/MainAgent.js";
import { ResearchAgent } from "../src/agents/ResearchAgent.js";
import { SqlConversationStore } from "../src/conversation/ConversationStore.js";
import { SqlCheckpointStore } from "../src/governance/CheckpointStore.js";
import { ExecutionGovernance } from "../src/governance/ExecutionGovernance.js";
import { ModelRouter } from "../src/models/ModelRouter.js";
import { PageFetcher, type PageReader } from "../src/research/pageFetcher.js";
import type { ResearchTraceEvent } from "../src/research/researchTools.js";
import { blockedMessages, checkUrl } from "../src/research/urlGuard.js";
import { AgentRegistry } from "../src/runtime/AgentRegistry.js";
import { AgentRuntime } from "../src/runtime/AgentRuntime.js";
import type { ModelRequest, ModelToolCall } from "../src/types/model.js";

/**
 * Problem 5 of the live test: "lê http://localhost:3030" was refused with "o endereço só existe na sua máquina".
 * This runs the whole path (the real MainAgent, the researcher with the production page fetcher and its strict
 * policy) with a fake model that does call the tools, against a real local server, and checks three things:
 * the guard is what refuses, the user reads the real cause, and no request ever leaves.
 */
const providerId = "test-local";
let ids = 0;
const call = (name: string, args: object): ModelToolCall => ({ id: `c${++ids}`, name, arguments: JSON.stringify(args) });
const tools = (request: ModelRequest) => request.messages.filter(({ role }) => role === "tool").length;

async function localServer(t: TestContext) {
  const hits: string[] = [];
  const server = createServer((request, response) => { hits.push(request.url ?? ""); response.end("segredo local"); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  return { port: (server.address() as AddressInfo).port, hits };
}

function flow(t: TestContext, url: string, mainFinal: string) {
  const directory = mkdtempSync(join(tmpdir(), "void-guard-"));
  const filename = join(directory, "chat.sqlite");
  const checkpoints = new SqlCheckpointStore(filename);
  const conversations = new SqlConversationStore(filename);
  t.after(async () => { await checkpoints.close(); await conversations.close(); rmSync(directory, { recursive: true, force: true }); });
  const resolved: string[] = [];
  const fetched: string[] = [];
  const events: ResearchTraceEvent[] = [];
  // The production fetcher and policy; only the resolver is a spy, so a DNS lookup would show.
  const real = new PageFetcher({ resolve: async (hostname) => { resolved.push(hostname); return [{ address: "127.0.0.1", family: 4 }]; } });
  const pages: PageReader = { fetch: (target, signal) => { fetched.push(target); return real.fetch(target, signal); } };
  const router = new ModelRouter([{ id: providerId, async generate(request) {
    const content = request.model === "research"
      ? tools(request) ? "Não consegui abrir o endereço." : undefined
      : tools(request) ? mainFinal : undefined;
    const toolCalls = content !== undefined ? undefined : request.model === "research"
      ? [call("fetch_page", { url })] : [call("ask_research", { task: `Leia ${url} e resuma.` })];
    return { model: request.model, content: content ?? "", ...(toolCalls ? { toolCalls } : {}) };
  } }]);
  const registry = new AgentRegistry();
  registry.register(new ResearchAgent(router, { providerId, model: "research" }, { pages, searchUnavailable: "missing_key", trace: (event) => events.push(event) }));
  const runtime = new AgentRuntime(registry);
  const governance = new ExecutionGovernance(runtime, checkpoints, { trustedLocalProviders: [providerId] });
  const main = new MainAgent(router, registry, governance, conversations, { providerId, model: "main", conversationMode: "tools",
    specialist: (task, context, maxDelegations) => runtime.execute(task, context, maxDelegations) });
  return { main, permissions: registry.capabilities(), resolved, fetched, events };
}

async function ask(main: MainAgent, permissions: ReadonlySet<string>, message: string) {
  const messages: MainMessage[] = [];
  await main.run({ sessionId: "s", message, context: { executionId: "x", signal: new AbortController().signal, permissions, budgetLimit: 0, metadata: {} } },
    (m) => { messages.push(m); });
  return messages.find(({ type }) => type === "final")?.text ?? "";
}

for (const [label, target, reason] of [
  ["localhost with a port", (port: number) => `http://localhost:${port}`, blockedMessages.host],
  ["127.0.0.1 with a port", (port: number) => `http://127.0.0.1:${port}/admin`, blockedMessages.address],
  ["IPv6 loopback with a port", (port: number) => `http://[::1]:${port}/`, blockedMessages.address],
  ["the cloud metadata address", () => "http://169.254.169.254/latest/meta-data/", blockedMessages.address],
] as const) {
  test(`full flow: ${label} is refused by the guard, with the real cause, and no request is made`, async (t) => {
    const { port, hits } = await localServer(t);
    const url = target(port);
    // The Void paraphrases, as the live model did; the code still puts the real cause in front.
    const { main, permissions, resolved, fetched, events } = flow(t, url, "Esse endereço só existe na sua máquina, então não consigo abrir.");
    const final = await ask(main, permissions, `lê ${url}`);
    assert.ok(final.startsWith(reason), `the reply opens with the guard's reason: ${final}`);
    assert.match(final, /^Recusei por segurança: (?:endereço local ou privado|o nome aponta)/);
    assert.equal(hits.length, 0, "nothing reached the local server");
    assert.deepEqual(resolved, [], "no DNS lookup");
    assert.deepEqual(fetched, [], "the page reader was never called");
    assert.deepEqual(events.map(({ type, outcome, ...rest }) => ({ type, outcome, code: (rest as { code?: string }).code })),
      [{ type: "page", outcome: "refused", code: "blocked" }]);
  });
}

test("a researcher that refuses on its own, without calling fetch_page, still leaves the guard's reason to the user", async (t) => {
  const { port, hits } = await localServer(t);
  const url = `http://localhost:${port}`;
  const researched = new ResearchAgent(new ModelRouter([{ id: providerId, async generate(request) {
    return { model: request.model, content: "Não posso abrir endereços locais." };
  } }]), { providerId, model: "research" }, { pages: new PageFetcher(), searchUnavailable: "missing_key" });
  const output = await researched.execute({ id: "t", agentId: "research-agent", objective: `Leia ${url}`, status: "pending", createdAt: new Date(), updatedAt: new Date() },
    { executionId: "e", permissions: new Set(), budgetLimit: 0, signal: AbortSignal.timeout(5_000), metadata: {} } as never);
  assert.ok(output.content.startsWith(`${blockedMessages.host} Não abri ${url}.`), output.content);
  assert.deepEqual(output.research?.refusals, [blockedMessages.host]);
  assert.equal(hits.length, 0);
});

test("the address is checked before the port, so the reason is the real one", () => {
  assert.throws(() => checkUrl("http://localhost:3030"), (error: unknown) => error instanceof Error && error.message === blockedMessages.host);
  assert.throws(() => checkUrl("http://127.0.0.1:3030"), (error: unknown) => error instanceof Error && error.message === blockedMessages.address);
  assert.throws(() => checkUrl("https://example.com:8443/"), (error: unknown) => error instanceof Error && error.message === blockedMessages.port);
  for (const message of Object.values(blockedMessages)) assert.match(message, /^Recusei por segurança: /);
});

test("withRefusals adds the reason only when the reply does not already carry it", () => {
  const report = { searches: 0, pagesRead: 0, searchAvailable: false, sources: [], refusals: [blockedMessages.address] };
  assert.equal(withRefusals("Não abri.", [report]), `${blockedMessages.address}\n\nNão abri.`);
  assert.equal(withRefusals(`${blockedMessages.address} Mais nada.`, [report]), `${blockedMessages.address} Mais nada.`);
  assert.equal(withRefusals("Oi.", []), "Oi.");
});

test("the tools-mode prompt sends URLs to the researcher instead of refusing them itself", async (t) => {
  const { main, permissions } = flow(t, "https://example.com", "ok");
  const requests: ModelRequest[] = [];
  const spy = new MainAgent(new ModelRouter([{ id: providerId, async generate(request) { requests.push(request); return { model: request.model, content: "Oi." }; } }]),
    (main as unknown as { agents: AgentRegistry }).agents, (main as unknown as { governance: ExecutionGovernance }).governance,
    (main as unknown as { conversations: SqlConversationStore }).conversations,
    { providerId, model: "main", conversationMode: "tools", specialist: async () => { throw new Error("unused"); } });
  await spy.run({ sessionId: "p", message: "oi", context: { executionId: "y", signal: new AbortController().signal, permissions, budgetLimit: 0, metadata: {} } }, () => {});
  assert.match(requests[0]?.messages[0]?.content ?? "", /Para ler uma URL que o usuário deu, chame ask_research com ela, mesmo que pareça local ou interna/);
});
