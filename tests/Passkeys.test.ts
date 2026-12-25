/** Passkeys, the open sessions and the access log (docs/research/passkeys.md, Phase 1), with a device in software. */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createWebHandler } from "../src/web/api.js";
import { attempts, challenges, deviceLabel, hashPassword, SqlAuthStore } from "../src/web/auth.js";
import { androidCertificate, androidOrigin, passkeyName, passkeySettings } from "../src/web/passkeys.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { SqliteDatabase } from "../src/storage/sqlite.js";
import { Authenticator, type Ceremony } from "./support/authenticator.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const site = "void.example", origin = "https://" + site;
const password = "uma senha bem comprida";
const sessionSecret = "segredo-de-sessao-usado-apenas-nos-testes-0001";
const passwordHash = await hashPassword(password);
const phoneAgent = "Mozilla/5.0 (Linux; Android 17; wv) Chrome/159.0 Mobile Safari/537.36 VoidApp/0.4.33";

type Options = { challenge: string } & Record<string, unknown>;

function host(t: TestContext, { filename = join(tempDirectory("void-passkeys-"), "web.sqlite"), hash = passwordHash, enabled = true } = {}) {
  const runtime = createWebRuntime({ filename, mockDelay: 0, periodicPurge: false });
  const handler = createWebHandler(runtime, { hosted: true, auth: { passwordHash: hash, sessionSecret }, cronSecret: "segredo-do-cron",
    ...(enabled ? { passkeys: passkeySettings({ VOID_PASSKEY_HOST: site } as unknown as NodeJS.ProcessEnv, true, 0)! } : {}) });
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await runtime.close(); } };
  t.after(close);
  const send = (path: string, method = "GET", payload?: object, headers: Record<string, string> = {}) =>
    handler(new Request(origin + path, {
      method, headers: { host: site, ...(method === "GET" ? {} : { origin }), ...(payload ? { "content-type": "application/json" } : {}), ...headers },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    }));
  const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0]!;
  async function signIn(headers: Record<string, string> = {}) {
    const response = await send("/api/auth/login", "POST", { password }, headers);
    assert.equal(response.status, 200);
    return cookieOf(response);
  }
  async function options(path: string, payload: object, headers: Record<string, string> = {}) {
    const response = await send(path, "POST", payload, headers);
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json() as { options: Options }).options;
  }
  const loginOptions = (headers: Record<string, string> = {}) => options("/api/auth/passkey/options", {}, headers);
  async function register(cookie: string, device: Authenticator, name = "Celular", change: Partial<Ceremony> = {}) {
    const { challenge } = await options("/api/auth/passkeys/options", { password }, { cookie });
    return send("/api/auth/passkeys", "POST", { name, response: device.create({ origin, host: site, challenge, ...change }) }, { cookie });
  }
  async function enter(device: Authenticator, change: Partial<Ceremony> = {}, headers: Record<string, string> = {}) {
    const { challenge } = await loginOptions(headers);
    return send("/api/auth/passkey/login", "POST", { response: device.get({ origin, host: site, challenge, ...change }) }, headers);
  }
  const read = async <T>(path: string, cookie: string) => {
    const response = await send(path, "GET", undefined, { cookie });
    assert.equal(response.status, 200, path);
    return await response.json() as T;
  };
  const opens = async (cookie: string) => (await send("/api/sessions", "GET", undefined, { cookie })).status === 200;
  return { runtime, filename, send, signIn, options, loginOptions, register, enter, read, opens, cookieOf, close };
}

const code = async (response: Response) => (await response.json() as { error: { code: string } }).error.code;

