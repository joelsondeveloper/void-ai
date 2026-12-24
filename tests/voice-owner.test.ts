import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import * as ort from "onnxruntime-web/wasm";
import { centroid, cosine, fbankBins, fbankFrames, kaldiFbank, OwnerModel, unit } from "../src/web/voice-owner.ts";
import { decodeWav } from "../src/web/voice-pcm.ts";
import { checkConsistency, checkTake, enrolmentPhrases } from "../src/web/owner-enrolment.ts";
import { classicVoiceFlags, type VoiceFlags } from "../src/web/voice-flags.ts";
import { describeMetrics, emptyMetrics, foldMetric } from "../src/web/voice-metrics.ts";
import { voiceTrace } from "../web/app/voice-recorder.ts";
import { RecognitionMock, voiceInputHarness } from "./support/voiceInputHarness.js";
import type { OrtLike } from "../src/web/voice-vad.ts";

// Voice plan, Phase 4: the owner's voice. The model's input against kaldi-native-fbank (what the official ONNX export
// is fed with), and the real CAM++ in onnxruntime-web against the same model in Python.

type Reference = Record<string, { frames: number; rows: Record<string, number[]>; voiceprint: number[] }>;
const reference = JSON.parse(readFileSync("tests/fixtures/voice/owner-reference.json", "utf8")) as Reference;
const fixture = (file: string) => decodeWav(readFileSync(`tests/fixtures/voice/${file}`)).samples;

test("Kaldi's filter bank matches kaldi-native-fbank to 1e-3 (25 ms frames, 10 ms shift, 80 bins)", () => {
  for (const [file, expected] of Object.entries(reference)) {
    const audio = fixture(file);
    const features = kaldiFbank(audio);
    assert.equal(fbankFrames(audio.length), expected.frames, file);
    assert.equal(features.length, expected.frames * fbankBins);
    let worst = 0;
    for (const [frame, row] of Object.entries(expected.rows)) {
      row.forEach((value, band) => { worst = Math.max(worst, Math.abs(features[Number(frame) * fbankBins + band]! - value)); });
    }
    assert.ok(worst < 1e-3, `${file}: largest difference ${worst}`);
  }
});

test("the comparison: unit vectors, the centroid, the cosine", () => {
  const a = unit([3, 4]);
  assert.deepEqual([...a].map((v) => Number(v.toFixed(3))), [0.6, 0.8]);
  assert.ok(Math.abs(cosine(a, a) - 1) < 1e-6);
  assert.ok(Math.abs(cosine(unit([1, 0]), unit([0, 1]))) < 1e-6);
  const c = centroid([unit([1, 0]), unit([0, 1])]);
  assert.ok(Math.abs(c[0]! - Math.SQRT1_2) < 1e-6 && Math.abs(c[1]! - Math.SQRT1_2) < 1e-6);
});

test("CAM++ in onnxruntime-web gives the same voiceprint as the model in Python (cosine > 0.999)", async () => {
  ort.env.wasm.numThreads = 1;
  const model = await OwnerModel.load(ort as unknown as OrtLike, readFileSync("web/public/models/campplus-zh-en-advanced.onnx"));
  for (const [file, expected] of Object.entries(reference)) {
    const print = await model.voiceprint(fixture(file));
    assert.ok(print, file);
    assert.equal(print.length, 192);
    const similarity = cosine(print, expected.voiceprint);
    assert.ok(similarity > 0.999, `${file}: ${similarity}`);
  }
  assert.equal(await model.voiceprint(new Float32Array(4_000)), undefined, "a quarter of a second says nothing");
  await model.close();
});

// ---------- enrolment ----------

