/** The PC app's notices against the real routes and database: simulated time, no window, no Windows notification. */
import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { LinkError } from "../desktop/link-client.js";
import { type Desk, noticeTimes, PcNotices } from "../desktop/notices.js";
import { defaultZone as zone, instant } from "../src/secretary/time.js";
import { createWebHandler } from "../src/web/api.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const second = 1_000, minute = 60 * second, site = "void.example";
const at = (h: number, m = 0, day = "2026-12-26") => instant(day, h * 60 + m, zone);
const here: Desk = { locked: false, active: true, page: false, notifies: true };

function world(t: TestContext) {
  const time = { now: at(10) }, timers = new Set<{ at: number; run: () => void }>();
  const runtime = createWebRuntime({ filename: join(tempDirectory("void-pc-notices-"), "web.sqlite"), mockDelay: 0, periodicPurge: false, spotify: null,
    secretary: { now: () => time.now }, push: { configured: true, token: () => undefined, wake: async () => true }, fcm: { configured: true, wake: async () => "sent" } });
  t.after(() => runtime.close());
  const handler = createWebHandler(runtime, { hosted: true });
  const post = (op: string, token: string | undefined, payload: object) => handler(new Request(`https://${site}/api/desktop/link/${op}`, { method: "POST",
    headers: { host: site, "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: JSON.stringify(payload) }));
  const pair = async (platform: "android" | "windows") => {
    const { code } = await runtime.desktop.store.createPairingCode();
    const { token } = await (await post("pair", undefined, { code, name: platform, platform, capabilities: ["web"],
      ...(platform === "android" ? { fcmToken: "fcm-token:" + "a".repeat(60) } : {}) })).json() as { token: string };
    await post("hello", token, { capabilities: ["web"], secretary: 1 });
    return async <T = Record<string, unknown>>(op: string, extra: object = {}) => await (await post("secretary", token, { op, ...extra })).json() as T;
  };
  const settle = async () => { for (let turn = 0; turn < 60; turn++) await setImmediate(); };
  const advance = async (ms: number) => {
    const until = time.now + ms;
    await settle();
    for (;;) {
      const next = [...timers].filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers.delete(next);
      time.now = Math.max(time.now, next.at);
      next.run();
      await settle();
    }
    time.now = until;
  };

  /** One PC: `file` outlives its process. */
  const pc = async (desk: Partial<Desk> = {}, file: { text?: string } = {}, ask?: Awaited<ReturnType<typeof pair>>, run = "app-1") => {
    const send = ask ?? await pair("windows");
    const state = { online: true, status: 0, lose: "", appears: true, during: undefined as undefined | ((op: string) => void), calls: [] as string[], bodies: [] as Record<string, unknown>[],
      toasts: new Map<string, string>(), shown: [] as { id: string; text: string; sound: boolean }[] };
    const notices = new PcNotices({
      call: async (body) => {
        state.calls.push(String(body.op));
        state.bodies.push(body);
        if (!state.online) throw new TypeError("fetch failed");
        if (state.status) throw new LinkError(state.status, "erro");
        state.during?.(String(body.op));
        const { op, ...extra } = body;
        const reply = await send(String(op), extra);
        if (state.lose === op) throw new TypeError("the answer was lost");
        return reply;
      },
      show: async (id, text, sound) => { if (state.appears) { state.shown.push({ id, text, sound }); state.toasts.set(id, text); } return state.appears; },
      hide: (id) => { state.toasts.delete(id); },
      app: () => run,
      load: () => file.text, save: (text) => { if (text === undefined) delete file.text; else file.text = text; },
      now: () => time.now,
      wait: (run, ms) => { const timer = { at: time.now + ms, run }; timers.add(timer); return () => { timers.delete(timer); }; },
    });
    t.after(() => notices.stop());
    notices.setDesk({ ...here, ...desk });
    notices.start();
    notices.online();
    await settle();
    return { notices, state, file, send, texts: () => state.shown.map(({ text }) => text) };
  };
  const say = async (message: string) => { const reply = await runtime.secretary.command({ sessionId: "s", message }) ?? ""; await runtime.flush(); return reply; };
  return { time, pair, pc, say, advance, settle, runtime };
}

test("with VOID closed the PC notifies on time, once, and the button answers it", async (t) => {
  const { pc, say, advance, settle, pair } = world(t);
  const phone = await pair("android");
  await say("me lembra de tomar o remédio às 15h");
  const { notices, state, send } = await pc();
  await advance(5 * 60 * minute - second);
  assert.equal(state.shown.length, 0);
  assert.deepEqual(state.calls, ["sync"], "idle, it asks nothing");
  await advance(second);
  assert.deepEqual(state.shown.map(({ text, sound }) => [text, sound]), [["Lembrete: tomar o remédio.", true]]);
  assert.equal((await phone<{ claim: unknown }>("claim")).claim, null);
  assert.equal((await send<{ open: string[] }>("sync")).open.length, 1);
  notices.answer(state.shown[0]!.id, "done");
  await settle();
  assert.deepEqual((await send<{ open: string[] }>("sync")).open, []);
  await advance(60 * minute);
  assert.equal(state.shown.length, 1);
});

test("snoozed, it comes back in 10 minutes; closed without an answer, it stays among the open ones", async (t) => {
  const { pc, say, advance, settle } = world(t);
  await say("me lembra de sair às 10h05");
  const { notices, state, send } = await pc();
  await advance(5 * minute);
  notices.answer(state.shown[0]!.id, "snoozed");
  await settle();
  await advance(10 * minute);
  assert.equal(state.shown.length, 2);
  notices.closed(state.shown[1]!.id);
  await settle();
  assert.equal((await send<{ open: string[] }>("sync")).open.length, 1);
});

test("the device in use goes first: an idle PC waits 8 s, and someone touching it ends the wait", async (t) => {
  const { pc, say, advance, settle } = world(t);
  await say("me lembra de sair às 10h05");
  const { notices, state } = await pc({ active: false });
  await advance(5 * minute + 7 * second);
  assert.equal(state.shown.length, 0);
  notices.setDesk(here);
  await settle();
  assert.equal(state.shown.length, 1);
});

test("with the page open it leaves the voice to the page for 30 s, and then rings", async (t) => {
  const { pc, say, advance, runtime } = world(t);
  await say("me lembra de sair às 10h05");
  await say("me lembra de voltar às 10h10");
  const { state } = await pc({ page: true });
  await advance(5 * minute + 29 * second);
  assert.equal(state.shown.length, 0);
  assert.deepEqual(state.bodies.filter(({ op }) => op === "claim").map(({ can }) => can), [["notify"]]);
  await advance(second);
  assert.deepEqual(state.shown.map(({ sound }) => sound), [true]);

  await advance(4 * minute + 30 * second);
  const claim = await runtime.secretary.claim("a-pagina-do-app", ["speak"]);
  await runtime.secretary.start(claim!.token, "a-pagina-do-app");
  await advance(5 * minute);
  assert.equal(state.shown.length, 1, "the page spoke this one");
});

test("locked, a phone that rings has it alone; the PC takes what is left when someone comes back", async (t) => {
  const { pc, pair, say, advance, settle } = world(t);
  const phone = await pair("android");
  await say("me lembra de sair às 10h05");
  await say("me lembra de voltar às 10h30");
  const { notices, state } = await pc({ locked: true });
  await advance(6 * minute);
  assert.equal(state.shown.length, 0);
  const { claim } = await phone<{ claim: { token: string } }>("claim");
  await phone("start", { token: claim.token });
  await advance(2 * 60 * minute);
  // Each reminder starts its own wait (50 s, 100 s… 1 h), and each try is a claim and a sync.
  assert.ok(state.calls.length < 25, "a forgotten PC asks less and less: " + state.calls.length);
  const before = state.calls.length;
  await advance(10 * 60 * minute);
  assert.ok(state.calls.length - before <= 22, "then once an hour: " + (state.calls.length - before));
  assert.equal(state.shown.length, 0);
  notices.setDesk(here);
  await settle();
  assert.equal(state.shown.length, 1, "only the one the phone did not give");
  assert.match(state.shown[0]!.text, /voltar/);
});

test("unlocked, what nobody could give comes at once, even with the page open", async (t) => {
  const { pc, pair, say, advance, settle } = world(t);
  await pair("android");
  await say("me lembra de sair às 10h05");
  const { notices, state } = await pc({ locked: true, active: false, page: true });
  await advance(3 * 60 * minute);
  assert.equal(state.shown.length, 0);
  state.calls.length = 0;
  notices.setDesk({ ...here, page: true });
  await settle();
  assert.deepEqual(state.calls.slice(0, 2), ["sync", "claim"], "without waiting for the next cycle");
  assert.deepEqual(state.shown.map(({ sound }) => sound), [true]);
});

test("an idle PC that loses every notice to the phone still gives the next one on time", async (t) => {
  const { pc, pair, say, advance } = world(t);
  const phone = await pair("android");
  for (const hour of [11, 12, 13, 14, 15]) await say(`me lembra de beber água às ${hour}h`);
  const { notices, state } = await pc({ active: false });
  for (let hour = 0; hour < 5; hour++) {
    await advance((hour ? 57 : 60) * minute);
    const { claim } = await phone<{ claim: { token: string } }>("claim");
    await phone("start", { token: claim.token });
    await advance(3 * minute);
  }
  assert.equal(state.shown.length, 0);
  await say("me lembra de sair em 5 minutos");
  await notices.sync();
  await advance(5 * minute + 20 * second);
  assert.match(state.shown.at(-1)?.text ?? "", /^Lembrete: sair/);
});

test("locked, a new reminder is asked for on time, and the ones refused before still wait", async (t) => {
  const { pc, pair, say, advance } = world(t);
  await pair("android");
  await say("me lembra de sair às 10h05");
  await say("me lembra de voltar às 12h");
  const { state } = await pc({ locked: true });
  await advance(2 * 60 * minute - second);
  const claims = () => state.calls.filter((op) => op === "claim").length, before = claims();
  await advance(10 * second);
  assert.equal(claims(), before + 1);
});

test("Feito before VOID knows it was given waits for it, also when that fails", async (t) => {
  const { pc, say, advance, settle } = world(t);
  await say("me lembra de sair às 10h05");
  await say("me lembra de voltar às 10h30");
  const { notices, state, send } = await pc();
  state.during = (op) => { if (op === "start") notices.answer(state.shown.at(-1)!.id, "done"); };
  await advance(5 * minute);
  assert.deepEqual(state.calls.slice(-4), ["claim", "start", "answer", "sync"]);
  assert.deepEqual((await send<{ open: string[] }>("sync")).open, []);
  state.lose = "start";
  await advance(25 * minute);
  await settle();
  assert.deepEqual(state.calls.slice(-5), ["claim", "start", "told", "answer", "sync"]);
  assert.deepEqual((await send<{ open: string[] }>("sync")).open, []);
});

test("an important one that insists has one notification, and leaves the others of an older one there", async (t) => {
  const { pc, say, advance } = world(t);
  await say("me lembra de tomar o remédio às 10h05, é importante");
  await say("me lembra de sair às 10h05");
  const { state } = await pc();
  await advance(95 * minute);
  assert.ok(state.shown.length > 2, String(state.shown.length));
  const texts = [...state.toasts.values()];
  assert.equal(texts.filter((text) => /remédio/.test(text)).length, 1, texts.join(" | "));
  assert.equal(texts.filter((text) => /sair/.test(text)).length, 1, texts.join(" | "));
});

test("Feito for an important one answered meanwhile on the phone is not sent again, and nothing stays unanswered", async (t) => {
  const { pc, pair, say, advance, settle } = world(t);
  await say("me lembra de tomar o remédio às 10h05, é importante");
  const { notices, state, send } = await pc();
  const phone = await pair("android");
  await advance(5 * minute);
  const [first] = (await send<{ open: string[] }>("sync")).open;
  await advance(11 * minute);
  assert.equal(state.shown.length, 2);
  await phone("answer", { key: first, answer: "done" });
  notices.answer(state.shown[1]!.id, "done");
  await settle();
  await advance(60 * minute);
  assert.equal(state.calls.filter((op) => op === "answer").length, 1);
  assert.equal(state.shown.length, 2);
  assert.deepEqual((await send<{ open: string[] }>("sync")).open, []);
});

test("a Link that starts again answers for the notification still on the screen; another run of the app has none", async (t) => {
  const { pc, say, advance, settle } = world(t);
  await say("me lembra de sair às 10h05");
  await say("me lembra de voltar às 10h30");
  const file: { text?: string } = {}, first = await pc({}, file);
  await advance(5 * minute);
  first.notices.stop();
  const second = await pc({}, file, first.send);
  second.notices.answer(first.state.shown[0]!.id, "done");
  await settle();
  assert.deepEqual((await first.send<{ open: string[] }>("sync")).open, []);
  await advance(25 * minute);
  second.notices.stop();
  const later = await pc({}, file, first.send, "app-2");
  later.notices.answer(second.state.shown[0]!.id, "done");
  await settle();
  assert.equal((await first.send<{ open: string[] }>("sync")).open.length, 1);
});

test("without internet, one that nobody gave says it is late; a snoozed one does not", async (t) => {
  const { pc, say, advance, settle } = world(t);
  await say("me lembra de sair às 10h05");
  await say("me lembra de voltar às 10h20");
  const { notices, state } = await pc();
  await advance(5 * minute);
  notices.answer(state.shown[0]!.id, "snoozed");
  await settle();
  await advance(second);
  notices.setDesk({ ...here, locked: true });
  state.online = false;
  await advance(30 * minute);
  notices.setDesk(here);
  await settle();
  assert.equal(state.shown.at(-1)?.text, "Lembretes: sair; voltar, não avisado na hora.");
});

test("locked and with no phone that rings, it is given all the same", async (t) => {
  const { pc, say, advance } = world(t);
  await say("me lembra de sair às 10h05");
  const { state } = await pc({ locked: true, active: false });
  await advance(5 * minute + 8 * second);
  assert.equal(state.shown.length, 1);
});

test("without internet it shows silently, survives a restart, and nobody rings again when it is back", async (t) => {
  const { pc, pair, say, advance, settle } = world(t);
  const phone = await pair("android"), file: { text?: string } = {};
  await say("me lembra de sair às 10h05");
  const first = await pc({}, file);
  first.state.online = false;
  await advance(5 * minute);
  assert.deepEqual(first.state.shown.map(({ text, sound }) => [text, sound]), [["Lembrete: sair.", false]]);
  first.notices.answer(first.state.shown[0]!.id, "done");
  await settle();
  first.notices.stop();

  const again = await pc({}, file, first.send);
  assert.deepEqual(again.state.calls.slice(0, 3), ["told", "answer", "sync"]);
  await advance(60 * minute);
  assert.equal(again.state.shown.length, 0);
  assert.equal((await phone<{ claim: unknown }>("claim")).claim, null);
  assert.deepEqual((await phone<{ open: string[] }>("sync")).open, []);
});

test("a VOID in trouble counts as no internet, an answer lost on the way does not ring twice", async (t) => {
  const { pc, say, advance } = world(t);
  await say("me lembra de sair às 10h05");
  await say("me lembra de voltar às 10h30");
  await say("me lembra de comer às 11h");
  const { notices, state, send } = await pc();
  state.status = 503;
  await advance(5 * minute);
  assert.deepEqual(state.shown.map(({ sound }) => sound), [false]);
  state.status = 0;
  notices.revision(-5);
  state.lose = "start";
  await advance(25 * minute);
  assert.equal(state.shown.length, 2);
  state.lose = "claim";
  await advance(30 * minute);
  assert.deepEqual(state.shown.map(({ sound }) => sound), [false, true, false]);
  state.lose = "";
  await advance(60 * minute);
  assert.equal(state.shown.length, 3);
  assert.equal((await send<{ open: string[] }>("sync")).open.length, 3, "VOID knows all three were given");
});

test("without internet, a reminder that repeats and is overdue many times is said once, and only its last time is told", async (t) => {
  const { pc, advance, settle, time } = world(t);
  const key = (id: string, occurrence: number) => `lembrete:${id}:${occurrence}:0`;
  const coming = [1, 2, 3, 9].map((hour) => ({ key: key("agua", hour), text: "beber água", at: time.now + hour * 60 * minute, manner: "speak", important: false }));
  coming.push({ key: key("sair", 2), text: "sair", at: time.now + 2 * 60 * minute, manner: "speak", important: false });
  const told: unknown[] = [];
  const ask = async <T>(op: string, extra: object = {}) => {
    if (op === "told") told.push(...(extra as { keys: string[] }).keys);
    return (op === "sync" ? { enabled: true, now: time.now, revision: 1, open: [], notices: told.length ? coming.slice(3, 4) : coming } : { ok: true }) as T;
  };
  const { notices, state } = await pc({ notifies: true, locked: true }, {}, ask);
  state.online = false;
  await advance(4 * 60 * minute);
  notices.setDesk(here);
  await settle();
  assert.deepEqual(state.shown.map(({ text }) => text), ["Não avisados na hora: sair; beber água."]);
  state.online = true;
  notices.online();
  await settle();
  assert.deepEqual([...told].sort(), [key("agua", 3), key("sair", 2)]);
  await advance(4 * 60 * minute);
  assert.equal(state.shown.length, 1);
  state.online = false;
  await advance(60 * minute);
  assert.equal(state.shown.at(-1)?.text, "Lembrete: beber água.", "its next time still comes");
});

test("a daily reminder missed twice without internet rings once, and VOID takes the first time as skipped", async (t) => {
  const { pc, say, advance, settle } = world(t);
  await say("me lembra todo dia às 10h05 de beber água");
  const { notices, state, send } = await pc({ locked: true });
  state.online = false;
  await advance(30 * 60 * minute);
  notices.setDesk(here);
  await settle();
  assert.deepEqual(state.shown.map(({ text }) => text), ["Não avisado na hora: beber água."]);
  state.online = true;
  notices.online();
  await settle();
  assert.equal(state.bodies.filter(({ op }) => op === "told").length > 0, true);
  assert.equal((await send<{ claim: unknown }>("claim")).claim, null);
  assert.equal((await send<{ open: string[] }>("sync")).open.length, 1);
  await advance(18 * 60 * minute + 6 * minute);
  assert.equal(state.shown.length, 2, "and the next day it comes again");
});

test("locked and without internet nobody would see it: it waits for the person", async (t) => {
  const { pc, say, advance, settle } = world(t);
  await say("me lembra de sair às 10h05");
  const { notices, state } = await pc({ locked: true });
  state.online = false;
  await advance(30 * minute);
  assert.equal(state.shown.length, 0);
  notices.setDesk(here);
  await settle();
  assert.equal(state.shown.length, 1);
});

test("a PC that has just started waits for the network before showing old notices alone", async (t) => {
  const { pc, say, advance, pair, settle } = world(t);
  const phone = await pair("android"), file: { text?: string } = {};
  await say("me lembra de sair às 10h05");
  const night = await pc({}, file);
  night.notices.stop();
  await advance(8 * 60 * minute);
  const { claim } = await phone<{ claim: { token: string } }>("claim");
  await phone("start", { token: claim.token });

  const morning = await pc({}, file, night.send);
  assert.equal(morning.state.shown.length, 0);
  const offline = await (async () => { const copy = { text: night.file.text! }; const later = await pc({}, copy, night.send); return later; })();
  assert.equal(offline.state.shown.length, 0);
  offline.state.online = false;
  offline.notices.woke();
  await advance(noticeTimes.settleMs / 2);
  offline.state.online = true;
  await advance(5 * minute);
  await settle();
  assert.equal(offline.state.shown.length, 0, "the phone had given it");
});

test("a notification Windows did not show is not counted, and another device may give it", async (t) => {
  const { pc, pair, say, advance } = world(t);
  await say("me lembra de sair às 10h05");
  const { state } = await pc();
  state.appears = false;
  await advance(5 * minute + 46 * second);
  assert.ok(!state.calls.includes("start"));
  const phone = await pair("android");
  assert.ok((await phone<{ claim: unknown }>("claim")).claim);
});

test("cancelled or answered elsewhere, the notification leaves the screen or never comes", async (t) => {
  const { pc, say, advance, settle, runtime } = world(t);
  await say("me lembra de sair às 10h05");
  await say("me lembra de voltar às 10h30");
  const { notices, state } = await pc();
  await advance(5 * minute);
  assert.equal(state.toasts.size, 1);
  assert.match(await say("feito"), /feito/i);
  void notices.sync();
  await settle();
  assert.equal(state.toasts.size, 0);
  const { reminders } = await runtime.secretary.overview();
  await runtime.secretary.store.cancelReminders(reminders.map(({ id }) => id));
  await advance(60 * minute);
  assert.equal(state.shown.length, 1, "cancelled without the signal: the claim finds nothing");
});

test("every day it asks again, which brings what was more than 48 h away", async (t) => {
  const { pc, say, advance } = world(t);
  await say("me lembra de pagar a conta dia 30 às 10h");
  const { state, texts } = await pc();
  await advance(4 * 24 * 60 * minute);
  assert.equal(texts().length, 1);
  assert.ok(state.calls.filter((op) => op === "sync").length <= 8, "and little else");
});

test("notifications off: it asks and keeps nothing; unpaired: nothing of the person stays on the PC", async (t) => {
  const { pc, say, advance } = world(t);
  await say("me lembra de sair às 10h05");
  await say("me lembra de voltar às 10h30");
  const { notices, state, file } = await pc({ notifies: false });
  await advance(10 * minute);
  assert.deepEqual(state.calls, [], "and does not even ask for the list");
  notices.setDesk(here);
  await advance(second);
  assert.equal(state.shown.length, 1);
  assert.match(file.text!, /voltar/);
  notices.forget();
  assert.equal(file.text, undefined);
  assert.equal(state.toasts.size, 0);
  await advance(60 * minute);
  assert.equal(state.shown.length, 1);
});
