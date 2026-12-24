import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { hourMs, type KeyCredit, keyCreditReader, nextReset, PaidBudget, parseAccountBalance, parseKeyCredit, parsePaidSettings, sessionMs, weekMs,
  weekStart } from "../src/models/paidBudget.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const day = 24 * hourMs;
/** Recife time (UTC-3). December 2026: the 21st is a Monday. */
const recife = (date: number, hour = 0, minute = 0) => Date.UTC(2026, 11, date, hour + 3, minute);
const monday = recife(21);
const start = recife(24, 9, 30);

/** A simulated clock and a fake /key: nothing here waits, calls a model or reaches the network. */
function fixture(t: TestContext, options: { at?: number; credit?: KeyCredit | null; monthlyCreditUsd?: number; sessionUsd?: number; weekUsd?: number } = {}) {
  let at = options.at ?? start;
  const key = { credit: options.credit === undefined ? { limit: 10, remaining: 9, reset: "monthly", account: 8 } as KeyCredit : options.credit, reads: 0, fail: false };
  const { at: _at, credit: _credit, ...caps } = options;
  const budget = new PaidBudget({ storage: join(tempDirectory("void-paid-"), "paid.sqlite"), now: () => at, ...caps,
    readKey: async () => {
      key.reads++;
      if (key.fail || !key.credit) throw new Error("no /key");
      return key.credit;
    } });
  t.after(() => budget.close());
  return { budget, key, go: (to: number) => { at = to; }, advance: (ms: number) => { at += ms; },
    spend: (costUsd: number, model = "paid/model") => budget.record({ role: "conversation", model, costUsd, turnId: "turn-" + at }) };
}

test("the 5-hour window starts at the first paid call, not before, and the next one at the first call after it ends", async (t) => {
  const { budget, advance, go } = fixture(t);
  assert.equal((await budget.status()).session, null, "looking at the panel opens nothing");
  assert.equal(await budget.notice(), undefined);
  assert.equal((await budget.status()).session, null);
  assert.deepEqual(await budget.allow(), { allowed: true, strong: false });
  assert.deepEqual((await budget.status()).session, { startedAt: start, endsAt: start + sessionMs, budgetUsd: 0.6, spentUsd: 0 });
  advance(sessionMs - 1);
  await budget.allow();
  assert.equal((await budget.status()).session?.startedAt, start, "the same window one ms before its end");
  advance(1);
  assert.equal((await budget.status()).session, null, "ended at 5 h");
  go(recife(24, 20));
  await budget.allow();
  assert.equal((await budget.status()).session?.startedAt, recife(24, 20));
});

test("80% of the window: told once, still paid; at the cap: everything free, told once; after the renewal: paid again", async (t) => {
  const { budget, advance, go, spend } = fixture(t);
  await budget.allow();
  await spend(0.47);
  assert.equal(await budget.notice(), undefined, "78%");
  await spend(0.01);
  assert.equal(await budget.notice(), "Já foram 80% da cota paga das 5 horas; ela renova às 14:30.");
  assert.equal(await budget.notice(), undefined, "once");
  assert.deepEqual(await budget.allow(), { allowed: true, strong: false });
  await spend(0.12);
  assert.deepEqual(await budget.allow(), { allowed: false, reason: "session", renewsAt: start + sessionMs });
  assert.equal(await budget.notice(), "Modo econômico até 14:30: a cota paga das 5 horas acabou, sigo nos modelos grátis.");
  assert.equal(await budget.notice(), undefined, "once");
  assert.deepEqual((await budget.status()).economy, { reason: "session", until: start + sessionMs });
  advance(sessionMs - 1);
  assert.equal((await budget.allow()).allowed, false);
  go(start + sessionMs);
  assert.deepEqual(await budget.allow(), { allowed: true, strong: false }, "back to the paid models by itself");
  const status = await budget.status();
  assert.equal(status.economy, null);
  assert.equal(status.session?.spentUsd, 0);
  assert.equal(status.week.spentUsd, 0.6, "the week goes on");
  await spend(0.6);
  assert.match(await budget.notice() ?? "", /^Modo econômico até 19:30:/, "a new window tells again");
});

test("a turn that jumps past 80% and the cap at once tells only the switch", async (t) => {
  const { budget, spend } = fixture(t);
  await budget.allow();
  await spend(0.7);
  assert.equal(await budget.notice(), "Modo econômico até 14:30: a cota paga das 5 horas acabou, sigo nos modelos grátis.");
  assert.equal(await budget.notice(), undefined);
});

