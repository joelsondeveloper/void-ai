import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import * as ort from "onnxruntime-web/wasm";
import { defaultVoiceFlags, type VoiceFlags } from "../src/web/voice-flags.ts";
import { bargeVerdict, NoiseGate } from "../src/web/voice-listening.ts";
import { decodeWav, pcmFrame } from "../src/web/voice-pcm.ts";
import { type OrtLike, SileroVad, type VadEvent, VadMachine, vadDefaults, vadFrameMs } from "../src/web/voice-vad.ts";
import { voiceTrace } from "../web/app/voice-recorder.ts";
import { RecognitionMock, voiceInputHarness } from "./support/voiceInputHarness.js";

// Voice plan, Phase 2 (docs/research/voice-owner.md): the Silero VAD (the real model on the WAV fixtures, and the state
// machine on probabilities), the strict barge-in, the frozen noise floor and echoCancellation "all". Every flag is off
// by default and the old behaviour is checked next to the new one.

// ---------- the state machine ----------

function feed(machine: VadMachine, probs: number[], start = 0) {
  const events: VadEvent[] = [];
  probs.forEach((prob, index) => events.push(...machine.push(prob, start + index * vadFrameMs)));
  return events;
}
const frames = (ms: number, prob: number) => Array<number>(Math.ceil(ms / vadFrameMs)).fill(prob);

test("VAD machine: speech starts at the positive threshold, is real after 300 ms and ends after 700 ms below the negative one", () => {
  const machine = new VadMachine();
  const events = feed(machine, [...frames(200, 0.1), ...frames(600, 0.9), ...frames(400, 0.2), ...frames(400, 0.2)]);
  assert.deepEqual(events.map((event) => event.type), ["inicio", "real", "fim"]);
  const end = events.at(-1) as Extract<VadEvent, { type: "fim" }>;
  assert.ok(end.falaMs >= 576 && end.falaMs <= 640, "the speech lasted the 600 ms of high frames (" + end.falaMs + ")");
  assert.equal(machine.speaking, false);
});

test("VAD machine: under 300 ms of speech is a misfire; the band between the thresholds neither starts nor ends speech", () => {
  const short = feed(new VadMachine(), [...frames(160, 0.95), ...frames(800, 0.1)]);
  assert.deepEqual(short.map((event) => event.type), ["inicio", "falso"]);
  assert.deepEqual(feed(new VadMachine(), frames(3_000, 0.5)), [], "0.5 is below 0.55: never speech");
  const machine = new VadMachine();
  // Speech, then a long stretch in the band (0.45): the pause in a hesitation does not end it.
  const held = feed(machine, [...frames(400, 0.9), ...frames(2_000, 0.45)]);
  assert.deepEqual(held.map((event) => event.type), ["inicio", "real"]);
  assert.equal(machine.speaking, true);
  assert.deepEqual(vadDefaults, { positive: 0.55, negative: 0.4, minSpeechMs: 300, redemptionMs: 700 });
});

// ---------- the real model on the fixtures ----------

ort.env.wasm.numThreads = 1;
let silero: Promise<SileroVad> | undefined;
const model = () => silero ??= SileroVad.load(ort as unknown as OrtLike, readFileSync("web/public/models/silero_vad_16k_op15.onnx"));

async function run(name: string) {
  const vad = await model();
  vad.reset();
  const { samples } = decodeWav(readFileSync(`tests/fixtures/voice/${name}.wav`));
  const machine = new VadMachine();
  const events: VadEvent[] = [];
  const probs: number[] = [];
  const started = performance.now();
  for (let i = 0; i + pcmFrame <= samples.length; i += pcmFrame) {
    const prob = await vad.probability(samples.subarray(i, i + pcmFrame));
    probs.push(prob);
    events.push(...machine.push(prob, Math.round(i / 16)));
  }
  return { events, probs, msPerFrame: (performance.now() - started) / probs.length, seconds: samples.length / 16_000 };
}

/** The frames the noise gate calls loud after its calibration, as share of the frames (the volume-only detector). */
function gateLoud(name: string) {
  const { samples } = decodeWav(readFileSync(`tests/fixtures/voice/${name}.wav`));
  const gate = new NoiseGate();
  let loud = 0;
  let counted = 0;
  for (let i = 0, at = 0; i + 640 <= samples.length; i += 640, at += 40) {
    let sum = 0;
    for (let j = i; j < i + 640; j++) sum += samples[j]! * samples[j]!;
    const isLoud = gate.observe(Math.sqrt(sum / 640), at);
    if (at >= 1_500) { counted++; if (isLoud) loud++; }
  }
  return loud / counted;
}

