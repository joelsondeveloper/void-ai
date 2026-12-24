/** The login in a real browser: the cookie, the pages' Content-Security-Policy, signing out and a session that ends. */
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

const password = "senha de teste do navegador";
const captures = process.env.VOID_WEB_SCREENSHOTS;
let server, browser, base;

before(async () => {
  const directory = mkdtempSync(join(tmpdir(), "void-auth-browser-"));
  if (captures) mkdirSync(captures, { recursive: true });
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  base = "http://127.0.0.1:" + port;
  server = spawn(process.execPath, ["--import", "tsx", "web/server.mjs"], {
    env: { ...process.env, VOID_WEB_PORT: String(port), VOID_WEB_DB: join(directory, "auth.sqlite"), VOID_WEB_MAX_CALLS: "5",
      VOID_AUTH: "on", VOID_AUTH_PASSWORD_HASH: await hashPassword(password),
      VOID_SESSION_SECRET: "segredo-de-sessao-usado-apenas-nos-testes-0002",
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
  browser = await chromium.launch({ executablePath, ...(executablePath ? {} : { channel: "chromium" }), args: ["--disable-lcd-text"] });
});

after(async () => {
  await browser?.close();
  if (server?.exitCode === null && !server.signalCode) {
    const closed = once(server, "exit");
    server.kill();
    await closed;
  }
});

/** A browser page that fails the test on script errors and on anything the Content-Security-Policy blocks. */
async function open(t, viewport) {
  const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
  t.after(() => context.close());
  const page = await context.newPage();
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message));
  // Refused requests (401, 429) are reported by the browser too: only the policy matters here.
  page.on("console", (message) => { if (/content security policy/i.test(message.text())) failures.push(message.text()); });
  t.after(() => assert.deepEqual(failures, [], "browser errors"));
  const response = await page.goto(base);
  return { context, page, response };
}

const passwordField = (page) => page.getByLabel("Senha", { exact: true });

async function signIn(page, attempt = password) {
  await passwordField(page).fill(attempt);
  await page.getByRole("button", { name: "Entrar" }).click();
}

async function command(page, text) {
  if (!(await page.locator(".command-overlay").count())) await page.keyboard.press("Control+k");
  const field = page.getByRole("textbox", { name: "Mensagem para o VOID" });
  await field.fill(text);
  await page.getByRole("button", { name: "Enviar mensagem" }).and(page.locator(":enabled")).waitFor();
  await field.press("Enter");
}

const entered = (page) => page.getByRole("button", { name: "Abrir workspace" }).waitFor();

test("the password opens the console, which works under the pages' policy, and Sair closes it", { timeout: 90_000 }, async (t) => {
  const { context, page, response } = await open(t, { width: 1200, height: 800 });
  const headers = response.headers();
  assert.match(headers["content-security-policy"], /script-src 'self' 'nonce-[^']+' 'strict-dynamic' 'wasm-unsafe-eval';/);
  assert.doesNotMatch(headers["content-security-policy"], /'unsafe-(inline|eval)'/);
  assert.match(headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.match(headers["permissions-policy"], /microphone=\(self\)/);

  await passwordField(page).waitFor();
  assert.equal(await page.locator(".void-core").getAttribute("data-mode"), "sleep");
  assert.equal(await page.getByRole("button", { name: "Abrir workspace" }).count(), 0);
  if (captures) await page.screenshot({ path: join(captures, "void-login.png") });
  assert.equal((await page.request.get(base + "/api/sessions")).status(), 401);
  await signIn(page, "senha errada mesmo");
  await page.getByRole("alert").filter({ hasText: "Senha incorreta." }).waitFor();
  assert.equal(await passwordField(page).inputValue(), "");

  await signIn(page);
  await entered(page);
  const [cookie] = await context.cookies();
  assert.deepEqual([cookie.httpOnly, cookie.secure, cookie.sameSite], [true, true, "Strict"]);
  assert.ok(cookie.expires > Date.now() / 1000 + 29 * 86_400);
  assert.equal(await page.evaluate(() => document.cookie), "");

  // A turn over the event stream, and a generated window: its sandboxed frame is asked for with the session.
  await command(page, "Crie uma janela com contador");
  const dialog = page.getByRole("dialog", { name: "Contador", exact: true });
  const frame = dialog.locator("iframe").contentFrame();
  await frame.getByRole("button", { name: "Contador: aumentar" }).click();
  await frame.getByText("1", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  await page.reload();
  await entered(page);
  await page.getByRole("button", { name: "Sair", exact: true }).click();
  await passwordField(page).waitFor();
  assert.deepEqual(await context.cookies(), []);
  await page.reload();
  await passwordField(page).waitFor();
});

test("a session that ends while the console is open brings the login back, on a phone too", { timeout: 60_000 }, async (t) => {
  const { context, page } = await open(t, { width: 360, height: 740 });
  await signIn(page);
  await entered(page);
  const leave = page.getByRole("button", { name: "Sair", exact: true });
  const box = await leave.boundingBox();
  if (captures) await page.screenshot({ path: join(captures, "void-focus-signed-in.png") });
  assert.ok(box && box.x >= 0 && box.x + box.width <= 360, "the way out fits the screen: " + JSON.stringify(box));
  await context.clearCookies();
  await command(page, "Olá, VOID.");
  await passwordField(page).waitFor();
  await signIn(page);
  await entered(page);
});

/**
 * Android's WebView declares SpeechRecognition but has nothing behind it: SpeechRecognition.available() makes it kill
 * the page, and the app with it, right after the login ("No binder found for OnDeviceSpeechRecognition"). Chromium's
 * headless shell does the same, so with VOID_BROWSER_EXECUTABLE pointing at it this test sees the real crash.
 */
test("in the Android app the login stays: the page never asks the WebView for speech recognition", { timeout: 60_000 }, async (t) => {
  const context = await browser.newContext({ viewport: { width: 412, height: 892 }, reducedMotion: "reduce", hasTouch: true, isMobile: true,
    userAgent: "Mozilla/5.0 (Linux; Android 17; SM-A566E Build/CP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/159.0.0.0 Mobile Safari/537.36 VoidApp/0.4.25" });
  t.after(() => context.close());
  const page = await context.newPage();
  let crashed = false;
  page.on("crash", () => { crashed = true; });
  await page.addInitScript(() => {
    window.speechAsked = [];
    const Real = window.SpeechRecognition ?? window.webkitSpeechRecognition ?? class {};
    window.SpeechRecognition = window.webkitSpeechRecognition = class extends Real {
      constructor() { super(); window.speechAsked.push("new"); }
      static available(...args) { window.speechAsked.push("available"); return Real.available?.(...args) ?? Promise.resolve("unavailable"); }
    };
  });
  await page.goto(base);
  await signIn(page);
  await Promise.race([entered(page), page.waitForEvent("crash", { timeout: 50_000 }).then(() => {}, () => {})]);
  if (!crashed) await page.waitForTimeout(1_500);
  assert.equal(crashed, false, "the page was killed after the login");
  assert.deepEqual(await page.evaluate(() => window.speechAsked), []);
  await page.reload();
  await entered(page);
});
