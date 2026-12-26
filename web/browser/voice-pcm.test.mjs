import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { enrolled } from "./parity.mjs";

// Voice plan, Phase 1: the PCM tap on a real Chromium with a real (fake-device) microphone fed by a committed WAV
// fixture, under the production build's Content-Security-Policy. Only the recognizer is replaced (it would try the
// network); getUserMedia, the AudioContext and the AudioWorklet are the browser's own.

const fixture = resolve("tests/fixtures/voice/ruido-fala.wav");
let server, browser, directory, base;

before(async () => {
  directory = mkdtempSync(join(tmpdir(), "void-pcm-"));
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((done) => socket.close(done));
  base = "http://127.0.0.1:" + port;
  server = spawn(process.execPath, ["--import", "tsx", "web/server.mjs"], {
    env: { ...process.env, VOID_WEB_PORT: String(port), VOID_WEB_DB: join(directory, "history.sqlite"), NEXT_TELEMETRY_DISABLED: "1",
      OPENROUTER_API_KEY: "", ELEVENLABS_API_KEY: "", VOID_ELEVENLABS_TTS: "0" },
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  await new Promise((done, fail) => {
    let output = "";
    const timer = setTimeout(() => { server.kill(); fail(new Error("Servidor web indisponível: " + output)); }, 60_000);
    const append = (chunk) => { output += chunk; if (output.includes("VOID MOCK —")) { clearTimeout(timer); done(); } };
    server.stdout.on("data", append);
    server.stderr.on("data", append);
    server.once("exit", () => { clearTimeout(timer); fail(new Error(output)); });
  });
  const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
  const executablePath = process.env.VOID_BROWSER_EXECUTABLE || (process.platform === "win32" && existsSync(edge) ? edge : undefined);
  browser = await chromium.launch({ executablePath, ...(executablePath ? {} : { channel: "chromium" }), args: ["--disable-lcd-text", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
    "--use-file-for-fake-audio-capture=" + fixture, "--autoplay-policy=no-user-gesture-required"] });
});

after(async () => {
  await browser?.close();
  if (server?.exitCode === null) { const closed = once(server, "exit"); server.kill(); await closed; }
  if (directory) rmSync(directory, { recursive: true, force: true });
});

/** A recognizer that starts and hears nothing, and a counter on the real getUserMedia. */
function quietRecognizer(flags) {
  // Version 2: every piece a test does not name is off. `null`: a new device, the defaults.
  if (flags && !localStorage.getItem("void:voz-flags")) localStorage.setItem("void:voz-flags", JSON.stringify({ v: 2, vad: false, bargeEstrito: false, bargeAberto: false,
    ecoTotal: false, fimDeTurno: false, trilhaUnica: false, calibracao: false, ...flags }));
  class Recognition {
    constructor() { this.onstart = this.onend = this.onerror = this.onresult = null; }
    start() { setTimeout(() => this.onstart?.(), 10); }
    stop() { setTimeout(() => this.onend?.(), 10); }
    abort() {}
  }
  window.SpeechRecognition = Recognition;
  window.webkitSpeechRecognition = Recognition;
  window.__gum = 0;
  window.__streams = [];
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (constraints) => { window.__gum++; const stream = await real(constraints); window.__streams.push(stream); return stream; };
}

/** `expected`: console errors the test provokes on purpose (a refusal it checks), matched and left out. */
async function open(t, flags, expected = [], device = {}, path = "/?debug=voz") {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce", permissions: ["microphone"], ...device });
  t.after(() => context.close());
  const page = await context.newPage();
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !expected.some((pattern) => pattern.test(message.text()))) failures.push(message.text());
  });
  t.after(() => assert.deepEqual(failures, [], "browser errors (a CSP refusal shows here)"));
  await page.addInitScript(quietRecognizer, flags);
  // Everything the page fetched, from the first request: the test of the flags off checks that no model came.
  const responses = [];
  page.on("response", (response) => responses.push(response));
  const response = await page.goto(base + path);
  await page.locator('[aria-label="Estado do sistema"]').filter({ hasText: "MOCK" }).waitFor();
  return { page, responses, csp: response.headers()["content-security-policy"] ?? "" };
}

const panel = (page) => page.getByRole("region", { name: "Depuração de voz" });