test("a device registered with the password signs in without it, as Android and as Windows Hello", async (t) => {
  const { signIn, register, enter, read, opens, cookieOf } = host(t);
  const cookie = await signIn();
  for (const [kind, name, synced] of [["ES256", "Celular", true], ["RS256", "PC do escritório", false]] as const) {
    const device = new Authenticator(kind);
    const added = await register(cookie, device, name, { synced });
    assert.equal(added.status, 201, await added.clone().text());
    const entered = await enter(device, { synced });
    assert.equal(entered.status, 200, await entered.clone().text());
    assert.match(entered.headers.get("set-cookie")!, /^__Host-void_session=v2\.\d+\.[\w-]+\.[\w-]+; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000$/);
    assert.equal(await opens(cookieOf(entered)), true);
  }
  const { available, passkeys } = await read<{ available: boolean; passkeys: { name: string; synced: boolean; lastUsedAt: number | null }[] }>("/api/auth/passkeys", cookie);
  assert.equal(available, true);
  assert.deepEqual(passkeys.map(({ name, synced }) => [name, synced]), [["Celular", true], ["PC do escritório", false]]);
  assert.ok(passkeys.every((passkey) => passkey.lastUsedAt && !("publicKey" in passkey)));
});

test("the Android app signs with its own identity: this APK's, and no other", async (t) => {
  assert.equal(androidOrigin, "android:apk-key-hash:6mBRV_-mDB0G0YU33WJR8qGRt-88gdZNEgEC6f-KRCI");
  const [link] = JSON.parse(readFileSync("web/public/.well-known/assetlinks.json", "utf8"));
  assert.deepEqual(link.target, { namespace: "android_app", package_name: "com.voidai.link", sha256_cert_fingerprints: [androidCertificate] });
  assert.ok(readFileSync("android-link/android/app/build.gradle", "utf8").includes('applicationId "com.voidai.link"'));
  assert.ok(link.relation.includes("delegate_permission/common.get_login_creds"));
  const { signIn, register, enter } = host(t);
  const cookie = await signIn(), device = new Authenticator();
  const other = "android:apk-key-hash:" + Buffer.alloc(32, 7).toString("base64url");
  assert.equal((await register(cookie, new Authenticator(), "Outro app", { origin: other })).status, 400);
  assert.equal((await register(cookie, device, "Celular", { origin: androidOrigin, synced: true })).status, 201);
  assert.equal((await enter(device, { origin: other })).status, 401);
  assert.equal((await enter(device, { origin: androidOrigin })).status, 200);
  assert.equal((await enter(device)).status, 200, "the same passkey in the phone's Chrome");
});

test("the options ask for a verified user on this domain, and tell nobody which passkeys exist", async (t) => {
  const { signIn, register, loginOptions, options } = host(t);
  const before = await loginOptions();
  const cookie = await signIn(), device = new Authenticator();
  await register(cookie, device);
  const after = await loginOptions();
  assert.notEqual(before.challenge, after.challenge);
  assert.equal(Buffer.from(after.challenge, "base64url").length, 32);
  assert.deepEqual({ ...after, challenge: "" }, { ...before, challenge: "" });
  assert.deepEqual([after.rpId, after.userVerification], [site, "required"]);
  const creating = await options("/api/auth/passkeys/options", { password }, { cookie });
  assert.deepEqual((creating.excludeCredentials as { id: string }[]).map(({ id }) => id), [device.id]);
  assert.equal(creating.attestation, "none");
  const selection = creating.authenticatorSelection as Record<string, unknown>;
  assert.deepEqual([selection.residentKey, selection.userVerification, selection.authenticatorAttachment], ["required", "required", "platform"]);
});

test("registering needs a session, the password again, and the very session that gave it", async (t) => {
  const { send, signIn, options } = host(t);
  assert.equal((await send("/api/auth/passkeys/options", "POST", { password })).status, 401);
  const cookie = await signIn(), other = await signIn(), device = new Authenticator();
  for (const payload of [{}, { password: "" }, { password, extra: 1 }]) {
    assert.equal((await send("/api/auth/passkeys/options", "POST", payload, { cookie })).status, 400);
  }
  const wrong = await send("/api/auth/passkeys/options", "POST", { password: "senha errada!" }, { cookie });
  assert.equal(wrong.status, 403, "not 401: the page would take it as signed out");
  assert.equal(await code(wrong), "wrong_password");
  const { challenge } = await options("/api/auth/passkeys/options", { password }, { cookie });
  const response = device.create({ origin, host: site, challenge });
  assert.equal((await send("/api/auth/passkeys", "POST", { name: "Celular", response }, { cookie: other })).status, 400);
  assert.equal((await send("/api/auth/passkeys", "POST", { name: "Celular", response }, { cookie })).status, 400, "the challenge was spent");
});

