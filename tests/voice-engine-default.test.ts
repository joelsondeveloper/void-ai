import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { VoiceInput, type InputState } from "../web/app/voice-input.js";

/** A phone's recognizer: webkitSpeechRecognition only, no `available`, no `processLocally`. */
class PhoneRecognition {
  lang = ""; continuous = false; interimResults = false; maxAlternatives = 1;
  onstart: (() => void) | null = null; onend: (() => void) | null = null; onerror: ((e: { error: string }) => void) | null = null;
  onresult: null = null;
  static started = 0;
  start(track?: unknown) { assert.equal(track, undefined, "the browser engine listens to the default microphone"); PhoneRecognition.started++; this.onstart?.(); }
  stop() { this.onend?.(); }
  abort() {}
}

function environment(t: { after(fn: () => void): void }, options: { webkitOnly?: boolean } = {}) {
  const track = Object.assign(new EventTarget(), { readyState: "live", stop() {} });
  const calls = { contexts: 0, resumed: 0, userMedia: 0 };
  class AudioMock {
    state = "running";
    constructor() { calls.contexts++; }
    async resume() { calls.resumed++; } async close() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0) }; }
  }
  const values: Record<string, unknown> = {
    window: { isSecureContext: true, ...(options.webkitOnly ? { webkitAudioContext: AudioMock } : { AudioContext: AudioMock }) },
    document: { hidden: false },
    navigator: { permissions: { query: async () => ({ state: "granted" }) },
      mediaDevices: { getUserMedia: async () => { calls.userMedia++; return { getAudioTracks: () => [track], getTracks: () => [track] }; } } },
    ...(options.webkitOnly ? { webkitAudioContext: AudioMock } : { AudioContext: AudioMock }),
  };
  for (const [key, value] of Object.entries(values)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key); });
  }
  return calls;
}

test("no local pt-BR pack (a phone): the browser engine opens the microphone by default", async (t) => {
  const calls = environment(t);
  PhoneRecognition.started = 0;
  let state!: InputState;
  const input = new VoiceInput(PhoneRecognition as never, (next) => { state = next; }, () => {}, () => {});
  t.after(() => input.dispose());
  await setImmediate();
  assert.equal(state.status, "unavailable");
  input.start("hands-free");
  await setImmediate(); await setImmediate();
  assert.equal(state.engine, "browser");
  assert.equal(state.phase, "listening", "the tap is the wake word: acordado");
  assert.equal(state.voice, "acordado");
  assert.equal(state.error, "");
  assert.equal(PhoneRecognition.started, 1);
  assert.equal(calls.userMedia, 1);
  assert.equal(calls.resumed, 1, "the audio context is unlocked in the tap");
});

test("with the browser engine turned off and no pack, nothing is recognized", async (t) => {
  const calls = environment(t);
  PhoneRecognition.started = 0;
  let state!: InputState;
  const input = new VoiceInput(PhoneRecognition as never, (next) => { state = next; }, () => {}, () => {});
  t.after(() => input.dispose());
  input.configureFallback(false);
  await setImmediate();
  input.start("hands-free");
  await setImmediate();
  // The tap still asks for the permission (so it is saved), but nothing is recognized and the microphone closes again.
  assert.equal(state.mode, null);
  assert.equal(PhoneRecognition.started, 0);
  assert.equal(calls.userMedia, 1);
});

test("a browser that never answers about the pack does not keep the microphone closed", async (t) => {
  environment(t);
  class Hanging extends PhoneRecognition { processLocally = false; static available() { return new Promise<never>(() => {}); } }
  let state!: InputState;
  const input = new VoiceInput(Hanging as never, (next) => { state = next; }, () => {}, () => {});
  t.after(() => input.dispose());
  assert.equal(state.status, "checking");
  await new Promise((resolve) => setTimeout(resolve, 4_100));
  assert.equal(state.status, "unavailable");
});

test("an older iPhone with only webkitAudioContext still gets audio", async (t) => {
  const calls = environment(t, { webkitOnly: true });
  let state!: InputState;
  const input = new VoiceInput(PhoneRecognition as never, (next) => { state = next; }, () => {}, () => {});
  t.after(() => input.dispose());
  await setImmediate();
  assert.equal(state.captureIssue, "");
  input.start("manual");
  await setImmediate(); await setImmediate();
  assert.equal(calls.contexts, 1);
  assert.equal(state.engine, "browser");
});
