/**
 * Parity (docs/parity.md): the web on a phone is the reference, and the same page inside the VOID's Android app must show
 * every control of it, on every screen. The app's side is played by a fake port with the messages of PageBridge.kt.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";

let server, browser, base, directory;
const phone = "Mozilla/5.0 (Linux; Android 17; SM-A566E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36";
const appAgent = phone.replace("SM-A566E)", "SM-A566E; wv)").replace("Chrome/", "Version/4.0 Chrome/") + " VoidApp/0.0.0";

before(async () => {
  directory = mkdtempSync(join(tmpdir(), "void-parity-"));
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  base = "http://127.0.0.1:" + port;
  server = spawn(process.execPath, ["--import", "tsx", "web/server.mjs"], {
    env: { ...process.env, VOID_WEB_PORT: String(port), VOID_WEB_DB: join(directory, "parity.sqlite"), VOID_WEB_MAX_CALLS: "5",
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
  if (server?.exitCode === null && !server.signalCode) { const closed = once(server, "exit"); server.kill(); await closed; }
  if (directory) rmSync(directory, { recursive: true, force: true });
});

/** Chrome on Android: its own recognizer, no pt-BR pack, a system voice. */
function webPhone() {
  const engine = new EventTarget();
  engine.getVoices = () => [{ name: "pt", lang: "pt-BR", voiceURI: "pt", localService: true }];
  engine.speak = engine.cancel = () => {};
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
  window.SpeechRecognition = class { static async available() { return "unavailable"; } processLocally = false; start() { this.onstart?.(); } stop() {} abort() {} };
}

/** The app: a WebView without a system voice, whose own recognizer kills the page, and the port of PageBridge.kt. */
function appPhone() {
  const fatal = () => { throw new Error("the WebView's own recognizer was touched"); };
  for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) Object.defineProperty(window, name, { configurable: true, get: fatal });
  for (const name of ["speechSynthesis", "SpeechSynthesisUtterance"]) Object.defineProperty(window, name, { configurable: true, value: undefined });
  const port = { sent: [], onmessage: null };
  port.say = (message) => port.onmessage({ data: JSON.stringify(message) });
  const answers = { "speech.pack": "available", "speech.install": "available", microphone: "granted", copy: true,
    "tts.voices": [{ name: "pt", lang: "pt-BR", voiceURI: "pt", localService: true, default: false }] };
  port.postMessage = (data) => {
    const message = JSON.parse(data);
    port.sent.push(message);
    if (message.t in answers) setTimeout(() => port.say({ t: "reply", id: message.id, value: answers[message.t] }), 1);
  };
  window.voidNative = port;
}

async function open(t, inApp, address = "/") {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce",
    userAgent: inApp ? appAgent : phone });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message));
  t.after(() => assert.deepEqual(failures, [], "page errors"));
  await page.addInitScript(inApp ? appPhone : webPhone);
  await page.goto(base + address);
  await page.locator('[aria-label="Estado do sistema"]').filter({ hasText: "MOCK" }).waitFor();
  return page;
}

/** Every visible control, by kind and name; a choice counts each of its options. */
const controls = (page) => page.evaluate(() => {
  const found = new Set();
  for (const node of document.querySelectorAll("button, a[href], input, textarea, select, summary, [role=tab], [role=switch], [role=radio], [role=slider]")) {
    if (!node.checkVisibility()) continue;
    const name = (node.getAttribute("aria-label") || [...node.labels ?? []].map((label) => label.textContent).join(" ") ||
      (node.tagName === "SELECT" ? "" : node.textContent) || node.getAttribute("title") || "").replace(/\s+/g, " ").trim();
    const kind = node.getAttribute("role") || node.tagName.toLowerCase();
    found.add(kind + " · " + name);
    if (node.tagName === "SELECT") for (const option of node.options) found.add("option · " + option.textContent);
  }
  return [...found].sort();
});

/** Walks every screen of the page and returns what each one offers. */
async function walk(page) {
  const screens = {};
  const shot = async (name) => { screens[name] = await controls(page); };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const settle = () => page.waitForTimeout(150);
  if (await page.locator(".focus-shell").count() === 0) await page.getByRole("radio", { name: "Foco" }).click();
  await button("Tocar para falar").waitFor();
  await settle();
  await shot("Foco");
  await button("Abrir comando de texto e voz").tap();
  await page.locator(".command-overlay").waitFor();
  await settle();
  await shot("Comando");
  await button("Fechar comando").tap();
  await page.locator(".focus-enter").tap();
  await page.locator(".topbar").waitFor();
  await settle();
  await shot("Workspace");
  for (const [open, title] of [["Abrir sessões", "Sessões"], ["Operações", "Operações"]]) {
    await button(open).first().tap();
    await page.getByRole("dialog").waitFor();
    await settle();
    await shot(title);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
  }
  await button("Configurações").tap();
  const panel = page.getByRole("dialog", { name: "Painel de controle" });
  await panel.waitFor();
  for (const tab of await panel.getByRole("tab").allTextContents()) {
    await panel.getByRole("tab", { name: tab, exact: true }).tap();
    await settle();
    const folded = panel.locator("details:not([open]) > summary");
    while (await folded.count()) await folded.first().click();
    await page.waitForLoadState("networkidle");
    await shot("Painel · " + tab);
  }
  await panel.getByRole("tab", { name: "Aparência" }).tap();
  await panel.getByRole("switch", { name: /Tela limpa/ }).tap();
  await page.keyboard.press("Escape");
  await page.getByRole("radio", { name: "Foco" }).tap();
  await page.locator('.focus-shell[data-clean="true"]').waitFor();
  await settle();
  await shot("Tela limpa");
  const core = page.locator(".clean-core");
  await core.dispatchEvent("pointerdown", { pointerType: "touch" });
  await page.locator(".clean-controls").waitFor();
  await core.dispatchEvent("pointerup", { pointerType: "touch" });
  await shot("Tela limpa · controles");
  return screens;
}

