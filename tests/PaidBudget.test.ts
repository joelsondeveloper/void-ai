import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { type KeyCredit, nextReset, PaidBudget, parseKeyCredit, sessionMs, weekMs } from "../src/models/paidBudget.js";
import { join } from "node:path";
import { tempDirectory } from "./support/sqliteTemp.js";

const day = 24 * 3_600_000;
// 2026-11-02 00:00 UTC, a Monday: 4 weeks and 1 day (29 days) until the monthly renewal on 2026-12-01.
const start = Date.UTC(2026, 10, 2);

/** A fake clock and a fake /key: the budget under test never waits and never reaches the network. */
function fixture(t: TestContext, credit: KeyCredit | null = { limit: 10, remaining: 10, reset: "monthly" },
  options: { monthlyCreditUsd?: number; sessionShare?: number } = {}) {
  const filename = join(tempDirectory("void-paid-"), "paid.sqlite");
  let at = start;
  const key = { credit, reads: 0, fail: false };
  const budget = new PaidBudget({ storage: filename, now: () => at, timeZone: "UTC", ...options,
    readKey: async () => {
      key.reads++;
      if (key.fail || !key.credit) throw new Error("no /key");
      return key.credit;
    } });
  t.after(() => budget.close());
  return { budget, key, advance: (ms: number) => { at += ms; }, now: () => at,
    spend: (costUsd: number) => budget.record({ role: "orchestrator", model: "paid/model", costUsd, turnId: "turn-" + at }) };
}

test("the week's budget is the key's remaining credit over the weeks left until the limit renews", async (t) => {
  const { budget } = fixture(t);
  assert.deepEqual(await budget.allow(), { allowed: true });
  const status = await budget.status();
  // 29 days left: 5 weeks (rounded up, so the money lasts), 10 / 5 = 2 USD.
  assert.equal(status.week?.budgetUsd, 2);
  assert.equal(status.week?.endsAt, start + weekMs);
  assert.deepEqual(status.month, { limitUsd: 10, remainingUsd: 10, resetsAt: Date.UTC(2026, 11, 1), source: "key" });
  // The session gets 1/6 of what is left of the week.
  assert.ok(Math.abs((status.session?.budgetUsd ?? 0) - 2 / 6) < 1e-9, "session = week left × 1/6");
});

test("a 5-hour session starts on the first paid call, ends 5 h later, and a new one starts on the first call after", async (t) => {
  const { budget, advance, now } = fixture(t);
  assert.equal((await budget.status()).session, null, "no session before any paid call");
  await budget.allow();
  const first = (await budget.status()).session;
  assert.equal(first?.startedAt, start);
  assert.equal(first?.endsAt, start + sessionMs);
  advance(sessionMs - 1);
  await budget.allow();
  assert.equal((await budget.status()).session?.startedAt, start, "still the same session one ms before the end");
  advance(1);
  assert.equal((await budget.status()).session, null, "expired at 5 h");
  advance(2 * 3_600_000);
  await budget.allow();
  assert.equal((await budget.status()).session?.startedAt, now(), "the new session starts at the first call after expiring");
  assert.equal((await budget.status()).week?.startedAt, start, "the week goes on");
});

test("past the session budget: free models, told once with the renewal time; a new session pays again", async (t) => {
  const { budget, advance, spend } = fixture(t);
  await budget.allow();
  spend(0.34);
  assert.deepEqual(await budget.allow(), { allowed: false, reason: "session", renewsAt: start + sessionMs,
    notice: "Cota paga da sessão esgotada; renova às 05:00. Usando modelos gratuitos." });
  assert.deepEqual(await budget.allow(), { allowed: false, reason: "session", renewsAt: start + sessionMs }, "the notice comes once");
  advance(sessionMs);
  assert.deepEqual(await budget.allow(), { allowed: true });
});

test("past the week budget: free models until the week ends, told once, whatever the session", async (t) => {
  const { budget, advance, spend } = fixture(t, undefined, { sessionShare: 1 });
  await budget.allow();
  spend(2);
  const denied = await budget.allow();
  assert.equal(denied.allowed, false);
  assert.equal(!denied.allowed && denied.reason, "week");
  assert.equal(!denied.allowed && denied.notice, "Cota paga da semana esgotada; renova em 09/11 às 00:00. Usando modelos gratuitos.");
  advance(sessionMs);
  const later = await budget.allow();
  assert.equal(!later.allowed && later.reason, "week", "a new session does not reopen an exhausted week");
  assert.equal(!later.allowed && later.notice, undefined, "told once per week");
  advance(weekMs);
  assert.deepEqual(await budget.allow(), { allowed: true }, "a new week after 7 days");
});