test("the password asked when registering counts against guessing, together with the sign-in", async (t) => {
  const { send, signIn } = host(t);
  const cookie = await signIn();
  for (let attempt = 0; attempt < attempts.free; attempt++) {
    assert.equal((await send("/api/auth/passkeys/options", "POST", { password: "senha errada!" }, { cookie })).status, 403);
  }
  assert.equal((await send("/api/auth/passkeys/options", "POST", { password }, { cookie })).status, 429);
  assert.equal((await send("/api/auth/login", "POST", { password })).status, 429);
});

test("a registration with another origin, domain, type or without the user's verification is refused", async (t) => {
  const { signIn, register, read } = host(t);
  const cookie = await signIn();
  for (const change of [{ origin: "https://outro.example" }, { origin: "http://void.example" }, { host: "outro.example" },
    { verified: false }, { type: "webauthn.get" }, { challenge: Buffer.alloc(32).toString("base64url") }]) {
    const refused = await register(cookie, new Authenticator(), "Celular", change);
    assert.equal(refused.status, 400, JSON.stringify(change));
    assert.equal(await code(refused), "passkey_refused");
  }
  assert.deepEqual((await read<{ passkeys: unknown[] }>("/api/auth/passkeys", cookie)).passkeys, []);
});

test("a sign-in with another origin, domain, type, key or without the user's verification is refused", async (t) => {
  const { send, signIn, register, enter, loginOptions } = host(t);
  const device = new Authenticator();
  await register(await signIn(), device);
  let last = 0;
  // Each from its own address: the wait has its own test.
  const from = () => ({ "x-real-ip": "203.0.113." + ++last });
  for (const change of [{ origin: "https://outro.example" }, { host: "outro.example" }, { verified: false }, { type: "webauthn.create" },
    { challenge: Buffer.alloc(32).toString("base64url") }]) {
    const refused = await enter(device, change, from());
    assert.equal(refused.status, 401, JSON.stringify(change));
    assert.equal(await code(refused), "passkey_refused");
    assert.equal(refused.headers.get("set-cookie"), null);
  }
  assert.equal((await enter(new Authenticator(), {}, from())).status, 401, "a device never registered");
  const { challenge } = await loginOptions();
  const stranger = { ...new Authenticator().get({ origin, host: site, challenge }), id: device.id, rawId: device.id };
  assert.equal((await send("/api/auth/passkey/login", "POST", { response: stranger }, from())).status, 401, "another key under a known id");
  for (const response of [{}, { id: device.id }, { id: device.id, response: { clientDataJSON: "não é base64" } }, { id: 1, response: null }]) {
    assert.equal((await send("/api/auth/passkey/login", "POST", { response }, from())).status, 401);
  }
  assert.equal((await send("/api/auth/passkey/login", "POST", {}, from())).status, 400);
  assert.equal((await enter(device, {}, from())).status, 200);
});

test("a signature is good once, also when sent twice at the same time, and not for registering", async (t) => {
  const { send, signIn, register, loginOptions } = host(t);
  const cookie = await signIn(), device = new Authenticator();
  await register(cookie, device);
  const { challenge } = await loginOptions();
  const payload = { response: device.get({ origin, host: site, challenge }) };
  const statuses = (await Promise.all([1, 2, 3].map(() => send("/api/auth/passkey/login", "POST", payload)))).map(({ status }) => status);
  assert.deepEqual(statuses.sort(), [200, 401, 401]);
  const { challenge: forLogin } = await loginOptions();
  const crossed = await send("/api/auth/passkeys", "POST", { name: "Outro", response: new Authenticator().create({ origin, host: site, challenge: forLogin }) }, { cookie });
  assert.equal(crossed.status, 400);
});

