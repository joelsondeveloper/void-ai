// The owner's voice (voice plan, Phase 4): CAM++ (3D-Speaker, Apache-2.0) turns a sentence into a 192-number voiceprint;
// the sentence is the owner's when its voiceprint is close enough to the one enrolled on this device. This file holds
// the model's input (Kaldi's log-mel filter bank, as kaldi-native-fbank computes it for the official ONNX export), the
// runner and the comparison, on plain arrays, so Node tests check them. Nothing here stores or sends anything.
import { pcmRate } from "./voice-pcm.ts";
import type { OrtLike } from "./voice-vad.ts";

// ---------- Kaldi fbank (25 ms frames, 10 ms shift, 80 HTK mel bins from 20 Hz, Povey window, no dither) ----------

const frameLength = 400;
const frameShift = 160;
const fftSize = 512;
export const fbankBins = 80;
const preemphasis = 0.97;
const floatEpsilon = 1.1920928955078125e-7;

const htkMel = (hz: number) => 1127 * Math.log(1 + hz / 700);

/** Kaldi's MelBanks: triangles on the HTK mel scale, from 20 Hz to Nyquist, over the 256 lower bins of a 512 FFT. */
function kaldiFilters(): { weights: Float64Array; first: number; last: number }[] {
  const low = htkMel(20);
  const high = htkMel(pcmRate / 2);
  const delta = (high - low) / (fbankBins + 1);
  const bins = fftSize / 2;
  return Array.from({ length: fbankBins }, (_, band) => {
    const left = low + band * delta;
    const center = left + delta;
    const right = center + delta;
    const weights = new Float64Array(bins);
    let first = -1;
    let last = -1;
    for (let i = 0; i < bins; i++) {
      const mel = htkMel((pcmRate * i) / fftSize);
      if (mel > left && mel < right) {
        weights[i] = mel <= center ? (mel - left) / (center - left) : (right - mel) / (right - center);
        if (first < 0) first = i;
        last = i;
      }
    }
    return { weights, first, last };
  });
}

/** An in-place radix-2 complex FFT (512 points). */
class Radix2 {
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly reverse: Uint16Array;

  constructor(private readonly n: number) {
    this.cos = Float64Array.from({ length: n / 2 }, (_, k) => Math.cos((2 * Math.PI * k) / n));
    this.sin = Float64Array.from({ length: n / 2 }, (_, k) => -Math.sin((2 * Math.PI * k) / n));
    const bits = Math.log2(n);
    this.reverse = Uint16Array.from({ length: n }, (_, i) => {
      let r = 0;
      for (let b = 0; b < bits; b++) r = (r << 1) | ((i >> b) & 1);
      return r;
    });
  }

  transform(re: Float64Array, im: Float64Array) {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      const j = this.reverse[i]!;
      if (j > i) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const c = this.cos[k * step]!;
          const s = this.sin[k * step]!;
          const a = start + k;
          const b = a + half;
          const tr = re[b]! * c - im[b]! * s;
          const ti = re[b]! * s + im[b]! * c;
          re[b] = re[a]! - tr; im[b] = im[a]! - ti;
          re[a] = re[a]! + tr; im[a] = im[a]! + ti;
        }
      }
    }
  }
}

let tables: { filters: ReturnType<typeof kaldiFilters>; window: Float64Array; fft: Radix2 } | undefined;
function setup() {
  tables ??= {
    filters: kaldiFilters(),
    // Povey: a Hann window to the power 0.85.
    window: Float64Array.from({ length: frameLength }, (_, i) => (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frameLength - 1))) ** 0.85),
    fft: new Radix2(fftSize),
  };
  return tables;
}

/** How many 25 ms frames Kaldi takes from `samples` (snip_edges: only whole frames). */
export const fbankFrames = (samples: number) => samples < frameLength ? 0 : 1 + Math.floor((samples - frameLength) / frameShift);

/**
 * Kaldi's log-mel filter bank of 16 kHz audio in [-1, 1], [frames][80] flattened. Per frame: remove the DC offset,
 * pre-emphasis 0.97, Povey window, 512-point FFT, power, 80 mel bins, natural log with a floor at float epsilon.
 */
