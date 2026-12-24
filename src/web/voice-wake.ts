// Acoustic wake word "void" (voice plan, Phase 5), observing only: Hey Buddy (painebenjamin/hey-buddy, Apache-2.0).
// Three small ONNX models on the PCM tap's 16 kHz frames, on the device:
//   1. mel-spectrogram.onnx: 1.08 s of audio (int16 range) → 105 frames of 32 mel bands;
//   2. speech-embedding.onnx (Google's speech embedding, Apache-2.0): each 76-frame window, every 8 frames → 96 numbers;
//   3. the wake word head (void.onnx, trained by scripts/wakeword/): the last 16 embeddings → the probability of "void".
// Every 120 ms the newest 1.08 s gives 4 embeddings; the last 4 steps (1.44 s of speech) make the head's 16. This is how
// the trainer cuts its 1.44 s clips (heybuddy/embeddings.py: 17,280-sample windows, 1,920 apart), so the browser hears
// what the model was trained on. Plain arrays here, so Node tests compare it with the Python reference.
import type { OrtLike } from "./voice-vad.ts";

/** One step every 120 ms. */
export const wakeStepSamples = 1_920;
/** Each step looks at the last 1.08 s. */
export const wakeWindowSamples = 17_280;
export const wakeMelBins = 32;
export const wakeMelFrames = 105;
const embeddingWindow = 76;
const embeddingStride = 8;
export const wakeEmbeddingDim = 96;
/** Embeddings per step: (105 − 76) / 8 + 1. */
export const wakeEmbeddingsPerStep = Math.floor((wakeMelFrames - embeddingWindow) / embeddingStride) + 1;
/** The head hears 16 embeddings: 4 steps, 1.44 s. */
export const wakeHeadFrames = 16;
const stepsPerHead = wakeHeadFrames / wakeEmbeddingsPerStep;

type Tensor = { readonly data: unknown; readonly dims?: readonly number[] };
type Session = { run(feeds: Record<string, Tensor>): Promise<Record<string, Tensor>>; release?(): Promise<void>; inputNames?: readonly string[]; outputNames?: readonly string[] };

const first = (outputs: Record<string, Tensor>, name?: string) => (name && outputs[name]) || Object.values(outputs)[0]!;

export class WakeWord {
  /** The embeddings of the last steps, oldest first. */
  private readonly steps: Float32Array[] = [];
  private readonly scaled = new Float32Array(wakeWindowSamples);

  private constructor(private readonly ort: OrtLike, private readonly mel: Session, private readonly embedding: Session,
    private readonly head: Session) {}

