import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import * as ort from "onnxruntime-web/wasm";
import { turnDefaults, turnStep } from "../src/web/turn-decision.ts";
import { classicVoiceFlags, type VoiceFlags } from "../src/web/voice-flags.ts";
import { describeMetrics, emptyMetrics, foldMetric } from "../src/web/voice-metrics.ts";
import { decodeWav } from "../src/web/voice-pcm.ts";
import { lastEightSeconds, melBands, melFrames, SmartTurn, whisperFeatures } from "../src/web/voice-turn.ts";
import type { OrtLike } from "../src/web/voice-vad.ts";
import { voiceTrace } from "../web/app/voice-recorder.ts";
import { RecognitionMock, voiceInputHarness } from "./support/voiceInputHarness.js";

// Voice plan, Phase 3 (docs/research/voice-owner.md, addendum): the end of a sentence by Smart Turn v3.2 on the device.
// The model's input against the official extractor, the real model, the decision rule, and the flags in VoiceInput on
// a fake clock, next to the old pause rule (the default).

const fixture = (name: string) => decodeWav(readFileSync(`tests/fixtures/voice/${name}.wav`)).samples;

// ---------- the model's input ----------

test("the Whisper log-mel matches transformers' WhisperFeatureExtractor (the official Smart Turn inference) to 1e-4", () => {
  const reference = JSON.parse(readFileSync("tests/fixtures/voice/whisper-features.json", "utf8")) as
    Record<string, { shape: number[]; rows: number[][]; mean: number }>;
  for (const [file, expected] of Object.entries(reference)) {
    const features = whisperFeatures(fixture(file.replace(".wav", "")));
    assert.deepEqual(expected.shape, [melBands, melFrames]);
    assert.equal(features.length, melBands * melFrames);
    let worst = 0;
    expected.rows.forEach((row, band) => row.forEach((value, column) => {
      worst = Math.max(worst, Math.abs(features[band * melFrames + column * 50]! - value));
    }));
    assert.ok(worst < 1e-4, `${file}: largest difference ${worst}`);
    const mean = features.reduce((sum, value) => sum + value, 0) / features.length;
    assert.ok(Math.abs(mean - expected.mean) < 1e-4, `${file}: mean ${mean} vs ${expected.mean}`);
  }
});

test("Smart Turn hears the last 8 s: longer audio keeps its end, shorter is padded with silence before it", () => {
  const long = Float32Array.from({ length: 200_000 }, (_, i) => i);
  const kept = lastEightSeconds(long);
  assert.equal(kept.length, 128_000);
  assert.equal(kept[0], 72_000);
  const short = lastEightSeconds(Float32Array.of(1, 2, 3));
  assert.equal(short.length, 128_000);
  assert.deepEqual([...short.slice(-3)], [1, 2, 3]);
  assert.equal(short[0], 0);
});

// ---------- the real model ----------

test("Smart Turn v3.2 (int8) loads in onnxruntime-web and gives a probability for each fixture", async () => {
  ort.env.wasm.numThreads = 1;
  const model = await SmartTurn.load(ort as unknown as OrtLike, readFileSync("web/public/models/smart-turn-v3.2-cpu.onnx"));
  for (const name of ["fala", "hesitacao"]) {
    const prob = await model.complete(fixture(name));
    assert.ok(prob >= 0 && prob <= 1, `${name}: ${prob}`);
  }
  await model.close();
});

// ---------- the decision ----------

test("the decision: ask after 250 ms of silence, close on \"terminou\" (≥ 0.5), wait on \"continua\", close at 3 s whatever", () => {
  const idle = { running: false, answer: undefined };
  assert.deepEqual(turnStep(100, idle), { action: "esperar" });
  assert.deepEqual(turnStep(260, idle), { action: "perguntar" });
  assert.deepEqual(turnStep(400, { running: true, answer: undefined }), { action: "esperar" }, "one question at a time");
  assert.deepEqual(turnStep(500, { running: false, answer: 0.8 }), { action: "fechar", por: "modelo" });
  assert.deepEqual(turnStep(500, { running: false, answer: 0.2 }), { action: "esperar" });
  assert.deepEqual(turnStep(2_999, { running: false, answer: 0.2 }), { action: "esperar" });
  assert.deepEqual(turnStep(3_000, { running: false, answer: 0.2 }), { action: "fechar", por: "silencio" });
  assert.deepEqual(turnStep(3_000, { running: true, answer: undefined }), { action: "fechar", por: "silencio" });
  assert.deepEqual(turnDefaults, { askAfterMs: 250, threshold: 0.5, ceilingMs: 3_000 });
});