test("PCM tap: the worklet loads under the production CSP, from the one microphone, and frames flow", async (t) => {
  const { page, csp } = await open(t, { pcm: true, micAberto: false, metricas: false });
  assert.match(csp, /script-src 'self' 'nonce-[^']+' 'strict-dynamic' 'wasm-unsafe-eval';/, "the production policy (Phase 2)");
  assert.match(csp, /worker-src 'self' blob:/);
  await page.getByRole("button", { name: "Clique para falar" }).first().click();
  await panel(page).getByText(/pcm\.aberto taxa=\d+/).waitFor({ timeout: 15_000 });
  // The floor line carries the PCM tap's own RMS once a 5 s window closes: frames reached the page.
  const noise = panel(page).getByText(/\bruido piso=[\d.]+ .*pcm=[\d.]+/).first();
  await noise.waitFor({ timeout: 15_000 });
  const pcm = Number((await noise.textContent()).match(/pcm=([\d.]+)/)[1]);
  assert.ok(pcm > 0.0005, "the tap heard the fixture: " + pcm);
  assert.equal(await page.evaluate(() => window.__gum), 1, "one getUserMedia: the tap uses the same microphone");
  await panel(page).getByText(/mic\.aberto .*eco=/).waitFor();
  await page.screenshot({ path: join(directory, "pcm.png") });
});

test("PCM tap off: no worklet, nothing else changes", async (t) => {
  const { page } = await open(t, { pcm: false, micAberto: false, metricas: false });
  await page.getByRole("button", { name: "Clique para falar" }).first().click();
  await panel(page).getByText(/mic\.aberto/).waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1_500);
  assert.equal(await panel(page).getByText(/pcm\./).count(), 0);
});

test("the panel switches the flags and keeps them per device; the metric lines are there", async (t) => {
  const { page } = await open(t, { pcm: false, micAberto: false, metricas: false });
  const flags = panel(page).getByRole("group", { name: "Flags da voz" });
  await flags.getByLabel("Captura PCM 16 kHz (AudioWorklet)").check();
  assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem("void:voz-flags"))),
    { v: 2, pcm: true, micAberto: false, metricas: false, vad: false, bargeEstrito: false, bargeAberto: false, ecoTotal: false, fimDeTurno: false, trilhaUnica: false, calibracao: false, vozDoDono: false, filtroDono: false, wakeAcustico: false });
  await panel(page).getByText(/Cortes prematuros: sem medição/).waitFor();
  await panel(page).getByText(/Barge-in: 0 provisórios/).waitFor();
});

test("a new device: the defaults load the VAD and Smart Turn, the room is calibrated by itself and only numbers are kept", { timeout: 90_000 }, async (t) => {
  const { page, responses } = await open(t, null);
  const flags = panel(page).getByRole("group", { name: "Flags da voz" });
  for (const name of ["VAD neural", "Barge-in estrito", "Cancelar eco", "Smart Turn", "trilha do VOID", "Calibração passiva"]) {
    assert.equal(await flags.getByRole("checkbox", { name: new RegExp(name, "i") }).isChecked(), true, name);
  }
  assert.deepEqual(responses.map((response) => new URL(response.url()).pathname).filter((path) => path.startsWith("/models/")), [], "nothing before the microphone opens");
  await page.getByRole("button", { name: "Clique para falar" }).first().click();
  await panel(page).getByText(/vad\.carregado ms=\d+/).waitFor({ timeout: 30_000 });
  await panel(page).getByText(/turno\.modelo ms=\d+/).waitFor({ timeout: 45_000 });
  await panel(page).getByText(/calibracao motivo=ambiente/).first().waitFor({ timeout: 45_000 });
  const line = panel(page).getByRole("group", { name: "Calibração da escuta" }).getByRole("listitem").filter({ hasText: "ambiente" }).last();
  t.diagnostic(await line.textContent());
  const kept = JSON.parse(await page.evaluate(() => localStorage.getItem("void:voz-calibracao")));
  assert.deepEqual(Object.keys(kept), ["v", "ultima"]);
  for (const [key, value] of Object.entries(kept.ultima)) assert.equal(typeof value, key === "motivo" ? "string" : "number", key);
  assert.ok(kept.ultima.positivo >= 0.55 && kept.ultima.positivo <= 0.7);
  assert.equal(await panel(page).getByText(/(vad|turno|pcm)\.erro/).count(), 0);
  assert.equal(await page.evaluate(() => window.__gum), 1, "one getUserMedia, for all of it");
  assert.equal((await page.evaluate(() => indexedDB.databases())).some((db) => db.name === "void-voice-owner"), false, "no voiceprint was made");
  assert.deepEqual([...new Set(responses.map((response) => new URL(response.url()).origin))], [base], "nothing leaves this origin");
});

