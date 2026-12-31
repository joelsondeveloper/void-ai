/**
 * The secretary on the paired devices (docs/research/secretary.md, phase 4A): the route of the device token, and the
 * signal without content that says the coming notices changed. The clock is simulated; no phone, no Firebase, no Ably.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { SecretaryWake, WakeResult } from "../src/desktop/fcm.js";
import type { SyncReply } from "../src/secretary/SecretaryService.js";
import { defaultZone as zone, instant } from "../src/secretary/time.js";
import { createWebHandler } from "../src/web/api.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const minute = 60_000, site = "void.example";
const at = (h: number, m = 0, day = "2026-12-26") => instant(day, h * 60 + m, zone);

function host(t: TestContext, readOnly = false) {
  const clock = { now: at(10) };
  const phones: (SecretaryWake | undefined)[] = [], pcs: (string | undefined)[] = [];
  const fcm = { result: "sent" as WakeResult };
  const runtime = createWebRuntime({ filename: join(tempDirectory("void-secretary-link-"), "web.sqlite"), mockDelay: 0, periodicPurge: false, spotify: null,
    secretary: { now: () => clock.now, readOnly },
    push: { configured: true, token: () => undefined, async wake(_channel, about) { pcs.push(about); return true; } },
    fcm: { configured: true, async wake(_token, secretary) { phones.push(secretary); return fcm.result; } } });
  t.after(() => runtime.close());
  const handler = createWebHandler(runtime, { hosted: true });
  const link = (op: string, token: string | undefined, payload: object) => handler(new Request(`https://${site}/api/desktop/link/${op}`, { method: "POST",
    headers: { host: site, "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: JSON.stringify(payload) }));
  const pair = async (platform: "android" | "windows", name: string = platform, secretary = true) => {
    const { code } = await runtime.desktop.store.createPairingCode();
    const { token, deviceId } = await (await link("pair", undefined, { code, name, platform, capabilities: ["web"],
      ...(platform === "android" ? { fcmToken: "fcm-token:" + "a".repeat(60) } : {}) })).json() as { token: string; deviceId: string };
    assert.equal((await link("hello", token, { mode: "push", paused: false, capabilities: ["web"], ...(secretary ? { secretary: 1 } : {}) })).status, 200);
    const ask = async <T>(op: string, extra: object = {}) => { const response = await link("secretary", token, { op, ...extra }); assert.equal(response.status, 200, op); return await response.json() as T; };
    return { token, deviceId, ask };
  };
  const say = async (message: string) => { const reply = await runtime.secretary.command({ sessionId: "s", message }) ?? ""; await runtime.flush(); return reply; };
  return { clock, runtime, link, pair, say, phones, pcs, fcm };
}
type Claim = { claim: { token: string; manner: string; text: string; keys: string[] } | null };

test("a phone syncs, claims, starts and answers with its own token, and nothing else opens with it", async (t) => {
  const { clock, link, pair, say } = host(t);
  const phone = await pair("android"), pc = await pair("windows");
  await say("me lembra de tomar o remédio às 15h");
  const synced = await phone.ask<SyncReply>("sync", { mode: "push", paused: true });
  assert.deepEqual([synced.enabled, synced.now, synced.notices.map(({ text, at: when, manner }) => [text, when, manner])], [true, at(10), [["tomar o remédio", at(15), "speak"]]]);
  clock.now = at(15);
  const { claim } = await phone.ask<Claim>("claim", { can: ["speak", "notify"] });
  assert.deepEqual([claim?.manner, claim?.text], ["speak", "Lembrete: tomar o remédio."]);
  assert.equal((await pc.ask<Claim>("claim")).claim, null, "the phone has it");
  assert.deepEqual(await pc.ask("start", { token: claim!.token }), { speak: null }, "nor with the phone's token");
  assert.deepEqual((await phone.ask<{ speak: { keys: string[] } }>("start", { token: claim!.token })).speak.keys, claim!.keys);
  assert.deepEqual(await phone.ask("answer", { key: claim!.keys[0], answer: "done" }), { ok: true });
  assert.deepEqual((await pc.ask<SyncReply>("sync")).open, []);
  for (const bad of [{}, { op: "tasks" }, { op: "quiet", on: true }, { op: "sync", text: "x" }, { op: "claim", device: "outro-aparelho" }, { op: "claim", locked: "sim" },
    { op: "told", keys: [], at: 1 }, { op: "told", keys: ["plano:1"], at: 1 }, { op: "told", keys: claim!.keys }, { op: "answer", key: claim!.keys[0], answer: "done", at: -1 }]) {
    assert.equal((await link("secretary", phone.token, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await link("secretary", undefined, { op: "sync" })).status, 401);
  assert.equal((await link("secretary", "vdl_" + "x".repeat(43), { op: "sync" })).status, 401);
});

test("given without internet: told once or twice it is the same, it never rings again, and the late answer counts", async (t) => {
  const { clock, pair, say, runtime } = host(t);
  const phone = await pair("android"), pc = await pair("windows");
  await say("me lembra de sair às 15h");
  await say("me lembra todo dia às 15h de beber água");
  const keys = (await phone.ask<SyncReply>("sync")).notices.filter(({ at: when }) => when === at(15)).map(({ key }) => key);
  assert.equal(keys.length, 2);
  // It rang at 15h with no internet; "Adiar 10 min" on one, "Feito" on the other; the network comes back at 15h04.
  clock.now = at(15, 4);
  assert.deepEqual(await phone.ask("told", { keys, at: at(15) }), { ok: true, changed: 2 });
  assert.deepEqual(await phone.ask("told", { keys, at: at(15) }), { ok: true, changed: 0 });
  assert.equal((await pc.ask<Claim>("claim")).claim, null);
  await phone.ask("answer", { key: keys[0], answer: "snoozed", minutes: 10, at: at(15, 1) });
  await phone.ask("answer", { key: keys[1], answer: "done", at: at(15, 1) });
  const coming = (await phone.ask<SyncReply>("sync")).notices.map(({ at: when }) => when);
  assert.deepEqual(coming, [at(15, 11), at(15, 0, "2026-12-27"), at(15, 0, "2026-12-28")], "ten minutes after the press, and the water of the next 48 h");
  // Another device was faster: what the phone says about it changes nothing.
  clock.now = at(15, 11);
  const { claim } = await pc.ask<Claim>("claim");
  await pc.ask("start", { token: claim!.token });
  assert.deepEqual(await phone.ask("told", { keys: claim!.keys, at: at(15, 11) }), { ok: true, changed: 0 });
  // One still in the future is not something that was given.
  const [tomorrow] = (await phone.ask<SyncReply>("sync")).notices;
  assert.deepEqual(await phone.ask("told", { keys: [tomorrow!.key], at: at(15, 11) }), { ok: true, changed: 0 });
  assert.equal((await runtime.secretary.store.upcoming()).length, 1);
});

test("the answer to a claim is lost: the phone rings as without internet, says so, and it does not ring again", async (t) => {
  const { clock, pair, say } = host(t);
  const phone = await pair("android"), pc = await pair("windows");
  await say("me lembra de sair às 15h");
  await say("me lembra de voltar às 16h");
  clock.now = at(15);
  const { claim } = await phone.ask<Claim>("claim");
  // Within the lease, still the phone's; and after it, still free.
  assert.deepEqual(await phone.ask("told", { keys: claim!.keys, at: at(15) }), { ok: true, changed: 1 });
  clock.now = at(16);
  const second = (await phone.ask<Claim>("claim")).claim!;
  clock.now = at(16, 5);
  assert.deepEqual(await phone.ask("told", { keys: second.keys, at: at(16) }), { ok: true, changed: 1 });
  assert.equal((await pc.ask<Claim>("claim")).claim, null);
  assert.equal((await phone.ask<Claim>("claim")).claim, null);
});

test("a locked computer takes nothing while a phone rings by itself, and does when there is none", async (t) => {
  const { clock, pair, say, runtime } = host(t);
  const pc = await pair("windows"), old = await pair("android", "antigo", false);
  assert.match(await say("me lembra de sair às 15h"), /Eu aviso se o VOID estiver aberto/, "the app of this phone does not ring yet");
  await runtime.desktop.store.revoke(old.deviceId);
  const phone = await pair("android");
  assert.doesNotMatch(await say("me lembra de voltar às 16h"), /estiver aberto/);
  clock.now = at(15);
  assert.equal((await pc.ask<Claim>("claim", { locked: true })).claim, null);
  assert.ok((await phone.ask<Claim>("claim")).claim);
  clock.now = at(16);
  await runtime.desktop.store.revoke(phone.deviceId);
  assert.ok((await pc.ask<Claim>("claim", { locked: true })).claim);
});

test("repeats: a phone learns every time of the next 48 h, a page only the next one, and no internet for two of them loses nothing", async (t) => {
  const { clock, pair, say, runtime } = host(t);
  const phone = await pair("android"), pc = await pair("windows");
  await say("me lembra todo dia às 15h de beber água");
  const list = async () => (await phone.ask<SyncReply>("sync")).notices;
  const kept = await list(), days = ["2026-12-26", "2026-12-27", "2026-12-28"];
  assert.deepEqual(kept.map(({ at: when }) => when), [at(15), at(15, 0, days[1])]);
  assert.equal((await runtime.secretary.sync()).notices.length, 1);
  // Not due: asking early gives nothing.
  assert.deepEqual(await phone.ask("told", { keys: [kept[1]!.key], at: at(10) }), { ok: true, changed: 0 });
  // Both rang without internet, the second one was put off, and the phone says it all in order.
  clock.now = at(15, 5, days[1]);
  assert.deepEqual(await phone.ask("told", { keys: [kept[0]!.key], at: at(15) }), { ok: true, changed: 1 });
  assert.deepEqual(await phone.ask("answer", { key: kept[0]!.key, answer: "done", at: at(15, 1) }), { ok: true });
  assert.deepEqual(await phone.ask("told", { keys: [kept[1]!.key], at: at(15, 0, days[1]) }), { ok: true, changed: 1 });
  assert.deepEqual(await phone.ask("answer", { key: kept[1]!.key, answer: "snoozed", minutes: 10, at: at(15, 2, days[1]) }), { ok: true });
  assert.equal((await pc.ask<Claim>("claim")).claim, null);
  assert.deepEqual((await list()).map(({ at: when }) => when), [at(15, 12, days[1]), at(15, 0, days[2]), at(15, 0, "2026-12-29")]);
  // Cancelled at home while the phone, away, still rang it.
  const [, next] = await list();
  await say("cancela o lembrete da água");
  await say("sim");
  clock.now = at(15, 1, days[2]);
  assert.deepEqual(await phone.ask("told", { keys: [next!.key], at: clock.now }), { ok: true, changed: 0 });
  assert.deepEqual(await list(), []);
});

test("repeats held by não perturbe ring once, as the last of them; and their signal is not urgent", async (t) => {
  const { clock, pair, say, phones, runtime } = host(t);
  const phone = await pair("android");
  await say("me lembra a cada 1 hora de beber água");
  assert.deepEqual(phones.at(-1), { urgent: true });
  const plain = (await phone.ask<SyncReply>("sync")).notices, sent = phones.length;
  // Given once, the list gains a time 48 h away: the phone is told, without hurry.
  clock.now = plain[0]!.at;
  const { claim } = await phone.ask<Claim>("claim");
  await phone.ask("start", { token: claim!.token });
  await runtime.flush();
  assert.deepEqual(phones.slice(sent), [{ urgent: false }]);
  await say("não perturbe até as 15h");
  const held = (await phone.ask<SyncReply>("sync")).notices.filter(({ at: when }) => when <= at(15));
  assert.deepEqual(held.map(({ at: when }) => when), [at(15)]);
  assert.ok(plain.filter(({ at: when }) => when > clock.now && when <= at(15)).length > 3);
  // Rung without internet: nothing is left of the ones before.
  clock.now = at(15, 1);
  assert.deepEqual(await phone.ask("told", { keys: [held[0]!.key], at: at(15) }), { ok: true, changed: 1 });
  assert.equal((await phone.ask<Claim>("claim")).claim, null);
});

test("PC locked and phone off: nobody gives it, and the first one back says so, days later too, and once", async (t) => {
  const { clock, pair, say } = host(t);
  const pc = await pair("windows"), phone = await pair("android");
  await say("me lembra de pagar o boleto às 15h");
  clock.now = at(15);
  assert.equal((await pc.ask<Claim>("claim", { locked: true })).claim, null);
  clock.now = at(9, 0, "2026-12-29");
  assert.equal((await pc.ask<Claim>("claim", { locked: true })).claim, null);
  assert.equal((await pc.ask<SyncReply>("sync")).notices.length, 1);
  const { claim } = await pc.ask<Claim>("claim", { locked: false });
  assert.match(claim!.text, /^Não avisado na hora: pagar o boleto, .*às 15h\. Já faz 2 dias\.$/);
  await pc.ask("start", { token: claim!.token });
  assert.equal((await phone.ask<Claim>("claim")).claim, null);
});

test("the signal: once for each change of what is to come, urgent only with a new time, and never for what was said", async (t) => {
  const { clock, pair, say, phones, pcs, fcm, runtime } = host(t);
  await pair("android", "antigo", false);
  await say("me lembra de sair às 18h");
  assert.deepEqual([phones, pcs], [[], []], "no device gives notices");
  const phone = await pair("android"), pc = await pair("windows");
  phones.length = 0;
  await say("me lembra de tomar o remédio às 17h");
  assert.deepEqual([phones, pcs], [[{ urgent: true }], ["secretary"]]);
  await say("me lembra de tirar o bolo daqui a 40 minutos");
  assert.deepEqual(phones.at(-1), { urgent: true });
  await say("me lembra de ligar daqui a 5 minutos");
  // A task changes nothing here; a reminder for next week is beyond what a device keeps.
  const sent = phones.length;
  await say("anota na lista: comprar pão");
  await say("me lembra dia 5 de janeiro às 9h de pagar o boleto");
  assert.equal(phones.length, sent);
  // Hours change how a notice is given.
  await say("hoje eu trabalho das 13h às 18h");
  assert.deepEqual([phones.length, phones.at(-1)], [sent + 1, { urgent: false }]);
  await say("cancela o lembrete de sair");
  await say("sim");
  assert.deepEqual([phones.length, phones.at(-1)], [sent + 2, { urgent: false }]);
  clock.now = at(10, 5);
  const { claim } = await phone.ask<Claim>("claim");
  await phone.ask("start", { token: claim!.token });
  await phone.ask("answer", { key: claim!.keys[0], answer: "done" });
  await runtime.flush();
  assert.equal(phones.length, sent + 2, "said and answered: nothing to come has changed");
  await pc.ask("sync");
  assert.equal(phones.length, sent + 2);
  // Firebase is out for a moment: the next write, whatever it is, tells the phone.
  fcm.result = "failed";
  await say("me lembra de jantar às 19h");
  fcm.result = "sent";
  await say("anota na lista: comprar leite");
  assert.deepEqual([phones.length, phones.at(-1)], [sent + 4, { urgent: true }]);
  await say("anota na lista: comprar café");
  assert.equal(phones.length, sent + 4);
  // The app was removed: Firebase says so and the phone no longer counts.
  fcm.result = "gone";
  await say("me lembra de voltar às 17h");
  assert.equal(await runtime.desktop.store.phoneRings(), false);
});

test("a Link that polls learns the revision with its queue, paused or not; an older one gets the answer it knows", async (t) => {
  const { link, pair, say } = host(t);
  const pc = await pair("windows"), old = await pair("windows", "antigo", false);
  const next = async (token: string, paused = false) => await (await link("next", token, { mode: "poll", paused })).json() as { action: null; secretary?: number };
  const before = (await next(pc.token)).secretary!;
  assert.equal(typeof before, "number");
  await say("me lembra de sair às 15h");
  assert.ok((await next(pc.token, true)).secretary! > before);
  assert.equal((await pc.ask<SyncReply>("sync")).revision, (await next(pc.token)).secretary);
  assert.deepEqual(await next(old.token), { action: null });
});

test("a preview gives nothing to a device and takes nothing from it", async (t) => {
  const { pair, runtime } = host(t, true);
  const phone = await pair("android");
  assert.deepEqual(await phone.ask<Claim>("claim"), { claim: null });
  assert.equal((await phone.ask<SyncReply>("sync")).enabled, false);
  await assert.rejects(runtime.secretary.store.told([`lembrete:${randomUUID()}:1:0`], at(10) - minute, "x"));
});
