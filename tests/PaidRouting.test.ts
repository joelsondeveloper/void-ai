import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { MainMessage } from "../src/agents/MainAgent.js";
import { withGenerationTrace, type GenerationTrace } from "../src/models/generationTrace.js";
import { freeModelIds } from "../src/models/modelSelection.js";
import type { KeyCredit } from "../src/models/paidBudget.js";
import { paidModelConfig, share, type PaidModelConfig } from "../src/models/paidModels.js";
import { OpenRouterProvider, type OpenRouterDiagnostic } from "../src/models/providers/OpenRouterProvider.js";
import { paidRole } from "../src/models/providers/PaidRoutingProvider.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const paid = "vendor/paid-model";
const trace = (role: GenerationTrace["role"], extra: Partial<GenerationTrace> = {}): GenerationTrace =>
  ({ sessionId: "s", executionId: "e", effort: "low", role, ...extra });

test("only the orchestrator and every researcher call are paid roles", () => {
  assert.equal(paidRole(trace("decision")), "orchestrator");
  assert.equal(paidRole(trace("specialist", { agentId: "research-agent" })), "research", "search rounds and synthesis alike");
  for (const free of [trace("memory"), trace("synthesis"), trace("specialist", { agentId: "dev-agent" }),
    trace("specialist", { agentId: "ui-renderer" }), trace("memory", { agentId: "research-agent" }),
    trace("decision", { agentId: "dev-agent" }), undefined]) assert.equal(paidRole(free), undefined, JSON.stringify(free));
});

test("the chosen defaults: GPT-6 Luna on the orchestrator, DeepSeek V4.1 Flash on the research, both allowlisted", () => {
  assert.deepEqual(paidModelConfig({})?.models, { orchestrator: "openai/gpt-6-luna", research: "deepseek/deepseek-v4.1-flash" });
  assert.deepEqual(paidModelConfig({ VOID_PAID_MODELS: "openai/gpt-6-luna", VOID_PAID_RESEARCH_MODEL: "openai/gpt-6-luna" })?.models,
    { orchestrator: "openai/gpt-6-luna", research: "openai/gpt-6-luna" });
  assert.equal(paidModelConfig({ VOID_PAID: "off" }), undefined);
});

test("the allowlist is the only source of paid models; settings narrow it, never widen it", () => {
  const allow = [paid, "vendor/other"];
  assert.equal(paidModelConfig({}, allow, {}), undefined, "no model chosen: off");
  assert.equal(paidModelConfig({ VOID_PAID: "off", VOID_PAID_ORCHESTRATOR_MODEL: paid }, allow), undefined);
  const config = paidModelConfig({ VOID_PAID_ORCHESTRATOR_MODEL: paid }, allow, {});
  assert.deepEqual(paidModelConfig({ VOID_PAID_ORCHESTRATOR_MODEL: paid }, allow, {})?.models, { orchestrator: paid, research: paid },
    "without a research default, research follows the orchestrator");
  assert.deepEqual(config?.maxPrice, { prompt: 0.5, completion: 4 });
  assert.equal(config?.monthlyCreditUsd, 10);
  assert.equal(config?.sessionShare, 1 / 6);
  assert.throws(() => paidModelConfig({ VOID_PAID_ORCHESTRATOR_MODEL: "vendor/expensive" }, allow, {}), /allowlist/);
  assert.throws(() => paidModelConfig({ VOID_PAID_MODELS: "vendor/other", VOID_PAID_ORCHESTRATOR_MODEL: paid }, allow, {}), /allowlist/,
    "VOID_PAID_MODELS narrows");
  assert.throws(() => paidModelConfig({ VOID_PAID_MODELS: "vendor/expensive", VOID_PAID_ORCHESTRATOR_MODEL: "vendor/expensive" }, allow, {}), /allowlist/,
    "VOID_PAID_MODELS never widens");
  assert.equal(share("1/5"), 0.2);
  assert.equal(share("0.25"), 0.25);
  assert.equal(share("3"), 1 / 6);
});