test("Settings › Voz: the same switches as the panel, both ways, kept after a reload", { timeout: 60_000 }, async (t) => {
  const { page } = await open(t, null);
  const flags = panel(page).getByRole("group", { name: "Flags da voz" });
  const settings = async () => {
    if (!await page.locator(".deck").count()) await page.getByRole("button", { name: "Abrir workspace" }).evaluate((node) => node.click());
    await page.getByRole("group", { name: "Painéis" }).getByRole("button", { name: "Configurações" }).evaluate((node) => node.click());
    const dialog = page.getByRole("dialog", { name: "Painel de controle" });
    await dialog.getByRole("tab", { name: "Voz", exact: true }).click();
    await dialog.locator("summary", { hasText: "Ajustes da escuta" }).click();
    return dialog;
  };
  const dialog = await settings();
  const names = ["Separar fala de ruído", "Cancelar o som do computador", "Exigir duas palavras para interromper", "Esperar você terminar de pensar", "Um microfone só", "Ajustar ao ambiente sozinho"];
  for (const name of names) assert.equal(await dialog.getByRole("switch", { name }).isChecked(), true, name);
  await dialog.getByRole("switch", { name: names[0] }).click();
  assert.equal(await flags.getByRole("checkbox", { name: /VAD neural/i }).isChecked(), false, "the panel follows");
  await page.reload();
  assert.equal(await (await settings()).getByRole("switch", { name: names[0] }).isChecked(), false, "a choice stays");
});

test("with the voice flags off, nothing of the models is downloaded: no model, no onnxruntime, no worker", { timeout: 60_000 }, async (t) => {
  const { page, responses } = await open(t, { pcm: false, micAberto: false, metricas: false, vad: false, fimDeTurno: false, vozDoDono: false, wakeAcustico: false });
  await page.getByRole("button", { name: "Clique para falar" }).first().click();
  // The fake microphone plays the fixture: speech, pauses, a turn that ends. Long enough for anything lazy to load.
  await panel(page).getByText(/turno\.fim/).first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2_000);
  const urls = responses.map((response) => new URL(response.url()).pathname);
  assert.deepEqual(urls.filter((path) => path.startsWith("/models/")), [], "no model nor onnxruntime file");
  // onnxruntime-web is bundled into its own chunk, fetched only by the dynamic import of a flag.
  const scripts = responses.filter((response) => /\.m?js$/.test(new URL(response.url()).pathname));
  const loaded = await Promise.all(scripts.map(async (response) => (await response.text().catch(() => "")).includes("ort-wasm-simd-threaded")));
  assert.equal(loaded.filter(Boolean).length, 0, "no onnxruntime code");
  assert.equal(await page.evaluate(() => performance.getEntriesByType("resource").filter((entry) => /turn\.worker|smart-turn|wake\.worker|owner\.worker/.test(entry.name)).length), 0, "no model worker");
  t.diagnostic(responses.length + " responses, " + scripts.length + " scripts, none of the models");
});

test("the models, once downloaded, are kept by the browser (30 days; onnxruntime's files a day)", async () => {
  const model = await fetch(base + "/models/smart-turn-v3.2-cpu.onnx", { method: "HEAD" });
  assert.equal(model.headers.get("cache-control"), "public, max-age=2592000");
  const runtime = await fetch(base + "/models/ort/ort-wasm-simd-threaded.wasm", { method: "HEAD" });
  assert.equal(runtime.headers.get("cache-control"), "public, max-age=86400");
});