test("the metrics fold the judgments, the loads and the recognizer on VOID's track", () => {
  let metrics = emptyMetrics(0);
  metrics = foldMetric(metrics, "turno.modelo", { ms: 900 });
  metrics = foldMetric(metrics, "turno.avaliado", { prob: 0.82, ms: 140 });
  metrics = foldMetric(metrics, "turno.avaliado", { prob: 0.1, ms: 160 });
  metrics = foldMetric(metrics, "turno.fim", { por: "modelo", falaMs: 2_000, silencioMs: 400 });
  metrics = foldMetric(metrics, "rec.trilha", { usada: true });
  metrics = foldMetric(metrics, "rec.trilha", { usada: false });
  assert.deepEqual([metrics.turnLoaded, metrics.turnProbs, metrics.turnInferMs, metrics.trackUsed, metrics.trackRefused], [1, [0.82, 0.1], [140, 160], 1, 1]);
  assert.equal(metrics.endings.modelo, 1);
  const line = describeMetrics(metrics, 0).find((text) => text.startsWith("Smart Turn"))!;
  assert.match(line, /1 cargas, 0 falhas · 2 avaliações, 1 “terminou” · 140 ms por avaliação/);
  assert.match(line, /trilha do VOID: 1 aceita, 1 recusada/);
});

// ---------- VoiceInput with the flags, on a fake clock ----------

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

test("flag fimDeTurno off (the default): no model; a sentence closes after the pause, as before", async (t) => {
  const { h, clock, of } = await awake(t, {}, { turn: { prob: () => 0.99 } });
  await speak(h, clock, 600, "abre o uso");
  await clock.until(() => of("turno.fim").length === 1, "the end");
  assert.equal(of("turno.fim")[0]!.data.por, "pausa");
  assert.equal(of("turno.modelo").length, 0);
  assert.equal(h.judged.length, 0);
});

test("flag fimDeTurno: \"terminou\" closes the sentence soon after the speech, without the 2 s pause", async (t) => {
  const { h, clock, of } = await awake(t, { fimDeTurno: true }, { turn: { prob: () => 0.9 } });
  await clock.until(() => of("turno.modelo").length === 1, "the model");
  const stopped = await speak(h, clock, 900, "abre o uso");
  await clock.until(() => of("turno.fim").length === 1, "the end");
  const end = of("turno.fim")[0]!;
  assert.equal(end.data.por, "modelo");
  assert.equal(end.data.prob, 0.9);
  assert.ok(clock.now() - stopped < 700, "closed " + (clock.now() - stopped) + " ms after the speech (the old rule: 2,000)");
  // The model heard the utterance and half a second before it: about 1.4 s of audio, not the whole 8 s ring.
  const seconds = h.judged[0]!.length / 16_000;
  assert.ok(seconds > 0.9 && seconds < 2, "judged " + seconds.toFixed(2) + " s");
  await clock.until(() => h.sent.length === 1, "the message");
  assert.deepEqual(h.sent, ["abre o uso"]);
});

test("flag fimDeTurno: \"continua\" holds the sentence through a thinking pause; the person goes on; one message", async (t) => {
  let prob = 0.1;
  const { h, clock, of } = await awake(t, { fimDeTurno: true }, { turn: { prob: () => prob } });
  await clock.until(() => of("turno.modelo").length === 1, "the model");
  await speak(h, clock, 800);
  recognition()!.final("quero ver o");
  // A 2.4 s pause: the old rule would have sent "quero ver o"; the model says it goes on.
  await clock.advance(2_400);
  assert.equal(of("turno.fim").length, 0, "still open");
  assert.equal(h.sent.length, 0);
  assert.ok(of("turno.avaliado").length >= 1);
  prob = 0.92;
  await speak(h, clock, 700, "uso de hoje");
  await clock.until(() => of("turno.fim").length === 1, "the end");
  assert.equal(of("turno.fim")[0]!.data.por, "modelo");
  await clock.until(() => h.sent.length === 1, "the message");
  assert.match(h.sent[0]!, /quero ver o/);
});

