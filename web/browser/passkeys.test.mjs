/**
 * Passkeys end to end, without the screens (docs/research/passkeys.md, Phase 1): the production build, a real browser and
 * its virtual authenticator, which stands for the fingerprint or Windows Hello.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { hashPassword } from "../../src/web/auth.ts";

const password = "senha de teste do navegador";
let server, browser, base;

before(async () => {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  // Not 127.0.0.1: an address of numbers cannot own a passkey.
  base = "http://localhost:" + port;
  server = spawn(process.execPath, ["--import", "tsx", "web/server.mjs"], {
    env: { ...process.env, VOID_WEB_PORT: String(port), VOID_WEB_DB: join(mkdtempSync(join(tmpdir(), "void-passkeys-browser-")), "web.sqlite"),
      VOID_WEB_MAX_CALLS: "5", VOID_AUTH: "on", VOID_AUTH_PASSWORD_HASH: await hashPassword(password), VOID_PASSKEY_HOST: "localhost",
      VOID_SESSION_SECRET: "segredo-de-sessao-usado-apenas-nos-testes-0003",
      NEXT_TELEMETRY_DISABLED: "1", OPENROUTER_API_KEY: "", ELEVENLABS_API_KEY: "", VOID_ELEVENLABS_TTS: "0", DATABASE_URL: "" },
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("Servidor web indisponível: " + output)), 60_000);
    const append = (chunk) => {
      output += chunk.toString();
      if (output.includes("VOID MOCK —")) { clearTimeout(timer); resolve(); }
    };
    server.stdout.on("data", append);
    server.stderr.on("data", append);
    server.once("exit", () => { clearTimeout(timer); reject(new Error(output)); });
  });
  const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
  const executablePath = process.env.VOID_BROWSER_EXECUTABLE || (process.platform === "win32" && existsSync(edge) ? edge : undefined);
  browser = await chromium.launch({ executablePath, ...(executablePath ? {} : { channel: "chromium" }) });
});

after(async () => {
  await browser?.close();
  if (server?.exitCode === null && !server.signalCode) {
    const closed = once(server, "exit");
    server.kill();
    await closed;
  }
});

/** One step from inside the page, with the browser's own WebAuthn. Returns the status of the last answer. */
function step(page, name, password) {
  return page.evaluate(async ({ name, password }) => {
    const send = async (path, method, payload) => {
      const response = await fetch("/api/auth/" + path, { method, ...(payload ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) } : {}) });
      return { status: response.status, data: await response.json() };
    };
    if (name === "password") return send("login", "POST", { password });
    if (name === "register") {
      const asked = await send("passkeys/options", "POST", { password });
      if (asked.status !== 200) return asked;
      const made = await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(asked.data.options) });
      return send("passkeys", "POST", { name: "Este aparelho", response: made.toJSON() });
    }
    if (name === "enter") {
      const asked = await send("passkey/options", "POST", {});
      if (asked.status !== 200) return asked;
      const signed = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(asked.data.options) });
      return send("passkey/login", "POST", { response: signed.toJSON() });
    }
    if (name === "logout") return send("logout", "POST", {});
    if (name === "remove") return send("passkeys/" + (await send("passkeys", "GET")).data.passkeys[0].id, "DELETE");
    return send(name, "GET");
  }, { name, password });
}

test("a browser registers with the password, signs out, signs in with the passkey, and removing it ends that", async (t) => {
  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(base);
  assert.equal((await step(page, "password", password)).status, 200);
  const registered = await step(page, "register", password);
  assert.equal(registered.status, 201, JSON.stringify(registered.data));
  assert.equal((await step(page, "logout")).status, 200);
  assert.equal((await step(page, "session")).status, 401);
  const entered = await step(page, "enter");
  assert.equal(entered.status, 200, JSON.stringify(entered.data));
  const { data } = await step(page, "passkeys");
  assert.deepEqual([data.available, data.passkeys.length, data.passkeys[0].name], [true, 1, "Este aparelho"]);
  assert.equal((await step(page, "sessions")).data.sessions[0].method, "passkey");
  assert.equal((await step(page, "remove")).status, 200);
  assert.equal((await step(page, "session")).status, 401, "its own session went with it");
  assert.equal((await step(page, "enter")).status, 401);
});
