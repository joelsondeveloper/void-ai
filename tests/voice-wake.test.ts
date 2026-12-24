import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import * as ort from "onnxruntime-web/wasm";
import { decodeWav } from "../src/web/voice-pcm.ts";
import type { OrtLike } from "../src/web/voice-vad.ts";
import { classicVoiceFlags, type VoiceFlags } from "../src/web/voice-flags.ts";
import { describeMetrics, emptyMetrics, foldMetric } from "../src/web/voice-metrics.ts";
import { voiceTrace } from "../web/app/voice-recorder.ts";
import { RecognitionMock, voiceInputHarness } from "./support/voiceInputHarness.js";
import { wakeEmbeddingDim, wakeHeadFrames, wakeStepSamples, WakeWindow, wakeWindowSamples, WakeWord } from "../src/web/voice-wake.ts";

// Voice plan, Phase 5 (docs/research/voice-owner.md, addendum): the acoustic wake word on the device. The browser code
// against Hey Buddy's own Python (scripts/wakeword-reference.py), with the published "hey buddy" head standing in for
// the "void" one until it is trained (scripts/wakeword/).

const fixture = (name: string) => decodeWav(readFileSync(`tests/fixtures/voice/${name}`)).samples;
const reference = JSON.parse(readFileSync("tests/fixtures/voice/wake-reference.json", "utf8")) as
  { clips: Record<string, { embeddings: number[]; probability: number }> };

async function model() {
  ort.env.wasm.numThreads = 1;
  return WakeWord.load(ort as unknown as OrtLike, {
    mel: readFileSync("web/public/models/wake-mel-spectrogram.onnx"),
    embedding: readFileSync("web/public/models/wake-speech-embedding.onnx"),
    head: readFileSync("tests/fixtures/voice/hey-buddy-head.onnx"),
  });
}

/** The trainer's 1.44 s clip, cut into the four 1.08 s windows the browser sees, 120 ms apart. */
function windows(audio: Float32Array) {
  const target = wakeWindowSamples + 3 * wakeStepSamples;
  const padded = new Float32Array(target);
  const take = Math.min(audio.length, target);
  padded.set(audio.subarray(0, take), Math.floor((target - take) / 2));
  return [0, 1, 2, 3].map((i) => padded.subarray(i * wakeStepSamples, i * wakeStepSamples + wakeWindowSamples));
}

test("the embeddings match Hey Buddy's Python (heybuddy.embeddings) to 1e-3, and so does the head's probability", async () => {
  const wake = await model();
  for (const [clip, expected] of Object.entries(reference.clips)) {
    const steps = [];
    for (const window of windows(fixture(clip))) steps.push(await wake.embeddings(await wake.melFrames(window)));
    const got = new Float32Array(wakeHeadFrames * wakeEmbeddingDim);
    steps.forEach((step, i) => got.set(step, i * step.length));
    let worst = 0;
    got.forEach((value, i) => { worst = Math.max(worst, Math.abs(value - expected.embeddings[i]!) / Math.max(1, Math.abs(expected.embeddings[i]!))); });
    assert.ok(worst < 1e-3, `${clip}: embeddings differ by ${worst}`);
    const probability = await wake.clip(fixture(clip));
    assert.ok(Math.abs(probability - expected.probability) < 1e-3, `${clip}: ${probability} vs ${expected.probability}`);
  }
  await wake.close();
});

test("streaming: the probability comes after 1.44 s, rises on the wake phrase and stays low on other speech", async (t) => {
  const wake = await model();
  const window = new WakeWindow();
  const run = async (audio: Float32Array) => {
    window.reset();
    wake.reset();
    const scores: number[] = [];
    for (let start = 0; start + 512 <= audio.length; start += 512) {
      const due = window.push(audio.subarray(start, start + 512));
      if (due) { const p = await wake.step(due); if (p !== undefined) scores.push(p); }
    }
    return scores;
  };
  const silence = new Float32Array(16_000);
  const phrase = Float32Array.from([...silence, ...fixture("hey-buddy.wav"), ...silence]);
  const heard = await run(phrase);
  assert.ok(heard.length > 4, "steps every 120 ms once the window is full");
  assert.ok(Math.max(...heard) > 0.8, "the phrase: " + Math.max(...heard).toFixed(3));
  const speech = await run(fixture("fala.wav"));
  assert.ok(Math.max(...speech) < 0.3, "other speech: " + Math.max(...speech).toFixed(3));
  // The cost, for the record: it runs only around speech, in a worker, so a slow step delays the score, never the page.
  const started = performance.now();
  for (let i = 0; i < 3; i++) await wake.step(new Float32Array(wakeWindowSamples));
  const ms = (performance.now() - started) / 3;
  t.diagnostic("one step (mel + 4 embeddings): " + ms.toFixed(1) + " ms");
  assert.ok(ms < 1_000, "one step: " + ms.toFixed(1) + " ms");
  await wake.close();
});