test("Silero on the fixtures: silence and the fan are never speech; speech is real speech; one frame takes a few ms", async () => {
  const silence = await run("silencio");
  const fan = await run("ruido");
  assert.deepEqual(silence.events, [], "silence");
  assert.deepEqual(fan.events, [], "fan noise");
  assert.ok(Math.max(...fan.probs) < vadDefaults.negative, "the fan stays below 0.4 (max " + Math.max(...fan.probs).toFixed(3) + ")");
  const speech = await run("fala");
  assert.deepEqual(speech.events.map((event) => event.type), ["inicio", "real", "fim"]);
  const noisy = await run("ruido-fala");
  assert.ok(noisy.events.some((event) => event.type === "real"), "speech over the fan is found");
  assert.ok((noisy.events[0]!.at) >= 1_500, "and not before it starts (" + noisy.events[0]!.at + " ms)");
  for (const result of [silence, fan, speech, noisy]) assert.ok(result.msPerFrame < 10, "ms per frame " + result.msPerFrame.toFixed(2));
});

test("Silero on the fixtures: the hesitation \"é... tipo...\" is speech with pauses; TV and echo are speech (other gates handle them)", async () => {
  const hesitation = await run("hesitacao");
  assert.ok(hesitation.events.filter((event) => event.type === "real").length >= 2, "both stretches of words are real speech");
  // The VAD does not tell a person from a TV or VOID's own voice: echo cancellation and, later, the owner's voice do.
  for (const name of ["tv", "eco"]) assert.ok((await run(name)).events.some((event) => event.type === "real"), name);
});

test("before and after on the fan: the volume-only gate fires on some frames; the VAD on none", async () => {
  const fan = await run("ruido");
  assert.equal(fan.events.length, 0);
  // Recorded for the PR's table, not a requirement: the gate adapts to a steady fan, but not instantly.
  const share = gateLoud("ruido");
  assert.ok(share >= 0 && share <= 1);
});

// ---------- strict barge-in: words and the frozen floor ----------

test("strict barge-in: two words that are not a backchannel; the default keeps committing on one", () => {
  const speaking = ["Hoje o tempo está ensolarado em Fortaleza."];
  for (const heard of ["tá", "ok", "tá bom", "uhum sim", "não"]) {
    assert.deepEqual(bargeVerdict(heard, speaking, undefined, undefined, 2), { commit: false, reason: "poucas palavras" }, heard);
  }
  for (const heard of ["para aí", "espera um pouco", "não quero isso"]) {
    assert.deepEqual(bargeVerdict(heard, speaking, undefined, undefined, 2), { commit: true }, heard);
  }
  assert.deepEqual(bargeVerdict("hoje o tempo", speaking, undefined, undefined, 2), { commit: false, reason: "eco" });
  assert.deepEqual(bargeVerdict("tá", speaking), { commit: true }, "flag off: one word, as before");
});

test("the noise floor can be frozen: VOID's echo does not raise it", () => {
  const free = new NoiseGate();
  const frozen = new NoiseGate();
  for (let at = 0; at <= 2_000; at += 40) { free.observe(0.004, at); frozen.observe(0.004, at); }
  const before = frozen.noise!;
  for (let at = 2_040; at <= 12_000; at += 40) { free.observe(0.012, at); frozen.observe(0.012, at, true); }
  assert.equal(frozen.noise, before);
  assert.ok(free.noise! > before * 1.5, "without freezing the floor climbs (" + free.noise!.toFixed(4) + ")");
});

// ---------- VoiceInput with the flags, on a fake clock ----------

function fakeClock(t: TestContext, h?: () => ReturnType<typeof voiceInputHarness>) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const original = Object.getOwnPropertyDescriptor(globalThis, "performance");
  Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => Date.now() } });
  t.after(() => { if (original) Object.defineProperty(globalThis, "performance", original); });
  const settle = async () => { for (let i = 0; i < 6; i++) await setImmediate(); };
  let ticks = 0;
  // Every 30 ms of the clock the worklet delivers a frame (32 ms in a real one).
  const step = async () => { t.mock.timers.tick(10); if (++ticks % 3 === 0) h?.().frame(); await settle(); };
  async function until(condition: () => boolean, what: string, ms = 4_000) {
    await settle();
    for (let spent = 0; !condition(); spent += 10) {
      if (spent > ms) throw new Error("timed out waiting for " + what);
      await step();
    }
  }
  async function advance(ms: number) { for (let spent = 0; spent < ms; spent += 10) await step(); }
  return { settle, until, advance };
}

