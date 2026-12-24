import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { defaultListening } from "../src/web/voice-listening.js";
import { finalText, SyntheticLevel, withoutWakeWord } from "../src/web/voice-turns.js";
import { VoiceInput, type InputState } from "../web/app/voice-input.js";
import { voiceTrace } from "../web/app/voice-recorder.js";
import { sleep, until } from "./support/voiceInputHarness.js";

type Result = { isFinal: boolean; 0: { transcript: string; confidence: number } };
/** Android's recognizer: no available(), no processLocally; it ends by itself after a sentence. */
class Phone {
  static current: Phone | null = null;
  static starts = 0;
  lang = ""; continuous = true; interimResults = false; maxAlternatives = 1;
  onstart: (() => void) | null = null; onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onsoundstart: (() => void) | null = null; onspeechstart: (() => void) | null = null;
  onresult: ((event: { resultIndex: number; results: Result[] }) => void) | null = null;
  start() { Phone.current = this; Phone.starts++; this.onstart?.(); }
  stop() { this.onend?.(); }
  abort() { if (Phone.current === this) Phone.current = null; }
  hear(transcript: string, isFinal: boolean, confidence: number) { this.onresult?.({ resultIndex: 0, results: [{ isFinal, 0: { transcript, confidence } }] }); }
  say(text: string) { this.hear(text, false, 1); this.hear(text, true, 0.82); this.onend?.(); }
}

function setup(t: TestContext, options: { touch?: boolean; idleMs?: number } = {}) {
  Phone.current = null; Phone.starts = 0;
  const calls = { contexts: 0, userMedia: 0 };
  const document = { hidden: false };
  const track = Object.assign(new EventTarget(), { readyState: "live", stop() {} });
  class AudioMock {
    state = "running";
    constructor() { calls.contexts++; }
    async resume() {} async close() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0) }; }
  }
  const values: Record<string, unknown> = {
    window: { isSecureContext: true, AudioContext: AudioMock, matchMedia: (query: string) => ({ matches: query === "(pointer: coarse)" && (options.touch ?? true) }) },
    document, AudioContext: AudioMock,
    navigator: { permissions: { query: async () => ({ state: "granted" }) },
      mediaDevices: { getUserMedia: async () => { calls.userMedia++; return { getAudioTracks: () => [track], getTracks: () => [track] }; } } },
  };
  for (const [key, value] of Object.entries(values)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key); });
  }
  const sent: string[] = [];
  let state!: InputState;
  const input = new VoiceInput(Phone as never, (next) => { state = next; }, (text) => { sent.push(text); }, () => {});
  t.after(() => input.dispose());
  input.configureListening(defaultListening());
  input.configure({ pauseMs: 300, idleMs: options.idleMs ?? 300_000 });
  return { input, calls, sent, document, state: () => state };
}
const ready = (state: () => InputState) => until(() => state().status !== "checking", "the pack check");

test("touch: the tap opens the awake window and the turn, with no capture next to the recognizer", async (t) => {
  const { input, calls, sent, state } = setup(t);
  await ready(state);
  input.start("hands-free");
  // Synchronous: start() runs inside the tap.
  assert.equal(Phone.starts, 1);
  assert.equal(Phone.current!.continuous, false);
  assert.equal(Phone.current!.interimResults, true);
  assert.equal(Phone.current!.lang, "pt-BR");
  assert.equal(state().phase, "listening");
  assert.equal(state().awakeMs, 300_000);
  Phone.current!.onspeechstart!();
  await sleep(150);
  assert.ok(input.level() > 0.1, "the particles react to the recognizer's events");
  Phone.current!.say("que horas são");
  assert.deepEqual(sent, ["que horas são"]);
  // VOID works, then speaks: nothing listens. Then the next turn opens without a touch.
  input.setProcessing(true);
  assert.equal(state().phase, "paused");
  input.setPlayback(true);
  input.setProcessing(false);
  await sleep(500);
  assert.equal(Phone.starts, 1, "half-duplex");
  assert.equal(Phone.current, null);
  input.setPlayback(false);
  await until(() => Phone.starts === 2, "the next turn");
  Phone.current!.say("e amanhã");
  assert.deepEqual(sent, ["que horas são", "e amanhã"]);
  assert.deepEqual(calls, { contexts: 0, userMedia: 0 });
});

test("desktop: the same recognizer keeps the open capture and the wake word", async (t) => {
  const { input, calls, state } = setup(t, { touch: false });
  await ready(state);
  // Opened by itself (permission already granted): dormindo, listening for "void".
  input.start("hands-free", "automatico");
  await until(() => state().phase === "wake", "the wake phase");
  // The second context is the 16 kHz track for the browser's service; there is still one microphone.
  assert.deepEqual(calls, { contexts: 2, userMedia: 1 });
  assert.equal(Phone.current!.continuous, true);
  assert.equal(state().awakeMs, 0, "opening by itself does not wake VOID");
  assert.equal(state().voice, "dormindo");
  // A click on the microphone while asleep wakes VOID, on the same open capture.
  input.wakeByClick();
  assert.equal(state().voice, "acordado");
  assert.equal(state().phase, "listening");
  assert.ok(state().awakeMs > 0);
  assert.deepEqual(calls, { contexts: 2, userMedia: 1 });
});