test("Voz do dono: consent before any download, enrolment from the microphone, a score, encrypted on the device, and Apagar minha voz", { timeout: 240_000 }, async (t) => {
  const { page, responses } = await open(t, { pcm: false, micAberto: false, metricas: false, vad: false, fimDeTurno: false, vozDoDono: true });
  const models = () => responses.map((response) => new URL(response.url()).pathname).filter((path) => path.includes("campplus"));
  await panel(page).getByRole("button", { name: "Cadastrar minha voz" }).click();
  await panel(page).getByText("Não é senha nem autenticação.").waitFor();
  assert.deepEqual(models(), [], "nothing downloaded before the consent");
  await panel(page).getByRole("button", { name: "Concordo e quero cadastrar" }).click();
  // The fake microphone loops the fixture (a fan, then speech): each take ends a second after the speech.
  for (let sentence = 1; sentence <= 8; sentence++) {
    await panel(page).getByText(`Frase ${sentence} de 8`).waitFor({ timeout: 60_000 });
    for (let attempt = 0; ; attempt++) {
      await panel(page).getByRole("button", { name: /^Gravar/ }).click();
      await panel(page).getByRole("button", { name: /^Gravar/ }).or(panel(page).getByText("Pronto: sua voz está cadastrada.")).first().waitFor({ timeout: 30_000 });
      const done = await panel(page).getByText(`Frase ${sentence} de 8`).count() === 0;
      if (done || attempt === 3) break;
      t.diagnostic(`frase ${sentence}, nova tentativa: ` + await panel(page).getByRole("alert").first().textContent().catch(() => ""));
    }
  }
  await panel(page).getByText("Pronto: sua voz está cadastrada.").waitFor({ timeout: 60_000 });
  assert.ok(models().length >= 1, "the model came after the consent");
  const kept = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("void-voice-owner");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const store = request.result.transaction("vault").objectStore("vault");
      const print = store.get("print");
      const key = store.get("key");
      print.transaction.oncomplete = () => {
        resolve({ data: Object.prototype.toString.call(print.result.data), iv: print.result.iv.length,
          extractable: key.result.extractable, algorithm: key.result.algorithm.name });
        request.result.close();
      };
    };
  }));
  assert.deepEqual(kept, { data: "[object ArrayBuffer]", iv: 12, extractable: false, algorithm: "AES-GCM" }, "encrypted, with a key that cannot leave");
  // Listening again: the sentences of the same voice get a high score; nothing is blocked.
  await page.getByRole("button", { name: "Clique para falar" }).first().click();
  // A whole sentence: the microphone may open in the middle of the looping fixture, and that piece (0.7 s) says little.
  const score = panel(page).getByText(/dono\.nota nota=[\d.]+ ms=\d+ audioMs=\d{4}/).first();
  await score.waitFor({ timeout: 45_000 });
  const nota = Number((await score.textContent()).match(/nota=([\d.]+)/)[1]);
  t.diagnostic("score of the enrolled voice: " + nota);
  assert.ok(nota > 0.5, "the same voice scores " + nota);
  // The second switch, off until the person turns it on: the enrolled voice is judged piece by piece, and is the owner's.
  const others = panel(page).getByRole("switch", { name: "Ignorar outras vozes" });
  assert.equal(await others.getAttribute("aria-checked"), "false");
  await others.click();
  const piece = panel(page).getByText(/dono\.trecho nota=[\d.]+ .*meu=true/).first();
  await piece.waitFor({ timeout: 45_000 });
  t.diagnostic("piece of the enrolled voice: " + await piece.textContent());
  await panel(page).getByRole("button", { name: "Apagar minha voz" }).click();
  await panel(page).getByRole("button", { name: "Apagar de vez" }).click();
  await page.getByText("Sua voz foi apagada deste aparelho.").first().waitFor();
  assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some((db) => db.name === "void-voice-owner")), false, "nothing left in IndexedDB");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("void:voz-flags")).vozDoDono), false, "the flag turned off");
  assert.equal(await panel(page).getByRole("checkbox", { name: /Voz do dono/ }).isChecked(), false);
  assert.deepEqual([...new Set(responses.map((response) => new URL(response.url()).origin))], [base], "nothing leaves this origin");
});

test("Wake word acústica: without the trained \"void\" model a trace says so; with a head, each sentence gets a peak, on the device", { timeout: 180_000 }, async (t) => {
  const flags = { pcm: false, micAberto: false, metricas: false, vad: false, fimDeTurno: false, vozDoDono: false, wakeAcustico: true };
  {
    const { page } = await open(t, flags, [/void-wakeword\.onnx/, /404/]);
    await page.getByRole("button", { name: "Clique para falar" }).first().click();
    await panel(page).getByText(/wake\.erro .*ainda não foi treinado/).first().waitFor({ timeout: 60_000 });
  }
  // Hey Buddy's published "hey buddy" head stands in for the "void" one (same input, 16 × 96 embeddings).
  const { page, responses } = await open(t, flags);
  await page.route("**/models/void-wakeword.onnx", (route) => route.fulfill({ status: 200, contentType: "application/octet-stream",
    body: readFileSync("tests/fixtures/voice/hey-buddy-head.onnx") }));
  await page.getByRole("button", { name: "Clique para falar" }).first().click();
  await panel(page).getByText(/wake\.modelo/).first().waitFor({ timeout: 60_000 });
  const score = panel(page).getByText(/wake\.acustico .*pico=[\d.]+/).first();
  await score.waitFor({ timeout: 90_000 });
  const text = await score.textContent();
  t.diagnostic(text);
  assert.match(text, /passos=\d+/);
  assert.match(text, /dormindo=false/);
  const paths = responses.map((response) => new URL(response.url()).pathname);
  assert.ok(paths.includes("/models/wake-mel-spectrogram.onnx") && paths.includes("/models/wake-speech-embedding.onnx"));
  assert.deepEqual([...new Set(responses.map((response) => new URL(response.url()).origin))], [base], "nothing leaves this origin");
});

