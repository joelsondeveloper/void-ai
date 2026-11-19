import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { defaultListening } from "../src/web/voice-listening.js";
import { VoiceInput, type InputState } from "../web/app/voice-input.js";

// Barge-in with the real VoiceInput and real timers: the volume the analyser reads, what the recognizer shows.
type Result = { isFinal: boolean; length?: number; 0: { transcript: string } };
class RecognitionMock {
  static current: RecognitionMock | null = null;
  static starts = 0;
  lang = ""; processLocally = false; continuous = false; interimResults = false; maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<Result> }) => void) | null = null;
  static async available() { return "available" as const; }
  start() { RecognitionMock.current = this; RecognitionMock.starts++; this.onstart?.(); }
  stop() { this.onend?.(); }
  abort() { if (RecognitionMock.current === this) RecognitionMock.current = null; }
  partial(text: string) { this.onresult?.({ resultIndex: 0, results: [{ isFinal: false, length: 1, 0: { transcript: text } }] }); }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition: () => boolean, what: string, ms = 4_000) {
  const end = performance.now() + ms;
  while (!condition()) {
    if (performance.now() > end) throw new Error("timed out waiting for " + what);
    await sleep(10);
  }
}

function harness(t: TestContext) {
  let level = 0;
  const track = Object.assign(new EventTarget(), { readyState: "live", stop() {} });
  class AudioMock {
    state = "running";
    async resume() {} async close() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(level) }; }
  }
  const values = {
    window: { isSecureContext: true, AudioContext: AudioMock }, document: { hidden: false },
    navigator: { permissions: { query: async () => ({ state: "granted" }) },
      mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) } },
    AudioContext: AudioMock,
  };
  for (const [key, value] of Object.entries(values)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key); });
  }
  const ducks: boolean[] = [];
  const sent: string[] = [];
  let stops = 0;
  let state!: InputState;
  const voice = { duck: (on: boolean) => { ducks.push(on); }, stop: () => { stops++; },
    speaking: () => ["Era uma vez um castelo muito antigo no alto da montanha."] };
  const input = new VoiceInput(RecognitionMock, (next) => { state = next; }, (text) => { sent.push(text); }, () => {}, voice);
  t.after(() => input.dispose());
  input.configureListening({ ...defaultListening(), bargeConfirmMs: 500 });
  input.configure({ pauseMs: 300, idleMs: 300_000 });
  return { input, ducks, sent, stops: () => stops, state: () => state, setLevel: (value: number) => { level = value; } };
}

test("barge-in: sound only ducks; echo and silence restore; real words stop the voice and are sent without the wake word", async (t) => {
  const { input, ducks, sent, stops, state, setLevel } = harness(t);
  await setImmediate();
  await input.startAutomatically();
  await until(() => state().phase === "wake", "the wake phase");
  input.setPlayback(true, true);
  await until(() => state().phase === "barge", "monitoring over the voice");
  assert.equal(RecognitionMock.current, null, "no recognition while only monitoring");

  // Sound past the guard: duck. The voice keeps going, lowered; recognition runs.
  setLevel(0.1);
  await until(() => ducks.length === 1, "duck");
  assert.deepEqual(ducks, [true]);
  assert.ok(RecognitionMock.current, "recognition over the lowered voice");
  setLevel(0);
  // VOID's own sentence heard back: no commit, and the volume comes back after bargeConfirmMs.
  RecognitionMock.current!.partial("era uma vez um castelo");
  await until(() => ducks.length === 2, "restore after the echo");
  assert.deepEqual(ducks, [true, false]);
  assert.equal(stops(), 0, "the echo never stops the voice");
  assert.equal(RecognitionMock.current, null, "recognition off again");

  // Sound and nothing recognized: duck, then restore. Nothing is sent.
  setLevel(0.1);
  await until(() => ducks.length === 3, "second duck");
  setLevel(0);
  await until(() => ducks.length === 4, "restore without words");
  assert.equal(stops(), 0);

  // Real words over the voice: commit. The voice stops and what was said is sent without the wake word.
  setLevel(0.1);
  await until(() => ducks.length === 5, "third duck");
  RecognitionMock.current!.partial("para, já entendi");
  assert.equal(stops(), 1, "commit stops the voice");
  assert.equal(state().phase, "listening");
  setLevel(0);
  await until(() => sent.length === 1, "the message");
  assert.deepEqual(sent, ["para, já entendi"]);
});

test("barge-in off (VOID_BARGE_IN=off): the microphone closes while VOID speaks and nothing ducks", async (t) => {
  const { input, ducks, state, setLevel } = harness(t);
  input.configureListening({ ...defaultListening(), bargeIn: false });
  await setImmediate();
  await input.startAutomatically();
  await until(() => state().phase === "wake", "the wake phase");
  input.setPlayback(true, true);
  assert.equal(state().phase, "paused");
  setLevel(0.1);
  await sleep(1_200);
  assert.deepEqual(ducks, []);
});
