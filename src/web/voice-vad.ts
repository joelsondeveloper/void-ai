// Neural voice activity detection (voice plan, Phase 2): Silero VAD on the 16 kHz frames of the PcmTap, and the state
// machine that turns its per-frame speech probability into "speech started", "real speech" and "speech ended".
// The machine follows the algorithm documented by @ricky0123/vad-web (ISC), with the stricter thresholds the plan asks
// for; the model runner follows the official wrapper of snakers4/silero-vad (MIT): 64 samples of context before each
// 512-sample frame, and the recurrent state carried from frame to frame. Both run on plain arrays, so the tests drive
// them in Node with the same fixtures the browser hears.
import { pcmFrame, pcmRate } from "./voice-pcm.ts";

export interface VadOptions {
  /** A frame at or above this probability is speech. */
  positive: number;
  /** Speech ends after `redemptionMs` of frames below this probability. */
  negative: number;
  /** Speech shorter than this is a misfire (a cough, a door, a word of the TV). */
  minSpeechMs: number;
  redemptionMs: number;
}

/** The plan's starting point (docs/research/voice-owner.md), far stricter than vad-web's 0.3/0.25 and 1,400 ms. */
export const vadDefaults: VadOptions = { positive: 0.55, negative: 0.4, minSpeechMs: 300, redemptionMs: 700 };

/** One frame of 512 samples at 16 kHz: 32 ms. */
export const vadFrameMs = (pcmFrame / pcmRate) * 1000;

export type VadEvent =
  | { type: "inicio"; at: number }
  /** The speech has lasted `minSpeechMs`: it is not a misfire any more. */
  | { type: "real"; at: number }
  | { type: "fim"; at: number; falaMs: number }
  /** It ended before `minSpeechMs` of speech. */
  | { type: "falso"; at: number; falaMs: number };

export class VadMachine {
  private speechFrames = 0;
  private quietFrames = 0;
  private started = 0;
  speaking = false;
  real = false;
  /** The last probability seen. */
  prob = 0;

  /** `options` may change between frames (the passive calibration). */
  constructor(public options: VadOptions = vadDefaults) {}

  /** Feeds one frame's probability at time `at` (ms); returns what changed. */
  push(prob: number, at: number): VadEvent[] {
    const { positive, negative, minSpeechMs, redemptionMs } = this.options;
    this.prob = prob;
    const events: VadEvent[] = [];
    if (prob >= positive) {
      this.quietFrames = 0;
      if (!this.speaking) {
        this.speaking = true;
        this.real = false;
        this.speechFrames = 0;
        this.started = at;
        events.push({ type: "inicio", at });
      }
      this.speechFrames++;
      if (!this.real && this.speechFrames * vadFrameMs >= minSpeechMs) {
        this.real = true;
        events.push({ type: "real", at });
      }
    } else if (this.speaking && prob < negative) {
      this.quietFrames++;
      if (this.quietFrames * vadFrameMs >= redemptionMs) {
        const falaMs = Math.round(this.speechFrames * vadFrameMs);
        events.push(this.real ? { type: "fim", at, falaMs } : { type: "falso", at, falaMs });
        this.reset();
      }
    }
    return events;
  }

  reset() {
    this.speaking = this.real = false;
    this.speechFrames = this.quietFrames = 0;
    this.prob = 0;
  }

  /** How long the current speech has lasted, in ms (0 when silent). */
  speechMs(at: number) { return this.speaking ? at - this.started : 0; }
}

// ---------- the model ----------

/** The part of onnxruntime-web the runner uses: injected, so Node tests and the browser load it their own way. */
export interface OrtLike {
  Tensor: new (type: "float32" | "int64", data: Float32Array | BigInt64Array, dims: readonly number[]) => OrtTensor;
  InferenceSession: { create(model: Uint8Array | ArrayBuffer, options?: object): Promise<OrtSession> };
}
interface OrtTensor { readonly data: unknown }
interface OrtSession {
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
  release?(): Promise<void>;
}

const contextSamples = 64;
const stateSize = 2 * 128;

/** Silero VAD v6 (16 kHz, opset 15): one probability per 512-sample frame. */
export class SileroVad {
  private state = new Float32Array(stateSize);
  private readonly input = new Float32Array(contextSamples + pcmFrame);
  private readonly rate: OrtTensor;

  private constructor(private readonly ort: OrtLike, private readonly session: OrtSession) {
    this.rate = new ort.Tensor("int64", BigInt64Array.from([BigInt(pcmRate)]), []);
  }

  static async load(ort: OrtLike, model: Uint8Array | ArrayBuffer): Promise<SileroVad> {
    const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    return new SileroVad(ort, session);
  }

  /** The speech probability of one frame (exactly 512 samples at 16 kHz). Frames must be fed in order. */
  async probability(frame: Float32Array): Promise<number> {
    if (frame.length !== pcmFrame) throw new RangeError(`Silero takes ${pcmFrame} samples, got ${frame.length}`);
    this.input.set(frame, contextSamples);
    const result = await this.session.run({
      input: new this.ort.Tensor("float32", this.input.slice(), [1, this.input.length]),
      state: new this.ort.Tensor("float32", this.state, [2, 1, 128]),
      sr: this.rate,
    });
    this.state = new Float32Array(result.stateN!.data as Float32Array);
    // The last 64 samples are the next frame's context.
    this.input.copyWithin(0, pcmFrame);
    return (result.output!.data as Float32Array)[0]!;
  }

  /** Forgets the recurrent state: a new capture starts from silence. */
  reset() {
    this.state = new Float32Array(stateSize);
    this.input.fill(0);
  }

  async close() { await this.session.release?.(); }
}
