/**
 * The storage contract: the same suite on SQLite and on Postgres. "Two instances" are two handles on the same
 * database, as two function instances of the host would be.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { SqlConversationStore } from "../src/conversation/ConversationStore.js";
import { SqlMemoryStore } from "../src/conversation/MemoryStore.js";
import { DevAgent } from "../src/agents/DevAgent.js";
import { leaseMs, SqlCheckpointStore } from "../src/governance/CheckpointStore.js";
import { ExecutionGovernance } from "../src/governance/ExecutionGovernance.js";
import { UsageWindows } from "../src/governance/UsageWindows.js";
import { ModelRouter } from "../src/models/ModelRouter.js";
import { PaidBudget } from "../src/models/paidBudget.js";
import { SqlResearchVault } from "../src/research/ResearchVault.js";
import { AgentRegistry } from "../src/runtime/AgentRegistry.js";
import { AgentRuntime } from "../src/runtime/AgentRuntime.js";
import type { Database, StorageSource } from "../src/storage/database.js";
import { migrate } from "../src/storage/migrate.js";
import { SqliteDatabase } from "../src/storage/sqlite.js";
import { attempts, challenges, SqlAuthStore } from "../src/web/auth.js";
import { ComponentRegistry } from "../src/web/ComponentRegistry.js";
import { ProviderUsage } from "../src/web/provider-usage.js";
import { SqlWebState, turnLeaseMs } from "../src/web/state.js";
import { postgresSchema, withoutPostgres } from "./support/postgres.js";
import { tempDirectory } from "./support/sqliteTemp.js";

interface Backend {
  /** What a store is built with. Every call is another instance on the same data. */
  source(): StorageSource;
  /** A plain handle on the same data. */
  database(): Database;
}

type Closable = { close(): Promise<void> };

const backends = ["sqlite", "postgres"] as const;

async function backend(t: TestContext, name: typeof backends[number]) {
  const opened: Closable[] = [];
  let made: Backend;
  if (name === "sqlite") {
    const filename = join(tempDirectory("void-contract-"), "contract.sqlite");
    made = { source: () => filename, database: () => track(new SqliteDatabase(filename)) };
    t.after(closeAll);
  } else {
    // Registered before the schema's own cleanup: stores close first, then the schema is dropped.
    t.after(closeAll);
    const isolated = await postgresSchema(t);
    made = { source: () => isolated.connect(), database: () => isolated.connect() };
  }
  async function closeAll() { for (const item of opened.reverse()) await item.close(); }
  function track<T extends Closable>(item: T): T { opened.push(item); return item; }
  return { ...made, track };
}

function contract(title: string, body: (t: TestContext, db: Awaited<ReturnType<typeof backend>>, name: typeof backends[number]) => Promise<void>) {
  for (const name of backends) {
    test(`[${name}] ${title}`, { skip: name === "postgres" && withoutPostgres }, async (t) => body(t, await backend(t, name), name));
  }
}

contract("the database: parameters, rowid order, rollback, and one transaction at a time per lock", async (_t, store) => {
  const first = store.database(), second = store.database();
  await first.run("CREATE TABLE contract_counter (id TEXT PRIMARY KEY, n BIGINT NOT NULL)");
  assert.deepEqual(await first.run("INSERT INTO contract_counter (id, n) VALUES (?, ?), (?, ?)", ["a", 0, "b", 7]), { changes: 2 });
  assert.equal((await second.get("SELECT n FROM contract_counter WHERE id = ?", ["b"]))?.n, 7);
  assert.equal(await second.get("SELECT n FROM contract_counter WHERE id = ?", ["none"]), undefined);
  assert.equal((await second.get("SELECT count(*) AS total, sum(n) AS sum FROM contract_counter"))?.sum, 7);
  await assert.rejects(first.transaction("counter", async (tx) => {
    await tx.run("UPDATE contract_counter SET n = 100 WHERE id = ?", ["a"]);
    throw new Error("abort");
  }), /abort/);
  assert.equal((await second.get("SELECT n FROM contract_counter WHERE id = 'a'"))?.n, 0);
  // Read, wait, write: without the lock the increments would overwrite each other.
  await Promise.all(Array.from({ length: 12 }, (_, index) => (index % 2 ? first : second).transaction("counter", async (tx) => {
    const row = await tx.get("SELECT n FROM contract_counter WHERE id = 'a'");
    await new Promise((resolve) => setImmediate(resolve));
    await tx.run("UPDATE contract_counter SET n = ? WHERE id = 'a'", [Number(row?.n) + 1]);
  })));
  assert.equal((await first.get("SELECT n FROM contract_counter WHERE id = 'a'"))?.n, 12);
});

