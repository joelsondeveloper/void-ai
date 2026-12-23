// End of turn by the sound of the speech (voice plan, Phase 3): Smart Turn v3 (pipecat-ai/smart-turn, BSD-2-Clause), a
// Whisper Tiny encoder with a classifier that hears whether the person finished ("terminou") or is only pausing.
// It runs on the device, on the last 8 s of the PCM tap's frames, when the VAD hears silence. This file holds the
// model's input (the Whisper log-mel spectrogram, ported from the official inference code: transformers'
// WhisperFeatureExtractor with chunk_length=8) and the runner, on plain arrays, so Node tests check both.
import { pcmRate } from "./voice-pcm.ts";
import type { OrtLike } from "./voice-vad.ts";

/** Smart Turn hears at most the last 8 s of the turn. */
export const turnSeconds = 8;
const samples8s = turnSeconds * pcmRate;
const nFft = 400;
const hop = 160;
const bins = nFft / 2 + 1;
export const melBands = 80;
/** 128,000 samples centered with a 160 hop give 801 frames; Whisper drops the last one. */
export const melFrames = samples8s / hop;

// ---------- Slaney mel filters (librosa / transformers mel_filter_bank, norm and scale "slaney") ----------

const minLogHz = 1_000;
const minLogMel = 15;
const logStep = Math.log(6.4) / 27;
const hzToMel = (hz: number) => hz < minLogHz ? (3 * hz) / 200 : minLogMel + Math.log(hz / minLogHz) / logStep;
const melToHz = (mel: number) => mel < minLogMel ? (200 * mel) / 3 : minLogHz * Math.exp(logStep * (mel - minLogMel));

/** 80 triangular filters over the 201 bins of a 400-point FFT, 0 to 8 kHz, area-normalized (Slaney). [band][bin]. */
function melFilters(): Float32Array[] {
  const top = hzToMel(pcmRate / 2);
  const edges = Array.from({ length: melBands + 2 }, (_, i) => melToHz((top * i) / (melBands + 1)));
  const freqs = Array.from({ length: bins }, (_, i) => (i * (pcmRate / 2)) / (bins - 1));
  return Array.from({ length: melBands }, (_, band) => {
    const [left, center, right] = [edges[band]!, edges[band + 1]!, edges[band + 2]!];
    const norm = 2 / (right - left);
    return Float32Array.from(freqs, (f) => Math.max(0, Math.min((f - left) / (center - left), (right - f) / (right - center))) * norm);
  });
}

/**
 * A complex FFT for any length made of small factors (400 = 2^4 * 5^2): recursive decimation in time by the smallest
 * factor, a plain DFT of that factor at each level. In place on (re, im) of length n, with scratch buffers.
 */
class Fft {
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly scratchRe: Float64Array;
  private readonly scratchIm: Float64Array;

  constructor(private readonly n: number) {
    this.cos = Float64Array.from({ length: n }, (_, k) => Math.cos((2 * Math.PI * k) / n));
    this.sin = Float64Array.from({ length: n }, (_, k) => -Math.sin((2 * Math.PI * k) / n));
    this.scratchRe = new Float64Array(n);
    this.scratchIm = new Float64Array(n);
  }

  transform(re: Float64Array, im: Float64Array) { this.step(re, im, 0, 1, this.n, this.scratchRe, this.scratchIm, 0); }

  /** The DFT of the m samples at offset, offset + stride, …, written back to the same positions. */
  private step(re: Float64Array, im: Float64Array, offset: number, stride: number, m: number, sr: Float64Array, si: Float64Array, base: number) {
    if (m === 1) return;
    let p = 2;
    while (m % p) p++;
    const q = m / p;
    // p sub-transforms of length q (the samples r, r + p, r + 2p…).
    for (let r = 0; r < p; r++) this.step(re, im, offset + r * stride, stride * p, q, sr, si, base);
    // Combine: X[k + q*s] = sum_r W_m^(r(k + q*s)) Y_r[k].
    const twiddle = this.n / m;
    for (let k = 0; k < q; k++) {
      for (let s = 0; s < p; s++) {
        const out = k + q * s;
        let accRe = 0;
        let accIm = 0;
        for (let r = 0; r < p; r++) {
          const at = offset + (r + p * k) * stride;
          const index = ((r * out) % m) * twiddle;
          const c = this.cos[index]!;
          const d = this.sin[index]!;
          accRe += re[at]! * c - im[at]! * d;
          accIm += re[at]! * d + im[at]! * c;
        }
        sr[base + out] = accRe;
        si[base + out] = accIm;
      }
    }
    for (let i = 0; i < m; i++) { re[offset + i * stride] = sr[base + i]!; im[offset + i * stride] = si[base + i]!; }
  }
}