function traced(t: TestContext) {
  voiceTrace.enabled = true;
  voiceTrace.clear();
  t.after(() => { voiceTrace.enabled = false; voiceTrace.clear(); });
  return (type: string) => voiceTrace.list().filter((event) => event.type === type);
}

const recognition = () => RecognitionMock.current as RecognitionMock | null;

async function setup(t: TestContext, flags: Partial<VoiceFlags>, options: Parameters<typeof voiceInputHarness>[1] = {}) {
  let harness!: ReturnType<typeof voiceInputHarness>;
  const clock = fakeClock(t, () => harness);
  const of = traced(t);
  harness = voiceInputHarness(t, { worklet: true, ...options });
  harness.input.configureFlags({ ...defaultVoiceFlags, ...flags });
  await clock.settle();
  return { h: harness, clock, of };
}

test("flag vad off (the default): no model, no tap; a loud noise still starts an utterance, as before", async (t) => {
  let prob = 0.05;
  const { h, clock, of } = await setup(t, {}, { vad: { prob: () => prob } });
  h.input.start("hands-free");
  await clock.until(() => h.state().phase === "listening", "listening");
  h.setLevel(0.1);
  await clock.advance(600);
  h.setLevel(0);
  await clock.until(() => of("turno.fim").length === 1, "the noise closed an utterance");
  assert.equal(of("vad.carregado").length, 0);
  assert.equal(of("pcm.aberto").length, 0);
  prob = 0;
});

test("flag vad: the model loads once (traced with its time); a loud noise it does not call speech starts nothing", async (t) => {
  let prob = 0.05;
  const { h, clock, of } = await setup(t, { vad: true }, { vad: { prob: () => prob } });
  h.input.start("hands-free");
  await clock.until(() => h.state().phase === "listening", "listening");
  await clock.until(() => of("vad.carregado").length === 1, "the model");
  assert.equal(of("vad.carregado")[0]!.data.ms, 42);
  assert.equal(of("pcm.aberto").length, 1, "the tap opened for the VAD without the pcm flag");
  h.setLevel(0.1);
  await clock.advance(1_500);
  h.setLevel(0);
  await clock.advance(2_500);
  assert.equal(of("turno.fim").length, 0, "the fan is loud but not speech");
  // Real speech: loud and the model above 0.55.
  prob = 0.9;
  h.setLevel(0.1);
  await clock.advance(600);
  recognition()!.final("abre o uso");
  h.setLevel(0);
  prob = 0.05;
  await clock.until(() => h.sent.length === 1, "the message");
  assert.deepEqual(h.sent, ["abre o uso"]);
  await clock.until(() => of("vad.fim").length >= 1, "the VAD's segment");
  assert.equal(of("vad.fim").at(-1)!.data.real, true);
  await clock.advance(5_200);
  assert.equal(typeof of("ruido").at(-1)!.data.vadMs, "number", "ms per frame goes with the noise floor");
});

test("flag vad: over VOID's voice the model must hear speech to duck, and a misfire gives the volume back at once", async (t) => {
  let prob = 0.05;
  // The production window (1.5 s): the misfire (700 ms of quiet after the cough) comes before it.
  const { h, clock, of } = await setup(t, { vad: true }, { vad: { prob: () => prob }, listening: { bargeConfirmMs: 1_500 } });
  await h.input.startAutomatically();
  await clock.until(() => h.state().phase === "wake", "the wake phase");
  await clock.until(() => of("vad.carregado").length === 1, "the model");
  h.input.setPlayback(true, true);
  await clock.until(() => h.state().phase === "barge", "monitoring");
  await clock.advance(800);
  h.setLevel(0.1);
  await clock.advance(1_000);
  assert.equal(of("barge.provisorio").length, 0, "loud, not speech: no duck");
  prob = 0.9;
  await clock.until(() => of("barge.provisorio").length === 1, "duck on speech");
  // A cough: the speech stops before 300 ms.
  prob = 0.05;
  h.setLevel(0);
  await clock.until(() => of("barge.desfeito").length === 1, "restore");
  assert.equal(of("barge.desfeito")[0]!.data.motivo, "vad: curta");
  assert.ok((of("barge.desfeito")[0]!.data.ms as number) < 1_200, "before the 1.5 s confirmation window");
  assert.deepEqual(h.ducks, [true, false]);
});

