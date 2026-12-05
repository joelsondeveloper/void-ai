/**
 * The API as a serverless host runs it: requests of one session reaching two instances on the same database, a time
 * limit per turn, event streams that close when idle, and the scheduler's route.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ResearchAgent } from "../src/agents/ResearchAgent.js";
import { withTurnDeadline } from "../src/governance/turnDeadline.js";
import { ModelRouter } from "../src/models/ModelRouter.js";
import type { PageReader } from "../src/research/pageFetcher.js";
import type { SearchProvider } from "../src/research/searchProviders.js";
import type { ModelProvider, ModelRequest, ModelResponse } from "../src/types/model.js";
import { createWebHandler, partialTurnNote, type WebHandlerOptions } from "../src/web/api.js";
import type { Session, Snapshot } from "../src/web/contracts.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { createVoiceService, type VoiceService } from "../src/web/voice.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const site = "void.example";
const delegated = "Analise esta função e compare alternativas.";
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** One function instance: its own runtime and handler. Instances given the same file share the database. */
function instance(t: TestContext, filename: string, options: WebHandlerOptions & { mock?: ModelProvider; maxCalls?: number } = {}) {
  const { mock, maxCalls, ...settings } = options;
  const runtime = createWebRuntime({ filename, mockDelay: 0, periodicPurge: false,
    ...(mock ? { mock } : {}), ...(maxCalls === undefined ? {} : { maxCalls }) });
  const deferred: Promise<unknown>[] = [];
  const handler = createWebHandler(runtime, { hosted: true, defer: (work) => { deferred.push(work); },
    timings: { pollMs: 20, idleMs: 200 }, ...settings });
  const streams = new AbortController();
  // The API's own timers never keep a process alive: on a server the sockets do, here this one.
  const alive = setInterval(() => {}, 1_000);
  t.after(async () => { streams.abort(); await Promise.all(deferred); await runtime.close(); clearInterval(alive); });
  const send = (path: string, payload?: object, headers: Record<string, string> = {}, signal?: AbortSignal) =>
    handler(new Request("https://" + site + path, {
      method: payload ? "POST" : "GET", signal: signal ?? streams.signal,
      headers: { host: site, ...(payload ? { origin: "https://" + site, "content-type": "application/json" } : {}), ...headers },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    }));
  async function session() {
    const response = await send("/api/sessions", {});
    assert.equal(response.status, 201);
    return "/api/sessions/" + (await response.json() as Session).id;
  }
  async function waitFor(path: string, ready: (snapshot: Snapshot) => boolean) {
    for (let attempt = 0; attempt < 400; attempt++) {
      const snapshot = await (await send(path)).json() as Snapshot;
      if (ready(snapshot)) return snapshot;
      await wait(10);
    }
    throw new Error("Expected session state did not arrive");
  }
  return { runtime, send, session, waitFor, deferred };
}

const database = () => join(tempDirectory("void-serverless-"), "web.sqlite");
const message = (text: string, id = randomUUID()) => ({ id, message: text, effort: "auto" });

/** A model that answers only when released, or gives up when its request is aborted. */
function gated(answer = '{"mode":"direct","response":"Pronto."}') {
  let release!: () => void;
  const open = new Promise<void>((resolve) => { release = resolve; });
  const mock: ModelProvider = { id: "web-demo", async generate(request) {
    await Promise.race([open, new Promise<never>((_, reject) => {
      request.signal?.addEventListener("abort", () => reject(request.signal?.reason), { once: true });
    })]);
    return { model: request.model, content: answer };
  } };
  return { mock, release };
}

/** Reads an event stream to its end. */
async function events(response: Response) {
  const text = await response.text();
  const snapshots = [...text.matchAll(/^event: snapshot\ndata: (.+)$/gm)].map((match) => JSON.parse(match[1]!) as Snapshot);
  return { text, snapshots };
}