let tables: { filters: Float32Array[]; spans: [number, number][]; window: Float64Array; fft: Fft } | undefined;
function setup() {
  if (tables) return tables;
  // Periodic Hann, as transformers' window_function(400, "hann").
  const window = Float64Array.from({ length: nFft }, (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / nFft));
  const filters = melFilters();
  // Each triangle covers a few bins: only those are summed.
  const spans = filters.map((filter): [number, number] => {
    const first = filter.findIndex((value) => value > 0);
    let last = filter.length - 1;
    while (last > first && !(filter[last]! > 0)) last--;
    return first < 0 ? [0, -1] : [first, last];
  });
  tables = { filters, spans, window, fft: new Fft(nFft) };
  return tables;
}

/** The last 8 s of `audio`, left-padded with zeros when shorter (the official truncate_audio_to_last_n_seconds). */
export function lastEightSeconds(audio: Float32Array): Float32Array {
  if (audio.length >= samples8s) return audio.slice(audio.length - samples8s);
  const out = new Float32Array(samples8s);
  out.set(audio, samples8s - audio.length);
  return out;
}

/**
 * The model's input_features, [80][800] flattened: zero mean and unit variance over the 8 s, a centered STFT (reflect
 * padding, Hann 400, hop 160), power, Slaney mel, log10, floor at the maximum minus 8, then (x + 4) / 4.
 */
export function whisperFeatures(audio: Float32Array): Float32Array {
  const { filters, spans, window, fft } = setup();
  const wave = lastEightSeconds(audio);
  let mean = 0;
  for (const value of wave) mean += value;
  mean /= wave.length;
  let variance = 0;
  for (const value of wave) variance += (value - mean) ** 2;
  variance /= wave.length;
  const scale = 1 / Math.sqrt(variance + 1e-7);
  // Centered frames: 200 samples of reflection on each side.
  const pad = nFft / 2;
  const padded = new Float64Array(wave.length + 2 * pad);
  for (let i = 0; i < wave.length; i++) padded[i + pad] = (wave[i]! - mean) * scale;
  for (let i = 1; i <= pad; i++) {
    padded[pad - i] = padded[pad + i]!;
    padded[pad + wave.length - 1 + i] = padded[pad + wave.length - 1 - i]!;
  }
  const out = new Float32Array(melBands * melFrames);
  const frame = new Float64Array(nFft);
  const imag = new Float64Array(nFft);
  const power = new Float64Array(bins);
  let max = -Infinity;
  for (let t = 0; t < melFrames; t++) {
    const start = t * hop;
    for (let n = 0; n < nFft; n++) frame[n] = padded[start + n]! * window[n]!;
    imag.fill(0);
    fft.transform(frame, imag);
    for (let k = 0; k < bins; k++) power[k] = frame[k]! * frame[k]! + imag[k]! * imag[k]!;
    for (let band = 0; band < melBands; band++) {
      const filter = filters[band]!;
      const [first, last] = spans[band]!;
      let sum = 0;
      for (let k = first; k <= last; k++) sum += filter[k]! * power[k]!;
      const value = Math.log10(Math.max(sum, 1e-10));
      out[band * melFrames + t] = value;
      if (value > max) max = value;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i]!, max - 8) + 4) / 4;
  return out;
}

// ---------- the model ----------

interface TurnSession {
  run(feeds: Record<string, { readonly data: unknown }>): Promise<Record<string, { readonly data: unknown }>>;
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  release?(): Promise<void>;
}

/** Smart Turn v3.2 (CPU, int8): the probability (0 to 1) that the turn is complete. */
export class SmartTurn {
  private constructor(private readonly ort: OrtLike, private readonly session: TurnSession) {}

  static async load(ort: OrtLike, model: Uint8Array | ArrayBuffer): Promise<SmartTurn> {
    const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    return new SmartTurn(ort, session as unknown as TurnSession);
  }

  /** The probability that the person finished, from the audio of the current turn (16 kHz, any length). */
  async complete(audio: Float32Array): Promise<number> {
    const features = whisperFeatures(audio);
    const input = new this.ort.Tensor("float32", features, [1, melBands, melFrames]);
    const result = await this.session.run({ [this.session.inputNames[0]!]: input });
    return (result[this.session.outputNames[0]!]!.data as Float32Array)[0]!;
  }

  async close() { await this.session.release?.(); }
}