contract("conversations: turns and sessions written by one instance are read by another, in order", async (_t, store) => {
  const first = store.track(new SqlConversationStore(store.source()));
  const second = store.track(new SqlConversationStore(store.source()));
  await first.createSession("one");
  assert.equal(await first.beginTurn("one", "turn-1", "oi"), true);
  assert.equal(await second.beginTurn("one", "turn-1", "oi"), false, "the same turn is not started twice");
  await first.recordDirect("one", "oi", "olá, ação", "turn-1");
  await second.recordDirect("one", "tudo bem?", "tudo");
  assert.deepEqual((await first.history("one", 5)).map(({ content }) => content), ["oi", "olá, ação", "tudo bem?", "tudo"]);
  await first.beginTurn("one", "turn-3", "faça o plano");
  await first.bind("one", "run-1", "faça o plano", "turn-3");
  assert.deepEqual(await second.pending("one"), ["run-1"]);
  await second.complete("one", "run-1", "feito");
  assert.deepEqual(await first.pending("one"), []);
  assert.equal((await first.find("one", "run-1"))?.response, "feito");
  assert.equal(await second.hasSession("one"), true);
  assert.equal(await second.hasSession("two"), false);
  await second.recordDirect("two", "outra sessão", "certo");
  assert.deepEqual((await first.sessions()).map((row) => row.id).sort(), ["one", "two"]);
  assert.equal((await first.previousSession("two"))?.id, "one");
});

contract("memory: accents, Portuguese words, topics and a duplicate sent by two instances at once", async (_t, store) => {
  const first = store.track(new SqlMemoryStore(store.source()));
  const second = store.track(new SqlMemoryStore(store.source()));
  const writes = await Promise.all([first.add({ kind: "fact", text: "Gosta de café coado" }), second.add({ kind: "fact", text: "gosta de CAFÉ coado!" })]);
  assert.deepEqual(writes.map(({ created }) => created).sort(), [false, true]);
  const job = (await first.remember({ kind: "fact", topic: "trabalho", text: "O usuário trabalha na Florarte." })).record;
  assert.deepEqual((await second.search("cafe")).map(({ text }) => text.toLowerCase().includes("caf")), [true]);
  for (const query of ["onde eu trabalho?", "trabalhou ontem", "FLORARTE"]) {
    assert.deepEqual((await second.search(query)).map(({ id }) => id), [job.id], query);
  }
  assert.deepEqual(await second.search("receita de bolo"), []);
  const moved = await second.remember({ kind: "fact", topic: "trabalho", text: "O usuário trabalha na Nuvemix." });
  assert.deepEqual([moved.outcome, moved.record.id], ["updated", job.id]);
  assert.deepEqual(await first.search("florarte"), []);
  await first.markSummarized("one", 4);
  assert.equal(await second.summarizedTurns("one"), 4);
  assert.equal(await second.delete(job.id), true);
  assert.equal(await first.count(), 1);
});