test("a counter that does not go up means a copied key: refused; one always at zero is normal", async (t) => {
  const { signIn, register, enter } = host(t);
  const cookie = await signIn(), device = new Authenticator(), zero = new Authenticator();
  await register(cookie, device, "Com contador", { counter: 5 });
  await register(cookie, zero, "Sem contador");
  assert.equal((await enter(device, { counter: 6 })).status, 200);
  assert.equal((await enter(device, { counter: 6 })).status, 401);
  assert.equal((await enter(device, { counter: 0 })).status, 401);
  assert.equal((await enter(device, { counter: 7 })).status, 200);
  assert.equal((await enter(zero)).status, 200);
  assert.equal((await enter(zero)).status, 200);
});

test("removing a passkey ends the sessions it opened, at once, and only those", async (t) => {
  const { send, signIn, register, enter, opens, cookieOf } = host(t);
  const cookie = await signIn(), lost = new Authenticator(), kept = new Authenticator();
  await register(cookie, lost, "Perdido");
  await register(cookie, kept, "PC");
  const thief = cookieOf(await enter(lost)), mine = cookieOf(await enter(kept));
  assert.equal((await send("/api/auth/passkeys/" + lost.id, "DELETE")).status, 401);
  assert.equal((await send("/api/auth/passkeys/" + lost.id, "DELETE", undefined, { cookie: mine })).status, 200);
  assert.deepEqual([await opens(thief), await opens(mine), await opens(cookie)], [false, true, true]);
  assert.equal((await enter(lost)).status, 401);
  assert.equal((await send("/api/auth/passkeys/" + lost.id, "DELETE", undefined, { cookie: mine })).status, 404);
  assert.equal((await register(cookie, kept)).status, 409, "already registered");
});

test("changing the password turns every passkey and session off", async (t) => {
  const first = host(t);
  const cookie = await first.signIn(), device = new Authenticator();
  await first.register(cookie, device);
  await first.close();
  const changed = "outra senha comprida";
  const second = host(t, { filename: first.filename, hash: await hashPassword(changed) });
  assert.equal(await second.opens(cookie), false);
  assert.equal((await second.enter(device)).status, 401);
  const entered = await second.send("/api/auth/login", "POST", { password: changed });
  const fresh = second.cookieOf(entered);
  assert.deepEqual((await second.read<{ passkeys: unknown[] }>("/api/auth/passkeys", fresh)).passkeys, []);
  assert.equal((await second.read<{ sessions: unknown[] }>("/api/auth/sessions", fresh)).sessions.length, 1);
  const { challenge } = await second.options("/api/auth/passkeys/options", { password: changed }, { cookie: fresh });
  const again = await second.send("/api/auth/passkeys", "POST", { name: "Celular", response: device.create({ origin, host: site, challenge }) }, { cookie: fresh });
  assert.equal(again.status, 201, "the same device registers again");
});

test("the open sessions: listed, ended one by one, or all but this one", async (t) => {
  const { send, signIn, read, opens } = host(t);
  const phone = await signIn({ "user-agent": phoneAgent }), old = await signIn(), here = await signIn();
  type Listed = { sessions: { id: string; device: string; method: string; current: boolean }[] };
  const { sessions } = await read<Listed>("/api/auth/sessions", here);
  assert.equal(sessions.length, 3);
  assert.deepEqual(sessions.filter(({ current }) => current).map(({ id }) => here.includes(id)), [true]);
  const onPhone = sessions.find(({ device }) => device === "App do VOID no Android")!;
  assert.equal(onPhone.method, "password");
  assert.equal((await send("/api/auth/sessions/" + onPhone.id, "DELETE", undefined, { cookie: here })).status, 200);
  assert.deepEqual([await opens(phone), await opens(old), await opens(here)], [false, true, true]);
  assert.equal((await send("/api/auth/sessions/" + onPhone.id, "DELETE", undefined, { cookie: here })).status, 404);
  const others = await send("/api/auth/sessions/end-others", "POST", {}, { cookie: here });
  assert.deepEqual(await others.json(), { ok: true, ended: 1 });
  assert.equal(others.headers.get("set-cookie"), null);
  assert.deepEqual([await opens(old), await opens(here)], [false, true]);
});

