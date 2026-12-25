/**
 * Passkeys end to end (docs/research/passkeys.md): the API, the login screen and Painel → Segurança, on the production
 * build, in a real browser and its virtual authenticator, which stands for the fingerprint or Windows Hello.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { hashPassword } from "../../src/web/auth.ts";
import { axe } from "./hud-scenarios.mjs";

const password = "senha de teste do navegador";
const captures = process.env.VOID_WEB_SCREENSHOTS;
let server, browser, base;

before(async () => {
  if (captures) mkdirSync(captures, { recursive: true });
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

async function open(t, { viewport = { width: 1200, height: 800 }, userAgent, authenticator = true } = {}) {
  const context = await browser.newContext({ viewport, reducedMotion: "reduce", ...(userAgent ? { userAgent } : {}) });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("console", (message) => { if (/content security policy/i.test(message.text())) failures.push(message.text()); });
  t.after(() => assert.deepEqual(failures, [], "browser errors"));
  const client = await context.newCDPSession(page);
  await client.send("WebAuthn.enable");
  let authenticatorId;
  if (authenticator) ({ authenticatorId } = await client.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal",
    hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } }));
  const verified = (isUserVerified) => client.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified });
  await page.goto(base);
  await page.getByLabel("Senha", { exact: true }).waitFor();
  return { page, context, verified };
}

const field = (page) => page.getByLabel("Senha", { exact: true });
const passkeyButton = (page) => page.getByRole("button", { name: /^Entrar com (o Windows Hello|a digital|passkey)$/ });
const entered = (page) => page.getByRole("button", { name: "Abrir workspace" }).waitFor();
const shoot = async (page, name) => { if (captures) { await page.waitForTimeout(500); await page.screenshot({ path: join(captures, name + ".png") }); } };

async function signIn(page) {
  await field(page).fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await entered(page);
}

async function security(page) {
  if (await page.locator(".focus-shell").count()) await page.getByRole("button", { name: "Abrir workspace" }).click();
  await page.getByRole("group", { name: "Painéis" }).getByRole("button", { name: "Configurações" }).click();
  const panel = page.getByRole("dialog", { name: "Painel de controle" });
  await panel.getByRole("tab", { name: "Segurança", exact: true }).click();
  await panel.getByRole("heading", { name: "Sessões abertas" }).waitFor();
  return panel;
}

test("a browser registers with the password, signs out, signs in with the passkey, and removing it ends that", async (t) => {
  const { page } = await open(t);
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

test("on the screens: register in Segurança, sign in with one click, end the other session, remove the passkey", { timeout: 90_000 }, async (t) => {
  const other = await open(t, { authenticator: false });
  await signIn(other.page);
  const { page, verified } = await open(t);
  await passkeyButton(page).waitFor();
  assert.equal(await field(page).evaluate((element) => element === document.activeElement), true, "never used here: the password comes first");
  assert.deepEqual(await axe(page, ".login-shell"), []);
  await shoot(page, "passkey-login-first");
  await signIn(page);

  let panel = await security(page);
  await panel.getByText("Nenhum aparelho cadastrado.").waitFor();
  await panel.locator("summary", { hasText: "Cadastrar este aparelho" }).click();
  await panel.getByLabel("Nome deste aparelho").fill("PC de teste");
  await panel.getByLabel("Sua senha").fill("senha errada!");
  const register = panel.getByRole("button", { name: "Cadastrar este aparelho" });
  await register.click();
  await panel.getByText("Senha incorreta.").waitFor();
  await shoot(page, "passkey-register");
  await panel.getByLabel("Sua senha").fill(password);
  await register.click();
  await panel.getByText("Aparelho cadastrado.").waitFor();
  await panel.getByRole("button", { name: "Remover PC de teste" }).waitFor();
  await panel.locator("summary", { hasText: "Acessos recentes" }).click();
  await panel.getByText("Passkey cadastrada · passkey PC de teste").waitFor();
  assert.deepEqual(await axe(page, "[role=dialog]"), []);
  await shoot(page, "passkey-security");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Sair", exact: true }).click();
  await passkeyButton(page).waitFor();
  await page.waitForFunction(() => /^Entrar com/.test(document.activeElement?.textContent ?? ""), undefined, { timeout: 5_000 });
  await shoot(page, "passkey-login-used");
  // The device did not recognize the person: a sentence, and the password at hand.
  await verified(false);
  await passkeyButton(page).click();
  await page.getByRole("alert").filter({ hasText: /Cancelado|O Windows não deixou/ }).waitFor();
  await page.waitForFunction(() => document.activeElement?.id === "login-password");
  await shoot(page, "passkey-login-refused");
  await verified(true);
  await passkeyButton(page).click();
  await entered(page);

  panel = await security(page);
  await panel.getByText(/entrou com passkey/).waitFor();
  await panel.getByRole("button", { name: "Encerrar todas as outras" }).click();
  await panel.getByRole("button", { name: "Confirmar: encerrar todas as outras" }).click();
  await panel.getByText("Todas as outras sessões foram encerradas.").waitFor();
  assert.equal(await panel.getByRole("button", { name: /^Encerrar (?!todas)/ }).count(), 0);
  await other.page.reload();
  await field(other.page).waitFor();

  await panel.getByRole("button", { name: "Remover PC de teste" }).click();
  await panel.getByRole("button", { name: "Confirmar a remoção de PC de teste" }).click();
  await field(page).waitFor();
  await passkeyButton(page).click();
  await page.getByRole("alert").filter({ hasText: /Não reconheci|Cancelado|O Windows não deixou/ }).waitFor();
  await signIn(page);
});

test("the button follows the device: the fingerprint on Android, and nothing where the browser has no passkeys", { timeout: 60_000 }, async (t) => {
  const phone = await open(t, { viewport: { width: 360, height: 740 },
    userAgent: "Mozilla/5.0 (Linux; Android 17; SM-A566E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36" });
  const box = await phone.page.getByRole("button", { name: "Entrar com a digital" }).boundingBox();
  const form = await field(phone.page).boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 740 && form.y >= 0 && form.y + form.height <= 740, "both fit the screen");
  assert.ok(box.height >= 44);
  await shoot(phone.page, "passkey-login-phone");
  // Inside the app: nothing until the app says it turned them on, whatever the WebView declares.
  const app = "Mozilla/5.0 (Linux; Android 17; SM-A566E; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/159.0.0.0 Mobile Safari/537.36 VoidApp/0.4.41";
  const older = await open(t, { viewport: { width: 360, height: 740 }, userAgent: app });
  await older.page.waitForTimeout(500);
  assert.equal(await passkeyButton(older.page).count(), 0);
  const ready = await open(t, { viewport: { width: 360, height: 740 }, userAgent: app + " passkeys" });
  await ready.page.getByRole("button", { name: "Entrar com a digital" }).waitFor();
  const links = await ready.page.request.get(base + "/.well-known/assetlinks.json", { maxRedirects: 0 });
  assert.equal(links.status(), 200);
  assert.match(links.headers()["content-type"], /^application\/json/);
  assert.equal((await links.json())[0].target.package_name, "com.voidai.link");
  const none = await phone.context.newPage();
  await none.addInitScript(() => { Object.defineProperty(window, "PublicKeyCredential", { configurable: true, value: undefined }); });
  await none.goto(base);
  await field(none).waitFor();
  await none.waitForTimeout(500);
  assert.equal(await passkeyButton(none).count(), 0);
  // Another address of the same server: the passkeys do not belong to it.
  await none.goto(base.replace("localhost", "127.0.0.1"));
  await field(none).waitFor();
  assert.equal((await none.request.get(base.replace("localhost", "127.0.0.1") + "/api/auth/session")).status(), 401);
  assert.equal(await passkeyButton(none).count(), 0);
});