async function finishedCheckpoint(checkpoints: SqlCheckpointStore) {
  const registry = new AgentRegistry();
  registry.register(new DevAgent(new ModelRouter([{ id: "local", generate: async ({ model }) => ({ model, content: "pronto" }) }]),
    { providerId: "local", model: "test" }));
  const governance = new ExecutionGovernance(new AgentRuntime(registry), checkpoints, { trustedLocalProviders: ["local"] });
  return governance.start({ id: "run", plan: [{ id: "A", agentId: "dev-agent", objective: "A", dependsOn: [] }],
    context: { executionId: "input", signal: new AbortController().signal, permissions: new Set(), budgetLimit: 0, metadata: {} } });
}

contract("checkpoints: one owner at a time, across instances", async (_t, store, name) => {
  let at = Date.UTC(2026, 11, 1);
  const first = store.track(new SqlCheckpointStore(store.source(), () => at));
  const second = store.track(new SqlCheckpointStore(store.source(), () => at));
  const done = await finishedCheckpoint(first);
  assert.equal((await second.load("run"))?.status, done.status);
  const claims = await Promise.allSettled([first.claim("run"), second.claim("run")]);
  assert.deepEqual(claims.map(({ status }) => status).sort(), ["fulfilled", "rejected"]);
  const winner = claims.find((claim) => claim.status === "fulfilled")!.value;
  await assert.rejects(second.claim("run"), /already owned/);
  await winner.release();
  const next = await second.claim("run");
  await assert.rejects(first.claim("run", done), /already exists/);
  if (name === "postgres") {
    // An instance that died stops renewing: after the lease, another one takes over and the old one cannot write.
    at += leaseMs + 1;
    const taken = await first.claim("run");
    await assert.rejects(next.save(next.checkpoint), /ownership was lost/);
    await taken.release();
  } else await next.release();
});

contract("usage windows add up what every instance recorded", async (_t, store) => {
  const first = store.track(new UsageWindows(store.source()));
  const second = store.track(new UsageWindows(store.source()));
  await first.record({ inputTokens: 10, outputTokens: 3 }, false);
  await second.record(undefined, true);
  const [five] = await first.snapshot();
  assert.deepEqual([five?.attempts, five?.failed, five?.unknownUsage, five?.inputTokens, five?.outputTokens], [2, 1, 1, 10, 3]);
});

contract("research vault: notes, pages, reuse, search, turn links and expiry", async (_t, store) => {
  let at = Date.UTC(2026, 11, 1);
  const first = store.track(new SqlResearchVault(store.source(), { now: () => at }));
  const second = store.track(new SqlResearchVault(store.source(), { now: () => at }));
  const saved = await first.save({ sessionId: "one", query: "quanto custa o plano Pro do Nuvemix?", summary: "Custa R$ 39,90.",
    details: "Custa R$ 39,90 [1].", sources: [{ n: 1, title: "Preços", url: "https://example.com/p", accessed: "2026-12-01", read: true }],
    events: { provider: "tavily", searchAvailable: true, queries: ["preço"], opened: [], refused: [] },
    pages: [{ url: "https://example.com/p", title: "Preços", text: "R$ 39,90 por mês", fetchedAt: "2026-12-01T00:00:00.000Z" }] });
  assert.deepEqual(await second.get(saved.id), saved);
  assert.equal((await second.pages(saved.id))[0]?.text, "R$ 39,90 por mês");
  assert.equal((await second.findReusable("Pesquisa quanto custa o plano Pro do Nuvemix, por favor", 3_600_000))?.id, saved.id);
  assert.deepEqual((await second.search("plano nuvemix")).map(({ id }) => id), [saved.id]);
  await second.linkTurn("turn", "one", saved.id);
  assert.deepEqual([...await first.turnNotes("one")], [["turn", saved.id]]);
  assert.equal((await first.latest("one"))?.id, saved.id);
  assert.equal(await first.count(), 1);
  assert.ok(await first.totalBytes() > 0);
  at += 365 * 86_400_000;
  assert.equal(await second.get(saved.id), undefined, "expired for readers");
  await second.purgeExpired();
  assert.equal(await first.count(), 0);
});

