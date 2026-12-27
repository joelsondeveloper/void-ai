/**
 * Void Link for Android, stage 2 (server): the android platform in the device contract, pairing by QR, the Firebase
 * token of the app, the content-free FCM wake signal (a fake Google, nothing leaves the process) and the rule of which
 * device acts (docs/research/android-link.md, section 2). No phone, no Firebase and no model is touched here.
 */
import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync, randomUUID } from "node:crypto";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { actionSpec, runsOn } from "../src/desktop/catalog.js";
import type { Device } from "../src/desktop/DesktopStore.js";
import { createFcm, type Fcm, fcmScope, parseServiceAccount, serviceJwt, type WakeResult } from "../src/desktop/fcm.js";
import { desktopCommand } from "../src/desktop/intents.js";
import { qrRows } from "../src/desktop/pairingQr.js";
import { chooseDevice, saidPlace } from "../src/desktop/targets.js";
import type { MainMessage } from "../src/agents/MainAgent.js";
import { createWebHandler } from "../src/web/api.js";
import type { Snapshot } from "../src/web/contracts.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const site = "void.example";
const phoneUa = "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";
const pcUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";
const fcmToken = "fcm-token-" + "a1B2_c3:D4-".repeat(12);

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = { type: "service_account", project_id: "void-teste-123", client_email: "void-fcm@void-teste-123.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), token_uri: "https://oauth2.googleapis.com/token" };
const accountBase64 = Buffer.from(JSON.stringify(account)).toString("base64");

/** A fake Google: the OAuth token endpoint and FCM's send, answering what the test asks. */
function fakeGoogle(sends: (number | { status: number; body: unknown })[] = []) {
  const calls: { url: string; body: string; auth: string | null }[] = [];
  let tokens = 0;
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? init.body : String(init?.body ?? "");
    calls.push({ url, body, auth: new Headers(init?.headers).get("authorization") });
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: `ya29.acesso-${++tokens}`, expires_in: 3599 });
    const next = sends.shift() ?? 200;
    const { status, body: answer } = typeof next === "number" ? { status: next, body: next === 200 ? { name: "projects/x/messages/1" } : {} } : next;
    return Response.json(answer, { status });
  };
  return { fetcher, calls, tokenCalls: () => calls.filter(({ url }) => url.includes("oauth2")).length };
}

// --- FCM ------------------------------------------------------------------------------------------------------

test("the service account is read from base64 or JSON; anything else leaves the phone without push, saying so without the value", () => {
  assert.equal(parseServiceAccount(accountBase64)?.projectId, "void-teste-123");
  assert.equal(parseServiceAccount(JSON.stringify(account))?.clientEmail, account.client_email);
  for (const value of [undefined, "", "nao-e-json", Buffer.from("{}").toString("base64"),
    JSON.stringify({ ...account, type: "authorized_user" }), JSON.stringify({ ...account, token_uri: "https://evil.example/token" })]) {
    assert.equal(parseServiceAccount(value), undefined, String(value));
  }
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (line: string) => { warnings.push(line); };
  try { assert.equal(createFcm("nao-e-uma-conta").configured, false); } finally { console.warn = original; }
  assert.equal(warnings.length, 1);
  assert.ok(!warnings[0]!.includes("nao-e-uma-conta"));
});

test("the JWT is RS256 with only the FCM scope, and the key that signed it verifies it", () => {
  const jwt = serviceJwt(parseServiceAccount(accountBase64)!, 1_800_000_000_000);
  const [header, claims, signature] = jwt.split(".") as [string, string, string];
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "RS256", typ: "JWT" });
  const body = JSON.parse(Buffer.from(claims, "base64url").toString()) as Record<string, unknown>;
  assert.deepEqual(body, { iss: account.client_email, scope: fcmScope, aud: account.token_uri, iat: 1_800_000_000, exp: 1_800_003_600 });
  assert.ok(createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, signature, "base64url"));
});

