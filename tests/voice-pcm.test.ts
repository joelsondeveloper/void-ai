import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { fixtures } from "../scripts/voice-fixtures.ts";
import { NoiseGate } from "../src/web/voice-listening.ts";
import { decodeWav, encodeWav, Framer, pcmFrame, PreRoll, Resampler, rms } from "../src/web/voice-pcm.ts";

const root = join(import.meta.dirname, "..");
const wav = (name: string) => decodeWav(readFileSync(join(root, "tests", "fixtures", "voice", name + ".wav")));
const sine = (frequency: number, rate: number, seconds: number, amplitude = 0.5) =>
  Float32Array.from({ length: Math.round(rate * seconds) }, (_, n) => amplitude * Math.sin(2 * Math.PI * frequency * n / rate));

/** Zero crossings per second / 2: the frequency of a clean tone. */
function frequencyOf(samples: Float32Array, rate: number) {
  let crossings = 0;
  for (let i = 1; i < samples.length; i++) if ((samples[i - 1]! < 0) !== (samples[i]! < 0)) crossings++;
  return crossings / 2 / (samples.length / rate);
}

/** The NoiseGate as the capture runs it: one RMS every 40 ms. Returns the frames it called loud and its floor. */
function gate(samples: Float32Array, rate: number) {
  const gate = new NoiseGate();
  const step = Math.round(rate * 0.04);
  let loud = 0;
  for (let at = 0; at + step <= samples.length; at += step) {
    if (gate.observe(rms(samples.subarray(at, at + step)), at / rate * 1000)) loud++;
  }
  return { loud, floor: gate.noise ?? 0, threshold: gate.threshold };
}

test("a WAV file reads back as it was written, 16-bit", () => {
  const signal = sine(440, 16_000, 0.1);
  const { samples, rate } = decodeWav(encodeWav(signal, 16_000));
  assert.equal(rate, 16_000);
  assert.equal(samples.length, signal.length);
  for (let i = 0; i < signal.length; i++) assert.ok(Math.abs(samples[i]! - signal[i]!) < 1 / 16_000);
});

test("the committed fixtures are the ones the script writes (deterministic, never anyone's voice)", () => {
  for (const [name, make] of Object.entries(fixtures)) {
    assert.deepEqual(readFileSync(join(root, "tests", "fixtures", "voice", name + ".wav")), Buffer.from(encodeWav(make(), 16_000)), name);
  }
});

test("48 kHz and 44.1 kHz go to 16 kHz keeping a speech tone's pitch and loudness", () => {
  for (const rate of [48_000, 44_100, 16_000]) {
    const out = new Resampler(rate).push(sine(300, rate, 1));
    assert.ok(Math.abs(out.length - 16_000) <= 2, rate + " Hz: " + out.length + " samples");
    assert.ok(Math.abs(frequencyOf(out, 16_000) - 300) < 3, rate + " Hz: pitch");
    assert.ok(Math.abs(rms(out.subarray(1_000)) - 0.5 / Math.SQRT2) < 0.02, rate + " Hz: loudness");
  }
});

test("a tone above 8 kHz is filtered down before 16 kHz instead of folding into the speech band", () => {
  const out = new Resampler(48_000).push(sine(12_000, 48_000, 0.5));
  assert.ok(rms(out.subarray(500)) < 0.2 * (0.5 / Math.SQRT2), "the 12 kHz tone is attenuated: " + rms(out));
});

test("blocks of any size give the same 16 kHz audio as one long block (the worklet's 128-sample quanta)", () => {
  const input = sine(250, 48_000, 0.3);
  const whole = new Resampler(48_000).push(input);
  const pieces = new Resampler(48_000);
  const parts: number[] = [];
  for (let at = 0; at < input.length; at += 128) parts.push(...pieces.push(input.subarray(at, at + 128)));
  assert.deepEqual(Float32Array.from(parts), whole);
});

test("frames are 512 samples (32 ms at 16 kHz) and the remainder waits for the next push", () => {
  const framer = new Framer();
  assert.equal(framer.push(new Float32Array(500)).length, 0);
  const frames = framer.push(new Float32Array(600));
  assert.equal(frames.length, 2);
  assert.ok(frames.every((frame) => frame.length === pcmFrame));
});

