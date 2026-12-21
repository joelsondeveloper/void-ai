/**
 * PCM helpers shared by the microphone's AudioWorklet tap, the tests and the fixture generator. Pure: no browser
 * objects. The tap (web/public/worklets/pcm-tap.js) does the same resampling inside the audio thread; this is the
 * reference it is tested against.
 */

/** The rate every voice model in the plan expects (Silero VAD, Smart Turn, CAM++): 16 kHz mono. */
export const pcmRate = 16_000;
/** Samples per frame at 16 kHz: 512 is ~32 ms, the frame of Silero VAD v5. */
export const pcmFrame = 512;

/** A second-order Butterworth low-pass (RBJ biquad), streaming. */
export class Biquad {
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;
  private readonly b0: number; private readonly b1: number; private readonly b2: number;
  private readonly a1: number; private readonly a2: number;
  constructor(cutoff: number, rate: number) {
    const w = 2 * Math.PI * cutoff / rate, cos = Math.cos(w), alpha = Math.sin(w) / (2 * Math.SQRT1_2), a0 = 1 + alpha;
    this.b0 = (1 - cos) / 2 / a0; this.b1 = (1 - cos) / a0; this.b2 = this.b0;
    this.a1 = -2 * cos / a0; this.a2 = (1 - alpha) / a0;
  }
  next(x: number) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

/**
 * A streaming resampler from `from` Hz to `to` Hz: a fourth-order low-pass at 0.4 × `to` (two Butterworth biquads),
 * then linear interpolation. Enough for speech models (not for music). Keeps its state between calls, so blocks of
 * any size give the same output as one long block.
 */
export class Resampler {
  private position = 0;
  private previous = 0;
  private readonly step: number;
  private readonly filters: Biquad[];

  constructor(readonly from: number, readonly to = pcmRate) {
    this.step = from / to;
    this.filters = from > to ? [new Biquad(0.4 * to, from), new Biquad(0.4 * to, from)] : [];
  }

  /** Resamples one block; returns the output samples it completed. */
  push(input: Float32Array): Float32Array {
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
      let current = input[i]!;
      for (const filter of this.filters) current = filter.next(current);
      // Emit every output sample whose time falls between the previous input sample and this one.
      while (this.position <= 1) {
        out.push(this.previous + (current - this.previous) * this.position);
        this.position += this.step;
      }
      this.position -= 1;
      this.previous = current;
    }
    return Float32Array.from(out);
  }
}

/** Groups samples into fixed frames, keeping the remainder for the next push. */
export class Framer {
  private buffer: Float32Array;
  private filled = 0;
  constructor(readonly size = pcmFrame) { this.buffer = new Float32Array(size); }

  push(samples: Float32Array): Float32Array[] {
    const frames: Float32Array[] = [];
    let offset = 0;
    while (offset < samples.length) {
      const take = Math.min(this.size - this.filled, samples.length - offset);
      this.buffer.set(samples.subarray(offset, offset + take), this.filled);
      this.filled += take;
      offset += take;
      if (this.filled === this.size) {
        frames.push(this.buffer);
        this.buffer = new Float32Array(this.size);
        this.filled = 0;
      }
    }
    return frames;
  }
}

/** Root mean square, 0 to 1 for samples in [-1, 1]. */
export function rms(samples: Float32Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (const value of samples) sum += value * value;
  return Math.sqrt(sum / samples.length);
}

/**
 * The last `seconds` of 16 kHz audio, kept so the first syllable (and "void") is not lost when something starts
 * listening a little late: the pre-roll of the plan.
 */
export class PreRoll {
  private readonly buffer: Float32Array;
  private written = 0;
  constructor(seconds = 2, rate = pcmRate) { this.buffer = new Float32Array(Math.round(seconds * rate)); }

  push(samples: Float32Array) {
    for (const value of samples) {
      this.buffer[this.written % this.buffer.length] = value;
      this.written++;
    }
  }

  /** The kept audio, oldest first. */
  read(): Float32Array {
    const length = Math.min(this.written, this.buffer.length);
    const out = new Float32Array(length);
    const start = this.written - length;
    for (let i = 0; i < length; i++) out[i] = this.buffer[(start + i) % this.buffer.length]!;
    return out;
  }

  get seconds() { return Math.min(this.written, this.buffer.length) / pcmRate; }
}

/** A 16-bit PCM mono WAV file. */
export function encodeWav(samples: Float32Array, rate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE");
  text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, samples.length * 2, true);
  samples.forEach((value, i) => view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, value)) * 32767), true));
  return bytes;
}

/** Reads a 16-bit PCM WAV (mono, or the first channel). */
export function decodeWav(bytes: Uint8Array): { samples: Float32Array; rate: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a WAV file");
  let offset = 12, rate = 0, channels = 1, bits = 16;
  while (offset + 8 <= bytes.length) {
    const id = tag(offset), size = view.getUint32(offset + 4, true);
    if (id === "fmt ") {
      channels = view.getUint16(offset + 10, true);
      rate = view.getUint32(offset + 12, true);
      bits = view.getUint16(offset + 22, true);
    } else if (id === "data") {
      if (bits !== 16) throw new Error("only 16-bit WAV");
      const count = Math.floor(size / 2 / channels);
      const samples = new Float32Array(count);
      for (let i = 0; i < count; i++) samples[i] = view.getInt16(offset + 8 + i * 2 * channels, true) / 32768;
      return { samples, rate };
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error("WAV without data");
}