test("the window: a step every 1,920 samples once 1.08 s are in, the newest audio last", () => {
  const window = new WakeWindow();
  let due = 0;
  let last: Float32Array | undefined;
  let lastFrame = -1;
  for (let i = 0; i < 60; i++) {
    const frame = new Float32Array(512).fill(i);
    const out = window.push(frame);
    if (out) { due++; last = out; lastFrame = i; }
  }
  // 60 frames = 30,720 samples: the first step when 17,280 are in (frame 34), then one per 1,920 samples.
  assert.equal(due, 1 + Math.floor((60 - 34) * 512 / 1_920));
  assert.equal(last!.length, wakeWindowSamples);
  assert.equal(last![wakeWindowSamples - 1], lastFrame, "ends with the newest frame");
  assert.equal(last![0], lastFrame - 33, "and starts 1.08 s before it");
});

// ---------- VoiceInput, observing only, on a fake clock ----------

function fakeClock(t: TestContext, h?: () => ReturnType<typeof voiceInputHarness>) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const original = Object.getOwnPropertyDescriptor(globalThis, "performance");
  Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => Date.now() } });
  t.after(() => { if (original) Object.defineProperty(globalThis, "performance", original); });
  const settle = async () => { for (let i = 0; i < 6; i++) await setImmediate(); };
  let ticks = 0;
  const step = async () => { t.mock.timers.tick(10); if (++ticks % 3 === 0) h?.().frame(); await settle(); };
  async function until(condition: () => boolean, what: string, ms = 6_000) {
    await settle();
    for (let spent = 0; !condition(); spent += 10) {
      if (spent > ms) throw new Error("timed out waiting for " + what);
      await step();
    }
  }
  async function advance(ms: number) { for (let spent = 0; spent < ms; spent += 10) await step(); }
  return { settle, until, advance, now: () => Date.now() };
}

function traced(t: TestContext) {
  voiceTrace.enabled = true;
  voiceTrace.clear();
  t.after(() => { voiceTrace.enabled = false; voiceTrace.clear(); });
  return (type: string) => voiceTrace.list().filter((event) => event.type === type);
}

const recognition = () => RecognitionMock.current as RecognitionMock | null;

async function awake(t: TestContext, flags: Partial<VoiceFlags>, options: Parameters<typeof voiceInputHarness>[1] = {}) {
  let harness!: ReturnType<typeof voiceInputHarness>;
  const clock = fakeClock(t, () => harness);
  const of = traced(t);
  // The user's pause setting (2 s): the old rule closes a complete sentence after it.
  harness = voiceInputHarness(t, { worklet: true, ...options });
  harness.input.configure({ pauseMs: 2_000, idleMs: 300_000 });
  harness.input.configureFlags({ ...classicVoiceFlags, ...flags });
  await clock.settle();
  harness.input.start("hands-free");
  await clock.until(() => harness.state().phase === "listening", "listening");
  return { h: harness, clock, of };
}

/** Speaks for `ms`, with words, then goes quiet. Returns when the speech ended. */
async function speak(h: ReturnType<typeof voiceInputHarness>, clock: ReturnType<typeof fakeClock>, ms: number, words?: string) {
  h.setLevel(0.1);
  await clock.advance(ms);
  if (words) recognition()!.partial(words);
  h.setLevel(0);
  return clock.now();
}


