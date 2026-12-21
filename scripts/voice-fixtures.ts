/**
 * The voice test fixtures: short WAV files made from numbers, never from anyone's voice, so they can be committed to a
 * repository that will be public. "Speech" here is a synthetic voice (a pulse train through vowel formants, in
 * syllables), close enough to speech in loudness and rhythm for the volume detector, the PCM tap and the noise floor.
 * Neural detectors (Silero, Phase 2) need real speech and get their own fixtures.
 *
 *   npx tsx scripts/voice-fixtures.ts        writes tests/fixtures/voice/*.wav
 *
 * The output is deterministic: the same script writes the same bytes.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeWav } from "../src/web/voice-pcm.ts";

const rate = 16_000;
const directory = join(import.meta.dirname, "..", "tests", "fixtures", "voice");

/** A small deterministic random generator (mulberry32). */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const seconds = (s: number) => Math.round(s * rate);

/** A two-pole resonator (one formant). */
function resonator(frequency: number, bandwidth: number) {
  const r = Math.exp(-Math.PI * bandwidth / rate);
  const a1 = 2 * r * Math.cos(2 * Math.PI * frequency / rate), a2 = -r * r, gain = 1 - r;
  let y1 = 0, y2 = 0;
  return (x: number) => { const y = gain * x + a1 * y1 + a2 * y2; y2 = y1; y1 = y; return y; };
}

const vowels: Record<string, [number, number, number]> = {
  a: [800, 1200, 2500], e: [500, 1800, 2500], i: [300, 2300, 3000], o: [500, 900, 2400], u: [350, 800, 2300],
};

/**
 * Synthetic speech: syllables of `syllableMs`, each a short consonant burst and a voiced vowel, at pitch `f0`.
 * `gaps` are silences (ms) inserted after the given syllable index: hesitations.
 */
function speech(options: { syllables: string; f0?: number; seed?: number; syllableMs?: number; level?: number;
  gaps?: Record<number, number> }) {
  const { syllables, f0 = 120, seed = 1, syllableMs = 210, level = 0.25, gaps = {} } = options;
  const next = random(seed);
  const out: number[] = [];
  [...syllables].forEach((vowel, index) => {
    const [f1, f2, f3] = vowels[vowel] ?? vowels.a!;
    const filters = [resonator(f1, 90), resonator(f2, 110), resonator(f3, 170)];
    const length = seconds(syllableMs / 1000 * (0.85 + next() * 0.3));
    const burst = seconds(0.03);
    let phase = 0;
    for (let n = 0; n < length; n++) {
      const t = n / length;
      // Envelope: quick attack, a body, a release. The consonant is noise at the start.
      const envelope = Math.min(1, t * 8) * Math.min(1, (1 - t) * 5);
      const pitch = f0 * (1 + 0.04 * Math.sin(2 * Math.PI * 3 * n / rate) + (next() - 0.5) * 0.01);
      phase += pitch / rate;
      const pulse = phase >= 1 ? (phase -= 1, 1) : 0;
      const excitation = n < burst ? (next() - 0.5) * 0.6 : pulse * 3 + (next() - 0.5) * 0.02;
      const voiced = filters.reduce((sum, filter) => sum + filter(excitation), 0);
      out.push(voiced * envelope);
    }
    const gap = gaps[index];
    if (gap) for (let n = 0; n < seconds(gap / 1000); n++) out.push(0);
  });
  return scaleTo(Float32Array.from(out), level);
}

/** Scales a signal so its loudest sample is `peak`. */
function scaleTo(signal: Float32Array, peak: number) {
  let max = 0;
  for (const value of signal) max = Math.max(max, Math.abs(value));
  return max ? signal.map((value) => value / max * peak) : signal;
}

/** Pink-ish noise (a fan, an air conditioner): white noise through a gentle low-pass. */
function noise(length: number, level: number, seed: number) {
  const next = random(seed);
  const out = new Float32Array(length);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let n = 0; n < length; n++) {
    const white = next() * 2 - 1;
    b0 = 0.99765 * b0 + white * 0.099046; b1 = 0.963 * b1 + white * 0.2965164; b2 = 0.57 * b2 + white * 1.0526913;
    out[n] = (b0 + b1 + b2 + white * 0.1848) * 0.12;
  }
  return rmsTo(out, level);
}