contract("paid budget: two instances spend one budget and the user is told once", async (_t, store) => {
  const at = Date.UTC(2026, 10, 2);
  const make = () => store.track(new PaidBudget({ storage: store.source(), now: () => at,
    readKey: async () => ({ limit: 10, remaining: 10, reset: "monthly" }) }));
  const first = make(), second = make();
  const opened = await Promise.all([first.allow(), second.allow()]);
  assert.deepEqual(opened, [{ allowed: true, strong: false }, { allowed: true, strong: false }]);
  assert.equal((await first.status()).session?.startedAt, at);
  await first.record({ role: "orchestrator", model: "paid/model", costUsd: 0.6, turnId: "t" });
  const denied = await Promise.all([first.flush().then(() => second.allow()), first.allow(), second.allow()]);
  assert.deepEqual(denied.map(({ allowed }) => allowed), [false, false, false]);
  const told = await Promise.all([first.notice(), second.notice(), first.notice()]);
  assert.equal(told.filter((text) => text?.startsWith("Modo econômico até")).length, 1);
  assert.equal(told.filter((text) => !text).length, 2);
  assert.equal((await second.status()).session?.spentUsd, 0.6);
  await first.configure({ enabled: true, sessionUsd: 1, weekUsd: 4.5, strong: true });
  const status = await second.status();
  assert.deepEqual([status.settings.sessionUsd, status.settings.strong, status.week.budgetUsd, status.economy], [1, true, 4.5, null], "the panel's caps reach every instance");
  assert.deepEqual(status.perModel["paid/model"], { calls: 1, costUsd: 0.6, averageUsd: 0.6 });
});

contract("voice quota: one generation at a time and one daily cap for every instance", async (_t, store) => {
  const caps = { perResponse: 2_000, daily: 100, minute: 10, concurrent: 1 };
  const first = store.track(new ProviderUsage(store.source(), Date.now, caps));
  const second = store.track(new ProviderUsage(store.source(), Date.now, caps));
  const racing = await Promise.all([first.reserveVoice("voice", 60), second.reserveVoice("voice", 60), first.reserveVoice("voice", 60)]);
  assert.deepEqual(racing.map(({ state }) => state).sort(), ["local_limit", "local_limit", "reserved"]);
  const reserved = racing.find((item) => item.state === "reserved")!;
  assert.ok(reserved.state === "reserved");
  await second.finishVoice(reserved.id, { failed: false, httpStatus: 200, credits: 60, limit: null, retryAt: null });
  assert.equal((await first.reserveVoice("voice", 60)).state, "local_limit", "over the daily cap");
  assert.equal((await first.reserveVoice("voice", 40)).state, "reserved");
  await first.search({ provider: "tavily", failed: false } as never);
  assert.equal((await second.report("tavily" as never, [])).models.length, 1, "telemetry written by the other instance");
});

contract("components: versions saved by two instances never collide", async (_t, store) => {
  const first = store.track(new ComponentRegistry(store.source()));
  const second = store.track(new ComponentRegistry(store.source()));
  const artifact = (title: string) => ({ kind: "schema", schema: { title } }) as unknown as Parameters<ComponentRegistry["save"]>[2];
  const versions = await Promise.all(["a", "b", "c", "d"].map((title, index) =>
    (index % 2 ? first : second).save("one", "painel", artifact(title), "task-" + title)));
  assert.deepEqual(versions.map(({ ref }) => ref.version).sort(), [1, 2, 3, 4]);
  assert.equal((await first.save("one", "painel", (await second.latest("one", "painel"))!.artifact, "again")).ref.version, 4);
  assert.deepEqual((await first.catalog("one")).map(({ key, version }) => [key, version]), [["painel", 4]]);
  await first.trace({ taskId: "task", executionId: "run", caller: "main-agent", agentId: "dev-agent", capability: "text",
    status: "running", at: "2026-12-01T00:00:00.000Z" } as never);
  await first.flush();
});

