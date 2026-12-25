// The tray has the same sound as the open window: ElevenLabs' voice and the wake and sleep chimes, in the real app.
//   node --import tsx desktop-app/tray-audio.mjs <folder with VOID.exe>
// The recognizer and the voice service are simulated; the players are the WebView's own. No microphone, no paid call.
// Plain CDP on purpose: Playwright turns focus emulation on, and a hidden page then says it is visible.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { mockInput } from "../web/browser/voice-input-scenarios.mjs";

const exe = resolve(process.argv[2] ?? ".", "VOID.exe"), port = 3413, home = `http://127.0.0.1:${port}/`;
const folder = mkdtempSync(join(tmpdir(), "void-tray-"));

/** Before the page: a microphone with a quiet room and a recorded voice, which the page's own speech models judge, a recognizer that hears what the test says, and a log of what sounds. */
const simulated = (mock, tone, speech) => {
  // The permission was given on an earlier visit: it starts asleep, waiting for its name.
  sessionStorage.setItem("mic-test-permission", "granted");
  localStorage.setItem("void:voice-hands-free-mic", "granted");
  const Real = window.AudioContext;
  mock();
  window.AudioContext = Real;
  const log = window.trayLog = { chimes: [], system: [], audios: [], voice: 0 };
  navigator.mediaDevices.getUserMedia = async () => {
    const context = new Real(), out = context.createMediaStreamDestination();
    const play = (buffer, ...when) => { const source = Object.assign(context.createBufferSource(), { buffer }); source.connect(out); source.start(...when); return source; };
    const room = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
    room.getChannelData(0).forEach((_, i, samples) => { samples[i] = (Math.random() - 0.5) * 0.004; });
    play(room).loop = true;
    const voice = await context.decodeAudioData(Uint8Array.from(atob(speech), (c) => c.charCodeAt(0)).buffer);
    window.speak = () => play(voice, 0, 0.8, 1.9);
    return out.stream;
  };
  const start = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function (...when) {
    log.chimes.push([this.context.state, Math.round(this.frequency.value)]);
    return start.apply(this, when);
  };
  const setValue = AudioParam.prototype.setValueAtTime;
  AudioParam.prototype.setValueAtTime = function (value, at) { if (value > 200) this.value = value; return setValue.call(this, value, at); };
  const Player = window.Audio;
  window.Audio = function () {
    const audio = new Player(), entry = { events: [], at: 0 };
    log.audios.push(entry);
    for (const name of ["loadstart", "playing", "ended", "error"]) audio.addEventListener(name, () => { entry.events.push(name); entry.at = audio.currentTime; });
    return audio;
  };
  const engine = new EventTarget();
  engine.getVoices = () => [{ name: "Daniel", lang: "pt-BR", voiceURI: "daniel", localService: true }];
  engine.speak = (utterance) => { log.system.push(utterance.text); utterance.onstart?.(); setTimeout(() => utterance.onend?.(), 200); };
  engine.cancel = () => {};
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  const fetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const path = new URL(typeof input === "string" ? input : input.url, location.href).pathname;
    if (path.endsWith("/voice")) {
      log.voice++;
      return new Response(Uint8Array.from(atob(tone), (c) => c.charCodeAt(0)), { headers: { "Content-Type": "audio/mpeg", "x-voice-parts": "1" } });
    }
    const response = await fetch(input, init);
    if (path !== "/api/system") return response;
    return Response.json({ ...await response.json(), voice: { enabled: true, issue: null } });
  };
  localStorage.setItem("void:voice-pause", "0.5");
};

const server = spawn(process.execPath, ["--import", "tsx", "web/server.mjs"], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true,
  env: { ...process.env, VOID_WEB_PORT: String(port), VOID_WEB_DB: join(folder, "web.sqlite"), NEXT_TELEMETRY_DISABLED: "1",
    OPENROUTER_API_KEY: "", ELEVENLABS_API_KEY: "", VOID_ELEVENLABS_TTS: "0" } });
await new Promise((done, fail) => { server.once("exit", () => fail(new Error("o servidor não abriu"))); server.stdout.on("data", (text) => { if (String(text).includes("VOID MOCK")) done(); }); });

