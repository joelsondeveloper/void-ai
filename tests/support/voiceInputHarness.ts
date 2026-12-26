import type { TestContext } from "node:test";
import { defaultListening, type ListeningConfig } from "../../src/web/voice-listening.js";
import { classicVoiceFlags } from "../../src/web/voice-flags.js";
import { VoiceInput, type InputState } from "../../web/app/voice-input.js";

/** A recognizer the test drives: partial and final results, errors, ends. */
type Result = { isFinal: boolean; length?: number; 0: { transcript: string } };
export class RecognitionMock {
  static current: RecognitionMock | null = null;
  static starts = 0;
  /** Thrown by start(), once, when set (a browser that refuses to start a second recognizer too soon). */
  static startError: string | null = null;
  /** start(track) throws, as a browser service that only knows the default microphone. */
  static refuseTrack = false;
  /** What each start() was given. */
  static tracks: unknown[] = [];
  lang = ""; processLocally = false; continuous = false; interimResults = false; maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<Result> }) => void) | null = null;
  static async available() { return "available" as const; }
  start(track?: unknown) {
    RecognitionMock.tracks.push(track);
    if (track && RecognitionMock.refuseTrack) throw new TypeError("start() takes no track");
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
  /** The whole session so far, as the browser sends it: each result, final or not, from `from`. */
  results(list: readonly (readonly [string, boolean])[], from = 0) {
    this.onresult?.({ resultIndex: from, results: list.map(([transcript, isFinal]) => ({ isFinal, length: 1, 0: { transcript } })) });
  }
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
export function voiceInputHarness(t: TestContext, options: {
  listening?: Partial<ListeningConfig>; idleMs?: number; debug?: string[];
  /** An AudioWorklet that the test feeds by hand (`frame()`), for the PCM tap and the VAD. */
  worklet?: boolean;
  /** The VAD model: the probability every frame gets (read when the frame is scored), or a load that fails. */
  vad?: { prob: () => number | Promise<number> } | "fail";
  /** The browser makes a 16 kHz track of the microphone (createMediaStreamDestination). */
  lowTrack?: boolean;
  /** What VOID is saying. */
  speaking?: () => string[];
  /** VOID's voice can be lowered (ElevenLabs) or not (the system voice). */
  duckable?: () => boolean;
  /** Smart Turn: the probability each judgment gets (with the audio it was given), or a load that fails. */
  turn?: { prob: (audio: Float32Array) => number; ms?: number } | "fail";
  /** The recognizer refuses a track in start() (an older browser service). */
  refuseTrack?: boolean;
  /** CAM++: the voiceprint each sentence gets (with the audio it was given), or a load that fails. */
  owner?: { print: (audio: Float32Array) => Float32Array | undefined; ms?: number } | "fail";
  /** The acoustic wake word: the probability each 120 ms window gets (after the first three), or a load that fails. */
  wake?: { prob: (window: Float32Array) => number; ms?: number } | "fail";
} = {}) {
  RecognitionMock.current = null;
  RecognitionMock.starts = 0;
  RecognitionMock.startError = null;
  RecognitionMock.tracks = [];
  let level = 0;
  const document = { hidden: false };
  const track = Object.assign(new EventTarget(), { readyState: "live", stop() {} });
  const lowTrack = { readyState: "live", taxa: 16_000, stop() {} };
  const ports: { onmessage: ((event: { data: unknown }) => void) | null }[] = [];
  class WorkletNodeMock {
    port = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage() {} };
    constructor() { ports.push(this.port); }
    disconnect() {}
  }
  const constraints: unknown[] = [];
  class AudioMock {
    state = "running";
    sampleRate: number;
    constructor(asked?: { sampleRate?: number }) { this.sampleRate = asked?.sampleRate ?? 48_000; }
    createMediaStreamDestination() {
      if (!options.lowTrack) throw new Error("sem trilha de 16 kHz");
      return { channelCount: 2, stream: { getAudioTracks: () => [lowTrack] } };
    }
    audioWorklet = options.worklet ? { addModule: async () => {} } : undefined;
    async resume() {} async close() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(level) }; }
  }
  const values = {
    window: { isSecureContext: true, AudioContext: AudioMock }, document,
    navigator: { permissions: { query: async () => ({ state: "granted" }) },
      mediaDevices: { getUserMedia: async (asked: unknown) => {
        constraints.push(asked);
        return { getAudioTracks: () => [track], getTracks: () => [track] };
      } } },
    AudioContext: AudioMock,
    ...(options.worklet ? { AudioWorkletNode: WorkletNodeMock } : {}),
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
    speaking: () => options.speaking?.() ?? ["Era uma vez um castelo muito antigo no alto da montanha."],
    ...(options.duckable ? { duckable: options.duckable } : {}) };
  const vad = options.vad;
  const loader = vad === "fail" ? () => Promise.reject(new Error("modelo 404"))
    : vad ? async () => ({ vad: { probability: async () => vad.prob(), reset() {} }, ms: 42 }) : undefined;
  const turn = options.turn;
  const judged: Float32Array[] = [];
  let hung = false;
  const turnLoader = turn === "fail" ? () => Promise.reject(new Error("worker: falhou"))
    : turn ? async () => ({ ms: 7, judge: { judge: async (audio: Float32Array) => { judged.push(audio); if (hung) await new Promise(() => {}); return { prob: turn.prob(audio), ms: turn.ms ?? 120 }; } } })
      : undefined;
  RecognitionMock.refuseTrack = !!options.refuseTrack;
  const owner = options.owner;
  const printed: Float32Array[] = [];
  let ownerLoads = 0;
  const ownerLoader = owner === "fail" ? () => { ownerLoads++; return Promise.reject(new Error("worker: falhou")); }
    : owner ? async () => {
      ownerLoads++;
      return { ms: 9, judge: { voiceprint: async (audio: Float32Array) => { printed.push(audio); return { print: owner.print(audio), ms: owner.ms ?? 300 }; } } };
    } : () => { ownerLoads++; return Promise.reject(new Error("no owner model in this test")); };
  const wake = options.wake;
  const windows: Float32Array[] = [];
  let wakeLoads = 0;
  let wakeSteps = 0;
  const wakeLoader = wake === "fail" ? () => { wakeLoads++; return Promise.reject(new Error("o modelo “void” ainda não foi treinado (scripts/wakeword/)")); }
    : wake ? async () => {
      wakeLoads++;
      return { ms: 11, judge: {
        reset: () => { wakeSteps = 0; },
        step: async (window: Float32Array) => { windows.push(window); wakeSteps++; return { prob: wakeSteps < 4 ? undefined : wake.prob(window), ms: wake.ms ?? 60 }; },
      } };
    } : () => { wakeLoads++; return Promise.reject(new Error("no wake model in this test")); };
  const input = new VoiceInput(RecognitionMock, (next) => { state = next; }, (text) => { sent.push(text); }, () => {}, voice, loader, turnLoader, ownerLoader, wakeLoader);
  t.after(() => input.dispose());
  // The tests turn on one piece at a time; the defaults have tests of their own (voice-calibration.test.ts).
  input.configureFlags(classicVoiceFlags);
  input.configureListening({ ...defaultListening(), bargeConfirmMs: 500, ...(options.debug ? { debug: true } : {}), ...options.listening });
  input.configure({ pauseMs: 300, idleMs: options.idleMs ?? 300_000 });
  /** Says something: a final result, then silence until the utterance ends. */
  async function say(text: string) {
    const before = sent.length;
    RecognitionMock.current!.final(text);
    await sleep(600);
    return sent.length > before;
  }
  /** One 32 ms frame of 16 kHz PCM from the worklet, to every tap open. */
  const frame = () => {
    for (const port of ports) port.onmessage?.({ data: { type: "frame", samples: new Float32Array(512).fill(level), rms: level, time: 0 } });
  };
  return { input, lowTrack, /** Smart Turn stops answering. */ hangTurn: () => { hung = true; }, ducks, sent, document, say, stops: () => stops, state: () => state, setLevel: (value: number) => { level = value; },
    frame, constraints, judged, printed, ownerLoads: () => ownerLoads, windows, wakeLoads: () => wakeLoads };
}