test("the eight sentences: the owner's own commands, one said softly, two from where he usually talks", () => {
  assert.equal(enrolmentPhrases.length, 8);
  const texts = enrolmentPhrases.map((phrase) => phrase.text);
  assert.ok(texts.includes("Void, abre o YouTube no celular."));
  assert.ok(texts.includes("Toca Djavan no Spotify."));
  const soft = enrolmentPhrases.filter((phrase) => phrase.soft);
  assert.equal(soft.length, 1);
  assert.equal(soft[0]!.instruction, "Agora mais baixinho, como se fosse tarde da noite:");
  assert.equal(enrolmentPhrases.filter((phrase) => phrase.far).length, 2);
  assert.equal(enrolmentPhrases.slice(0, 6).filter((phrase) => phrase.far).length, 0, "six from close by");
});

test("a recording enrols only with enough speech, loud enough and not clipped; the silence around is cut", () => {
  const phrase = enrolmentPhrases[0]!;
  const silence = checkTake(fixture("silencio.wav"), phrase);
  assert.equal(silence.ok, false);
  assert.match((silence as { reason: string }).reason, /Quase não ouvi/);
  const speech = fixture("fala.wav");
  const good = checkTake(speech, phrase);
  assert.ok(good.ok, JSON.stringify(good));
  assert.ok(good.audio.length < speech.length && good.audio.length > 16_000, "trimmed to the speech");
  const quiet = speech.map((value) => value * 0.25);
  const softNormal = checkTake(quiet, phrase);
  const softSoft = checkTake(quiet, enrolmentPhrases.find((item) => item.soft)!);
  assert.ok(softSoft.ok, "a soft sentence accepts a lower level: " + JSON.stringify(softSoft));
  if (!softNormal.ok) assert.match(softNormal.reason, /muito baixa/);
  const clipped = speech.map((value) => Math.max(-1, Math.min(1, value * 40)));
  const loud = checkTake(clipped, phrase);
  assert.equal(loud.ok, false);
  assert.match((loud as { reason: string }).reason, /estourou/);
});

test("the eight voiceprints must sound like one person: the odd one out is recorded again", () => {
  const base = unit(Array.from({ length: 192 }, (_, i) => Math.sin(i)));
  const near = (seed: number) => unit(Array.from(base, (value, i) => value + 0.015 * Math.sin(seed * 31 + i * 7)));
  const other = unit(Array.from({ length: 192 }, (_, i) => Math.cos(i * 3)));
  const same = checkConsistency(Array.from({ length: 8 }, (_, i) => near(i)));
  assert.deepEqual(same.redo, []);
  assert.ok(Math.min(...same.scores) > 0.8);
  const mixed = checkConsistency([...Array.from({ length: 7 }, (_, i) => near(i)), other]);
  assert.deepEqual(mixed.redo, [7]);
});