test("a recharge (limit or remaining going up) recomputes the week and the session on the spot", async (t) => {
  const { budget, key, advance, spend } = fixture(t, { limit: 10, remaining: 10, reset: "monthly" }, { sessionShare: 1 });
  await budget.allow();
  spend(2);
  key.credit = { limit: 10, remaining: 8, reset: "monthly" };
  advance(5 * 60_000);
  assert.equal((await budget.allow()).allowed, false, "week spent");
  key.credit = { limit: 30, remaining: 28, reset: "monthly" };
  advance(5 * 60_000);
  assert.deepEqual(await budget.allow(), { allowed: true }, "recharged");
  const status = await budget.status();
  // 29 days minus 10 minutes still round up to 5 weeks: 2 spent + 28 / 5.
  assert.ok(Math.abs((status.week?.budgetUsd ?? 0) - (2 + 28 / 5)) < 1e-9, "week recomputed");
  assert.ok(Math.abs((status.session?.budgetUsd ?? 0) - (2 + 28 / 5)) < 1e-9, "session recomputed");
});

test("/key is read at most once every 5 minutes; a failed read keeps the last known credit", async (t) => {
  const { budget, key, advance } = fixture(t);
  await budget.allow(); await budget.status(); await budget.allow();
  assert.equal(key.reads, 1);
  advance(5 * 60_000);
  key.fail = true;
  await budget.allow();
  assert.equal(key.reads, 2);
  assert.equal((await budget.status()).month?.source, "key", "the last known credit stays");
});

test("a key without a limit uses VOID_MONTHLY_CREDIT_USD as the ceiling, minus the recorded spend", async (t) => {
  const { budget, spend } = fixture(t, { limit: null, remaining: null, reset: null }, { monthlyCreditUsd: 5 });
  await budget.allow();
  spend(0.5);
  const status = await budget.status();
  assert.deepEqual(status.month, { limitUsd: 5, remainingUsd: 4.5, resetsAt: Date.UTC(2026, 11, 1), source: "fallback" });
  assert.equal(status.week?.budgetUsd, 1, "5 / 5 weeks, computed before the spend");
  const unreachable = fixture(t, null);
  await unreachable.budget.allow();
  assert.equal((await unreachable.budget.status()).month?.limitUsd, 10, "no /key at all: the default ceiling, 10 USD");
});

test("no credit left: free models, and the notice says when the month renews", async (t) => {
  const { budget } = fixture(t, { limit: 10, remaining: 0, reset: "monthly" });
  const denied = await budget.allow();
  assert.equal(!denied.allowed && denied.reason, "credit");
  assert.equal(!denied.allowed && denied.notice, "Crédito pago do mês esgotado; renova em 01/12. Usando modelos gratuitos.");
});

test("average cost per turn and per role, input tokens per turn and cached tokens", async (t) => {
  const { budget } = fixture(t);
  await budget.allow();
  await budget.record({ role: "orchestrator", model: "m", costUsd: 0.002, turnId: "a", inputTokens: 3000, cachedTokens: 1000 });
  await budget.record({ role: "orchestrator", model: "m", costUsd: 0.001, turnId: "a", inputTokens: 1000 });
  await budget.record({ role: "research", model: "m", costUsd: 0.003, turnId: "b", inputTokens: 6000 });
  const status = await budget.status();
  assert.equal(status.perTurnUsd, 0.003);
  assert.deepEqual(status.perRole.orchestrator, { calls: 2, costUsd: 0.003, averageUsd: 0.0015 });
  assert.equal(status.perRole["research"]?.calls, 1);
  assert.equal(status.inputTokensPerTurn, 5000);
  assert.equal(status.cachedTokens, 1000);
});

test("parseKeyCredit and nextReset", () => {
  assert.deepEqual(parseKeyCredit({ data: { limit: 10, limit_remaining: 7.5, limit_reset: "monthly", usage: 2.5 } }),
    { limit: 10, remaining: 7.5, reset: "monthly" });
  assert.deepEqual(parseKeyCredit({ data: { limit: null, limit_remaining: null, limit_reset: null } }), { limit: null, remaining: null, reset: null });
  assert.deepEqual(parseKeyCredit("nope"), { limit: null, remaining: null, reset: null });
  assert.equal(nextReset("daily", start + 5 * 3_600_000), start + day);
  assert.equal(nextReset("weekly", start), start + 7 * day, "Monday to next Monday");
  assert.equal(nextReset("weekly", start + 3 * day), start + 7 * day);
  assert.equal(nextReset("monthly", start), Date.UTC(2026, 11, 1));
});
