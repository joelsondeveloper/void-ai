/** The page's clock against the real service and database: simulated time, several devices, no browser. */
import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { DesktopStore } from "../src/desktop/DesktopStore.js";
import { SecretaryService } from "../src/secretary/SecretaryService.js";
import { SecretaryStore } from "../src/secretary/SecretaryStore.js";
import { defaultZone, instant } from "../src/secretary/time.js";
import { SqliteDatabase } from "../src/storage/sqlite.js";
import { graceMs, type NoticeCard, SecretaryClock } from "../web/app/secretary-clock.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const second = 1_000, minute = 60 * second;
const start = instant("2026-12-26", 10 * 60, defaultZone);

function setup(t: TestContext) {
  const time = { now: start };
  const db = new SqliteDatabase(join(tempDirectory("void-clock-"), "c.sqlite"));
  const service = new SecretaryService(new SecretaryStore(db, () => time.now), new DesktopStore(db, () => time.now), () => time.now);
  const timers = new Set<{ at: number; run: () => void }>();
  const spoken: string[] = [];
  const said: string[] = [];
  t.after(() => db.close());

  function page(name: string, options: { grace?: number; skew?: number } = {}) {
    const state = { busy: false, locked: false, able: true, notifies: true, appears: true, online: true, card: undefined as NoticeCard | undefined, notified: [] as string[], syncs: 0, calls: [] as string[] };
    const device = `pagina-${name}`;
    const post = async (part: string, body: { token?: string; key?: string; can?: Array<"speak" | "notify">; locked?: boolean; answer?: "done"; minutes?: number }): Promise<unknown> => {
      state.calls.push(part);
      if (!state.online) throw new TypeError("offline");
      if (part === "sync") { state.syncs++; return service.sync(); }
      if (part === "claim") return { claim: await service.claim(device, body.can, body.locked) ?? null };
      if (part === "start") return { speak: await service.start(body.token!, device) ?? null };
      return { ok: await service.answer(body.key!, body.answer!, body.minutes ?? 10) > 0 };
    };
    const clock = new SecretaryClock({ device, post: post as never, grace: () => options.grace ?? 0, busy: () => state.busy, locked: () => state.locked, canSpeak: () => state.able,
      speak: (_token, text) => { spoken.push(`${name}: ${text}`); }, canNotify: () => state.notifies, notify: async (text) => { if (state.appears) state.notified.push(text); else state.notifies = false; return state.appears; }, show: (card) => { state.card = card; },
      now: () => time.now + (options.skew ?? 0),
      wait: (run, ms) => { const timer = { at: time.now + ms, run }; timers.add(timer); return () => { timers.delete(timer); }; } });
    t.after(() => clock.dispose());
    return { clock, state };
  }
  const settle = async () => { for (let turn = 0; turn < 25; turn++) await setImmediate(); };
  /** Runs every timer up to then, in order. */
  const advance = async (ms: number) => {
    const until = time.now + ms;
    await settle();
    for (;;) {
      const next = [...timers].filter(({ at }) => at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers.delete(next);
      time.now = Math.max(time.now, next.at);
      next.run();
      await settle();
    }
    time.now = until;
  };
  const say = async (message: string) => { const reply = await service.command({ sessionId: "s", message }) ?? ""; said.push(reply); return reply; };
  /** A phone of the person that rings by itself, as the Android app does. */
  const phone = async () => {
    const store = new DesktopStore(db, () => time.now), { code } = await store.createPairingCode();
    const paired = await store.pair({ code, name: "celular", platform: "android", capabilities: ["web"] });
    assert.ok("device" in paired);
    const deviceId = paired.device.id;
    await store.setFcmToken(deviceId, "fcm-token:" + "a".repeat(60));
    await store.setSecretary(deviceId, true);
    assert.equal(await store.phoneRings(), true);
    return deviceId;
  };
  return { time, service, page, phone, advance, spoken, say };
}

test("three pages know the same reminder: on time, only the one in use speaks, and the card leaves with the answer", async (t) => {
  const { page, advance, spoken, say } = setup(t);
  await say("me lembra de tomar o remédio às 10h30");
  const idle = page("parada", { grace: 8 * second }), used = page("em uso"), phone = page("celular", { grace: 3 * second });
  for (const { clock } of [idle, used, phone]) await clock.sync();
  await advance(30 * minute - 1);
  assert.deepEqual(spoken, []);
  await advance(2 * minute);
  assert.deepEqual(spoken, ["em uso: Lembrete: tomar o remédio."]);
  assert.deepEqual([used.state.card?.silent, idle.state.card, phone.state.card], [false, undefined, undefined]);
  assert.equal(await used.clock.answer("done"), true);
  assert.equal(used.state.card, undefined);
  await advance(60 * minute);
  assert.equal(spoken.length, 1);
});

test("a wrong clock on the device still speaks on time", async (t) => {
  const { page, advance, spoken, say } = setup(t);
  await say("me lembra de sair às 10h30");
  const { clock } = page("adiantada", { skew: 10 * minute });
  await clock.sync();
  await advance(29 * minute);
  assert.equal(spoken.length, 0);
  await advance(minute);
  assert.equal(spoken.length, 1);
});

test("a page that cannot be heard does not take the notice: it shows a silent card, and the click speaks", async (t) => {
  const { page, advance, spoken, say } = setup(t);
  await say("me lembra de sair às 10h30");
  const muda = page("muda");
  muda.state.able = false;
  await muda.clock.sync();
  await advance(31 * minute);
  assert.deepEqual([spoken.length, muda.state.card?.silent, muda.state.card?.text], [0, true, "Lembrete: sair."]);
  assert.ok(!muda.state.calls.includes("claim"));
  // Forgotten for a day, it asks less and less: about one an hour.
  await advance(12 * 60 * minute);
  assert.ok(muda.state.syncs < 25, `${muda.state.syncs} syncs`);
  muda.state.able = true;
  muda.clock.nudge();
  await advance(0);
  assert.match(spoken[0]!, /^muda: Você tinha um lembrete às 10h30: sair\. Já faz 12 horas/);
});

test("Feito on a silent card answers without a sound; one said elsewhere makes the card leave", async (t) => {
  const { page, advance, spoken, say, service } = setup(t);
  await say("me lembra de sair às 10h30");
  const muda = page("muda");
  muda.state.able = false;
  await muda.clock.sync();
  await advance(31 * minute);
  assert.equal(await muda.clock.answer("done"), true);
  assert.deepEqual([spoken.length, muda.state.card, (await service.store.reminders()).length], [0, undefined, 0]);

  await say("me lembra de voltar às 11h");
  await muda.clock.sync();
  await advance(30 * minute);
  assert.equal(muda.state.card?.silent, true);
  const other = page("outra");
  await other.clock.sync();
  await advance(3 * minute);
  assert.equal(spoken.length, 1);
  assert.equal(muda.state.card, undefined);
});

test("while VOID talks the notice waits, and an answer by voice clears the card", async (t) => {
  const { page, advance, spoken, say } = setup(t);
  await say("me lembra de sair às 10h30");
  const { clock, state } = page("ocupada");
  await clock.sync();
  state.busy = true;
  await advance(31 * minute);
  assert.equal(spoken.length, 0);
  state.busy = false;
  await advance(second);
  assert.equal(spoken.length, 1);
  assert.equal(await say("feito"), "Certo, feito.");
  await clock.sync();
  assert.equal(state.card, undefined);
});

test("important and without an answer, it comes back; snoozed, it comes when asked", async (t) => {
  const { page, advance, spoken, say } = setup(t);
  await say("me lembra de tomar o remédio às 10h30, é importante");
  const { clock } = page("a");
  await clock.sync();
  await advance(41 * minute);
  assert.deepEqual(spoken, ["a: Lembrete: tomar o remédio.", "a: De novo, porque é importante: tomar o remédio."]);
  assert.equal(await clock.answer("snoozed"), true);
  await advance(9 * minute);
  assert.equal(spoken.length, 2);
  await advance(2 * minute);
  assert.equal(spoken.length, 3);
});

test("during work the page notifies and does not speak", async (t) => {
  const { page, advance, spoken, say } = setup(t);
  await say("hoje eu trabalho das 9h às 18h");
  await say("me lembra de ligar pro banco às 10h30");
  const { clock, state } = page("trabalho");
  state.able = false;
  await clock.sync();
  await advance(31 * minute);
  assert.deepEqual([spoken.length, state.notified, state.card?.silent], [0, ["Lembrete: ligar pro banco."], false]);
});

test("during work, a page in use that cannot notify leaves the notice to the one that can", async (t) => {
  const { page, advance, spoken, say } = setup(t);
  await say("hoje eu trabalho das 9h às 18h");
  await say("me lembra de ligar pro banco às 10h30");
  const app = page("app em uso"), chrome = page("chrome", { grace: 8 * second });
  app.state.notifies = false;
  for (const { clock } of [app, chrome]) await clock.sync();
  await advance(35 * minute);
  assert.deepEqual([spoken.length, app.state.notified, chrome.state.notified], [0, [], ["Lembrete: ligar pro banco."]]);
  assert.ok(!app.state.calls.includes("claim"));
  assert.equal(app.state.card, undefined, "its silent card leaves");
});

test("during work, with nobody able to notify, nobody takes it: silent card, and the panel says it was not told", async (t) => {
  const { page, advance, spoken, say, service } = setup(t);
  await say("hoje eu trabalho das 9h às 18h");
  await say("me lembra de ligar pro banco às 10h30");
  const app = page("app");
  app.state.notifies = false;
  await app.clock.sync();
  await advance(40 * minute);
  // Clicks in the page do not push the next question away.
  for (let click = 0; click < 20; click++) app.clock.nudge();
  assert.deepEqual([app.state.calls.includes("claim"), app.state.card?.silent, spoken.length], [false, true, 0]);
  assert.equal((await service.overview()).reminders[0]?.waiting, true);
  await app.clock.listen();
  assert.equal(spoken.length, 1, "Ouvir speaks, also at work");
  assert.equal((await service.overview()).unanswered.length, 1);
});

test("a notification that did not appear does not count: another device gives it", async (t) => {
  const { page, advance, say, service } = setup(t);
  await say("hoje eu trabalho das 9h às 18h");
  await say("me lembra de ligar pro banco às 10h30");
  const broken = page("quebrada");
  broken.state.appears = false;
  await broken.clock.sync();
  await advance(31 * minute);
  assert.deepEqual([broken.state.card?.silent, broken.state.calls.includes("start"), (await service.overview()).unanswered], [true, false, []]);
  const good = page("boa");
  await good.clock.sync();
  await advance(3 * minute);
  assert.deepEqual(good.state.notified.length, 1);
});

test("without the server the text shows and nothing is said; back online, it speaks once", async (t) => {
  const { page, advance, spoken, say } = setup(t);
  await say("me lembra de sair às 10h30");
  const { clock, state } = page("a");
  await clock.sync();
  state.online = false;
  await advance(31 * minute);
  assert.deepEqual([spoken.length, state.card?.silent], [0, true]);
  state.online = true;
  await clock.sync();
  await advance(4 * minute);
  assert.equal(spoken.length, 1);
  assert.equal(state.card?.silent, false);
});

test("a reminder cancelled on another device is not said", async (t) => {
  const { page, advance, spoken, say } = setup(t);
  await say("me lembra de sair às 10h30");
  const { clock } = page("a");
  await clock.sync();
  await say("cancela o lembrete de sair");
  assert.match(await say("sim"), /^Cancelado/);
  await advance(40 * minute);
  assert.equal(spoken.length, 0);
});

test("a page on a locked computer leaves it to a phone that rings, asks less and less, and speaks what is left when someone is back", async (t) => {
  const { page, phone, service, advance, spoken, say } = setup(t);
  const rings = await phone();
  await say("me lembra de sair às 10h30");
  await say("me lembra de voltar às 10h40");
  const { clock, state } = page("a");
  await clock.sync();
  state.locked = true;
  await advance(31 * minute);
  const claim = await service.claim(rings);
  await service.start(claim!.token, rings);
  await advance(3 * 60 * minute);
  assert.deepEqual([spoken.length, state.card], [0, undefined]);
  assert.ok(state.calls.length < 30, String(state.calls.length));
  state.locked = false;
  clock.unlocked();
  await advance(second);
  assert.equal(spoken.length, 1);
  assert.match(spoken[0]!, /voltar/);
});

test("who waits: the device in use goes first, then the phone, then an idle page", () => {
  assert.deepEqual([graceMs(5_000, false), graceMs(5_000, true), graceMs(600_000, true), graceMs(600_000, false)], [0, 0, 3_000, 8_000]);
});