test("Voz do dono between devices: its own consent, the code, and Apagar minha voz reaches both", { timeout: 120_000 }, async (t) => {
  const flags = { vozDoDono: true };
  const first = await open(t, flags);
  await first.page.evaluate(enrolled);
  await first.page.reload();
  const sent = [];
  first.page.on("request", (request) => { if (request.method() === "POST" && request.url().includes("/api/voice-print")) sent.push(request.postData()); });
  await panel(first.page).getByRole("button", { name: "Usar em todos os meus aparelhos" }).click();
  await panel(first.page).getByText("É um dado biométrico,").waitFor();
  assert.deepEqual(sent, [], "nothing leaves before the consent");
  await panel(first.page).getByRole("button", { name: "Concordo e quero sincronizar" }).click();
  await panel(first.page).getByText(/Pronto: sua voz está sincronizada/).waitFor();
  assert.equal(sent.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(sent[0])).sort(), ["consent", "data", "device", "format", "generation", "group", "iv"]);
  await panel(first.page).getByRole("button", { name: "Adicionar aparelho" }).click();
  const code = await panel(first.page).getByLabel("Código").textContent();
  assert.match(code, /^(?:[0-9A-Z]{4}-){3}[0-9A-Z]{4}$/);
  if (process.env.VOID_SCREENSHOTS) await panel(first.page).locator(".owner-voice").first().screenshot({ path: join(process.env.VOID_SCREENSHOTS, "codigo.png") });

  const second = await open(t, flags);
  await panel(second.page).getByRole("button", { name: "Usar a voz da minha conta" }).click();
  await panel(second.page).getByLabel("Código do outro aparelho").fill(code.toLowerCase());
  await panel(second.page).getByRole("button", { name: "Concordo e quero usar aqui" }).click();
  await panel(second.page).getByText("Pronto: este aparelho já conhece a sua voz.").waitFor();
  assert.equal(await second.page.evaluate(() => new Promise((done) => {
    const request = indexedDB.open("void-voice-owner");
    request.onsuccess = () => {
      const keys = request.result.transaction("vault").objectStore("vault").getAllKeys();
      keys.onsuccess = () => { request.result.close(); done(keys.result.join()); };
    };
  })), "group,key,print", "kept on the new device, encrypted");
  assert.ok(sent.every((body) => !body.includes(code) && !body.includes(code.replaceAll("-", ""))), "the code never goes to the server");

  await panel(second.page).getByRole("button", { name: "Apagar minha voz" }).click();
  await panel(second.page).getByRole("button", { name: "Apagar de vez" }).click();
  await second.page.getByText(/apagada deste aparelho e do servidor/).first().waitFor();
  await first.page.reload();
  await first.page.getByText("Sua voz foi apagada em outro aparelho, e agora neste também.").first().waitFor();
  for (const { page } of [first, second]) {
    assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some((db) => db.name === "void-voice-owner")), false);
    assert.equal(await page.evaluate(() => localStorage.getItem("void:voz-sync")), null);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("void:voz-flags")).vozDoDono), false);
  }
  const state = await (await fetch(base + "/api/voice-print")).json();
  assert.equal(state.state, "none");
  assert.deepEqual(state.erasing, []);
});