function rmsTo(signal: Float32Array, rms: number) {
  let sum = 0;
  for (const value of signal) sum += value * value;
  const current = Math.sqrt(sum / signal.length);
  return current ? signal.map((value) => value / current * rms) : signal;
}

/** Very quiet noise, as a real silent room is never exactly zero. */
const silence = (length: number) => noise(length, 0.0008, 7);

function concat(...parts: Float32Array[]) {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

/** Adds `b` into `a` from `at` (samples), clipping to [-1, 1]. */
function mix(a: Float32Array, b: Float32Array, at = 0) {
  const out = Float32Array.from(a);
  for (let n = 0; n < b.length && at + n < out.length; n++) out[at + n] = Math.max(-1, Math.min(1, out[at + n]! + b[n]!));
  return out;
}

/** A speaker heard back through the microphone: attenuated, a little late, with a short room tail. */
function echo(signal: Float32Array, gain: number, delayMs = 40) {
  const delay = seconds(delayMs / 1000);
  const out = new Float32Array(signal.length + delay + seconds(0.25));
  for (let n = 0; n < signal.length; n++) {
    out[n + delay] = out[n + delay]! + signal[n]! * gain;
    out[n + delay + seconds(0.06)] = (out[n + delay + seconds(0.06)] ?? 0) + signal[n]! * gain * 0.35;
    out[n + delay + seconds(0.13)] = (out[n + delay + seconds(0.13)] ?? 0) + signal[n]! * gain * 0.15;
  }
  return out;
}

/** A television: another voice, higher, with a music-like bed of tones under it. */
function television(length: number) {
  const voice = speech({ syllables: "aoeiauoeaiaoeuaieoaueioaoeia", f0: 210, seed: 11, syllableMs: 170, level: 0.12 });
  const bed = new Float32Array(length);
  const notes = [220, 277, 330, 440];
  for (let n = 0; n < length; n++) {
    const note = notes[Math.floor(n / seconds(0.5)) % notes.length]!;
    bed[n] = 0.02 * Math.sin(2 * Math.PI * note * n / rate) + 0.01 * Math.sin(2 * Math.PI * note * 1.5 * n / rate);
  }
  return mix(mix(bed, voice.slice(0, length)), noise(length, 0.004, 13));
}

export const fixtures: Record<string, () => Float32Array> = {
  /** Silence, speech ("void, abre o uso", in rhythm), silence. */
  fala: () => concat(silence(seconds(1)), speech({ syllables: "oiaeoau", seed: 3 }), silence(seconds(1.2))),
  /** A quiet room, 3 s. */
  silencio: () => silence(seconds(3)),
  /** A fan, 3 s, louder than a quiet room and steady. */
  ruido: () => noise(seconds(3), 0.012, 5),
  /** A television in the room, 3 s, nobody talking to VOID. */
  tv: () => television(seconds(3)),
  /** VOID's own reply coming back through the speakers, quieter, with a room tail. */
  eco: () => concat(silence(seconds(0.5)), echo(speech({ syllables: "aeioaeuoaeia", f0: 105, seed: 17, level: 0.5 }), 0.18), silence(seconds(0.5))),
  /** "é... tipo..." and then the request: speech, a 900 ms pause, more speech, a 1.4 s pause, the rest. */
  hesitacao: () => concat(silence(seconds(0.6)),
    speech({ syllables: "eioaeuoa", seed: 23, gaps: { 0: 900, 2: 1_400 } }), silence(seconds(1.2))),
  /** A fan, then speech over it: the noise floor has to be learned before the speech. */
  "ruido-fala": () => mix(noise(seconds(4), 0.012, 29), speech({ syllables: "oiaeoau", seed: 31 }), seconds(1.8)),
};

if (import.meta.main ?? process.argv[1]?.endsWith("voice-fixtures.ts")) {
  mkdirSync(directory, { recursive: true });
  for (const [name, make] of Object.entries(fixtures)) {
    const file = join(directory, name + ".wav");
    writeFileSync(file, encodeWav(make(), rate));
    console.log(file);
  }
}