  static async load(ort: OrtLike, models: { mel: ArrayBuffer | Uint8Array; embedding: ArrayBuffer | Uint8Array; head: ArrayBuffer | Uint8Array }) {
    const options = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
    const [mel, embedding, head] = await Promise.all([models.mel, models.embedding, models.head]
      .map((bytes) => ort.InferenceSession.create(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), options)));
    return new WakeWord(ort, mel as Session, embedding as Session, head as Session);
  }

  /** 1.08 s of audio in [-1, 1] → [105][32] log-mel frames, as heybuddy's MelSpectrogramModel gives them. */
  async melFrames(window: Float32Array): Promise<Float32Array> {
    if (window.length !== wakeWindowSamples) throw new RangeError("a janela tem " + window.length + " amostras");
    // The trainer feeds the model int16-range values (embeddings.py: audio * 32767).
    for (let i = 0; i < window.length; i++) this.scaled[i] = window[i]! * 32_767;
    const outputs = await this.mel.run({ [this.mel.inputNames?.[0] ?? "input"]: new this.ort.Tensor("float32", this.scaled, [1, wakeWindowSamples]) });
    const raw = first(outputs, this.mel.outputNames?.[0]).data as Float32Array;
    if (raw.length !== wakeMelFrames * wakeMelBins) throw new RangeError("o espectrograma tem " + raw.length + " valores");
    return Float32Array.from(raw, (value) => value / 10 + 2);
  }

  /** [105][32] mel frames → [4][96] embeddings. */
  async embeddings(mel: Float32Array): Promise<Float32Array> {
    const size = embeddingWindow * wakeMelBins;
    const batch = new Float32Array(wakeEmbeddingsPerStep * size);
    for (let i = 0; i < wakeEmbeddingsPerStep; i++) batch.set(mel.subarray(i * embeddingStride * wakeMelBins, i * embeddingStride * wakeMelBins + size), i * size);
    const outputs = await this.embedding.run({ [this.embedding.inputNames?.[0] ?? "input_1"]:
      new this.ort.Tensor("float32", batch, [wakeEmbeddingsPerStep, embeddingWindow, wakeMelBins, 1]) });
    const out = first(outputs, this.embedding.outputNames?.[0]).data as Float32Array;
    if (out.length !== wakeEmbeddingsPerStep * wakeEmbeddingDim) throw new RangeError("o embedding tem " + out.length + " valores");
    return Float32Array.from(out);
  }

  /** [16][96] embeddings → the probability (0 to 1) that "void" was said. */
  async probability(embeddings: Float32Array): Promise<number> {
    const outputs = await this.head.run({ [this.head.inputNames?.[0] ?? "input"]: new this.ort.Tensor("float32", embeddings, [1, wakeHeadFrames, wakeEmbeddingDim]) });
    const value = Number((first(outputs, this.head.outputNames?.[0]).data as Float32Array)[0]);
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  }

  /**
   * One 120 ms step over the newest 1.08 s. Returns the probability once 4 steps are in (1.44 s), undefined before.
   */
  async step(window: Float32Array): Promise<number | undefined> {
    this.steps.push(await this.embeddings(await this.melFrames(window)));
    if (this.steps.length > stepsPerHead) this.steps.shift();
    if (this.steps.length < stepsPerHead) return undefined;
    const joined = new Float32Array(wakeHeadFrames * wakeEmbeddingDim);
    this.steps.forEach((step, i) => joined.set(step, i * step.length));
    return this.probability(joined);
  }

  /** A clip of any length, padded or cut to 1.44 s around its middle, as the trainer's validation does. */
  async clip(audio: Float32Array): Promise<number> {
    const target = wakeWindowSamples + (stepsPerHead - 1) * wakeStepSamples;
    const padded = new Float32Array(target);
    const take = Math.min(audio.length, target);
    padded.set(audio.subarray(0, take), Math.floor((target - take) / 2));
    this.reset();
    let probability = 0;
    for (let start = 0; start + wakeWindowSamples <= target; start += wakeStepSamples) probability = (await this.step(padded.subarray(start, start + wakeWindowSamples))) ?? 0;
    this.reset();
    return probability;
  }

  reset() { this.steps.length = 0; }

  async close() { await Promise.all([this.mel, this.embedding, this.head].map((session) => session.release?.())); }
}

/** Collects the tap's 512-sample frames into 120 ms steps over a rolling 1.08 s window. */
export class WakeWindow {
  private readonly ring = new Float32Array(wakeWindowSamples);
  private filled = 0;
  private sinceStep = 0;

  /** Adds a frame; returns a copy of the window each time a step is due (and the window is full). */
  push(frame: Float32Array): Float32Array | undefined {
    const n = Math.min(frame.length, wakeWindowSamples);
    this.ring.copyWithin(0, n);
    this.ring.set(frame.subarray(frame.length - n), wakeWindowSamples - n);
    const wasFull = this.filled >= wakeWindowSamples;
    this.filled = Math.min(wakeWindowSamples, this.filled + n);
    if (this.filled < wakeWindowSamples) return undefined;
    // The first full window is a step; after it, one every 1,920 samples.
    this.sinceStep = wasFull ? this.sinceStep + frame.length : wakeStepSamples;
    if (this.sinceStep < wakeStepSamples) return undefined;
    this.sinceStep -= wakeStepSamples;
    return this.ring.slice();
  }

  reset() { this.ring.fill(0); this.filled = 0; this.sinceStep = 0; }
}
