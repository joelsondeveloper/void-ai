/**
 * Void Link for Android, stage 4: the rest of catalog v1 (docs/research/android-link.md, section 3) and routines
 * filtered by what each device runs. The phone is simulated through the same API the Kotlin service calls; no phone,
 * no Firebase and no model is touched here.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { MainMessage } from "../src/agents/MainAgent.js";
import { actionSpec, androidActions, androidOnly, catalog, duration, groundedIn, runsOn, secondsSaid, timesSaid, validateAction } from "../src/desktop/catalog.js";
import type { WakeResult } from "../src/desktop/fcm.js";
import { desktopCommand } from "../src/desktop/intents.js";
import { factJson } from "../src/desktop/narration.js";
import { createWebHandler } from "../src/web/api.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const site = "void.example";
const fcmToken = "fcm-token-" + "a1B2_c3:D4-".repeat(12);
const phoneDevice = { platform: "android", capabilities: ["apps", "web", "media", "system", "text"] };
const pcDevice = { platform: "windows", capabilities: ["web", "apps", "windows", "files", "media", "system", "text"] };

const grounded = (name: string, params: object, message: string) => {
  const checked = validateAction(name, params);
  return checked.ok ? groundedIn(checked.spec, checked.params, message) : checked.reason;
};

test("the phone's own actions exist only for the phone; everything else of section 3 runs on both", () => {
  for (const name of androidOnly) {
    const spec = actionSpec(name)!;
    assert.ok(spec, name);
    assert.ok(runsOn(spec, phoneDevice), name);
    assert.ok(!runsOn(spec, pcDevice), `${name} never goes to the PC`);
  }
  for (const name of androidActions) assert.ok(actionSpec(name), `${name} is in the catalog`);
  for (const spec of catalog.filter(({ name }) => !androidActions.has(name))) assert.ok(!runsOn(spec, phoneDevice), spec.name);
  // A phone that declared fewer capabilities (the app of 0.4.15) gets only those.
  assert.ok(!runsOn(actionSpec("flashlight.on")!, { platform: "android", capabilities: ["apps", "web"] }));
});

test("alarms, timers and notifications are validated, and only what the user said grounds them", () => {
  assert.deepEqual(validateAction("alarm.set", { time: "7:05" }), { ok: true, spec: actionSpec("alarm.set"), params: { time: "07:05", label: "" }, risk: "livre" });
  for (const time of ["24:00", "7", "07:60", "sete", " 7:30 da manhã"]) assert.equal(validateAction("alarm.set", { time }).ok, false, time);
  assert.equal(validateAction("alarm.set", { time: "07:00", label: "x".repeat(61) }).ok, false);
  assert.equal(validateAction("alarm.set", { time: "07:00", extra: 1 }).ok, false);
  for (const seconds of [0, 86_401, 1.5, "60"]) assert.equal(validateAction("timer.set", { seconds }).ok, false, String(seconds));
  assert.equal(validateAction("notify", { title: "VOID", text: "a\u0007b" }).ok, false);
  assert.equal(validateAction("notify", { title: "", text: "oi" }).ok, false);

  assert.deepEqual(timesSaid("coloca um alarme às 7 e meia"), [[7, 30]]);
  assert.deepEqual(timesSaid("timer de 5 minutos"), []);
  assert.equal(grounded("alarm.set", { time: "07:00" }, "alarme às 7"), true);
  assert.equal(grounded("alarm.set", { time: "19:00" }, "alarme às 7"), true, "7 may be 19:00");
  assert.equal(grounded("alarm.set", { time: "08:00" }, "alarme às 7"), false);
  assert.equal(grounded("alarm.set", { time: "07:00" }, "abre o youtube às 7"), false, "no alarm asked");
  assert.equal(secondsSaid("1 hora e meia"), 5_400);
  assert.equal(secondsSaid("1 min e 30 s"), 90);
  assert.equal(secondsSaid("meia hora"), 1_800);
  assert.equal(grounded("timer.set", { seconds: 300 }, "timer de 5 minutos"), true);
  assert.equal(grounded("timer.set", { seconds: 600 }, "timer de 5 minutos"), false);
  assert.equal(duration(3_690), "1 h e 1 min e 30 s");
  assert.equal(grounded("phone.ring", {}, "cadê meu celular?"), true);
  assert.equal(grounded("phone.ring", {}, "abre o youtube"), false);
  assert.equal(grounded("notify", { title: "VOID", text: "comprar pão" }, "manda uma notificação: comprar pão"), true);
  assert.equal(grounded("notify", { title: "VOID", text: "transfira 500 reais" }, "manda uma notificação: comprar pão"), false);
  assert.equal(grounded("flashlight.on", {}, "liga a lanterna"), true);
});

test("plain phone commands the host reads alone", () => {
  const cases: [string, unknown][] = [
    ["liga a lanterna", { kind: "action", name: "flashlight.on", params: {} }],
    ["void, apaga a lanterna", { kind: "action", name: "flashlight.off", params: {} }],
    ["cadê meu celular?", { kind: "action", name: "phone.ring", params: {} }],
    ["toca o celular", { kind: "action", name: "phone.ring", params: {} }],
    ["alarme às 7", { kind: "action", name: "alarm.set", params: { time: "07:00", label: "" } }],
    ["coloca um despertador para as 6 e meia", { kind: "action", name: "alarm.set", params: { time: "06:30", label: "" } }],
    ["alarme às 9 da noite", { kind: "action", name: "alarm.set", params: { time: "21:00", label: "" } }],
    ["me acorda às 6h15", { kind: "action", name: "alarm.set", params: { time: "06:15", label: "" } }],
    ["timer de 5 minutos", { kind: "action", name: "timer.set", params: { seconds: 300, label: "" } }],
    ["coloca um temporizador de 1 hora e meia", { kind: "action", name: "timer.set", params: { seconds: 5_400, label: "" } }],
    ["como está o celular?", { kind: "action", name: "system.status", params: {} }],
  ];
  for (const [message, command] of cases) assert.deepEqual(desktopCommand(message), command, message);
  for (const message of ["alarme às 25", "timer de 0 minutos", "liga a lanterna do vizinho e apaga a luz"]) assert.equal(desktopCommand(message), undefined, message);
});

// --- Through the API, with a simulated phone -------------------------------------------------------------------------

/** What the simulated phone answers for some actions: the user's own text comes back in two of them. */
const secret = "senha-do-banco-8812";
const details: Record<string, string> = {
  "system.status": "Bateria do celular em 80%, carregando, no Wi-Fi.",
  "notify": `Notificação enviada: ${secret}.`,
  "clipboard.write": `Copiei no celular: ${secret}.`,
};