/** VOID started by itself (asleep, waiting for "void"), with the flags. */
async function asleep(t: TestContext, flags: Partial<VoiceFlags>, options: Parameters<typeof voiceInputHarness>[1] = {}) {
  let harness!: ReturnType<typeof voiceInputHarness>;
  const clock = fakeClock(t, () => harness);
  const of = traced(t);
  harness = voiceInputHarness(t, { worklet: true, ...options });
  harness.input.configure({ pauseMs: 2_000, idleMs: 300_000 });
  harness.input.configureFlags({ ...classicVoiceFlags, ...flags });
  await clock.settle();
  await harness.input.startAutomatically();
  await clock.until(() => harness.state().phase === "wake", "asleep");
  return { h: harness, clock, of };
}

async function finalText(clock: ReturnType<typeof fakeClock>, words: string) {
  recognition()!.final(words);
  await clock.settle();
}

test("flag wakeAcustico off (the default): no model is loaded and nothing is scored", async (t) => {
  const { h, clock, of } = await awake(t, {}, { wake: { prob: () => 0.9 } });
  await speak(h, clock, 900, "abre o uso");
  await clock.until(() => h.sent.length === 1, "the message");
  assert.equal(h.wakeLoads(), 0);
  assert.equal(h.windows.length, 0);
  assert.equal(of("wake.acustico").length, 0);
});

test("flag wakeAcustico: each sentence gets its peak, from the 1.44 s before it; the sentence is still sent", async (t) => {
  const { h, clock, of } = await awake(t, { wakeAcustico: true }, { wake: { prob: () => 0.2 } });
  await clock.until(() => of("wake.modelo").length === 1, "the models");
  await clock.advance(1_500);  // the window fills before anyone speaks
  await speak(h, clock, 900, "abre o uso");
  await clock.until(() => of("wake.acustico").length === 1, "the score");
  const score = of("wake.acustico")[0]!.data;
  assert.equal(score.pico, 0.2);
  assert.equal(score.dormindo, false);
  assert.ok((score.passos as number) >= 4, "steps: " + score.passos);
  assert.ok(h.windows.every((window) => window.length === 17_280));
  await clock.until(() => h.sent.length === 1, "the message");
  assert.deepEqual(h.sent, ["abre o uso"], "observing only: nothing is blocked");
});

test("asleep: the peak sits next to the text wake word's decision, and never wakes VOID by itself", async (t) => {
  let level = 0.95;
  const { h, clock, of } = await asleep(t, { wakeAcustico: true }, { wake: { prob: () => level } });
  await clock.until(() => of("wake.modelo").length === 1, "the models");
  await clock.advance(1_500);
  // The detector hears "void" but the text has no wake word: VOID stays asleep (observing only).
  await speak(h, clock, 900);
  await finalText(clock, "a novela começou");
  await clock.until(() => of("wake.acustico").length === 1, "the first score");
  assert.deepEqual([of("wake.acustico")[0]!.data.pico, of("wake.acustico")[0]!.data.dormindo, of("wake.acustico")[0]!.data.acordou], [0.95, true, false]);
  assert.equal(h.state().phase, "wake");
  // Now the text says "void": both agree.
  await clock.advance(1_500);
  await speak(h, clock, 900);
  await finalText(clock, "void abre o uso");
  await clock.until(() => of("wake.acustico").length === 2, "the second score");
  assert.equal(of("wake.acustico")[1]!.data.acordou, true);
  level = 0.1;
  let metrics = emptyMetrics(0);
  for (const event of of("wake.acustico")) metrics = foldMetric(metrics, "wake.acustico", event.data);
  assert.deepEqual([metrics.wakeAcousticOnly, metrics.wakeBoth, metrics.wakeTextOnly], [1, 1, 0]);
  assert.match(describeMetrics(metrics, 0).find((line) => line.startsWith("Wake acústica"))!, /1 os dois acordariam, 1 só o som, 0 só o texto/);
});

test("the \"void\" model is not trained yet: a trace says so, and listening goes on as before", async (t) => {
  const { h, clock, of } = await awake(t, { wakeAcustico: true }, { wake: "fail" });
  await clock.until(() => of("wake.erro").length === 1, "the failure");
  assert.match(String(of("wake.erro")[0]!.data.motivo), /ainda não foi treinado/);
  await speak(h, clock, 900, "abre o uso");
  await clock.until(() => h.sent.length === 1, "the message");
  assert.equal(h.state().error, "");
});