/** What the web shows and the app does not, on purpose. A new line here needs a reason. */
const onlyInTheWeb = {
  // The app always has the phone's own recognizer; without the pack it offers "Instalar reconhecimento pt-BR".
  "Painel · Voz": ["button · Verificar reconhecimento pt-BR"],
  // The browser's own permission. The app's notification is the system's, by the Link (secretary, phase 4A).
  "Painel · Secretário": ["button · Permitir notificações"],
};

test("the app has every control of the web, on every screen", { timeout: 120_000 }, async (t) => {
  const [web, app] = await Promise.all([open(t, false).then(walk), open(t, true).then(walk)]);
  assert.ok(Object.keys(web).length >= 13, "the walk reached the screens: " + Object.keys(web).join(", "));
  assert.deepEqual(Object.keys(app), Object.keys(web), "the same screens");
  for (const [screen, wanted] of Object.entries(web)) {
    assert.ok(wanted.length, screen + " has controls");
    const missing = wanted.filter((control) => !app[screen].includes(control) && !onlyInTheWeb[screen]?.includes(control));
    assert.deepEqual(missing, [], screen + ": in the web and not in the app");
  }
});

test("with the owner's voice on, the app shows the same section and the same explanation as the web on a phone", { timeout: 60_000 }, async (t) => {
  const read = async (inApp) => {
    const page = await open(t, inApp);
    await page.evaluate(() => localStorage.setItem("void:voz-flags", JSON.stringify({ v: 2, vozDoDono: true })));
    await page.reload();
    await page.locator('[aria-label="Estado do sistema"]').filter({ hasText: "MOCK" }).waitFor();
    if (await page.locator(".focus-shell").count()) await page.locator(".focus-enter").tap();
    await page.getByRole("button", { name: "Configurações", exact: true }).tap();
    const section = page.getByRole("dialog", { name: "Painel de controle" }).getByRole("region", { name: "Voz do dono" });
    await section.waitFor();
    await page.waitForLoadState("networkidle");
    return section.innerText();
  };
  const [web, app] = await Promise.all([read(false), read(true)]);
  assert.match(web, /Voz do dono indisponível neste aparelho/);
  assert.equal(app, web);
});

test("the voice diagnosis of the web opens in the app with the same controls", { timeout: 60_000 }, async (t) => {
  const read = async (inApp) => {
    const page = await open(t, inApp, "/?debug=voz");
    await page.getByRole("region", { name: "Depuração de voz" }).waitFor();
    await page.getByRole("button", { name: "Tocar para falar", exact: true }).first().waitFor();
    return controls(page);
  };
  const [web, app] = await Promise.all([read(false), read(true)]);
  assert.deepEqual(web.filter((control) => !app.includes(control)), []);
});

test("in the app the voice has the web's states: off, awake, thinking, speaking, interrupted and off again", { timeout: 120_000 }, async (t) => {
  const page = await open(t, true);
  const sent = [];
  page.on("request", (request) => { if (request.method() === "POST" && request.url().endsWith("/messages")) sent.push(request.postDataJSON()); });
  const talk = page.getByRole("button", { name: "Tocar para falar", exact: true });
  const last = (type) => page.waitForFunction((type) => window.voidNative.sent.findLast(({ t }) => t === type)?.id, type).then((id) => id.jsonValue());
  const say = (message) => page.evaluate((message) => window.voidNative.say(message), message);
  const mode = (name) => page.locator(`.focus-shell[data-core-mode="${name}"]`).waitFor();
  await mode("off");
  await talk.tap();
  const first = await last("speech.start");
  await say({ t: "speech", id: first, e: "ready" });
  await page.getByRole("button", { name: "Encerrar escuta" }).waitFor();
  await say({ t: "speech", id: first, e: "partial", text: "void olá" });
  await page.locator(".focus-caption").getByText("void olá").waitFor();
  await say({ t: "speech", id: first, e: "final", text: "Void olá pelo aplicativo" });
  const spoken = await last("tts.speak");
  assert.deepEqual(sent.map(({ message, source }) => [message, source]), [["olá pelo aplicativo", "voice"]]);
  await say({ t: "tts", id: spoken, e: "start" });
  await mode("speak");
  assert.equal(await page.evaluate(() => window.voidNative.sent.filter(({ t }) => t === "speech.start").length), 1, "it does not listen while it speaks");
  // A touch on the screen interrupts, and the conversation goes on.
  await page.touchscreen.tap(195, 200);
  await page.waitForFunction(() => window.voidNative.sent.some(({ t }) => t === "tts.cancel"));
  await page.waitForFunction(() => window.voidNative.sent.filter(({ t }) => t === "speech.start").length === 2);
  await page.getByRole("button", { name: "Encerrar escuta" }).tap();
  await last("speech.abort");
  await mode("off");
  // Another screen of the app took the microphone: the page stops, and does not open it again behind that screen.
  await talk.tap();
  await page.waitForFunction(() => window.voidNative.sent.filter(({ t }) => t === "speech.start").length === 3);
  await say({ t: "speech", id: await last("speech.start"), e: "error", error: "audio-capture" });
  await mode("off");
  await page.waitForTimeout(1_500);
  assert.equal(await page.evaluate(() => window.voidNative.sent.filter(({ t }) => t === "speech.start").length), 3);
  // The back gesture closes a panel instead of the app.
  await page.getByRole("button", { name: "Abrir comando de texto e voz" }).tap();
  assert.equal(await page.evaluate(() => window.voidBack()), true);
  await page.locator(".command-overlay").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.voidBack()), false);
});