test("the wake is data only, high priority, 30 s, with no content; the access token is reused until it expires", async () => {
  const google = fakeGoogle();
  let now = 1_800_000_000_000;
  const fcm = createFcm(accountBase64, google.fetcher, () => now);
  assert.equal(await fcm.wake(fcmToken), "sent");
  assert.equal(await fcm.wake(fcmToken), "sent");
  assert.equal(google.tokenCalls(), 1, "one access token for both");
  const send = google.calls.find(({ url }) => url.includes("fcm.googleapis.com"))!;
  assert.equal(send.url, "https://fcm.googleapis.com/v1/projects/void-teste-123/messages:send");
  assert.equal(send.auth, "Bearer ya29.acesso-1");
  assert.deepEqual(JSON.parse(send.body), { message: { token: fcmToken, data: { wake: "1" }, android: { priority: "HIGH", ttl: "30s" } } });
  // The secretary's: still no content. Urgent only when the phone is about to show something; kept for a day, one at a time.
  for (const [soon, priority] of [[false, "NORMAL"], [true, "HIGH"]] as const) {
    await fcm.wake(fcmToken, { soon });
    assert.deepEqual(JSON.parse(google.calls.at(-1)!.body), { message: { token: fcmToken, data: { wake: "secretary" }, android: { priority, ttl: "86400s", collapse_key: "secretary" } } });
  }
  const grant = new URLSearchParams(google.calls[0]!.body);
  assert.equal(grant.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  now += 3_600_000;
  assert.equal(await fcm.wake(fcmToken), "sent");
  assert.equal(google.tokenCalls(), 2, "expired: a new access token");
});

test("a dead token is 'gone', a refused access token is renewed once, and nothing throws or prints the token", async () => {
  const errors: string[] = [];
  const original = console.error;
  console.error = (line: string) => { errors.push(line); };
  try {
    const cases: [ (number | { status: number; body: unknown })[], WakeResult ][] = [
      [[{ status: 404, body: { error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } } }], "gone"],
      [[{ status: 400, body: { error: { status: "INVALID_ARGUMENT" } } }], "gone"],
      [[429], "failed"],
      [[503], "failed"],
      [[401, 200], "sent"],
    ];
    for (const [sends, expected] of cases) {
      const google = fakeGoogle([...sends]);
      assert.equal(await createFcm(accountBase64, google.fetcher).wake(fcmToken), expected, JSON.stringify(sends));
      if (sends[0] === 401) assert.equal(google.tokenCalls(), 2);
    }
    const broken = createFcm(accountBase64, async () => { throw new TypeError("fetch failed"); });
    assert.equal(await broken.wake(fcmToken), "failed");
    assert.equal(await createFcm(accountBase64, fakeGoogle().fetcher).wake("curto"), "gone");
    assert.equal(await createFcm(undefined).wake(fcmToken), "unconfigured");
  } finally { console.error = original; }
  assert.ok(errors.length > 0);
  assert.ok(errors.every((line) => !line.includes(fcmToken) && !line.includes("PRIVATE")), errors.join("\n"));
});

// --- Which device acts -------------------------------------------------------------------------------------------

function device(id: string, platform: "windows" | "android", extra: Partial<Device> = {}): Device {
  return { id, name: platform === "android" ? `Celular ${id}` : `PC ${id}`, platform, channel: "voidlink-" + id, createdAt: 1, lastSeenAt: null,
    mode: null, paused: false, linkPaused: false, pushReady: true, secretary: false,
    capabilities: platform === "android" ? ["apps", "web", "media", "system", "text"] : ["web", "apps", "files", "media", "system", "text", "windows"],
    ...extra };
}

test("the words that name a device are found at the start or the end and taken out of the command", () => {
  assert.deepEqual(saidPlace("abre o youtube no celular"), { message: "abre o youtube", place: "phone" });
  assert.deepEqual(saidPlace("abre o VS Code no PC."), { message: "abre o VS Code", place: "computer" });
  assert.deepEqual(saidPlace("void, no celular abre o youtube"), { message: "void, abre o youtube", place: "phone" });
  assert.deepEqual(saidPlace("abre o youtube pelo meu telefone"), { message: "abre o youtube", place: "phone" });
  const named = saidPlace("abre o youtube no celular b", [device("a", "android"), device("b", "android")]);
  assert.deepEqual(named, { message: "abre o youtube", place: "phone", deviceId: "b" });
  for (const message of ["pesquisa lofi no youtube", "abre o chrome no github", "abre o youtube", "o pc no celular é melhor?"]) {
    assert.equal(saidPlace(message).place, undefined, message);
  }
});