test("the pre-roll keeps the last 2 s, oldest first", () => {
  const roll = new PreRoll(2);
  roll.push(Float32Array.from({ length: 40_000 }, (_, i) => i));
  const kept = roll.read();
  assert.equal(kept.length, 32_000);
  assert.equal(kept[0], 8_000);
  assert.equal(kept.at(-1), 39_999);
  assert.equal(roll.seconds, 2);
});

test("the AudioWorklet module resamples exactly like the reference, in 512-sample frames with their RMS", () => {
  const posted: { type: string; samples?: Float32Array; rms?: number; rate?: number }[] = [];
  let Processor: (new () => { process(inputs: Float32Array[][]): boolean }) | undefined;
  class AudioWorkletProcessor { port = { postMessage: (data: (typeof posted)[number]) => posted.push(data), onmessage: null }; }
  vm.runInNewContext(readFileSync(join(root, "web", "public", "worklets", "pcm-tap.js"), "utf8"), {
    AudioWorkletProcessor, sampleRate: 48_000, currentTime: 0, Float32Array, Math,
    registerProcessor: (name: string, kind: typeof Processor) => { assert.equal(name, "void-pcm-tap"); Processor = kind; },
  });
  assert.ok(Processor);
  const node = new Processor();
  const input = sine(300, 48_000, 0.5);
  for (let at = 0; at < input.length; at += 128) assert.equal(node.process([[input.subarray(at, at + 128)]]), true);
  assert.equal(posted[0]?.type, "ready");
  assert.equal(posted[0]?.rate, 48_000);
  const frames = posted.filter((message) => message.type === "frame");
  const reference = new Framer().push(new Resampler(48_000).push(input));
  assert.equal(frames.length, reference.length);
  frames.forEach((frame, i) => {
    assert.equal(frame.samples!.length, 512);
    for (let k = 0; k < 512; k += 37) assert.ok(Math.abs(frame.samples![k]! - reference[i]![k]!) < 1e-6);
    assert.ok(Math.abs(frame.rms! - rms(reference[i]!)) < 1e-6);
  });
});

test("fixtures through the volume gate: a quiet room and a steady fan are learned as floor; speech stands out", () => {
  const silence = gate(wav("silencio").samples, 16_000);
  assert.equal(silence.loud, 0, "silence never counts as speech");
  const fan = gate(wav("ruido").samples, 16_000);
  assert.ok(fan.floor > 0.008, "the fan's floor is learned: " + fan.floor);
  // The first 1.5 s calibrate; after that the fan alone stays under the threshold.
  assert.ok(fan.loud <= 4, "the fan is not speech after calibration: " + fan.loud);
  const speech = gate(wav("fala").samples, 16_000);
  assert.ok(speech.loud >= 15, "speech is loud frames: " + speech.loud);
  const speechOverFan = gate(wav("ruido-fala").samples, 16_000);
  assert.ok(speechOverFan.loud >= 10, "speech over the learned fan still stands out: " + speechOverFan.loud);
});

test("fixtures the volume gate cannot tell apart from a request (what Phase 2 is for): TV and VOID's own echo", () => {
  // These document the problem, not a goal: energy alone calls a television and the echo of VOID's reply "speech".
  assert.ok(gate(wav("tv").samples, 16_000).loud > 10, "a TV talking is loud frames for the gate");
  assert.ok(gate(wav("eco").samples, 16_000).loud > 10, "VOID's echo is loud frames for the gate");
});

test("a hesitation ('é... tipo...') has pauses longer than the 800 ms that end a 'complete' sentence today", () => {
  const { samples } = wav("hesitacao");
  const step = 640;
  let quiet = 0, longest = 0, started = false;
  for (let at = 0; at + step <= samples.length; at += step) {
    const loud = rms(samples.subarray(at, at + step)) > 0.01;
    if (loud) { started = true; longest = Math.max(longest, quiet); quiet = 0; } else if (started) quiet += 40;
  }
  assert.ok(longest >= 1_300, "the longest pause inside the sentence: " + longest + " ms");
});