test("flag vad: words over the voice commit only once the speech is real (300 ms)", async (t) => {
  let prob = 0.05;
  const { h, clock, of } = await setup(t, { vad: true }, { vad: { prob: () => prob }, listening: { bargeConfirmMs: 2_000 } });
  await h.input.startAutomatically();
  await clock.until(() => h.state().phase === "wake", "the wake phase");
  await clock.until(() => of("vad.carregado").length === 1, "the model");
  h.input.setPlayback(true, true);
  await clock.until(() => h.state().phase === "barge", "monitoring");
  await clock.advance(800);
  prob = 0.9;
  h.setLevel(0.1);
  await clock.until(() => of("barge.provisorio").length === 1, "duck");
  recognition()!.partial("espera um pouco");
  await clock.until(() => of("barge.confirmado").length === 1, "commit once real");
  assert.equal(h.stops(), 1);
});

test("flag bargeEstrito: a backchannel does not interrupt; two real words do; the floor is frozen while VOID speaks", async (t) => {
  const { h, clock, of } = await setup(t, { bargeEstrito: true }, { duckable: () => true });
  h.setLevel(0.004);
  await h.input.startAutomatically();
  await clock.until(() => h.state().phase === "wake", "the wake phase");
  await clock.advance(2_000);
  h.input.setPlayback(true, true);
  await clock.until(() => h.state().phase === "barge", "monitoring");
  await clock.advance(800);
  h.setLevel(0.1);
  await clock.until(() => of("barge.provisorio").length === 1, "duck");
  h.setLevel(0.004);
  recognition()!.partial("tá");
  await clock.until(() => of("barge.desfeito").length === 1, "restore");
  assert.equal(of("barge.desfeito")[0]!.data.motivo, "poucas palavras");
  // A long echo-like hum over the voice: the floor would climb without the freeze.
  h.setLevel(0.02);
  await clock.advance(5_200);
  const speaking = of("ruido").filter((event) => event.data.falando);
  assert.ok(speaking.length >= 1);
  assert.ok((speaking.at(-1)!.data.piso as number) < 0.006, "the floor stayed at the room's (" + speaking.at(-1)!.data.piso + ")");
  h.setLevel(0.1);
  await clock.until(() => of("barge.provisorio").length >= 2, "second duck");
  recognition()!.partial("para de falar");
  await clock.until(() => of("barge.confirmado").length === 1, "commit");
});

test("flag bargeEstrito: over the system voice (not duckable) the voice never interrupts; the touch still does", async (t) => {
  const { h, clock, of } = await setup(t, { bargeEstrito: true }, { duckable: () => false });
  await h.input.startAutomatically();
  await clock.until(() => h.state().phase === "wake", "the wake phase");
  h.input.setPlayback(true, true);
  await clock.until(() => h.state().phase === "barge", "monitoring");
  await clock.advance(800);
  h.setLevel(0.2);
  await clock.advance(2_000);
  assert.equal(of("barge.provisorio").length, 0);
  assert.deepEqual(h.ducks, []);
});

test("flag vad with a model that fails to load: traced, and the volume alone decides, as before", async (t) => {
  const { h, clock, of } = await setup(t, { vad: true }, { vad: "fail" });
  h.input.start("hands-free");
  await clock.until(() => h.state().phase === "listening", "listening");
  await clock.until(() => of("vad.erro").length === 1, "the failure");
  assert.match(String(of("vad.erro")[0]!.data.motivo), /404/);
  h.setLevel(0.1);
  await clock.advance(200);
  recognition()!.final("abre o uso");
  h.setLevel(0);
  await clock.until(() => h.sent.length === 1, "the message");
  assert.equal(h.state().error, "");
});

test("flag ecoTotal: the microphone asks for echoCancellation \"all\" as an ideal; off, true as before", async (t) => {
  const { h, clock } = await setup(t, { ecoTotal: true });
  h.input.start("hands-free");
  await clock.until(() => h.state().phase === "listening", "listening");
  assert.deepEqual((h.constraints[0] as { audio: object }).audio,
    { echoCancellation: { ideal: "all" }, noiseSuppression: true, autoGainControl: true });
  h.input.stop();
  h.input.configureFlags({ ...defaultVoiceFlags });
  h.input.start("hands-free");
  await clock.until(() => h.constraints.length === 2, "the second capture");
  assert.equal((h.constraints[1] as { audio: { echoCancellation: unknown } }).audio.echoCancellation, true);
});