test("flag fimDeTurno: a model that keeps saying \"continua\" is cut at 3 s of silence", async (t) => {
  const { h, clock, of } = await awake(t, { fimDeTurno: true }, { turn: { prob: () => 0.05 } });
  await clock.until(() => of("turno.modelo").length === 1, "the model");
  const stopped = await speak(h, clock, 600, "e aí");
  await clock.until(() => of("turno.fim").length === 1, "the end");
  assert.equal(of("turno.fim")[0]!.data.por, "silencio");
  const silence = clock.now() - stopped;
  assert.ok(silence >= 3_000 && silence < 3_200, "after " + silence + " ms");
});

test("flag fimDeTurno: the model fails to load, or VOID is asleep: the pause rule, as before", async (t) => {
  const failing = await awake(t, { fimDeTurno: true }, { turn: "fail" });
  await failing.clock.until(() => failing.of("turno.erro").length === 1, "the failure");
  await speak(failing.h, failing.clock, 600, "abre o uso");
  await failing.clock.until(() => failing.of("turno.fim").length === 1, "the end");
  assert.equal(failing.of("turno.fim")[0]!.data.por, "pausa");
  assert.equal(failing.h.state().error, "");
});

test("flag fimDeTurno while asleep (waiting for \"void\"): no judgments, the pause rule", async (t) => {
  let harness!: ReturnType<typeof voiceInputHarness>;
  const clock = fakeClock(t, () => harness);
  const of = traced(t);
  harness = voiceInputHarness(t, { worklet: true, turn: { prob: () => 0.9 } });
  harness.input.configureFlags({ ...classicVoiceFlags, fimDeTurno: true });
  await clock.settle();
  await harness.input.startAutomatically();
  await clock.until(() => harness.state().phase === "wake", "asleep");
  await clock.until(() => of("turno.modelo").length === 1, "the model");
  await speak(harness, clock, 600, "a novela de hoje");
  await clock.advance(2_500);
  assert.equal(harness.judged.length, 0, "the TV's pauses are not judged");
});

test("flag trilhaUnica: the browser service gets VOID's track; a browser that refuses it falls back and is not asked again", async (t) => {
  for (const refuse of [false, true]) {
    await t.test(refuse ? "refused" : "accepted", async (t) => {
      const clock = fakeClock(t);
      const of = traced(t);
      const h = voiceInputHarness(t, { refuseTrack: refuse, lowTrack: true });
      h.input.configureFlags({ ...classicVoiceFlags, trilhaUnica: true });
      // The browser service, not the local pack (which always gets the track).
      h.input.configureFallback(true);
      h.input.configureEngine(true);
      await clock.settle();
      h.input.start("hands-free");
      await clock.until(() => h.state().phase === "listening", "listening");
      assert.equal(h.state().engine, "browser");
      assert.equal(of("rec.trilha")[0]!.data.usada, !refuse);
      assert.ok(recognition(), "recognition runs either way");
      if (refuse) {
        recognition()!.stop();
        await clock.until(() => RecognitionMock.tracks.length >= 3, "a restart");
        assert.equal(RecognitionMock.tracks.at(-1), undefined, "the restart does not offer the track again");
        assert.equal(of("rec.trilha").length, 1);
      } else assert.equal(RecognitionMock.tracks.at(-1), h.lowTrack, "start(track), with the 16 kHz one: at 48 kHz the service hears nothing");
    });
  }
});

test("flag trilhaUnica off: the browser service starts without a track, as before", async (t) => {
  const clock = fakeClock(t);
  const of = traced(t);
  const h = voiceInputHarness(t);
  h.input.configureFallback(true);
  h.input.configureEngine(true);
  await clock.settle();
  h.input.start("hands-free");
  await clock.until(() => h.state().phase === "listening", "listening");
  assert.equal(RecognitionMock.tracks.at(-1), undefined);
  assert.equal(of("rec.trilha").length, 0);
});