contract("web login: attempts counted across instances, the wait, and sessions signed out", async (_t, db) => {
  let now = 1_000_000;
  const first = db.track(new SqlAuthStore(db.source(), () => now)), second = db.track(new SqlAuthStore(db.source(), () => now));
  const waits = await Promise.all(Array.from({ length: 12 }, (_, index) => (index % 2 ? first : second).reserveAttempt("a")));
  assert.equal(waits.filter((wait) => wait === 0).length, attempts.free, "two instances, one count");
  assert.equal(await second.reserveAttempt("b"), 0);
  await first.forgetAttempts("a");
  assert.equal(await second.reserveAttempt("a"), 0);
  await first.revoke("s1", now + 1_000);
  await second.revoke("s1", now + 1_000);
  assert.deepEqual([await second.legacyEnded("s1"), await second.legacyEnded("s2")], [true, false]);
  now += attempts.forgetMs;
  assert.equal(await first.sweep(), 3);
  assert.equal(await second.legacyEnded("s1"), false);
});

contract("passkeys: a challenge taken once, one winner per counter, and removal against a sign-in, across instances", async (_t, db) => {
  const now = Date.now();
  const first = db.track(new SqlAuthStore(db.source(), () => now)), second = db.track(new SqlAuthStore(db.source(), () => now));
  const either = (index: number) => index % 2 ? first : second;
  const asked = await Promise.all(Array.from({ length: challenges.perWindow + 4 }, (_, index) => either(index).addChallenge("c" + index, "login", null, "a")));
  assert.equal(asked.filter(Boolean).length, challenges.perWindow);
  const open = "c" + asked.indexOf(true);
  const taken = await Promise.all(Array.from({ length: 6 }, (_, index) => either(index).takeChallenge(open, "login", null)));
  assert.equal(taken.filter(Boolean).length, 1);
  await first.addChallenge("mine", "register", "s1", "b");
  assert.equal(await second.takeChallenge("mine", "register", "s2"), false);
  assert.equal(await second.takeChallenge("mine", "register", "s1"), false, "gone after the first try");

  const key = { id: "k", publicKey: "p", counter: 1, transports: ["internal"], name: "Celular", synced: true };
  const added = await Promise.all([first.addPasskey(key, "t1", 2), second.addPasskey(key, "t1", 2)]);
  assert.deepEqual(added.sort(), [false, true]);
  assert.deepEqual(await second.passkeys("t1"), [{ ...key, createdAt: now, lastUsedAt: null }]);
  assert.deepEqual(await second.passkeys("t2"), []);
  const session = (id: string) => ({ id, method: "passkey" as const, device: "teste", expiresAt: now + 1000 });
  const used = await Promise.all(Array.from({ length: 4 }, (_, index) => either(index).usePasskey(key, { counter: 2, synced: false }, session("u" + index), "t1")));
  assert.equal(used.filter(Boolean).length, 1);
  assert.equal((await first.sessions("t1")).length, 1);
  // Whoever comes first, no session outlives the passkey.
  await Promise.all([first.usePasskey({ id: "k", counter: 2 }, { counter: 3, synced: false }, session("late"), "t1"), second.removePasskey("k")]);
  assert.deepEqual([await first.sessions("t1"), await first.passkeys("t1")], [[], []]);
  assert.equal(await first.addPasskey(key, "t1", 1), true);
  assert.equal(await first.addPasskey({ ...key, id: "k2" }, "t1", 1), false, "too many");
  assert.equal(await first.addPasskey({ ...key, id: "k2" }, "t2", 1), true, "those of the old password make room");

  await first.openSession(session("one"), "t2");
  await second.openSession(session("two"), "t2");
  assert.equal(await first.endOtherSessions("one"), 1);
  assert.deepEqual([await second.sessionOpen("one"), await second.sessionOpen("two"), await second.legacyEnded("any")], [true, false, true]);
  await first.log({ event: "signed_in", method: "passkey", passkey: "Celular", device: "teste", network: "n" });
  await second.log({ event: "signed_out", method: null, passkey: null, device: "teste", network: "n" });
  assert.deepEqual((await first.recentLog(5)).map(({ event }) => event), ["signed_out", "signed_in"]);
});