test("a paid request skips the free-price check, caps the price, asks for usage and reports cost and cache", async (t) => {
  const bodies: Record<string, unknown>[] = [];
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    urls.push(url);
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ model: paid, choices: [{ finish_reason: "stop", message: { content: "Oi." } }],
      usage: { prompt_tokens: 1200, completion_tokens: 10, cost: 0.00042, prompt_tokens_details: { cached_tokens: 1000 } } });
  });
  const events: OpenRouterDiagnostic[] = [];
  const catalog = { assertFree: async () => { throw new Error("the free catalog must not be read for a paid call"); } };
  const provider = new OpenRouterProvider("k", (event) => { events.push(event); }, catalog as never);
  await provider.generate({ model: paid, messages: [{ role: "user", content: "oi" }],
    paid: { role: "orchestrator", maxPrice: { prompt: 0.5, completion: 4 } } });
  assert.deepEqual(urls, ["https://openrouter.ai/api/v1/chat/completions"]);
  assert.deepEqual(bodies[0]?.provider, { max_price: { prompt: 0.5, completion: 4, request: 0 } });
  assert.deepEqual(bodies[0]?.usage, { include: true });
  assert.equal(events[0]?.paid, "orchestrator");
  assert.equal(events[0]?.costUsd, 0.00042);
  assert.equal(events[0]?.cachedTokens, 1000);
});

test("prompt caching: a paid Anthropic call marks the system prompt; other models and free calls send it as is", async (t) => {
  const bodies: { messages: { role: string; content: unknown }[] }[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ model: "m", choices: [{ finish_reason: "stop", message: { content: "Oi." } }], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0 } });
  });
  const provider = new OpenRouterProvider("k");
  const messages = [{ role: "system" as const, content: "regras" }, { role: "user" as const, content: "oi" }];
  const maxPrice = { prompt: 0.5, completion: 4 };
  await provider.generate({ model: "anthropic/claude-haiku-5.5", messages, paid: { role: "orchestrator", maxPrice } });
  await provider.generate({ model: "openai/gpt-6-luna", messages, paid: { role: "orchestrator", maxPrice } });
  await provider.generate({ model: "anthropic/claude-haiku-5.5", messages });
  assert.deepEqual(bodies[0]?.messages[0], { role: "system", content: [{ type: "text", text: "regras", cache_control: { type: "ephemeral" } }] });
  assert.deepEqual(bodies[1]?.messages[0], { role: "system", content: "regras" });
  assert.deepEqual(bodies[2]?.messages[0], { role: "system", content: "regras" });
});

// ---------- The web runtime: real wiring, fake /key, fake clock, a scripted OpenRouter ----------

function liveRuntime(t: TestContext, config: PaidModelConfig, credit: KeyCredit, cost = 0.01) {
  const free = freeModelIds.ultra;
  const calls: { model: string; tools: boolean; paid: boolean }[] = [];
  const catalog = { data: [free, freeModelIds.particle, freeModelIds.superVl, freeModelIds.dots].map((id) => ({ id,
    pricing: { prompt: "0", completion: "0", request: "0" }, supported_parameters: ["tools", "response_format", "reasoning"],
    reasoning: { mandatory: false } })) };
  let failPaid = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === "https://openrouter.ai/api/v1/models") return Response.json(catalog);
    if (url !== "https://openrouter.ai/api/v1/chat/completions") throw new Error("unexpected request " + url);
    const body = JSON.parse(String(init.body)) as { model: string; tools?: unknown[]; usage?: unknown; messages: { role: string; content: string }[] };
    const isPaid = !!body.usage;
    calls.push({ model: body.model, tools: !!body.tools, paid: isPaid });
    if (isPaid && failPaid) return Response.json({ error: { code: 502, message: "upstream" } }, { status: 502 });
    // The memory agent answers with its JSON; the conversation answers in text.
    const memory = body.messages[0]?.content.includes("memória") && !body.tools?.some((tool) => JSON.stringify(tool).includes("ui_"));
    return Response.json({ model: body.model, choices: [{ finish_reason: "stop", message: { content: memory ? '{"actions":[]}' : "São 14h32." } }],
      usage: { prompt_tokens: 900, completion_tokens: 6, ...(isPaid ? { cost } : {}) } });
  });
  let at = Date.UTC(2026, 10, 2, 12);
  const runtime = createWebRuntime({ filename: join(tempDirectory("void-paid-web-"), "web.sqlite"), live: true, key: "test-router-key",
    researchWeb: null, paid: { config, readKey: async () => credit, now: () => at } });
  t.after(() => runtime.close());
  let turn = 0;
  const ask = async (message: string) => {
    const messages: MainMessage[] = [];
    const executionId = "turn-" + ++turn;
    await runtime.main.run({ sessionId: "s", message, turnId: executionId, context: { executionId, signal: new AbortController().signal,
      permissions: runtime.permissions, budgetLimit: 0, metadata: {} } }, (m) => { messages.push(m); });
    return messages;
  };
  return { runtime, calls, ask, advance: (ms: number) => { at += ms; }, failPaid: (value: boolean) => { failPaid = value; } };
}