test("a second instance sees the running turn, refuses another one, and can stop it", async (t) => {
  const filename = database();
  const { mock } = gated();
  const first = instance(t, filename, { mock }), second = instance(t, filename, { mock });
  const path = await first.session();
  const id = randomUUID();
  assert.equal((await first.send(path + "/messages", message("Conte algo.", id))).status, 202);
  const seen = await second.waitFor(path, (state) => state.active?.turnId === id);
  assert.equal(seen.turns[0]?.response, null);
  assert.equal(seen.turns[0]?.failure, null, "a turn running elsewhere is not interrupted");
  assert.equal((await second.send(path + "/messages", message("Conte algo.", id))).status, 202, "the same message again");
  assert.equal((await second.send(path + "/messages", message("Outra pergunta."))).status, 409);
  const stream = second.send(path + "/events");
  assert.equal((await second.send(path + "/messages/" + id + "/cancel", {})).status, 202);
  // The owner takes the request at its next beat; the other instance's stream follows by the revision, then goes idle.
  const ended = await events(await stream);
  assert.equal(ended.snapshots.at(-1)?.active, null);
  assert.equal(ended.snapshots.at(-1)?.turns[0]?.failure, "cancelled");
  assert.match(ended.text, /^retry: 1000$/m);
  assert.match(ended.text, /event: idle\ndata: \{\}\n\n$/);
});

test("an idle event stream closes itself, and one that lives too long says goodbye", async (t) => {
  const quiet = instance(t, database());
  const path = await quiet.session();
  assert.match((await events(await quiet.send(path + "/events"))).text, /event: idle/);
  const { mock, release } = gated();
  const short = instance(t, database(), { mock, timings: { pollMs: 20, idleMs: 60_000, maxMs: 150 } });
  const busy = await short.session();
  await short.send(busy + "/messages", message("Conte algo."));
  const cut = await events(await short.send(busy + "/events", undefined, { "last-event-id": "antigo" }));
  assert.match(cut.text, /event: bye\ndata: \{\}\n\n$/);
  assert.ok(cut.snapshots.length >= 1, "a reconnection gets the whole state again");
  release();
});

test("a plan awaiting approval on one instance is approved on another", async (t) => {
  const filename = database();
  const first = instance(t, filename, { maxCalls: 2 }), second = instance(t, filename, { maxCalls: 2 });
  const path = await first.session();
  await first.send(path + "/messages", message(delegated));
  const stopped = await first.waitFor(path, (state) => !state.active && state.executions[0]?.status === "awaiting_approval");
  await Promise.all(first.deferred);
  const execution = stopped.executions[0]!;
  const approval = { action: "approve", revision: execution.revision, extension: { calls: 2 } };
  assert.equal((await second.send(path + "/executions/" + execution.id + "/action", approval)).status, 202);
  const done = await first.waitFor(path, (state) => !state.active && !!state.turns[0]?.response);
  assert.equal(done.executions[0]?.status, "completed");
});

test("at the time limit the turn ends with an honest partial answer, not an error", async (t) => {
  const { mock } = gated();
  const host = instance(t, database(), { mock, turnLimitMs: 200 });
  const path = await host.session();
  await host.send(path + "/messages", message("Conte tudo."));
  const state = await host.waitFor(path, (current) => !current.active && !!current.turns[0]?.response);
  assert.equal(state.turns[0]?.response, partialTurnNote(0));
  assert.equal(state.turns[0]?.failure, null);
  // The work kept alive after the response ends too.
  await Promise.all(host.deferred);
});