contract("web state: one running turn per session, requests to stop it, notices, interface actions and voice", async (_t, db) => {
  let now = 1_000_000;
  const first = db.track(new SqlWebState(db.source(), () => now)), second = db.track(new SqlWebState(db.source(), () => now));
  const turn = { turnId: "t1", executionId: null, request: "Olá" };
  const claims = await Promise.all([first.claimTurn("s", turn), second.claimTurn("s", { ...turn, turnId: "t2" })]);
  assert.equal(claims.filter(Boolean).length, 1, "two instances, one slot");
  const [owner, holder] = claims[0] ? [claims[0], first] : [claims[1]!, second];
  const running = await second.runningTurn("s");
  assert.ok(running);
  assert.equal(await second.controlTurn("s", running.turnId, "abort"), true);
  assert.equal(await holder.beatTurn("s", owner, { ...running, draft: "Escrevendo", executionId: "e1" }), "abort");
  assert.equal(await holder.beatTurn("s", owner, { ...running, draft: "Escrevendo", executionId: "e1" }), undefined, "asked once");
  assert.deepEqual(await first.runningTurn("s"), { turnId: running.turnId, executionId: "e1", request: "Olá", draft: "Escrevendo" });
  // An instance that stops renewing loses the slot.
  now += turnLeaseMs;
  assert.equal(await second.runningTurn("s"), undefined);
  assert.equal(await second.controlTurn("s", running.turnId, "abort"), false);
  assert.ok(await second.claimTurn("s", { ...turn, turnId: "t3" }));
  assert.equal(await first.beatTurn("s", owner, running), undefined, "the old owner changes nothing");

  const before = await first.revision("s");
  for (let n = 0; n < 82; n++) void first.addNotice("s", { id: "n" + n, at: "2026-12-01T00:00:00.000Z", turnId: "t1", type: n === 81 ? "memory" : "progress", text: String(n) });
  await first.flush();
  const kept = await second.notices("s");
  assert.deepEqual([kept.length, kept[0]?.id, kept.at(-1)?.id], [80, "n2", "n81"]);
  assert.equal(await second.revision("s"), before + 82);
  await second.forgetMemoryNotices();
  assert.equal((await first.notices("s")).length, 79);

  await first.publishUi("s", { turnId: "t1", action: { type: "reset_layout" } });
  assert.deepEqual(await second.latestUi("s"), { turnId: "t1", action: { type: "reset_layout" } });
  await first.saveStitch("s/t1", 1, "req-b");
  await second.saveStitch("s/t1", 0, "req-a");
  assert.deepEqual(await first.stitches("s/t1"), ["req-a", "req-b"]);

  const older = await first.claimVoice();
  assert.equal(await first.voiceSuperseded(older), false);
  const newer = await second.claimVoice();
  assert.equal(await first.voiceSuperseded(older), true);
  assert.equal(await second.voiceBusy(newer), true);
  await first.releaseVoice(older);
  assert.equal(await second.voiceBusy(newer), false);
  now += 25 * 3_600_000;
  assert.equal(await second.sweep(), 3, "the dead turn, the stitching ids and the voice token");
});

test("[postgres] migrations are idempotent, even run by two instances at once", { skip: withoutPostgres }, async (t) => {
  const isolated = await postgresSchema(t);
  assert.deepEqual(await Promise.all([migrate(isolated.database), migrate(isolated.connect())]), [[], []]);
  await isolated.database.run("DELETE FROM schema_migrations");
  await assert.rejects(migrate(isolated.database), /already exists/);
  assert.equal((await isolated.database.get("SELECT count(*) AS total FROM schema_migrations"))?.total, 0, "nothing half applied");
});