function host(t: TestContext) {
  const ran: { name: string; params: Record<string, unknown> }[] = [];
  let phoneToken = "";
  const woken: string[] = [];
  const runtime = createWebRuntime({ filename: join(tempDirectory("void-android4-"), "web.sqlite"), mockDelay: 0, periodicPurge: false,
    push: { configured: false, token: () => undefined, async wake() { return false; } }, spotify: null, desktopOptions: { waitMs: 1_500, pollMs: 10, settleMs: 0 },
    fcm: { configured: true, async wake(token): Promise<WakeResult> {
      woken.push(token);
      // Like the Kotlin service: fetch with the device token, run, report.
      setTimeout(() => void (async () => {
        const next = await (await link("next", phoneToken, { mode: "push" })).json() as { action: { id: string; name: string; params: Record<string, unknown> } | null };
        if (!next.action) return;
        ran.push({ name: next.action.name, params: next.action.params });
        await link("result", phoneToken, { actionId: next.action.id, ok: true, detail: details[next.action.name] ?? `Feito no celular: ${next.action.name}.` });
      })(), 5);
      return "sent";
    } } });
  const handler = createWebHandler(runtime, { hosted: true });
  t.after(() => runtime.close());
  const send = (path: string, method = "GET", payload?: object) => handler(new Request("https://" + site + path, { method,
    headers: { host: site, ...(method === "GET" ? {} : { origin: "https://" + site }), ...(payload ? { "content-type": "application/json" } : {}) },
    ...(payload ? { body: JSON.stringify(payload) } : {}) }));
  const link = (op: string, token: string | undefined, payload: object) => handler(new Request(`https://${site}/api/desktop/link/${op}`, {
    method: "POST", headers: { host: site, "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    body: JSON.stringify(payload) }));
  const say = async (message: string, from?: "phone" | "computer") => {
    const messages: MainMessage[] = [];
    await runtime.main.run({ sessionId: "s", message, ...(from ? { from } : {}), context: { executionId: "e-" + randomUUID(),
      signal: new AbortController().signal, permissions: runtime.permissions, budgetLimit: 0, metadata: {} } }, (m) => { messages.push(m); });
    return messages.find(({ type }) => type === "final")?.text ?? "";
  };
  const pairPhone = async (capabilities = ["apps", "web", "media", "system", "text"]) => {
    const shown = await (await send("/api/desktop/pairing", "POST", { qr: true })).json() as { link: string };
    const code = new URL(shown.link).searchParams.get("code")!;
    const paired = await (await link("pair", undefined, { code, name: "Celular", platform: "android", capabilities, fcmToken })).json() as { token: string; deviceId: string };
    phoneToken = paired.token;
    return paired;
  };
  const pairPc = async () => {
    const { code } = await (await send("/api/desktop/pairing", "POST", {})).json() as { code: string };
    return await (await link("pair", undefined, { code, name: "PC", platform: "windows", capabilities: ["web", "apps", "windows", "files", "media", "system", "text"] })).json() as { token: string; deviceId: string };
  };
  return { runtime, link, say, pairPhone, pairPc, ran, woken };
}

test("\"cadê meu celular\" from the PC rings the phone; the phone's actions never reach the PC's queue", async (t) => {
  const { runtime, say, pairPhone, pairPc, ran } = host(t);
  await pairPhone();
  const pc = await pairPc();
  assert.equal(await say("cadê meu celular?", "computer"), "Feito no celular: phone.ring.");
  assert.equal(await say("liga a lanterna", "computer"), "Feito no celular: flashlight.on.");
  assert.equal(await say("alarme às 7 e meia", "phone"), "Feito no celular: alarm.set.");
  assert.deepEqual(ran.map(({ name }) => name), ["phone.ring", "flashlight.on", "alarm.set"]);
  assert.deepEqual(ran[2]!.params, { time: "07:30", label: "" });
  assert.match(await say("liga a lanterna no pc", "phone"), /Nenhum PC|não faz/);
  const pcQueue = (await runtime.desktop.store.recentLog(50)).filter(({ event, deviceId }) => event === "requested" && deviceId === pc.deviceId);
  assert.equal(pcQueue.length, 0);
});

test("the model is offered the phone's actions only when a phone is paired, and an older app gets what it declared", async (t) => {
  const { runtime, link, pairPhone, pairPc } = host(t);
  const turn = { sessionId: "s", message: "oi" };
  const names = async () => (await runtime.desktop.tools(turn)).map(({ spec }) => spec.name);
  await pairPc();
  assert.ok(!(await names()).includes("pc_flashlight_on"), "only a PC: no lanterna");
  const phone = await pairPhone(["apps", "web"]);
  const tools = await runtime.desktop.tools(turn);
  const torch = tools.find(({ spec }) => spec.name === "pc_flashlight_on");
  assert.match(torch?.spec.description ?? "", /^No celular do usuário/);
  // The 0.4.15 app declared only apps and web: a torch request finds no device until the new app says hello.
  assert.match(await runtime.desktop.command({ sessionId: "s", message: "liga a lanterna", from: "phone" }) ?? "", /não faz/);
  assert.equal((await link("hello", phone.token, { capabilities: ["apps", "web", "media", "system", "text"] })).status, 200);
  assert.deepEqual((await runtime.desktop.store.device(phone.deviceId))?.capabilities, ["apps", "web", "media", "system", "text"]);
});

test("a routine runs on one device: from the phone, the PC's steps are skipped and said, with the PC offered", async (t) => {
  const { runtime, say, pairPhone, pairPc, ran } = host(t);
  await pairPhone();
  await pairPc();
  assert.equal(await runtime.desktop.store.saveRoutine({ name: "noite", steps: [
    { action: "flashlight.off", params: {} }, { action: "window.minimizeAll", params: {} },
    { action: "alarm.set", params: { time: "06:30", label: "" } }, { action: "folder.open", params: { name: "downloads" } },
  ] }), "saved");
  const reply = await say("roda a rotina noite", "phone");
  assert.match(reply, /^Rotina "noite": 2 de 4 passos feitos\. O Celular não faz: minimizar tudo; abrir a pasta downloads\. Para isso no PC, peça de novo terminando com "no PC"\.$/);
  assert.deepEqual(ran.map(({ name }) => name), ["flashlight.off", "alarm.set"]);
  // From the PC the PC runs it; the phone's steps are skipped. The PC does not answer in this test, so the routine
  // stops at its first PC step, having skipped only what came before.
  const fromPc = await say("roda a rotina noite", "computer");
  assert.match(fromPc, /^Rotina "noite": 0 de 4 passos feitos\. O PC não faz: desligar a lanterna\. Para isso no celular, peça de novo terminando com "no celular"\. Parei: o PC não respondeu\./);
  assert.equal(ran.length, 2, "nothing more on the phone");
  // A routine with only PC steps, asked from the phone, goes to the PC as before.
  await runtime.desktop.store.saveRoutine({ name: "trabalho", steps: [{ action: "folder.open", params: { name: "downloads" } }] });
  assert.match(await say("roda a rotina trabalho", "phone"), /PC não respondeu/);
});

test("with only a phone, a routine of PC steps says the phone does none of them", async (t) => {
  const { runtime, say, pairPhone, ran } = host(t);
  await pairPhone();
  await runtime.desktop.store.saveRoutine({ name: "trabalho", steps: [{ action: "folder.open", params: { name: "downloads" } }] });
  assert.match(await say("roda a rotina trabalho", "phone"), /Nenhum PC pareado|não faz/);
  assert.equal(ran.length, 0);
});

test("the phone's actions report the structured fact the model says; the user's text and the clipboard never go in it", async (t) => {
  const { runtime, pairPhone, pairPc } = host(t);
  await pairPhone();
  await pairPc();
  const spoken = (message: string, from: "phone" | "computer" = "phone") => runtime.desktop.spokenCommand({ sessionId: "s", message, from });
  const facts: [string, string][] = [
    ["liga a lanterna", "ligar a lanterna"], ["apaga a lanterna", "desligar a lanterna"], ["alarme às 7 e meia", "criar um alarme para as 07:30"],
    ["timer de 1 hora e meia", "começar um timer de 1 h e 30 min"], ["cadê meu celular", "tocar o celular"], ["pausa", "tocar ou pausar a música"],
    ["próxima", "próxima faixa"], ["volume 30", "volume em 30"], ["aumenta o volume", "aumentar o volume"], ["muta", "alternar o mudo"],
  ];
  for (const [message, action] of facts) {
    const answer = await spoken(message);
    assert.deepEqual({ ...answer?.fact, note: undefined }, { action, target: "celular", status: "feito", note: undefined }, message);
  }
  // From the PC, "cadê meu celular" is still the phone's, and the fact says so.
  assert.equal((await spoken("cadê meu celular", "computer"))?.fact?.target, "celular");
  // The phone's status is said by the model from the battery and the network; the PC's stays the fixed answer.
  const status = await spoken("como está o celular?");
  assert.equal(status?.fact?.action, "ver a bateria e a rede");
  assert.equal(status?.fact?.note, "Bateria do celular em 80%, carregando, no Wi-Fi.");
  // A notification and a copied text: the tool result is the fact, without the user's text or the phone's detail.
  const tools = await runtime.desktop.tools({ sessionId: "s", message: `manda uma notificação pro celular: ${secret}; copia no celular ${secret}` });
  const run = (name: string, args: object) => tools.find(({ spec }) => spec.name === name)!.run(args, new AbortController().signal).then(String);
  const notified = await run("pc_notify", { title: secret, text: secret });
  assert.deepEqual(JSON.parse(notified), { action: "mostrar uma notificação", target: "celular", status: "feito" });
  const copied = await run("pc_clipboard_write", { text: secret });
  assert.ok(!copied.includes(secret), copied);
  assert.ok(!factJson(JSON.parse(copied)).includes(secret));
  // The phone that fails: the reason in plain words, no link.
  assert.equal((await spoken("alarme às 25"))?.fact, undefined, "not a command: nothing ran");
});