test("the device spoken from acts; the message's words win; a kind with nothing able leaves the other; two phones ask", () => {
  const open = actionSpec("app.open")!, folder = actionSpec("folder.open")!, close = actionSpec("app.close")!;
  const pc = device("pc", "windows"), phone = device("cel", "android");
  const pick = (spec = open, devices = [pc, phone], asked: Parameters<typeof chooseDevice>[2] = {}) => {
    const choice = chooseDevice(spec, devices, asked);
    return "reply" in choice ? choice.reply : choice.device.id;
  };
  assert.equal(pick(open, [pc, phone], { from: "phone" }), "cel");
  assert.equal(pick(open, [pc, phone], { from: "computer" }), "pc");
  assert.equal(pick(open, [pc, phone], {}), "pc", "unknown origin: the PC, as before");
  assert.equal(pick(open, [pc, phone], { from: "phone", place: "computer" }), "pc");
  assert.equal(pick(open, [pc, phone], { from: "computer", place: "phone" }), "cel");
  assert.equal(pick(open, [pc], { from: "phone" }), "pc", "no phone paired: the PC, as before Android");
  assert.equal(pick(open, [phone], { from: "computer" }), "cel", "no PC paired: the phone");
  assert.equal(pick(folder, [pc, phone], { from: "phone" }), "pc", "the phone does not open folders: the PC");
  assert.match(pick(close, [pc, phone], { place: "phone" }), /Celular cel ainda não faz isso/);
  assert.match(pick(open, [pc], { place: "phone" }), /Nenhum celular pareado.*Parear celular/);
  assert.match(pick(open, [phone], { place: "computer" }), /Nenhum PC pareado/);
  assert.match(pick(open, [pc, phone, device("b", "android")], { from: "phone" }), /mais de um celular.*"Celular cel" e "Celular b"/);
  assert.equal(pick(open, [pc, phone, device("b", "android")], { from: "phone", deviceId: "b" }), "b");
  const choice = chooseDevice(open, [pc, phone], { from: "phone" });
  assert.ok(!("reply" in choice) && choice.other?.id === "pc", "the PC is the offer if the phone cannot");
  // What the Android app runs: the v1 list only, whatever capabilities it declares.
  assert.equal(runsOn(actionSpec("web.open")!, phone), true);
  assert.equal(runsOn(actionSpec("keyboard.type")!, { ...phone, capabilities: ["text"] }), false);
  assert.equal(runsOn(actionSpec("system.shutdown")!, { ...phone, capabilities: ["system"] }), false);
});

test("\"pareia o celular\" points to the QR in the Painel", () => {
  assert.deepEqual(desktopCommand("pareia o celular"), { kind: "pairPhone" });
  assert.deepEqual(desktopCommand("void, conecta meu telefone"), { kind: "pairPhone" });
  assert.deepEqual(desktopCommand("pareia o PC"), { kind: "pair" });
});

// --- API, pairing by QR and the whole path ---------------------------------------------------------------------

/** A fake FCM whose wake makes the simulated phone fetch its action and report it, as the Kotlin service will. */
function fakeFcm(onWake: (token: string) => Promise<WakeResult>, configured = true): Fcm & { woken: string[] } {
  const woken: string[] = [];
  return { configured, woken, async wake(token) { woken.push(token); return onWake(token); } };
}

