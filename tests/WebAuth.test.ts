/**
 * The single user's login in front of the API: what stays open, the session cookie, signing out, and the wait that
 * grows with wrong passwords.
 */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createWebHandler } from "../src/web/api.js";
import { webAuthSettings } from "../src/web/app.js";
import { attempts, clientAddress, createAuth, hashPassword, parsePasswordHash, sessionSeconds, SqlAuthStore,
  verifyPassword, type AuthSettings } from "../src/web/auth.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const site = "void.example";
const password = "uma senha bem comprida";
const sessionSecret = "segredo-de-sessao-usado-apenas-nos-testes-0001";
const passwordHash = await hashPassword(password);
const settings: AuthSettings = { passwordHash, sessionSecret };
const database = () => join(tempDirectory("void-auth-"), "web.sqlite");

function host(t: TestContext, auth: AuthSettings | null = settings) {
  const runtime = createWebRuntime({ filename: database(), mockDelay: 0, periodicPurge: false });
  const handler = createWebHandler(runtime, { hosted: true, auth: auth ?? undefined, cronSecret: "segredo-do-cron" });
  t.after(() => runtime.close());
  const send = (path: string, method = "GET", payload?: object, headers: Record<string, string> = {}) =>
    handler(new Request("https://" + site + path, {
      method, headers: { host: site, ...(method === "GET" ? {} : { origin: "https://" + site }),
        ...(payload ? { "content-type": "application/json" } : {}), ...headers },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    }));
  const login = (attempt: string, headers: Record<string, string> = {}) =>
    send("/api/auth/login", "POST", { password: attempt }, headers);
  async function signIn() {
    const response = await login(password);
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie")!.split(";")[0]!;
  }
  return { runtime, send, login, signIn };
}

const session = "sessao-1", id = randomUUID(), digest = "a".repeat(64);
const protectedRoutes: [string, string][] = [
  ["GET", "/api/auth/session"], ["POST", "/api/auth/logout"],
  ["GET", "/api/sessions"], ["POST", "/api/sessions"], ["GET", `/api/sessions/${session}`], ["DELETE", `/api/sessions/${session}`],
  ["GET", `/api/sessions/${session}/events`], ["POST", `/api/sessions/${session}/messages`],
  ["POST", `/api/sessions/${session}/messages/${id}/cancel`], ["POST", `/api/sessions/${session}/messages/${id}/voice`],
  ["GET", `/api/sessions/${session}/executions/${id}`], ["POST", `/api/sessions/${session}/executions/${id}/action`],
  ["GET", `/api/sessions/${session}/components/${digest}/1`],
  ["GET", "/api/memory"], ["DELETE", "/api/memory"], ["DELETE", `/api/memory/${id}`],
  ["GET", "/api/research"], ["DELETE", "/api/research"], ["GET", `/api/research/${id}`], ["DELETE", `/api/research/${id}`],
  ["POST", `/api/research/${id}/pin`], ["POST", "/api/voice/sample"], ["GET", "/api/system"], ["GET", "/api/usage"],
  ["GET", "/api/provider-usage"], ["POST", "/api/provider-usage"], ["POST", "/api/paid-settings"],
  ["GET", "/api"], ["GET", "/api/nada"], ["DELETE", "/api/sessions"], ["GET", "/api/auth"], ["GET", "/api/auth/login/x"],
  ["GET", "/api/health/x"], ["GET", "/api/cron/outra"],
];

test("without a session every route answers 401, also with a made up cookie", async (t) => {
  const { send } = host(t);
  for (const [method, path] of protectedRoutes) {
    for (const headers of [{}, { cookie: "__Host-void_session=v1.9999999999.abc.def" }]) {
      const response = await send(path, method, method === "GET" ? undefined : {}, headers);
      assert.equal(response.status, 401, method + " " + path);
      assert.equal((await response.json() as { error: { code: string } }).error.code, "unauthenticated");
    }
  }
});

test("the health check is open, and the scheduler has its own secret instead of a session", async (t) => {
  const { send, signIn } = host(t);
  assert.equal((await send("/api/health")).status, 200);
  assert.equal((await send("/api/cron/purge")).status, 401);
  assert.equal((await send("/api/cron/purge", "GET", undefined, { cookie: await signIn() })).status, 401, "a session is not the secret");
  assert.equal((await send("/api/cron/purge", "GET", undefined, { authorization: "Bearer segredo-do-cron" })).status, 200);
});