test("Voz do dono on a phone in turn mode: shown as unavailable, nothing downloaded", { timeout: 60_000 }, async (t) => {
  const { page, responses } = await open(t, { pcm: false, micAberto: false, metricas: false, vad: false, fimDeTurno: false, vozDoDono: true }, [],
    { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await panel(page).getByText(/Voz do dono indisponível neste aparelho/).waitFor();
  assert.equal(await panel(page).getByRole("button", { name: "Cadastrar minha voz" }).count(), 0);
  assert.deepEqual(responses.map((response) => new URL(response.url()).pathname).filter((path) => path.startsWith("/models/")), []);
});

const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const quiet = { pcm: false, micAberto: false, metricas: false, vad: false, fimDeTurno: false };
/** The Control Panel on one tab, on a computer or a phone. */
async function controlPanel(page, tab) {
  await page.locator('[aria-label="Estado do sistema"]').filter({ hasText: "MOCK" }).waitFor();
  if (await page.locator(".focus-shell").count()) await page.locator(".focus-enter").evaluate((node) => node.click());
  await page.getByRole("button", { name: "Configurações", exact: true }).first().evaluate((node) => node.click());
  const dialog = page.getByRole("dialog", { name: "Painel de controle" });
  await dialog.getByRole("tab", { name: tab, exact: true }).click();
  return dialog;
}
const ownerSection = (dialog) => dialog.getByRole("region", { name: "Voz do dono" });
const storedFlags = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("void:voz-flags") ?? "{}"));

test("Settings › Voz always shows Voz do dono: off, and nothing downloaded, recorded or sent before Concordo", { timeout: 60_000 }, async (t) => {
  const { page, responses } = await open(t, quiet, [], {}, "/");
  const sent = [];
  page.on("request", (request) => { if (request.method() !== "GET") sent.push(request.url()); });
  const microphones = await page.evaluate(() => window.__gum);
  const dialog = await controlPanel(page, "Voz");
  await ownerSection(dialog).getByText("Nenhuma voz cadastrada neste aparelho.").waitFor();
  assert.equal(await panel(page).count(), 0, "without the diagnosis");
  await ownerSection(dialog).getByRole("button", { name: "Cadastrar minha voz" }).click();
  const consent = dialog.getByRole("region", { name: "Reconhecer a sua voz" });
  await consent.getByRole("button", { name: "Concordo e quero cadastrar" }).waitFor();
  await consent.getByRole("button", { name: "Agora não" }).click();
  await ownerSection(dialog).getByRole("button", { name: "Cadastrar minha voz" }).waitFor();
  assert.deepEqual(responses.map((response) => new URL(response.url()).pathname).filter((path) => /^\/models\/|owner\.worker/.test(path)), []);
  assert.equal(await page.evaluate(() => window.__gum), microphones, "no microphone was opened for it");
  assert.deepEqual(sent, []);
  const flags = await storedFlags(page);
  assert.deepEqual([!!flags.vozDoDono, !!flags.filtroDono], [false, false], "seeing it turns nothing on");
  assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some((db) => db.name === "void-voice-owner" )), false, "and keeps nothing");
});

test("Settings › Voz: a voice kept here with the flag off says so, the filter turns it on, and the section stays after Apagar", { timeout: 60_000 }, async (t) => {
  const { page } = await open(t, quiet, [], {}, "/");
  await page.evaluate(enrolled);
  await page.reload();
  const section = ownerSection(await controlPanel(page, "Voz"));
  await section.getByText(/O reconhecimento está desligado/).waitFor();
  const others = section.getByRole("switch", { name: "Ignorar outras vozes" });
  assert.equal(await others.getAttribute("aria-checked"), "false");
  await others.click();
  await section.getByText(/o que outra pessoa ou a TV disser é ignorado/).waitFor();
  let flags = await storedFlags(page);
  assert.deepEqual([flags.vozDoDono, flags.filtroDono], [true, true]);
  await section.getByRole("button", { name: "Apagar minha voz" }).click();
  await section.getByRole("button", { name: "Apagar de vez" }).click();
  await section.getByText("Sua voz foi apagada deste aparelho.").waitFor();
  await section.getByRole("button", { name: "Cadastrar minha voz" }).waitFor();
  flags = await storedFlags(page);
  assert.deepEqual([flags.vozDoDono, flags.filtroDono], [false, false]);
});