export function kaldiFbank(audio: Float32Array): Float32Array {
  const { filters, window, fft } = setup();
  const frames = fbankFrames(audio.length);
  const out = new Float32Array(frames * fbankBins);
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  for (let t = 0; t < frames; t++) {
    const start = t * frameShift;
    let mean = 0;
    for (let i = 0; i < frameLength; i++) mean += audio[start + i]!;
    mean /= frameLength;
    for (let i = 0; i < frameLength; i++) re[i] = audio[start + i]! - mean;
    for (let i = frameLength - 1; i > 0; i--) re[i] = re[i]! - preemphasis * re[i - 1]!;
    re[0] = re[0]! - preemphasis * re[0]!;
    for (let i = 0; i < frameLength; i++) re[i] = re[i]! * window[i]!;
    re.fill(0, frameLength);
    im.fill(0);
    fft.transform(re, im);
    for (let band = 0; band < fbankBins; band++) {
      const { weights, first, last } = filters[band]!;
      let energy = 0;
      for (let k = first; k <= last; k++) energy += weights[k]! * (re[k]! * re[k]! + im[k]! * im[k]!);
      out[t * fbankBins + band] = Math.log(Math.max(energy, floatEpsilon));
    }
  }
  return out;
}

/** Subtracts each bin's mean over the sentence (the model's "global-mean" normalization). In place. */
export function subtractMean(features: Float32Array) {
  const frames = features.length / fbankBins;
  if (!frames) return features;
  for (let band = 0; band < fbankBins; band++) {
    let mean = 0;
    for (let t = 0; t < frames; t++) mean += features[t * fbankBins + band]!;
    mean /= frames;
    for (let t = 0; t < frames; t++) features[t * fbankBins + band] = features[t * fbankBins + band]! - mean;
  }
  return features;
}

// ---------- voiceprints ----------

/** A copy of `vector` with length 1. */
export function unit(vector: ArrayLike<number>): Float32Array {
  let norm = 0;
  for (let i = 0; i < vector.length; i++) norm += vector[i]! * vector[i]!;
  norm = Math.sqrt(norm) || 1;
  return Float32Array.from(vector, (value) => value / norm);
}

/** The cosine of two unit vectors: 1 is the same voice, around 0 an unrelated one. */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

/** The enrolled voiceprint: the unit mean of the enrolment sentences' unit voiceprints. */
export function centroid(prints: readonly ArrayLike<number>[]): Float32Array {
  const sum = new Float64Array(prints[0]?.length ?? 0);
  for (const print of prints) for (let i = 0; i < sum.length; i++) sum[i] = sum[i]! + print[i]!;
  return unit(sum);
}

interface OwnerSession {
  run(feeds: Record<string, { readonly data: unknown }>): Promise<Record<string, { readonly data: unknown }>>;
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  release?(): Promise<void>;
}

/** Less than this much audio says too little about a voice to compare (the model needs its context frames). */
export const minVoiceSeconds = 0.5;

/** CAM++ (zh/en "advanced", 192 numbers): the unit voiceprint of a sentence. */
export class OwnerModel {
  private constructor(private readonly ort: OrtLike, private readonly session: OwnerSession) {}

  static async load(ort: OrtLike, model: Uint8Array | ArrayBuffer): Promise<OwnerModel> {
    const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    return new OwnerModel(ort, session as unknown as OwnerSession);
  }

  /** The voiceprint of 16 kHz audio in [-1, 1]; undefined when it is shorter than half a second. */
  async voiceprint(audio: Float32Array): Promise<Float32Array | undefined> {
    if (audio.length < minVoiceSeconds * pcmRate) return undefined;
    const features = subtractMean(kaldiFbank(audio));
    const input = new this.ort.Tensor("float32", features, [1, features.length / fbankBins, fbankBins]);
    const result = await this.session.run({ [this.session.inputNames[0]!]: input });
    return unit(result[this.session.outputNames[0]!]!.data as Float32Array);
  }

  async close() { await this.session.release?.(); }
}