test("a cookie from before the sessions were listed still works, signs out, and ends with the others", async (t) => {
  const { send, signIn, opens, cookieOf } = host(t);
  const key = createHmac("sha256", sessionSecret).update("void-session:" + passwordHash).digest();
  const legacy = (id: string) => {
    const body = `v1.${Math.floor(Date.now() / 1000) + 3600}.${id}`;
    return `__Host-void_session=${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
  };
  const [one, two, three] = [legacy("um"), legacy("dois"), legacy("tres")];
  assert.deepEqual([await opens(one), await opens(two), await opens(three)], [true, true, true]);
  await send("/api/auth/logout", "POST", {}, { cookie: one });
  assert.deepEqual([await opens(one), await opens(two)], [false, true]);
  const newer = await signIn();
  const ended = await send("/api/auth/sessions/end-others", "POST", {}, { cookie: two });
  const renewed = cookieOf(ended);
  assert.match(renewed, /=v2\./);
  assert.deepEqual([await opens(two), await opens(three), await opens(newer), await opens(renewed)], [false, false, false, true]);
});

test("refused passkeys make the address wait, without closing the password", async (t) => {
  const { send, signIn, register, enter, loginOptions } = host(t);
  const cookie = await signIn(), device = new Authenticator();
  await register(cookie, device);
  for (let attempt = 0; attempt < attempts.free; attempt++) assert.equal((await enter(device, { verified: false })).status, 401);
  const blocked = await enter(device);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
  assert.equal((await send("/api/auth/login", "POST", { password })).status, 200);
  assert.equal((await enter(device, {}, { "x-real-ip": "198.51.100.1" })).status, 200);
  const flood = { "x-real-ip": "198.51.100.2" };
  for (let asked = 0; asked < challenges.perWindow; asked++) await loginOptions(flood);
  assert.equal((await send("/api/auth/passkey/options", "POST", {}, flood)).status, 429);
});

test("the log tells who came in and who was refused, and keeps no secret and no address", async (t) => {
  const { send, signIn, register, enter, read, filename, close } = host(t);
  const cookie = await signIn({ "x-real-ip": "203.0.113.9" }), device = new Authenticator();
  await register(cookie, device, "Meu celular");
  await enter(device, {}, { "user-agent": phoneAgent });
  for (let attempt = 0; attempt < attempts.free + 3; attempt++) {
    await send("/api/auth/login", "POST", { password: "senha errada!" }, { "x-real-ip": "203.0.113.50" });
  }
  await send("/api/auth/passkeys/" + device.id, "DELETE", undefined, { cookie });
  const { log } = await read<{ log: { event: string; method: string | null; passkey: string | null; device: string; here: boolean }[] }>("/api/auth/log", cookie);
  assert.deepEqual(log.map(({ event }) => event), ["passkey_removed", "blocked", ...Array<string>(attempts.free).fill("refused"),
    "signed_in", "passkey_added", "signed_in"], "after the wait starts nothing more is written");
  assert.deepEqual(log.at(-3), { ...log.at(-3)!, method: "passkey", passkey: "Meu celular", device: "App do VOID no Android", here: true });
  assert.equal(log.at(-1)!.here, false);
  assert.ok(log.every((entry) => !("network" in entry)));
  await close();
  const db = new SqliteDatabase(filename);
  t.after(() => db.close());
  const stored = JSON.stringify([await db.all("SELECT * FROM web_auth_log"), await db.all("SELECT * FROM web_auth_challenges"), await db.all("SELECT * FROM web_auth_sessions")]);
  for (const secret of [password, "senha errada!", "203.0.113", cookie.split(".").at(-1)!]) assert.equal(stored.includes(secret), false);
});

test("without VOID_PASSKEY_HOST, or at another address, there are no passkeys and the password works", async (t) => {
  const off = host(t, { enabled: false });
  const cookie = await off.signIn();
  assert.deepEqual(await off.read("/api/auth/passkeys", cookie), { available: false, passkeys: [] });
  assert.equal((await off.send("/api/auth/passkey/options", "POST", {})).status, 404);
  const shows = async (site: ReturnType<typeof host>, headers = {}) => (await (await site.send("/api/auth/session", "GET", undefined, headers)).json() as { passkeys: boolean }).passkeys;
  assert.equal(await shows(off), false);
  assert.equal((await off.send("/api/auth/passkeys/options", "POST", { password }, { cookie })).status, 404);
  const on = host(t);
  const preview = { host: "previa.example", origin: "https://previa.example" };
  assert.equal((await on.send("/api/auth/passkey/options", "POST", {}, preview)).status, 404);
  assert.deepEqual([await shows(on), await shows(on, preview)], [true, false]);
  assert.equal((await on.send("/api/auth/login", "POST", { password }, preview)).status, 200);
  assert.equal((await on.send("/api/auth/passkey/options", "POST", {}, { origin: "https://outro.example" })).status, 403);
  assert.equal((await on.send("/api/auth/passkey/options")).status, 404);
  for (const [method, path] of [["GET", "/api/auth/passkeys"], ["DELETE", "/api/auth/passkeys/x"], ["GET", "/api/auth/sessions"],
    ["POST", "/api/auth/sessions/end-others"], ["GET", "/api/auth/log"], ["POST", "/api/auth/passkey/outra"], ["POST", "/api/auth/passkey/login/x"]] as const) {
    assert.equal((await on.send(path, method, method === "POST" ? {} : undefined)).status, 401, method + " " + path);
  }
});

test("a challenge expires, and the daily cleaning takes what is over", async (t) => {
  let now = Date.now();
  const store = new SqlAuthStore(join(tempDirectory("void-passkeys-"), "web.sqlite"), () => now);
  t.after(() => store.close());
  assert.equal(await store.addChallenge("a", "login", null, "x"), true);
  assert.equal(await store.addChallenge("b", "login", null, "x"), true);
  now += challenges.challengeMs - 1;
  assert.equal(await store.takeChallenge("a", "login", null), true);
  now += 1;
  assert.equal(await store.takeChallenge("b", "login", null), false);
  await store.addChallenge("c", "login", null, "x");
  await store.openSession({ id: "s", method: "password", device: "Edge no Windows", expiresAt: now + 1000 }, "tag");
  await store.log({ event: "signed_in", method: "password", passkey: null, device: "Edge no Windows", network: "n" });
  assert.equal(await store.sweep(), 0);
  now += 91 * 24 * 3_600_000;
  assert.equal(await store.sessionOpen("s"), false);
  assert.equal(await store.sweep(), 3);
});

test("the domain comes from the environment, and a wrong one leaves only the password", () => {
  const from = (value: string | undefined, hosted = true) => passkeySettings({ VOID_PASSKEY_HOST: value } as NodeJS.ProcessEnv, hosted, 3030);
  assert.deepEqual(from("void.example"), { host: "void.example", origins: ["https://void.example", androidOrigin] });
  assert.deepEqual(from("localhost", false), { host: "localhost", origins: ["http://localhost:3030"] });
  for (const value of [undefined, "", "https://void.example", "void.example/", "void.example:443", "localhost", "127.0.0.1", "void"]) assert.equal(from(value), undefined, value ?? "absent");
  assert.equal(from("void.example", false), undefined);
});

test("names and devices are kept in plain, short words", () => {
  assert.equal(passkeyName("  Galaxy da sala (2) "), "Galaxy da sala (2)");
  for (const value of ["", " ", 1, undefined, "x".repeat(61), "<b>", "a\nb"]) assert.equal(passkeyName(value), undefined);
  const label = (agent: string) => deviceLabel(new Request(origin, { headers: { "user-agent": agent } }));
  assert.equal(label(phoneAgent), "App do VOID no Android");
  assert.equal(label("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0"), "Edge no Windows");
  assert.equal(label("Mozilla/5.0 (Linux; Android 17) SamsungBrowser/30.0 Chrome/150 Mobile Safari/537.36"), "Samsung Internet no Android");
  assert.equal(label("curl/8 <script>"), "Navegador");
});