test("the right password opens a 30 day session in a cookie scripts cannot read", async (t) => {
  const { send, login } = host(t);
  const refused = await login("senha errada!");
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("set-cookie"), null);
  const accepted = await login(password);
  assert.equal(accepted.status, 200);
  const header = accepted.headers.get("set-cookie")!;
  assert.match(header, /^__Host-void_session=v2\.\d+\.[\w-]+\.[\w-]+; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000$/);
  assert.equal(sessionSeconds, 2_592_000);
  const cookie = header.split(";")[0]!;
  assert.deepEqual(await (await send("/api/auth/session", "GET", undefined, { cookie: "outro=1; " + cookie })).json(), { required: true });
  assert.equal((await send("/api/sessions", "POST", {}, { cookie })).status, 201);
});

test("a cookie that was altered, or signed with another secret, is refused", async (t) => {
  const { send, signIn } = host(t);
  const cookie = await signIn();
  const [name, value] = cookie.split("=") as [string, string];
  const [version, expires, sessionId, signature] = value.split(".") as [string, string, string, string];
  const forged = createHmac("sha256", "outro segredo").update(`${version}.${expires}.${sessionId}`).digest("base64url");
  for (const altered of [
    [version, Number(expires) + 3600, sessionId, signature], [version, expires, (sessionId.startsWith("x") ? "y" : "x") + sessionId.slice(1), signature],
    [version, expires, sessionId, signature.slice(0, -2) + (signature.endsWith("AA") ? "BB" : "AA")],
    [version, expires, sessionId, forged], ["v1", expires, sessionId, signature], ["v3", expires, sessionId, signature], [version, expires, sessionId, ""],
    [version, expires, sessionId, signature, "x"],
  ]) {
    const response = await send("/api/sessions", "GET", undefined, { cookie: name + "=" + altered.join(".") });
    assert.equal(response.status, 401, altered.join("."));
  }
  assert.equal((await send("/api/sessions", "GET", undefined, { cookie })).status, 200);
});

test("signing out ends the session, also for a copy of its cookie, and only that one", async (t) => {
  const { send, signIn } = host(t);
  const phone = await signIn(), computer = await signIn();
  const out = await send("/api/auth/logout", "POST", {}, { cookie: phone });
  assert.equal(out.status, 200);
  assert.match(out.headers.get("set-cookie")!, /^__Host-void_session=; .*Max-Age=0$/);
  assert.equal((await send("/api/sessions", "GET", undefined, { cookie: phone })).status, 401);
  assert.equal((await send("/api/sessions", "GET", undefined, { cookie: computer })).status, 200);
});

test("a session expires, and a new password ends the ones before it", async (t) => {
  let now = Date.now();
  const store = new SqlAuthStore(database(), () => now);
  t.after(() => store.close());
  const auth = createAuth(settings, store, false, () => now);
  const result = await auth.login(password, { address: "a", device: "teste" });
  assert.ok("cookie" in result);
  assert.match(result.cookie, /^void_session=/, "no __Host- prefix over http");
  const request = new Request("http://127.0.0.1/api/sessions", { headers: { cookie: result.cookie.split(";")[0]! } });
  assert.equal(!!await auth.session(request), true);
  const changed = createAuth({ sessionSecret, passwordHash: await hashPassword("outra senha comprida") }, store, false, () => now);
  assert.equal(await changed.session(request), undefined);
  now += sessionSeconds * 1000 + 1000;
  assert.equal(await auth.session(request), undefined);
});

test("wrong passwords make the address wait, longer each time, even for the right one", async (t) => {
  const { login } = host(t);
  const attacker = { "x-real-ip": "203.0.113.7" };
  for (let attempt = 1; attempt <= attempts.free; attempt++) {
    assert.equal((await login("senha errada!", attacker)).status, 401, "attempt " + attempt);
  }
  const blocked = await login(password, attacker);
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json() as { error: { code: string } }).error.code, "too_many_attempts");
  const wait = Number(blocked.headers.get("retry-after"));
  assert.ok(wait > 0 && wait <= attempts.waitMs / 1000, "retry-after " + wait);
  assert.equal(blocked.headers.get("set-cookie"), null);
  assert.equal((await login(password, { "x-real-ip": "198.51.100.1" })).status, 200, "another address is not affected");
});

test("parallel attempts cannot all slip in before the wait", async (t) => {
  const { login } = host(t);
  const statuses = (await Promise.all(Array.from({ length: 20 }, () => login("senha errada!")))).map((response) => response.status);
  assert.equal(statuses.filter((status) => status === 401).length, attempts.free);
  assert.equal(statuses.filter((status) => status === 429).length, 20 - attempts.free);
});

