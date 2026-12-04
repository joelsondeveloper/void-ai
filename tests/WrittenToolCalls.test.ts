import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { MainAgent, type MainMessage } from "../src/agents/MainAgent.js";
import { ResearchAgent } from "../src/agents/ResearchAgent.js";
import { SqlConversationStore } from "../src/conversation/ConversationStore.js";
import { draftWithoutCalls } from "../src/conversation/persona.js";
import { runToolLoop, ToolInputError, writtenCallMessage, type LoopTool, type ToolLoopTurn } from "../src/conversation/toolLoop.js";
import { extractWrittenToolCalls, hasCallMarkup } from "../src/conversation/writtenToolCalls.js";
import { SqlCheckpointStore } from "../src/governance/CheckpointStore.js";
import { ExecutionGovernance } from "../src/governance/ExecutionGovernance.js";
import { ModelRouter } from "../src/models/ModelRouter.js";
import type { PageReader } from "../src/research/pageFetcher.js";
import { AgentRegistry } from "../src/runtime/AgentRegistry.js";
import { AgentRuntime } from "../src/runtime/AgentRuntime.js";
import { ExecutionError } from "../src/types/failure.js";
import type { ModelRequest, ModelResponse, ModelToolCall, ModelToolSpec } from "../src/types/model.js";

const spec = (name: string, properties: Record<string, object>, required: string[] = []): ModelToolSpec =>
  ({ name, description: name, parameters: { type: "object", additionalProperties: false, required, properties } });