test("touch: partials are shown and never sent; only a final with confidence is the message", async (t) => {
  const { input, sent, state } = setup(t);
  await ready(state);
  input.start("hands-free");
  Phone.current!.hear("que ho", false, 1);
  assert.equal(state().partial, "que ho");
  Phone.current!.hear("que horas", true, 0);
  Phone.current!.onend!();
  assert.deepEqual(sent, []);
  await until(() => Phone.starts === 2, "a new turn");
  Phone.current!.say("Void, que horas são?");
  assert.deepEqual(sent, ["que horas são?"]);
});

test("touch: only the name sends nothing and goes on listening", async (t) => {
  const { input, sent, state } = setup(t);
  await ready(state);
  input.start("hands-free");
  Phone.current!.say("VOID");
  assert.deepEqual(sent, []);
  await until(() => Phone.starts === 2, "a new turn");
});

test("touch: three mute sessions in a row stop with a reason, and a touch starts again", async (t) => {
  const { input, state } = setup(t);
  await ready(state);
  input.start("hands-free");
  for (const turn of [1, 2, 3]) {
    await until(() => Phone.starts === turn && !!Phone.current, "turn " + turn);
    Phone.current!.onerror!({ error: "no-speech" });
    Phone.current!.onend!();
  }
  assert.equal(state().phase, "off");
  assert.match(state().error, /Não ouvi nada nas últimas 3 tentativas\. Toque para tentar de novo\./);
  await sleep(900);
  assert.equal(Phone.starts, 3, "no silent loop");
  input.start("hands-free");
  assert.equal(Phone.starts, 4);
  assert.equal(state().error, "");
});

test("touch: a refused permission stops at once", async (t) => {
  const { input, state } = setup(t);
  await ready(state);
  input.start("hands-free");
  Phone.current!.onerror!({ error: "not-allowed" });
  Phone.current!.onend!();
  assert.equal(state().phase, "off");
  assert.equal(state().permission, "denied");
  assert.notEqual(state().error, "");
});

test("touch: the window that ends turns the microphone off, but never in the middle of a sentence", async (t) => {
  const { input, sent, state } = setup(t, { idleMs: 900 });
  await ready(state);
  input.start("hands-free");
  Phone.current!.onspeechstart!();
  await sleep(1_300);
  assert.equal(state().phase, "listening");
  Phone.current!.say("ainda estou falando");
  assert.equal(sent.length, 1);
  await until(() => state().phase === "off", "the end of the window");
  assert.equal(state().error, "");
  assert.equal(Phone.current, null);
  // No dormindo on a phone: desligado, with the way back.
  assert.equal(state().voice, "desligado");
  assert.equal(state().notice, "Toque para falar");
});

test("touch: only an awake conversation goes on by itself after a pause", async (t) => {
  const { input, state } = setup(t);
  await ready(state);
  await input.startAutomatically();
  assert.equal(Phone.starts, 0, "asleep: it takes a touch");
  input.start("hands-free");
  input.stopActive();
  assert.equal(state().phase, "off");
  await input.startAutomatically();
  assert.equal(Phone.starts, 2);
});

test("touch: an interruption cancels a pending goodbye and listens again", async (t) => {
  const { input, state } = setup(t);
  await ready(state);
  input.start("hands-free");
  Phone.current!.say("tchau");
  input.setProcessing(true);
  input.setPlayback(true);
  input.setProcessing(false);
  input.sleepAfterReply();
  input.interrupt();
  input.setPlayback(false);
  await until(() => Phone.starts === 2, "the next turn");
  assert.equal(state().phase, "listening");
});

test("a refused start leaves its reason in the trace", async (t) => {
  voiceTrace.enabled = true;
  t.after(() => { voiceTrace.enabled = false; });
  const { input, state } = setup(t);
  await ready(state);
  input.setProcessing(true);
  input.start("hands-free");
  assert.equal(Phone.starts, 0);
  const event = voiceTrace.list().filter(({ type }) => type === "toque").at(-1);
  assert.equal(event?.data.recusado, "processando");
});

test("finalText drops confidence 0 and replaces a repeated, growing phrase", () => {
  const at = (index: number, text: string, confidence?: number) => ({ index, text, confidence });
  assert.equal(finalText([at(0, "abre", 0), at(0, "abre o uso", 0.8)]), "abre o uso");
  assert.equal(finalText([at(0, "abre", 0.5), at(1, "abre o", 0.6), at(2, "Abre o uso", 0.9)]), "Abre o uso");
  assert.equal(finalText([at(0, "bom dia", 0.9), at(1, "tudo bem", 0.9)]), "bom dia tudo bem");
  assert.equal(finalText([at(0, "sem número")]), "sem número");
});

test("withoutWakeWord takes off the name only at the start, in any case", () => {
  const { wakeWords } = defaultListening();
  assert.equal(withoutWakeWord("VOID que horas são", wakeWords), "que horas são");
  assert.equal(withoutWakeWord("ei, Void, abre o uso", wakeWords), "abre o uso");
  assert.equal(withoutWakeWord("void", wakeWords), "");
  assert.equal(withoutWakeWord("boi gordo está caro", wakeWords), "boi gordo está caro");
  assert.equal(withoutWakeWord("me fale do projeto void", wakeWords), "me fale do projeto void");
});

test("the synthetic level rises with speech and falls to zero at the end", () => {
  const level = new SyntheticLevel();
  level.sign("speech", 1_000);
  assert.ok(level.read(1_400) > 0.25);
  level.sign("end", 1_500);
  assert.ok(level.read(3_000) < 0.01);
});