function host(t: TestContext, fcm: Fcm) {
  const runtime = createWebRuntime({ filename: join(tempDirectory("void-android-"), "web.sqlite"), mockDelay: 0, periodicPurge: false,
    push: { configured: false, token: () => undefined, async wake() { return false; } }, fcm, spotify: null, desktopOptions: { waitMs: 1_500, pollMs: 10 } });
  const handler = createWebHandler(runtime, { hosted: true });
  t.after(() => runtime.close());
  const send = (path: string, method = "GET", payload?: object, headers: Record<string, string> = {}) =>
    handler(new Request("https://" + site + path, { method, headers: { host: site, ...(method === "GET" ? {} : { origin: "https://" + site }),
      ...(payload ? { "content-type": "application/json" } : {}), ...headers }, ...(payload ? { body: JSON.stringify(payload) } : {}) }));
  const link = (op: string, token: string | undefined, payload: object) => handler(new Request(`https://${site}/api/desktop/link/${op}`, {
    method: "POST", headers: { host: site, "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    body: JSON.stringify(payload) }));
  const say = async (message: string, from?: "phone" | "computer") => {
    const messages: MainMessage[] = [];
    await runtime.main.run({ sessionId: "s", message, ...(from ? { from } : {}), context: { executionId: "e-" + randomUUID(),
      signal: new AbortController().signal, permissions: runtime.permissions, budgetLimit: 0, metadata: {} } }, (m) => { messages.push(m); });
    return messages.find(({ type }) => type === "final")?.text ?? "";
  };
  return { runtime, send, link, say };
}

async function pairByQr(send: ReturnType<typeof host>["send"], link: ReturnType<typeof host>["link"], extra: object = {}) {
  const shown = await (await send("/api/desktop/pairing", "POST", { qr: true })).json() as { link: string; qr: string[]; expiresAt: number };
  const url = new URL(shown.link);
  assert.equal(url.protocol, "voidlink:");
  assert.equal(url.searchParams.get("server"), "https://" + site);
  const code = url.searchParams.get("code")!;
  assert.match(code, /^[A-Za-z0-9_-]{32}$/);
  assert.deepEqual(shown.qr, qrRows(shown.link), "the QR holds exactly the link");
  const response = await link("pair", undefined, { code, name: "Celular", platform: "android", capabilities: ["apps", "web"], ...extra });
  assert.equal(response.status, 200);
  return { ...await response.json() as { token: string; deviceId: string }, code };
}

test("pairing by QR: a single-use code of 32 characters, android capabilities only, and the Firebase token kept apart", async (t) => {
  const { runtime, send, link } = host(t, fakeFcm(async () => "sent"));
  // Only Android's capabilities, and the Firebase token is the phone's alone.
  for (const body of [{ capabilities: ["windows"] }, { capabilities: ["files"] }, { fcmToken: "x" }, { extra: 1 }]) {
    const shown = await (await send("/api/desktop/pairing", "POST", { qr: true })).json() as { link: string };
    const code = new URL(shown.link).searchParams.get("code")!;
    const response = await link("pair", undefined, { code, name: "Celular", platform: "android", capabilities: ["apps"], ...body });
    assert.equal(response.status, 400, JSON.stringify(body));
  }
  assert.equal((await send("/api/desktop/pairing", "POST", { qr: "sim" })).status, 400);
  const { token, deviceId, code } = await pairByQr(send, link, { fcmToken });
  assert.equal((await link("pair", undefined, { code, name: "Outro", platform: "android", capabilities: ["apps"] })).status, 401, "used once");
  assert.equal(await runtime.desktop.store.fcmToken(deviceId), fcmToken);
  const listed = await (await send("/api/desktop/devices")).json() as { devices: Record<string, unknown>[] };
  assert.equal(listed.devices[0]?.platform, "android");
  assert.equal(listed.devices[0]?.pushReady, true);
  assert.ok(!JSON.stringify(listed).includes(fcmToken), "the token never leaves the store");
  // Firebase renews the token: the app sends the new one.
  const renewed = fcmToken.replace("fcm-token", "fcm-renew");
  assert.equal((await link("fcm", token, { token: renewed })).status, 200);
  assert.equal(await runtime.desktop.store.fcmToken(deviceId), renewed);
  assert.equal((await link("fcm", token, { token: "curto" })).status, 400);
  assert.equal((await link("fcm", undefined, { token: renewed })).status, 401);
  const log = await runtime.desktop.store.recentLog();
  assert.ok(!JSON.stringify(log).includes("fcm-"), "no token in the log");
  // A PC never registers a Firebase token.
  const { code: digits } = await (await send("/api/desktop/pairing", "POST", {})).json() as { code: string };
  const pc = await (await link("pair", undefined, { code: digits, name: "PC", platform: "windows", capabilities: ["web"] })).json() as { token: string };
  assert.equal((await link("fcm", pc.token, { token: renewed })).status, 400);
  // Revoking forgets the Firebase token too.
  assert.equal((await send(`/api/desktop/devices/${deviceId}`, "DELETE")).status, 200);
  assert.equal(await runtime.desktop.store.fcmToken(deviceId), undefined);
});

test("from the phone the phone acts, from the PC the PC; the FCM wake carries nothing and the phone fetches its action", async (t) => {
  let phoneToken = "";
  const ran: { device: string; name: string; params: Record<string, unknown> }[] = [];
  let answer: (token: string) => Promise<WakeResult> = async () => "sent";
  const fcm = fakeFcm((token) => answer(token));
  const { runtime, send, link, say } = host(t, fcm);
  // The simulated phone: on the wake, fetch the action with its device token and report it, like the Kotlin service.
  answer = async () => {
    setTimeout(() => void (async () => {
      const next = await (await link("next", phoneToken, { mode: "push" })).json() as { action: { id: string; name: string; params: Record<string, unknown> } | null };
      if (!next.action) return;
      ran.push({ device: "phone", name: next.action.name, params: next.action.params });
      await link("result", phoneToken, { actionId: next.action.id, ok: true, detail: "Abri no celular." });
    })(), 5);
    return "sent";
  };
  const phone = await pairByQr(send, link, { fcmToken });
  phoneToken = phone.token;
  const { code } = await (await send("/api/desktop/pairing", "POST", {})).json() as { code: string };
  const pc = await (await link("pair", undefined, { code, name: "PC do quarto", platform: "windows", capabilities: ["web", "apps", "files"] })).json() as { deviceId: string };

  assert.equal(await say("abre o youtube", "phone"), "Abri no celular.");
  assert.deepEqual(ran, [{ device: "phone", name: "web.open", params: { url: "https://www.youtube.com/" } }]);
  assert.deepEqual(fcm.woken, [fcmToken], "the wake goes to the phone's token");
  // From the PC, or "no PC" from the phone: the PC's queue, and no wake for the phone.
  assert.match(await say("abre o youtube", "computer"), /PC do quarto não respondeu/);
  assert.match(await say("abre o youtube no pc", "phone"), /PC do quarto não respondeu.*"no celular"/);
  assert.equal(fcm.woken.length, 1);
  const queued = (await runtime.desktop.store.recentLog(50)).filter(({ event, deviceId }) => event === "requested" && deviceId === pc.deviceId);
  assert.equal(queued.length, 2);
  // "no celular" from the PC: the phone.
  assert.equal(await say("abre o youtube no celular", "computer"), "Abri no celular.");
  // A folder is the PC's, even from the phone.
  assert.match(await say("abre a pasta downloads", "phone"), /PC do quarto não respondeu/);
  assert.equal(await say("pareia o celular"), "Para parear o celular, abra o Painel de controle → Avançado → Parear celular e leia o QR com o app Void Link.");
});

test("a phone that cannot be woken is told, with the PC offered, and nothing runs later; a dead token is forgotten", async (t) => {
  let result: WakeResult = "gone";
  const fcm = fakeFcm(async () => result);
  const { runtime, send, link, say } = host(t, fcm);
  const phone = await pairByQr(send, link, { fcmToken });
  const { code } = await (await send("/api/desktop/pairing", "POST", {})).json() as { code: string };
  await link("pair", undefined, { code, name: "PC", platform: "windows", capabilities: ["web", "apps"] });
  const reply = await say("abre o youtube", "phone");
  assert.match(reply, /Não consegui avisar o Celular.*"no PC"/);
  assert.equal(await runtime.desktop.store.fcmToken(phone.deviceId), undefined, "FCM said the token is dead");
  const next = await (await link("next", phone.token, {})).json() as { action: unknown };
  assert.equal(next.action, null, "withdrawn: it never runs later");
  // Without a token the phone is not woken at all, and the user hears why.
  assert.match(await say("abre o youtube", "phone"), /não registrou o aviso do Firebase.*"no PC"/);
  assert.equal(fcm.woken.length, 1);
  // The app paused on the phone: said, and the PC offered.
  result = "sent";
  await link("fcm", phone.token, { token: fcmToken });
  await link("next", phone.token, { paused: true });
  assert.match(await say("abre o youtube", "phone"), /Void Link do Celular está pausado.*"no PC"/);
});

test("the page tells the server which kind of device it is: Chromium's hint first, then the user agent", async (t) => {
  const fcm = fakeFcm(async () => "sent");
  const { runtime, send, link } = host(t, fcm);
  const phone = await pairByQr(send, link, { fcmToken });
  const { code } = await (await send("/api/desktop/pairing", "POST", {})).json() as { code: string };
  const pc = await (await link("pair", undefined, { code, name: "PC", platform: "windows", capabilities: ["web", "apps"] })).json() as { deviceId: string };
  const target = async (headers: Record<string, string>) => {
    const { id: sessionId } = await (await send("/api/sessions", "POST", {})).json() as { id: string };
    const path = "/api/sessions/" + sessionId;
    assert.equal((await send(path + "/messages", "POST", { id: randomUUID(), message: "abre o youtube", effort: "auto" }, headers)).status, 202);
    for (let i = 0; i < 300; i++) {
      const snapshot = await (await send(path)).json() as Snapshot;
      if (!snapshot.active && snapshot.turns[0]?.response) break;
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
    const requested = (await runtime.desktop.store.recentLog(5)).find(({ event }) => event === "requested");
    return requested?.deviceId === phone.deviceId ? "phone" : requested?.deviceId === pc.deviceId ? "pc" : "none";
  };
  assert.equal(await target({ "user-agent": phoneUa }), "phone");
  assert.equal(await target({ "user-agent": pcUa }), "pc");
  assert.equal(await target({ "user-agent": phoneUa, "sec-ch-ua-mobile": "?0" }), "pc", "the hint wins");
  assert.equal(await target({ "user-agent": pcUa, "sec-ch-ua-mobile": "?1" }), "phone");
});