const app = spawn(exe, { stdio: "ignore", env: { ...process.env, VOID_DESKTOP_URL: home, VOID_LINK_DRY_RUN: "1", VOID_LINK_HOME: folder,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9333" } });
async function attach() {
  for (let i = 0; i < 80; i++, await wait(400)) {
    const target = (await fetch("http://127.0.0.1:9333/json").then((r) => r.json()).catch(() => [])).find((t) => t.type === "page" && t.url.startsWith(home));
    if (!target) continue;
    const socket = new WebSocket(target.webSocketDebuggerUrl), waiting = new Map();
    await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
    socket.onmessage = ({ data }) => { const message = JSON.parse(data); waiting.get(message.id)?.(message); };
    let id = 0;
    const send = (method, params = {}) => new Promise((done) => { waiting.set(++id, done); socket.send(JSON.stringify({ id, method, params })); });
    return { send, async run(expression) {
      const { result } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "falhou na página");
      return result.result.value;
    } };
  }
  throw new Error("a janela do app não abriu");
}
/** The X of the window, as a click on it. */
const close = () => execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "desktop-app/close-window.ps1", String(app.pid)], { encoding: "utf8" }).trim();

let page;
const log = () => page.run("window.trayLog");
async function until(what, check, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await check()) { console.log("ok ·", what); return; }
  throw new assert.AssertionError({ message: `${what}\n${JSON.stringify(await log())}\n${await page.run("document.body.innerText.slice(0, 900)")}` });
}
const says = (text) => () => page.run(`!!document.body?.textContent.includes(${JSON.stringify(text)})`);
async function talk(text) {
  await page.run(`window.inputMock.pending = ${JSON.stringify(text)}; window.speak(); 0`);
}
/** One conversation from asleep to asleep, and what was heard. */
async function conversation() {
  await until("dormindo, esperando o nome", says("diga “VOID”"));
  await until("o detector de voz mediu o ambiente", () => page.run("!!localStorage.getItem('void:voz-calibracao')"), 45_000);
  const before = await log(), starts = await page.run("window.inputMock.starts");
  await talk("void que horas são");
  await until("o som de acordar", async () => (await log()).chimes.length > before.chimes.length);
  await until("a voz da ElevenLabs, até o fim", async () => (await log()).audios.slice(before.audios.length).some(({ events, at }) => events.includes("ended") && at > 2), 30_000);
  await until("escutando de novo", async () => await page.run("window.inputMock.starts") > starts && await says("fale agora")());
  const awake = (await log()).chimes.length;
  await talk("pode dormir");
  await until("o som de dormir", async () => (await log()).chimes.length > awake);
  const { chimes, system } = await log();
  assert.deepEqual(system, [], "a voz do sistema falou no lugar da ElevenLabs");
  assert.ok(chimes.every(([state]) => state === "running"), "som num contexto parado");
  return chimes.slice(before.chimes.length).map(([, frequency]) => frequency);
}

try {
  page = await attach();
  // A reload in the middle of the first load would be lost.
  for (let i = 0; i < 100 && !await page.run("document.readyState === 'complete' && !!document.querySelector('[aria-label=\"Estado do sistema\"]')").catch(() => false); i++) await wait(200);
  await page.send("Page.enable");
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `(${simulated})(${mockInput}, ${JSON.stringify(readFileSync("desktop-app/tone.mp3").toString("base64"))}, ${JSON.stringify(readFileSync("tests/fixtures/voice/fala.wav").toString("base64"))})` });
  // Closed before anything sounded: the case that failed.
  await page.send("Page.reload");
  await until("a página abriu", async () => await page.run("!!window.trayLog") && await says("diga “VOID”")());
  assert.equal(await page.run("document.hidden"), false);
  assert.equal(close(), "False", "a janela sumiu");
  assert.equal(await page.run("document.hidden"), true);
  const tray = await conversation();
  // Reloaded while hidden, as after a new version: the speech models load there too.
  await page.run("localStorage.removeItem('void:voz-calibracao')");
  await page.send("Page.reload");
  await until("recarregou na bandeja", async () => await page.run("!!window.trayLog").catch(() => false));
  assert.deepEqual(await conversation(), tray);
  assert.equal(await page.run("document.hidden"), true, "continua na bandeja");
  assert.equal(await page.run("(async () => { let drawn = 0; requestAnimationFrame(() => drawn++); await new Promise((d) => setTimeout(d, 500)); return drawn; })()"), 0, "e sem desenhar");
  // The window again: the same sounds.
  spawn(exe, { stdio: "ignore" });
  await until("a janela voltou", () => page.run("!document.hidden"));
  assert.deepEqual(await conversation(), tray, "os mesmos sons com a janela aberta");
  assert.equal(close(), "False");
  assert.equal(await page.run("document.hidden"), true);
  assert.deepEqual(await conversation(), tray, "e de novo na bandeja");
  console.log("Bandeja e janela com o mesmo áudio.");
} finally { app.kill(); server.kill(); }