const specs = [
  spec("ask_research", { task: { type: "string" } }, ["task"]),
  spec("web_search", { query: { type: "string" }, maxResults: { type: "integer" } }, ["query"]),
  spec("remember", { text: { type: "string" }, kind: { type: "string" } }, ["text"]),
];
const markers = /<\s*\/?\s*(?:tool_call|function\s*=|parameter\s*=)|\[\s*remember\b/i;

// ---------- the parser ----------

const formats: [string, string, string, object][] = [
  ["a <tool_call> JSON block", '<tool_call>{"name": "ask_research", "arguments": {"task": "Compare Next.js e Remix"}}</tool_call>',
    "ask_research", { task: "Compare Next.js e Remix" }],
  ["the <function=…><parameter=…> style, as seen live", "<tool_call>\n<function=ask_research>\n<parameter=task>\nCompare Next.js e Remix hoje, com fontes.\n</parameter>\n</function>\n</tool_call>",
    "ask_research", { task: "Compare Next.js e Remix hoje, com fontes." }],
  ["an unclosed <tool_call>", "<tool_call>\n<function=web_search>\n<parameter=query>\nnext.js 16\n</parameter>\n<parameter=maxResults>\n5\n</parameter>",
    "web_search", { query: "next.js 16", maxResults: 5 }],
  ["a bare <function=…> block", "<function=web_search><parameter=query>remix v3</parameter></function>", "web_search", { query: "remix v3" }],
  ["<function=…> with a JSON body", '<function=web_search>{"query": "remix"}</function>', "web_search", { query: "remix" }],
  ["a bare JSON call", '{"name": "web_search", "arguments": {"query": "next.js"}}', "web_search", { query: "next.js" }],
  ["a fenced JSON call", 'Vou buscar.\n```json\n{"name":"web_search","parameters":{"query":"x"}}\n```', "web_search", { query: "x" }],
  ["a bracket echo", '[remember "Prefere TypeScript", "profile"] Anotei.', "remember", { text: "Prefere TypeScript", kind: "profile" }],
];

for (const [label, content, name, args] of formats) {
  test(`extractWrittenToolCalls reads ${label}`, () => {
    const written = extractWrittenToolCalls(content, specs);
    assert.equal(written.malformed, false);
    assert.deepEqual(written.calls.map((call) => ({ name: call.name, args: JSON.parse(call.arguments) })), [{ name, args }]);
    assert.doesNotMatch(written.rest, markers);
  });
}

test("extractWrittenToolCalls keeps prose and JSON that is not a call to an offered tool", () => {
  for (const content of ["Use o array [1, 2, 3].", '{"name": "Maria", "idade": 30}', "Texto com <b>negrito</b>."]) {
    const written = extractWrittenToolCalls(content, specs);
    assert.deepEqual(written, { calls: [], rest: content, malformed: false }, content);
  }
});

test("a <tool_call> block with an unknown name is still read, so the loop reports the error to the model", () => {
  const written = extractWrittenToolCalls('<tool_call>{"name": "delete_everything", "arguments": {}}</tool_call>', specs);
  assert.deepEqual(written.calls.map(({ name }) => name), ["delete_everything"]);
});

test("markup that cannot be read is flagged as malformed and stripped", () => {
  const written = extractWrittenToolCalls("Vou pesquisar <tool_call>not a call</tool_call> agora <parameter=x>", specs);
  assert.equal(written.malformed, true);
  assert.equal(hasCallMarkup(written.rest), false);
});

test("the streaming draft never shows markup, even half typed", () => {
  const tools = specs.map(({ name }) => name);
  for (const partial of ["<tool", "<tool_call>\n<function=ask_r", "Certo. <function=web_search><parameter=query>x", '{"name": "web_se', '[remember "Pref']) {
    assert.doesNotMatch(draftWithoutCalls(partial, tools), markers, partial);
    assert.doesNotMatch(draftWithoutCalls(partial, tools), /<|\{"/, partial);
  }
  assert.equal(draftWithoutCalls("Certo, vou ver. <tool_call>", tools), "Certo, vou ver.");
  // A parameter value must not leak either, even without the wrapper around it.
  assert.equal(draftWithoutCalls("Vou buscar <parameter=query>next.js 16", tools), "Vou buscar");
});

test("the final text loses a whole <tool_call> JSON block, not just its tags", async () => {
  const { withoutToolEcho } = await import("../src/conversation/persona.js");
  assert.equal(withoutToolEcho('<tool_call>{"name": "remember", "arguments": {"text": "x"}}</tool_call> Anotei.', ["remember"]), "Anotei.");
});

// ---------- the tool loop ----------

const model = "fake";
const reply = (content: string, toolCalls?: ModelToolCall[]): ModelResponse => ({ model, content, ...(toolCalls ? { toolCalls } : {}) });

function loopTool(name: string, run: LoopTool["run"] = async () => "ok"): LoopTool {
  return { label: name, spec: specs.find((item) => item.name === name) ?? spec(name, {}), run };
}

function scripted(...replies: ModelResponse[]) {
  const turns: ToolLoopTurn[] = [];
  return { turns, generate: async (turn: ToolLoopTurn) => {
    turns.push(turn);
    const next = replies[turns.length - 1];
    assert.ok(next, "unexpected extra model call");
    return next;
  } };
}
const base = { messages: [{ role: "user" as const, content: "oi" }], maxIterations: 4, signal: new AbortController().signal };

for (const [label, content, name, args] of formats) {
  test(`the loop runs ${label} as a real call and the text never reaches the answer`, async () => {
    const seen: unknown[] = [];
    const { generate, turns } = scripted(reply(content), reply("Feito."));
    const result = await runToolLoop({ ...base, tools: [loopTool(name, async (value) => { seen.push(value); return "resultado"; })], generate });
    assert.deepEqual(seen, [args]);
    assert.equal(result.content, "Feito.");
    const assistant = turns[1]?.messages.find(({ role }) => role === "assistant");
    assert.equal(assistant?.toolCalls?.[0]?.name, name);
    assert.doesNotMatch(assistant?.content ?? "", markers);
    assert.equal(turns[1]?.messages.at(-1)?.content, "resultado");
  });
}

test("a written call with invalid arguments takes the normal error path back to the model", async () => {
  const { generate, turns } = scripted(reply('<tool_call>{"name": "web_search", "arguments": {"q": 1}}</tool_call>'), reply("Não deu."));
  const result = await runToolLoop({ ...base, tools: [loopTool("web_search", async (value) => {
    if (!value || typeof value !== "object" || typeof (value as { query?: unknown }).query !== "string") throw new ToolInputError("Envie query.");
    return "ok";
  })], generate });
  assert.equal(turns[1]?.messages.at(-1)?.content, "Erro: Envie query.");
  assert.equal(result.content, "Não deu.");
});

test("a written call to an unknown tool is answered with the list of real ones", async () => {
  const { generate, turns } = scripted(reply('<tool_call>{"name": "rm_rf", "arguments": {}}</tool_call>'), reply("Ok."));
  await runToolLoop({ ...base, tools: [loopTool("web_search")], generate });
  assert.match(turns[1]?.messages.at(-1)?.content ?? "", /a ferramenta rm_rf não existe/);
});

test("in the final round a written call gets one retry asking for text, and the clean text is the answer", async () => {
  const { generate, turns } = scripted(reply("<tool_call><function=web_search><parameter=query>x</parameter></function></tool_call>"), reply("Resposta em texto."));
  const result = await runToolLoop({ ...base, maxIterations: 1, tools: [loopTool("web_search")], generate });
  assert.equal(result.content, "Resposta em texto.");
  assert.equal(turns.length, 2);
  assert.equal(turns[1]?.toolChoice, "none");
  assert.match(turns[1]?.messages.at(-1)?.content ?? "", /Responda agora em texto normal/);
});

test("unreadable markup gets one retry asking for the tool-calling mechanism", async () => {
  const { generate, turns } = scripted(reply("<tool_call>quebrado</tool_call>"), reply("", [{ id: "c1", name: "web_search", arguments: '{"query":"x"}' }]), reply("Achei."));
  const result = await runToolLoop({ ...base, tools: [loopTool("web_search")], generate });
  assert.match(turns[1]?.messages.at(-1)?.content ?? "", /Use o mecanismo de chamada de ferramentas/);
  assert.equal(result.content, "Achei.");
});

test("when the retry also writes the call, the loop fails with a friendly message and no markup", async () => {
  const written = "<tool_call><function=web_search><parameter=query>x</parameter></function></tool_call>";
  const { generate } = scripted(reply(written), reply(written));
  await assert.rejects(runToolLoop({ ...base, maxIterations: 1, tools: [loopTool("web_search")], generate }), (error: unknown) =>
    error instanceof ExecutionError && error.failure.code === "written_tool_call" && error.message === writtenCallMessage && !markers.test(error.message));
});

test("only one retry per loop: a second unreadable reply later fails instead of looping", async () => {
  const { generate } = scripted(reply("<tool_call>quebrado</tool_call>"), reply("", [{ id: "c1", name: "web_search", arguments: '{"query":"x"}' }]),
    reply("<tool_call>de novo</tool_call>"));
  await assert.rejects(runToolLoop({ ...base, tools: [loopTool("web_search")], generate }), (error: unknown) =>
    error instanceof ExecutionError && error.failure.code === "written_tool_call");
});

// ---------- end to end: the Void (tools mode) and the researcher ----------

const providerId = "test-local";
const hasTool = (request: ModelRequest) => request.messages.some(({ role }) => role === "tool");

function fixture(t: TestContext, handle: (request: ModelRequest) => string | ModelResponse) {
  const directory = mkdtempSync(join(tmpdir(), "void-written-"));
  const filename = join(directory, "chat.sqlite");
  const checkpoints = new SqlCheckpointStore(filename);
  const conversations = new SqlConversationStore(filename);
  t.after(async () => { await checkpoints.close(); await conversations.close(); rmSync(directory, { recursive: true, force: true }); });
  const requests: ModelRequest[] = [];
  const router = new ModelRouter([{ id: providerId, async generate(request) {
    requests.push(request);
    const answer = handle(request);
    const response = typeof answer === "string" ? { model: request.model, content: answer } : answer;
    for (let length = 1; length <= response.content.length; length += 9) request.onText?.(response.content.slice(0, length));
    return response;
  } }]);
  const pages: PageReader = { async fetch(url) { return { url, finalUrl: url, status: 200, contentType: "text/html", title: "Next.js vs Remix",
    text: "Next.js 16 e Remix 3 foram lançados.", bytes: 10, truncated: false, redirects: 0, ms: 1 }; } };
  const registry = new AgentRegistry();
  registry.register(new ResearchAgent(router, { providerId, model: "research" }, { pages, search: { id: "fake", async search() {
    return [{ title: "Next.js vs Remix", url: "https://example.com/comparativo", snippet: "comparativo" }];
  } }, now: () => new Date(2026, 10, 15) }));
  const runtime = new AgentRuntime(registry);
  const governance = new ExecutionGovernance(runtime, checkpoints, { trustedLocalProviders: [providerId] });
  const main = new MainAgent(router, registry, governance, conversations, { providerId, model: "main", conversationMode: "tools",
    specialist: (task, context, maxDelegations) => runtime.execute(task, context, maxDelegations) });
  return { main, requests, permissions: registry.capabilities() };
}

async function ask(main: MainAgent, permissions: ReadonlySet<string>, message: string) {
  const messages: MainMessage[] = [];
  await main.run({ sessionId: "s", message, stream: true, effort: "medium",
    context: { executionId: "x", signal: new AbortController().signal, permissions, budgetLimit: 0, metadata: {} } }, (m) => { messages.push(m); });
  return messages;
}

const liveEcho = "<tool_call>\n<function=ask_research>\n<parameter=task>\nCompare Next.js e Remix hoje, com fontes.\n</parameter>\n</function>\n</tool_call>";

test("the Void: the live 'compara Next.js e Remix' echo runs ask_research, and no message shows markup", async (t) => {
  const { main, requests, permissions } = fixture(t, (request) => {
    if (request.model === "research") {
      // The researcher writes its own calls as text too, in another shape.
      if (!hasTool(request)) return '<tool_call>{"name": "web_search", "arguments": {"query": "Next.js vs Remix 2026"}}</tool_call>';
      if (request.messages.filter(({ role }) => role === "tool").length === 1) return "<function=fetch_page><parameter=url>https://example.com/comparativo</parameter></function>";
      return "Next.js 16 e Remix 3 foram lançados [1].";
    }
    return hasTool(request) ? "Pesquisei: Next.js 16 e Remix 3 saíram [1]." : liveEcho;
  });
  // Not an explicit request (those run the research before the model): the model decides, and writes the call as text.
  const messages = await ask(main, permissions, "me ajuda a escolher entre Next.js e Remix");
  assert.deepEqual([...new Set(requests.map(({ model }) => model))], ["main", "research"]);
  const final = messages.find(({ type }) => type === "final")?.text ?? "";
  assert.match(final, /^Pesquisei: Next\.js 16 e Remix 3 saíram \[1\]\./);
  assert.match(final, /https:\/\/example\.com\/comparativo/);
  for (const message of messages) assert.doesNotMatch(message.text, markers, `${message.type}: ${message.text}`);
});

test("the Void: a model that keeps writing the call gets a friendly error, never the raw text", async (t) => {
  const { main, permissions } = fixture(t, () => liveEcho);
  const messages = await ask(main, permissions, "compara Next.js e Remix hoje, com fontes");
  const error = messages.find(({ type }) => type === "error");
  assert.equal(error?.text, writtenCallMessage);
  assert.equal(messages.some(({ type }) => type === "final"), false);
  for (const message of messages) assert.doesNotMatch(message.text, markers, `${message.type}: ${message.text}`);
});

test("the researcher: calls written as text in its own loop run for real", async () => {
  const seen: string[] = [];
  const requests: ModelRequest[] = [];
  const router = new ModelRouter([{ id: providerId, async generate(request) {
    requests.push(request);
    const tools = request.messages.filter(({ role }) => role === "tool").length;
    const content = tools === 0 ? "[web_search \"next.js\"]"
      : tools === 1 ? '```json\n{"name": "fetch_page", "arguments": {"url": "https://example.com/comparativo"}}\n```'
        : "Next.js 16 saiu [1].";
    return { model: request.model, content };
  } }]);
  const agent = new ResearchAgent(router, { providerId, model: "research" }, {
    pages: { async fetch(url) { seen.push(url); return { url, finalUrl: url, status: 200, contentType: "text/html", title: "T", text: "Next.js 16 saiu.",
      bytes: 1, truncated: false, redirects: 0, ms: 1 }; } },
    search: { id: "fake", async search(query) { seen.push("search:" + query); return [{ title: "T", url: "https://example.com/comparativo", snippet: "s" }]; } },
  });
  const output = await agent.execute({ id: "t", agentId: "research-agent", objective: "next.js", status: "pending", createdAt: new Date(), updatedAt: new Date() },
    { executionId: "e", permissions: new Set(), budgetLimit: 0, signal: AbortSignal.timeout(5_000), metadata: {} } as never);
  assert.deepEqual(seen, ["search:next.js", "https://example.com/comparativo"]);
  // The full answer travels in the report (and the vault); the conversation gets the compact result.
  assert.match(output.research?.details ?? "", /^Next\.js 16 saiu \[1\]\./);
  assert.match(output.content, /RESUMO:\nNext\.js 16 saiu\./);
  assert.doesNotMatch(output.content, markers);
  assert.doesNotMatch(output.research?.details ?? "", markers);
});