test("the week turns on Monday 00:00 in Recife, whenever its first call was", async (t) => {
  assert.equal(weekStart(start), monday);
  assert.equal(weekStart(monday), monday);
  assert.equal(weekStart(monday - 1), monday - weekMs, "Sunday 23:59 is still the previous week");
  assert.equal(weekStart(Date.UTC(2026, 11, 28, 2, 59)), monday, "Monday already in UTC, still Sunday in Recife");
  const { budget, go, spend } = fixture(t, { sessionUsd: 5 });
  await budget.allow();
  await spend(1.8);
  assert.equal(await budget.notice(), "Já foram 80% da cota paga da semana; ela renova segunda-feira, 28/12, às 00:00.");
  await spend(0.45);
  assert.deepEqual(await budget.allow(), { allowed: false, reason: "week", renewsAt: monday + weekMs });
  assert.equal(await budget.notice(), "Modo econômico até segunda-feira, 28/12, às 00:00: a cota paga da semana acabou, sigo nos modelos grátis.");
  go(recife(26, 10));
  assert.equal((await budget.allow()).allowed, false, "a new 5-hour window does not reopen the week");
  assert.equal((await budget.status()).session, null, "a refused call opens no window");
  go(recife(28) - 1);
  assert.equal((await budget.allow()).allowed, false);
  go(recife(28));
  assert.deepEqual(await budget.allow(), { allowed: true, strong: false });
  const { week } = await budget.status();
  assert.deepEqual(week, { startedAt: recife(28), endsAt: recife(35), budgetUsd: 2.25, spentUsd: 0 });
});

test("with the window and the week both out, the paid models only come back when both have renewed", async (t) => {
  const { budget, go, spend } = fixture(t, { at: recife(27, 22) });
  await budget.allow();
  await spend(2.3);
  assert.deepEqual(await budget.allow(), { allowed: false, reason: "week", renewsAt: recife(28, 3) });
  assert.match(await budget.notice() ?? "", /^Modo econômico até segunda-feira, 28\/12, às 03:00: a cota paga da semana acabou/);
  go(recife(28, 1));
  assert.deepEqual(await budget.allow(), { allowed: false, reason: "session", renewsAt: recife(28, 3) }, "the window crosses the turn of the week");
  go(recife(28, 3));
  assert.deepEqual(await budget.allow(), { allowed: true, strong: false });
});

test("under US$ 2 of balance: told once, both caps halved until the recharge", async (t) => {
  const { budget, key, advance, spend } = fixture(t, { credit: { limit: 10, remaining: 9, reset: "monthly", account: 1.8 } });
  await budget.allow();
  const low = await budget.status();
  assert.deepEqual(low.balance, { usd: 1.8, low: true }, "the account's balance counts, not only the key's limit");
  assert.deepEqual([low.session?.budgetUsd, low.week.budgetUsd], [0.3, 1.125]);
  assert.equal(await budget.notice(), "Saldo do OpenRouter em US$ 1,80: reduzi os tetos pela metade até a recarga.");
  assert.equal(await budget.notice(), undefined, "once");
  await spend(0.3);
  assert.equal((await budget.allow()).allowed, false, "the halved cap is in force");
  key.credit = { limit: 10, remaining: 9, reset: "monthly", account: 11 };
  advance(5 * 60_000);
  assert.deepEqual(await budget.allow(), { allowed: true, strong: false });
  assert.equal((await budget.status()).session?.budgetUsd, 0.6);
  await budget.notice();
  key.credit = { limit: 10, remaining: 1.5, reset: "monthly", account: 11 };
  advance(5 * 60_000);
  assert.match(await budget.notice() ?? "", /Saldo do OpenRouter em US\$ 1,50/, "a new low balance is told again, by the key's limit too");
});

test("no credit at all: free models, told once, until the key renews or the account is recharged", async (t) => {
  const { budget } = fixture(t, { credit: { limit: 10, remaining: 0, reset: "monthly", account: 5 } });
  assert.deepEqual(await budget.allow(), { allowed: false, reason: "credit", renewsAt: Date.UTC(2027, 0, 1) });
  assert.equal(await budget.notice(), "Modo econômico até quinta-feira, 31/12, às 21:00: o crédito do OpenRouter acabou, sigo nos modelos grátis.");
  assert.equal(await budget.notice(), undefined);
  const empty = fixture(t, { credit: { limit: null, remaining: null, reset: null, account: 0 } });
  assert.deepEqual(await empty.budget.allow(), { allowed: false, reason: "credit", renewsAt: null });
  assert.match(await empty.budget.notice() ?? "", /^Modo econômico até a recarga:/);
});

test("the panel's caps and switch: saved, in force at once, and off means nothing paid and nothing to tell", async (t) => {
  const { budget, spend } = fixture(t, { sessionUsd: 0.4, weekUsd: 3 });
  assert.deepEqual((await budget.status()).settings, { enabled: true, sessionUsd: 0.4, weekUsd: 3, strong: false }, "the environment's defaults");
  await budget.allow();
  await spend(0.5);
  assert.equal((await budget.allow()).allowed, false);
  await budget.notice();
  await budget.configure({ enabled: true, sessionUsd: 1, weekUsd: 3, strong: false });
  assert.deepEqual(await budget.allow(), { allowed: true, strong: false }, "a higher cap reopens the window");
  await spend(0.3);
  assert.match(await budget.notice() ?? "", /^Já foram 80%/, "the new caps tell from the start");
  await budget.configure({ enabled: false, sessionUsd: 1, weekUsd: 3, strong: false });
  assert.deepEqual(await budget.allow(), { allowed: false, reason: "off", renewsAt: null });
  assert.equal(await budget.notice(), undefined);
  assert.deepEqual((await budget.status()).economy, { reason: "off", until: null });
  await assert.rejects(budget.configure({ enabled: true, sessionUsd: 0, weekUsd: 3, strong: false }));
  for (const bad of [null, [], {}, { enabled: 1, sessionUsd: 1, weekUsd: 1, strong: false }, { enabled: true, sessionUsd: 51, weekUsd: 1, strong: false },
    { enabled: true, sessionUsd: 1, weekUsd: "2", strong: false }, { enabled: true, sessionUsd: 1, weekUsd: 1, strong: false, extra: 1 }]) {
    assert.equal(parsePaidSettings(bad), undefined, JSON.stringify(bad));
  }
  assert.equal(parsePaidSettings({ enabled: true, sessionUsd: 1, weekUsd: 1 }), undefined, "the stronger model is never on by omission");
  await budget.configure({ enabled: true, sessionUsd: 1, weekUsd: 3, strong: true });
  assert.deepEqual(await budget.allow(), { allowed: true, strong: true });
});

