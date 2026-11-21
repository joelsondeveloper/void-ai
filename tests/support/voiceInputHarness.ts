import type { TestContext } from "node:test";
import { defaultListening, type ListeningConfig } from "../../src/web/voice-listening.js";
import { VoiceInput, type InputState } from "../../web/app/voice-input.js";

/** A recognizer the test drives: partial and final results, errors, ends. */
type Result = { isFinal: boolean; length?: number; 0: { transcript: string } };
export class RecognitionMock {
  static current: RecognitionMock | null = null;
  static starts = 0;
  /** Thrown by start(), once, when set (a browser that refuses to start a second recognizer too soon). */
  static startError: string | null = null;
  lang = ""; processLocally = false; continuous = false; interimResults = false; maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<Result> }) => void) | null = null;
  static async available() { return "available" as const; }
  start() {
    if (RecognitionMock.startError) {
      const name = RecognitionMock.startError;
      RecognitionMock.startError = null;
      throw new DOMException("", name);
    }
    RecognitionMock.current = this; RecognitionMock.starts++; this.onstart?.();
  }
  stop() { this.onend?.(); }
  abort() { if (RecognitionMock.current === this) RecognitionMock.current = null; }
  partial(text: string) { this.onresult?.({ resultIndex: 0, results: [{ isFinal: false, length: 1, 0: { transcript: text } }] }); }
  final(text: string) { this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, length: 1, 0: { transcript: text } }] }); }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export async function until(condition: () => boolean, what: string, ms = 4_000) {
  const end = performance.now() + ms;
  while (!condition()) {
    if (performance.now() > end) throw new Error("timed out waiting for " + what);
    await sleep(10);
  }
}

/** The real VoiceInput with real timers; only the browser audio APIs are replaced. */
export function voiceInputHarness(t: TestContext, options: { listening?: Partial<ListeningConfig>; idleMs?: number; debug?: string[] } = {}) {
  RecognitionMock.current = null;
  RecognitionMock.starts = 0;
  RecognitionMock.startError = null;
  let level = 0;
  const document = { hidden: false };
  const track = Object.assign(new EventTarget(), { readyState: "live", stop() {} });
  class AudioMock {
    state = "running";
    async resume() {} async close() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(level) }; }
  }
  const values = {
    window: { isSecureContext: true, AudioContext: AudioMock }, document,
    navigator: { permissions: { query: async () => ({ state: "granted" }) },
      mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) } },
    AudioContext: AudioMock,
  };
  for (const [key, value] of Object.entries(values)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key); });
  }
  if (options.debug) {
    const original = console.debug;
    console.debug = (...parts: unknown[]) => { options.debug!.push(parts.map(String).join(" ")); };
    t.after(() => { console.debug = original; });
  }
  const ducks: boolean[] = [];
  const sent: string[] = [];
  let stops = 0;
  let state!: InputState;
  const voice = { duck: (on: boolean) => { ducks.push(on); }, stop: () => { stops++; },
    speaking: () => ["Era uma vez um castelo muito antigo no alto da montanha."] };
  const input = new VoiceInput(RecognitionMock, (next) => { state = next; }, (text) => { sent.push(text); }, () => {}, voice);
  t.after(() => input.dispose());
  input.configureListening({ ...defaultListening(), bargeConfirmMs: 500, ...(options.debug ? { debug: true } : {}), ...options.listening });
  input.configure({ pauseMs: 300, idleMs: options.idleMs ?? 300_000 });
  /** Says something: a final result, then silence until the utterance ends. */
  async function say(text: string) {
    const before = sent.length;
    RecognitionMock.current!.final(text);
    await sleep(600);
    return sent.length > before;
  }
  return { input, ducks, sent, document, say, stops: () => stops, state: () => state, setLevel: (value: number) => { level = value; } };
}