test("the wait doubles up to an hour, and is forgotten after a quiet day", async (t) => {
  let now = 1_000_000;
  const store = new SqlAuthStore(database(), () => now);
  t.after(() => store.close());
  for (let attempt = 0; attempt < attempts.free; attempt++) assert.equal(await store.reserveAttempt("a"), 0);
  const waits: number[] = [];
  for (let round = 0; round < 10; round++) {
    const wait = await store.reserveAttempt("a");
    waits.push(wait);
    now += wait;
    assert.equal(await store.reserveAttempt("a"), 0);
  }
  assert.deepEqual(waits.slice(0, 4), [30_000, 60_000, 120_000, 240_000]);
  assert.equal(waits.at(-1), attempts.maxWaitMs);
  now += attempts.forgetMs + attempts.maxWaitMs;
  assert.equal(await store.sweep(), 1);
  for (let attempt = 0; attempt < attempts.free; attempt++) assert.equal(await store.reserveAttempt("a"), 0);
});

test("the address comes from the platform's headers only on the host; one IPv6 network counts as one", () => {
  const from = (ip: string, hosted = true, header = "x-real-ip") =>
    clientAddress(new Request("https://void.example/", { headers: { [header]: ip } }), hosted);
  assert.notEqual(from("203.0.113.7"), from("203.0.113.8"));
  assert.equal(from("203.0.113.7, 10.0.0.1", true, "x-forwarded-for"), from("203.0.113.7"));
  assert.equal(from("2001:db8:1:2:aaaa::1"), from("2001:0db8:0001:0002:ffff:ffff:ffff:ffff"));
  assert.equal(from("2001:db8::1"), from("2001:db8:0:0:5::"));
  assert.notEqual(from("2001:db8:1:2::1"), from("2001:db8:1:3::1"));
  assert.equal(from("203.0.113.7", false), from("198.51.100.1", false), "locally the header proves nothing");
});

test("login needs the site's own origin and a well formed body", async (t) => {
  const { send, login } = host(t);
  assert.equal((await login(password, { origin: "https://outro.example" })).status, 403);
  for (const payload of [{}, { password: 1 }, { password: "" }, { password, extra: true }, { password: "x".repeat(513) }]) {
    assert.equal((await send("/api/auth/login", "POST", payload)).status, 400, JSON.stringify(payload).slice(0, 40));
  }
  assert.equal((await send("/api/auth/login")).status, 404);
});

test("a login required but not configured lets nobody in", async (t) => {
  for (const broken of [{}, { passwordHash }, { passwordHash: "senha-em-texto", sessionSecret },
    { passwordHash, sessionSecret: "curto" }]) {
    const { send, login } = host(t, broken);
    for (const response of [await send("/api/sessions"), await login(password)]) {
      assert.equal(response.status, 503, JSON.stringify(Object.keys(broken)));
      const text = await response.text();
      assert.match(text, /auth_not_configured/);
      assert.doesNotMatch(text, /curto|senha-em-texto/);
    }
    assert.equal((await send("/api/health")).status, 200);
  }
});

test("without a login (this computer) nothing is asked and there is nothing to sign into", async (t) => {
  const { send, login } = host(t, null);
  assert.deepEqual(await (await send("/api/auth/session")).json(), { required: false });
  assert.equal((await send("/api/sessions")).status, 200);
  assert.equal((await login(password)).status, 404);
});

test("the host always asks for the password; this computer only with VOID_AUTH=on", () => {
  const env = (values: Record<string, string>) => values as NodeJS.ProcessEnv;
  assert.equal(webAuthSettings(env({})), undefined);
  assert.equal(webAuthSettings(env({ VOID_AUTH: "off" })), undefined);
  assert.ok(webAuthSettings(env({ VOID_AUTH: "on" })));
  assert.ok(webAuthSettings(env({ VERCEL: "1", VOID_AUTH: "off" })), "off does not open a host");
  assert.ok(webAuthSettings(env({ VOID_HOSTED: "1" })));
  assert.throws(() => webAuthSettings(env({ VOID_AUTH: "sim" })), /VOID_AUTH/);
});

test("the password is kept as a salted scrypt hash", async () => {
  assert.match(passwordHash, /^scrypt:15:8:1:[\w-]{22}:[\w-]{43}$/);
  assert.notEqual(await hashPassword(password), passwordHash);
  const parsed = parsePasswordHash(passwordHash)!;
  assert.equal(await verifyPassword(password, parsed), true);
  assert.equal(await verifyPassword(password + " ", parsed), false);
  for (const broken of ["", password, "scrypt:1:8:1:aaaa:bbbb", passwordHash + ":x", passwordHash.replace("scrypt", "md5")]) {
    assert.equal(parsePasswordHash(broken), undefined, broken);
  }
});