test("the metrics fold the scores, loads and enrolments, never a voiceprint", () => {
  let metrics = emptyMetrics(0);
  metrics = foldMetric(metrics, "dono.cadastro", { frases: 8, consistencia: 0.7 });
  metrics = foldMetric(metrics, "dono.modelo", { ms: 2_000 });
  for (const nota of [0.8, 0.7, 0.2]) metrics = foldMetric(metrics, "dono.nota", { nota, ms: 500 });
  metrics = foldMetric(metrics, "dono.nota", { curta: true });
  assert.deepEqual([metrics.ownerEnrolled, metrics.ownerLoaded, metrics.ownerScores, metrics.ownerMs], [1, 1, [0.8, 0.7, 0.2], [500, 500, 500]]);
  const line = describeMetrics(metrics, 0).find((text) => text.startsWith("Voz do dono"))!;
  assert.match(line, /1 cadastros, 1 cargas, 0 falhas · 3 notas \(p10 0\.\d\d, p50 0\.70/);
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


const enrolled = unit(Array.from({ length: 192 }, (_, i) => Math.sin(i)));

test("flag vozDoDono with a voiceprint enrolled: each sentence gets a score in the trace and is still sent", async (t) => {
  const { h, clock, of } = await awake(t, { vozDoDono: true }, { owner: { print: () => enrolled } });
  // A capture opened before the voiceprint was known does not observe; the next one does.
  h.input.configureOwner(enrolled);
  h.input.stop();
  await clock.settle();
  h.input.start("hands-free");
  await clock.until(() => h.state().phase === "listening", "listening again");
  await clock.until(() => of("dono.modelo").length === 1, "the model");
  await speak(h, clock, 900, "abre o youtube no celular");
  await clock.until(() => of("dono.nota").length === 1, "the score");
  const score = of("dono.nota")[0]!.data;
  assert.equal(score.nota, 1);
  assert.equal(score.acordado, true);
  const seconds = h.printed[0]!.length / 16_000;
  assert.ok(seconds > 0.8 && seconds < 1.6, "scored the sentence, not the whole ring: " + seconds.toFixed(2) + " s");
  await clock.until(() => h.sent.length === 1, "the message");
  assert.deepEqual(h.sent, ["abre o youtube no celular"], "observing only: nothing is blocked");
});

test("a voice unlike the owner's gets a low score and is still sent (observing only)", async (t) => {
  const other = unit(Array.from({ length: 192 }, (_, i) => Math.cos(i * 3)));
  let harness!: ReturnType<typeof voiceInputHarness>;
  const clock = fakeClock(t, () => harness);
  const of = traced(t);
  harness = voiceInputHarness(t, { worklet: true, owner: { print: () => other } });
  harness.input.configure({ pauseMs: 2_000, idleMs: 300_000 });
  harness.input.configureFlags({ ...classicVoiceFlags, vozDoDono: true });
  harness.input.configureOwner(enrolled);
  await clock.settle();
  harness.input.start("hands-free");
  await clock.until(() => harness.state().phase === "listening", "listening");
  await clock.until(() => of("dono.modelo").length === 1, "the model");
  await speak(harness, clock, 900, "a novela");
  await clock.until(() => of("dono.nota").length === 1, "the score");
  assert.ok((of("dono.nota")[0]!.data.nota as number) < 0.3);
  await clock.until(() => harness.sent.length === 1, "the message");
});

test("nothing of the model is loaded with the flag off, or with the flag on and no voice enrolled", async (t) => {
  for (const [flags, print] of [[{}, enrolled], [{ vozDoDono: true }, undefined]] as const) {
    await t.test(JSON.stringify(flags) + (print ? " with a voiceprint" : " without one"), async (t) => {
      let harness!: ReturnType<typeof voiceInputHarness>;
      const clock = fakeClock(t, () => harness);
      const of = traced(t);
      harness = voiceInputHarness(t, { worklet: true, owner: { print: () => enrolled } });
      harness.input.configure({ pauseMs: 2_000, idleMs: 300_000 });
      harness.input.configureFlags({ ...classicVoiceFlags, ...flags });
      harness.input.configureOwner(print);
      await clock.settle();
      harness.input.start("hands-free");
      await clock.until(() => harness.state().phase === "listening", "listening");
      await speak(harness, clock, 900, "abre o uso");
      await clock.until(() => harness.sent.length === 1, "the message");
      assert.equal(harness.ownerLoads(), 0);
      assert.equal(of("dono.nota").length, 0);
    });
  }
});

test("the model fails to load: a trace, and listening goes on as before", async (t) => {
  let harness!: ReturnType<typeof voiceInputHarness>;
  const clock = fakeClock(t, () => harness);
  const of = traced(t);
  harness = voiceInputHarness(t, { worklet: true, owner: "fail" });
  harness.input.configure({ pauseMs: 2_000, idleMs: 300_000 });
  harness.input.configureFlags({ ...classicVoiceFlags, vozDoDono: true });
  harness.input.configureOwner(enrolled);
  await clock.settle();
  harness.input.start("hands-free");
  await clock.until(() => harness.state().phase === "listening", "listening");
  await clock.until(() => of("dono.erro").length === 1, "the failure");
  await speak(harness, clock, 900, "abre o uso");
  await clock.until(() => harness.sent.length === 1, "the message");
  assert.equal(harness.state().error, "");
});