test("Settings › Voz on a phone: the notice, the account's voice erased from there, and the confirmation in the section", { timeout: 90_000 }, async (t) => {
  const computer = await open(t, quiet, [], {}, "/");
  await computer.page.evaluate(enrolled);
  await computer.page.reload();
  const there = ownerSection(await controlPanel(computer.page, "Voz"));
  await there.getByRole("button", { name: "Usar em todos os meus aparelhos" }).click();
  await there.getByRole("button", { name: "Concordo e quero sincronizar" }).click();
  await there.getByText(/Pronto: sua voz está sincronizada/).waitFor();

  const { page, responses } = await open(t, quiet, [], phone, "/");
  const section = ownerSection(await controlPanel(page, "Voz"));
  await section.getByText(/Voz do dono indisponível neste aparelho/).waitFor();
  assert.equal(await section.getByRole("button", { name: "Cadastrar minha voz" }).count(), 0);
  await section.getByRole("button", { name: "Apagar da conta e de todos" }).click();
  await section.getByRole("button", { name: "Apagar de vez" }).click();
  await section.getByText(/Sua voz foi apagada deste aparelho e do servidor/).waitFor();
  await section.getByText(/Voz do dono indisponível neste aparelho/).waitFor();
  assert.equal(await section.getByRole("button", { name: "Apagar da conta e de todos" }).count(), 0);
  assert.equal((await (await fetch(base + "/api/voice-print")).json()).state, "none");
  assert.deepEqual(responses.map((response) => new URL(response.url()).pathname).filter((path) => path.startsWith("/models/")), []);
});

for (const [how, ends] of [["leaving Settings", true], ["a failed download", false]]) {
  test("Voz do dono: " + how + " while the model downloads closes the microphone, keeps nothing, and VOID listens again", { timeout: 90_000 }, async (t) => {
    const { page } = await open(t, quiet, ends ? [] : [/Failed to load resource|campplus/], {}, "/");
    let release, asked;
    const held = new Promise((done) => { release = done; }), requested = new Promise((done) => { asked = done; });
    await page.context().route(/campplus/, async (route) => { asked(); await held; await (ends ? route.continue() : route.abort()).catch(() => {}); });
    // The microphone was allowed on an earlier visit: hands-free opens it by itself.
    await page.evaluate(() => localStorage.setItem("void:voice-hands-free-mic", "granted"));
    await page.reload();
    await page.waitForFunction(() => window.__streams.length > 0);
    const live = () => page.evaluate(() => window.__streams.map((stream) => stream.getTracks().some((track) => track.readyState === "live")));
    const dialog = await controlPanel(page, "Voz");
    await ownerSection(dialog).getByRole("button", { name: "Cadastrar minha voz" }).click();
    const before = (await live()).length;
    await dialog.getByRole("button", { name: "Concordo e quero cadastrar" }).click();
    await requested;
    assert.equal((await live())[before], true, "the enrolment opened the microphone");
    if (!ends) { release(); await dialog.getByText(/Não consegui abrir o microfone ou baixar o modelo/).waitFor(); }
    else assert.equal(await dialog.getByText(/Baixando o modelo/).count(), 1);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    if (ends) { release(); await page.waitForTimeout(6_000); }
    assert.equal((await live())[before], false, "the enrolment's microphone is closed");
    await page.waitForFunction((count) => window.__streams.length > count, before + 1, { timeout: 15_000 });
    const flags = await storedFlags(page);
    assert.deepEqual([!!flags.vozDoDono, !!flags.filtroDono], [false, false]);
    await ownerSection(await controlPanel(page, "Voz")).getByText("Nenhuma voz cadastrada neste aparelho.").waitFor();
  });
}

for (const [where, device] of [["a computer", {}], ["a phone", phone]]) {
  test("Avançado opens and closes the voice diagnosis on " + where + ", on the same page", { timeout: 60_000 }, async (t) => {
    const { page } = await open(t, quiet, [/404/], device, "/"); // Spotify, not set up here, answers 404 and its switch stays hidden.
    const dialog = await controlPanel(page, "Avançado");
    await page.evaluate(() => { window.__same = true; });
    await dialog.locator("summary", { hasText: "Diagnóstico da escuta" }).click();
    await dialog.getByRole("button", { name: "Abrir o diagnóstico da voz" }).click();
    await panel(page).waitFor();
    assert.equal(new URL(page.url()).search, "?debug=voz", "a reload keeps it, and the tray of the PC app sees it");
    await panel(page).getByText(/perfil/).first().waitFor();
    if (process.env.VOID_SCREENSHOTS) await page.screenshot({ path: join(process.env.VOID_SCREENSHOTS, "diagnostico-" + where.slice(2) + ".png") });
    await panel(page).getByRole("button", { name: "Fechar", exact: true }).click();
    await panel(page).waitFor({ state: "detached" });
    // And by the same button that opened it.
    const button = dialog.getByRole("button", { name: /o diagnóstico da voz$/ });
    await button.click();
    await panel(page).waitFor();
    await button.evaluate((node) => node.click());
    await panel(page).waitFor({ state: "detached" });
    assert.deepEqual([new URL(page.url()).search, await page.evaluate(() => window.__same)], ["", true], "never loaded again");
  });
}