const config = (sessionShare = 1 / 6): PaidModelConfig => ({ models: { orchestrator: paid, "research": paid },
  maxPrice: { prompt: 0.5, completion: 4 }, monthlyCreditUsd: 10, sessionShare });

test("LIVE: the conversation uses the paid model, the memory agent stays free, and the real cost is recorded", async (t) => {
  const { runtime, calls, ask } = liveRuntime(t, config(), { limit: 10, remaining: 10, reset: "monthly" });
  const messages = await ask("que horas são?");
  assert.equal(messages.find(({ type }) => type === "final")?.text, "São 14h32.");
  const conversation = calls.filter(({ tools }) => tools);
  assert.ok(conversation.length > 0 && conversation.every(({ model, paid: isPaid }) => model === paid && isPaid), JSON.stringify(calls));
  assert.ok(calls.filter(({ paid: isPaid }) => !isPaid).every(({ model }) => model.endsWith(":free")), "every other call is free");
  await runtime.main.settled();
  const others = calls.filter(({ tools }) => !tools);
  assert.ok(others.length > 0, "the memory agent ran after the turn: " + JSON.stringify(calls));
  assert.ok(others.every(({ model, paid: isPaid }) => !isPaid && model.endsWith(":free")), "the memory agent stays free: " + JSON.stringify(calls));
  const dashboard = await runtime.refreshProviderDashboard();
  assert.equal(dashboard.paid?.session?.spentUsd, 0.01 * conversation.length);
  assert.equal(dashboard.paid?.perRole.orchestrator?.calls, conversation.length);
});

test("LIVE: past the session quota the turn uses the free model and says so once, under the answer", async (t) => {
  // Week = 10 / 5 weeks = 2 USD; session = 2 × 1/200 = 0.01 USD: one paid call spends it.
  const { calls, ask } = liveRuntime(t, config(1 / 200), { limit: 10, remaining: 10, reset: "monthly" });
  await ask("oi");
  calls.length = 0;
  const second = await ask("e agora?");
  assert.equal(second.find(({ type }) => type === "final")?.text, "São 14h32.", "never stops answering");
  assert.ok(calls.every(({ model }) => model.endsWith(":free")), JSON.stringify(calls));
  const quota = second.filter(({ type }) => type === "quota");
  assert.equal(quota.length, 1);
  assert.match(quota[0]?.text ?? "", /^Cota paga da sessão esgotada; renova às \d\d:\d\d\. Usando modelos gratuitos\.$/);
  const third = await ask("de novo");
  assert.equal(third.filter(({ type }) => type === "quota").length, 0, "told once");
});

test("LIVE: a paid call that fails is answered by the free route", async (t) => {
  const { calls, ask, failPaid } = liveRuntime(t, config(), { limit: 10, remaining: 10, reset: "monthly" });
  failPaid(true);
  const messages = await ask("oi");
  assert.equal(messages.find(({ type }) => type === "final")?.text, "São 14h32.");
  assert.ok(calls.some(({ paid: isPaid }) => isPaid), "tried the paid model");
  assert.ok(calls.some(({ model, tools }) => tools && model === freeModelIds.ultra), "then the free conversation model");
});

test("no paid call outside a turn: without a trace, or as the memory agent, nothing is paid", async () => {
  assert.equal(paidRole(undefined), undefined);
  assert.equal(await withGenerationTrace(trace("memory"), async () => paidRole(trace("memory"))), undefined);
});
