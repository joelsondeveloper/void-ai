import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";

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
  localStorage.setItem("void:voz-flags", JSON.stringify(flags));
  class Recognition {
    constructor() { this.onstart = this.onend = this.onerror = this.onresult = null; }
    start() { setTimeout(() => this.onstart?.(), 10); }
    stop() { setTimeout(() => this.onend?.(), 10); }
    abort() {}
  }
  window.SpeechRecognition = Recognition;
  window.webkitSpeechRecognition = Recognition;
  window.__gum = 0;
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = (constraints) => { window.__gum++; return real(constraints); };
}

/** `expected`: console errors the test provokes on purpose (a refusal it checks), matched and left out. */
async function open(t, flags, expected = []) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce", permissions: ["microphone"] });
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
  const response = await page.goto(base + "/?debug=voz");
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

test("PCM tap off (the default): no worklet, nothing else changes", async (t) => {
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
    { pcm: true, micAberto: false, metricas: false, vad: false, bargeEstrito: false, ecoTotal: false, fimDeTurno: false, trilhaUnica: false });
  await panel(page).getByText(/Cortes prematuros: sem medição/).waitFor();
  await panel(page).getByText(/Barge-in: 0 provisórios/).waitFor();
});

test("with the voice flags off, nothing of the models is downloaded: no model, no onnxruntime, no worker", { timeout: 60_000 }, async (t) => {
  const { page, responses } = await open(t, { pcm: false, micAberto: false, metricas: false, vad: false, fimDeTurno: false });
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
  assert.equal(await page.evaluate(() => performance.getEntriesByType("resource").filter((entry) => /turn\.worker|smart-turn/.test(entry.name)).length), 0, "no Smart Turn worker");
  t.diagnostic(responses.length + " responses, " + scripts.length + " scripts, none of the models");
});

test("the models, once downloaded, are kept by the browser (30 days; onnxruntime's files a day)", async () => {
  const model = await fetch(base + "/models/smart-turn-v3.2-cpu.onnx", { method: "HEAD" });
  assert.equal(model.headers.get("cache-control"), "public, max-age=2592000");
  const runtime = await fetch(base + "/models/ort/ort-wasm-simd-threaded.wasm", { method: "HEAD" });
  assert.equal(runtime.headers.get("cache-control"), "public, max-age=86400");
});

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