test("Silero VAD: the model and onnxruntime-web load from this origin under the CSP and hear the fixture's speech", { timeout: 60_000 }, async (t) => {
  const { page } = await open(t, { pcm: false, micAberto: false, metricas: false, vad: true });
  const requests = [];
  page.on("request", (request) => requests.push(new URL(request.url()).origin));
  await page.getByRole("button", { name: "Clique para falar" }).first().click();
  const loaded = panel(page).getByText(/vad\.carregado ms=\d+/);
  await loaded.waitFor({ timeout: 20_000 });
  // The fixture: 1.5 s of fan, then speech over it. The VAD closes a real segment.
  await panel(page).getByText(/vad\.fim real=true/).first().waitFor({ timeout: 20_000 });
  const noise = panel(page).getByText(/\bruido .*vadMs=[\d.]+/).first();
  await noise.waitFor({ timeout: 15_000 });
  const ms = Number((await noise.textContent()).match(/vadMs=([\d.]+)/)[1]);
  assert.ok(ms < 16, "a 32 ms frame takes " + ms + " ms");
  t.diagnostic("load " + (await loaded.textContent()).match(/ms=(\d+)/)[1] + " ms, " + ms + " ms per frame");
  assert.equal(await panel(page).getByText(/vad\.erro/).count(), 0);
  assert.equal(await page.evaluate(() => window.__gum), 1, "still one getUserMedia");
  assert.deepEqual([...new Set(requests)], [base], "nothing leaves this origin");
});

test("Smart Turn: the worker and the model load from this origin under the CSP and judge the fixture's pauses", { timeout: 90_000 }, async (t) => {
  const { page } = await open(t, { pcm: false, micAberto: false, metricas: false, vad: true, fimDeTurno: true });
  const requests = [];
  page.on("request", (request) => requests.push(new URL(request.url()).origin));
  await page.getByRole("button", { name: "Clique para falar" }).first().click();
  const loaded = panel(page).getByText(/turno\.modelo ms=\d+/);
  await loaded.waitFor({ timeout: 45_000 });
  const judged = panel(page).getByText(/turno\.avaliado prob=[\d.]+ ms=\d+/).first();
  await judged.waitFor({ timeout: 30_000 });
  const ms = Number((await judged.textContent()).match(/ ms=(\d+)/)[1]);
  assert.equal(await panel(page).getByText(/turno\.erro/).count(), 0);
  assert.equal(await page.evaluate(() => window.__gum), 1, "still one getUserMedia");
  assert.deepEqual([...new Set(requests)], [base], "nothing leaves this origin");
  t.diagnostic("load " + (await loaded.textContent()).match(/ms=(\d+)/)[1] + " ms, " + ms + " ms per judgment (in the worker)");
});

test("what the CSP allows (Phase 2): WebAssembly compiles; workers from this origin or a blob, not from elsewhere", async (t) => {
  const { page } = await open(t, { pcm: false, micAberto: false, metricas: false },
    [/Creating a worker from 'data:.*violates .*"worker-src 'self' blob:"/]);
  const result = await page.evaluate(async () => {
    // The smallest valid module: "\0asm", version 1.
    const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
    const wasm = await WebAssembly.compile(bytes).then(() => "ok", (error) => error.name);
    const worker = (url) => new Promise((done) => {
      try {
        const w = new Worker(url);
        w.onmessage = () => { done("ok"); w.terminate(); };
        w.onerror = (event) => { event.preventDefault(); done("erro"); w.terminate(); };
      } catch (error) { done(error.name); }
    });
    const blob = await worker(URL.createObjectURL(new Blob(["postMessage(1)"], { type: "text/javascript" })));
    const data = await worker("data:text/javascript,postMessage(1)");
    return { wasm, blob, data };
  });
  assert.equal(result.blob, "ok", "a blob worker runs");
  assert.notEqual(result.data, "ok", "a data: worker is refused by worker-src");
  assert.equal(result.wasm, "ok", "WebAssembly compiles ('wasm-unsafe-eval')");
});