test("the scheduler's route needs the secret; health answers without one", async (t) => {
  const open = instance(t, database(), { cronSecret: "segredo-do-cron" });
  assert.equal((await open.send("/api/cron/purge")).status, 401);
  assert.equal((await open.send("/api/cron/purge", undefined, { authorization: "Bearer errado" })).status, 401);
  const ran = await open.send("/api/cron/purge", undefined, { authorization: "Bearer segredo-do-cron" });
  assert.equal(ran.status, 200);
  assert.deepEqual(await ran.json(), { ok: true, research: 0, state: 0 });
  assert.deepEqual(await (await open.send("/api/health")).json(), { ok: true, mode: "MOCK", storage: "sqlite" });
  const closed = instance(t, database());
  assert.equal((await closed.send("/api/cron/purge", undefined, { authorization: "Bearer " })).status, 401, "no secret, no cron");
});

test("hosted writes need the site's own https origin", async (t) => {
  const host = instance(t, database());
  assert.equal((await host.send("/api/sessions", {}, { origin: "http://" + site })).status, 403);
  assert.equal((await host.send("/api/sessions", {}, { origin: "https://outro.example" })).status, 403);
  assert.equal((await host.send("/api/sessions", {})).status, 201);
});

test("a newer voice request on another instance supersedes the one still streaming", async (t) => {
  let calls = 0;
  const send: typeof fetch = async () => {
    const first = ++calls === 1;
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array([calls]));
      if (!first) controller.close();
    } }), { headers: { "content-type": "audio/mpeg" } });
  };
  const voice = (): VoiceService => createVoiceService({ VOID_ELEVENLABS_TTS: "1", ELEVENLABS_API_KEY: "test", ELEVENLABS_VOICE_ID: "v" }, send);
  const filename = database();
  const one = instance(t, filename, { voice: voice() }), other = instance(t, filename, { voice: voice() });
  const playing = await one.send("/api/voice/sample", {});
  assert.equal(playing.status, 200);
  const newer = await other.send("/api/voice/sample", {});
  assert.equal(newer.status, 200);
  assert.deepEqual(new Uint8Array(await newer.arrayBuffer()), new Uint8Array([2]));
  // The first one, endless at the provider, was told to let go.
  assert.deepEqual(new Uint8Array(await playing.arrayBuffer()), new Uint8Array([1]));
});

test("a research short of time stops searching and answers with what it read", async () => {
  const search: SearchProvider = { id: "tavily", async search() {
    return [{ title: "Preços", url: "https://oficial.example.com/precos", snippet: "R$ 39,90" }];
  } };
  const pages: PageReader = { async fetch(url) {
    return { url, finalUrl: url, status: 200, contentType: "text/html", title: "Preços", text: "R$ 39,90.", bytes: 9, truncated: false, redirects: 0, ms: 1 };
  } };
  const requests: ModelRequest[] = [];
  const router = new ModelRouter([{ id: "fake", async generate(request): Promise<ModelResponse> {
    requests.push(request);
    if (requests.length === 1) return { model: request.model, content: "", toolCalls: [{ id: "1", name: "web_search", arguments: '{"query":"preço"}' }] };
    // The final round hangs: only the research's own time budget ends it.
    const alive = setTimeout(() => {}, 30_000);
    try {
      return await new Promise<never>((_, reject) => { request.signal?.addEventListener("abort", () => reject(request.signal?.reason), { once: true }); });
    } finally { clearTimeout(alive); }
  } }]);
  const agent = new ResearchAgent(router, { providerId: "fake", model: "m" }, { search, pages });
  const context = { executionId: "e", permissions: new Set<string>(), budgetLimit: 0, signal: AbortSignal.timeout(20_000), metadata: {} };
  const output = await withTurnDeadline(Date.now() + 46_000, () => agent.execute(
    { id: "t", agentId: "research-agent", objective: "Pesquise o preço.", status: "pending", createdAt: new Date(), updatedAt: new Date() }, context));
  assert.equal(requests.at(-1)?.toolChoice, "none", "with the time almost gone, the next round is the answer");
  assert.match(output.content, /Não consegui concluir a pesquisa dentro do limite desta resposta/);
  assert.match(output.content, /oficial\.example\.com/);
});