test("/key is read at most once every 5 minutes; a failed read keeps the last known credit and balance", async (t) => {
  const { budget, key, advance } = fixture(t);
  await budget.allow(); await budget.status(); await budget.notice();
  assert.equal(key.reads, 1);
  advance(5 * 60_000);
  key.credit = { limit: 10, remaining: 9, reset: "monthly", account: null };
  assert.equal((await budget.status()).balance.usd, 8, "the account did not answer: its last balance stays");
  key.fail = true;
  advance(5 * 60_000);
  assert.equal((await budget.status()).month.source, "key");
  assert.equal(key.reads, 3);
});

test("a key without a limit uses VOID_MONTHLY_CREDIT_USD as the ceiling, minus the recorded spend", async (t) => {
  const { budget, spend } = fixture(t, { credit: null, monthlyCreditUsd: 0.5 });
  await budget.allow();
  await spend(0.2);
  const status = await budget.status();
  assert.deepEqual(status.month, { limitUsd: 0.5, remainingUsd: 0.3, resetsAt: Date.UTC(2027, 0, 1), source: "fallback" });
  assert.deepEqual(status.balance, { usd: null, low: false }, "an unknown balance halves nothing");
  await spend(0.3);
  assert.equal((await budget.allow()).allowed, false);
});

test("costs of the week by model and by kind of turn", async (t) => {
  const { budget, go } = fixture(t, { at: monday - day });
  await budget.allow();
  await budget.record({ role: "conversation", model: "old", costUsd: 0.5 });
  go(start);
  await budget.record({ role: "conversation", model: "strong", costUsd: 0.004, turnId: "a", inputTokens: 3000, cachedTokens: 1000 });
  await budget.record({ role: "conversation", model: "strong", costUsd: 0.002, turnId: "a", inputTokens: 1000 });
  await budget.record({ role: "orchestrator", model: "cheap", costUsd: 0.002, turnId: "b", inputTokens: 6000 });
  const status = await budget.status();
  assert.deepEqual(status.perModel, { strong: { calls: 2, costUsd: 0.006, averageUsd: 0.003 }, cheap: { calls: 1, costUsd: 0.002, averageUsd: 0.002 } });
  assert.deepEqual(Object.keys(status.perRole), ["conversation", "orchestrator"]);
  assert.equal(status.perTurnUsd, 0.004);
  assert.equal(status.inputTokensPerTurn, 5000);
  assert.equal(status.cachedTokens, 1000);
});

test("parseKeyCredit, parseAccountBalance, nextReset and the reader's two requests", async () => {
  assert.deepEqual(parseKeyCredit({ data: { limit: 10, limit_remaining: 7.5, limit_reset: "monthly", usage: 2.5 } }), { limit: 10, remaining: 7.5, reset: "monthly" });
  assert.deepEqual(parseKeyCredit("nope"), { limit: null, remaining: null, reset: null });
  assert.equal(parseAccountBalance({ data: { total_credits: 10, total_usage: 2.5 } }), 7.5);
  assert.equal(parseAccountBalance({ data: { total_credits: 10 } }), null);
  assert.equal(nextReset("daily", Date.UTC(2026, 10, 2, 5)), Date.UTC(2026, 10, 3));
  assert.equal(nextReset("weekly", Date.UTC(2026, 10, 2)), Date.UTC(2026, 10, 9));
  assert.equal(nextReset("monthly", Date.UTC(2026, 10, 2)), Date.UTC(2026, 11, 1));
  const send = (credits: number) => (async (url: string) => url.endsWith("/key") ? Response.json({ data: { limit: 10, limit_remaining: 9, limit_reset: "monthly" } })
    : credits ? Response.json({ data: { total_credits: credits, total_usage: 1 } }) : new Response(null, { status: 403 })) as unknown as typeof fetch;
  assert.deepEqual(await keyCreditReader("k", send(5))(), { limit: 10, remaining: 9, reset: "monthly", account: 4 });
  assert.deepEqual(await keyCreditReader("k", send(0))(), { limit: 10, remaining: 9, reset: "monthly", account: null }, "a key that cannot read the balance still has its limit");
});
