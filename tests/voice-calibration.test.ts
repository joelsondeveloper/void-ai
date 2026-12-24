import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import * as ort from "onnxruntime-web/wasm";
import { turnDefaults } from "../src/web/turn-decision.ts";
import { calibrationLimits, Calibrator, type CalibrationRecord, defaultTuning, describeCalibration, parseCalibration, storeCalibration,
  type Tuning, tune } from "../src/web/voice-calibration.ts";
import { defaultVoiceFlags, type VoiceFlags } from "../src/web/voice-flags.ts";
import { NoiseGate } from "../src/web/voice-listening.ts";
import { decodeWav, pcmFrame } from "../src/web/voice-pcm.ts";
import { type OrtLike, SileroVad, VadMachine, vadDefaults, vadFrameMs } from "../src/web/voice-vad.ts";
import { voiceTrace } from "../web/app/voice-recorder.ts";
import { RecognitionMock, voiceInputHarness } from "./support/voiceInputHarness.js";

// The passive calibration, with the real Silero on the WAV fixtures (silence, fan, speech, TV) and inside VoiceInput.

ort.env.wasm.numThreads = 1;
let silero: Promise<SileroVad> | undefined;
type Heard = { rms: number; prob: number };
const cache = new Map<string, Promise<Heard[]>>();
/** Each 32 ms frame of a fixture (louder or quieter by `gain`), with Silero's probability. */
function hear(name: string, gain = 1): Promise<Heard[]> {
  const key = name + gain;
  if (!cache.has(key)) cache.set(key, (async () => {
    silero ??= SileroVad.load(ort as unknown as OrtLike, readFileSync("web/public/models/silero_vad_16k_op15.onnx"));
    const vad = await silero;
    vad.reset();
    const samples = decodeWav(readFileSync(`tests/fixtures/voice/${name}.wav`)).samples.map((value) => value * gain);
    const frames: Heard[] = [];
    for (let i = 0; i + pcmFrame <= samples.length; i += pcmFrame) {
      const frame = samples.slice(i, i + pcmFrame);
      frames.push({ rms: Math.sqrt(frame.reduce((sum, value) => sum + value * value, 0) / pcmFrame), prob: await vad.probability(frame) });
    }
    return frames;
  })());
  return cache.get(key)!;
}

/** The listening as VoiceInput does it, frame by frame: the calibration, the machine and the gate. */
class Room {
  readonly records: CalibrationRecord[] = [];
  readonly calibrator = new Calibrator((record) => this.records.push(record), () => 0);
  readonly machine = new VadMachine();
  private at = 0;
  play(frames: Heard[], seconds = (frames.length * vadFrameMs) / 1000) {
    for (let i = 0; i < (seconds * 1000) / vadFrameMs; i++) {
      const { rms, prob } = frames[i % frames.length]!;
      this.machine.options = this.calibrator.tuning.vad;
      this.machine.push(prob, this.at += vadFrameMs);
      this.calibrator.frame(rms, prob, this.machine.speaking, vadFrameMs);
    }
  }
}
/** The frames that count as speech with these thresholds, as VoiceInput's `voiced` starts an utterance. */
const speechFrames = (frames: Heard[], tuning: Tuning, room?: number) => {
  const gate = new NoiseGate(undefined, room);
  return frames.filter(({ rms, prob }, i) => gate.observe(rms, i * vadFrameMs) && rms >= tuning.energy && prob >= tuning.vad.positive).length;
};
const never = (tuning: Tuning) => {
  assert.ok(tuning.vad.positive >= vadDefaults.positive && tuning.vad.positive <= calibrationLimits.maxPositive, "positive " + tuning.vad.positive);
  assert.ok(tuning.vad.negative >= vadDefaults.negative && tuning.vad.negative < tuning.vad.positive, "negative " + tuning.vad.negative);
  assert.ok(tuning.energy >= 0 && tuning.energy <= calibrationLimits.maxEnergy, "energy " + tuning.energy);
  assert.ok(tuning.turn.threshold >= turnDefaults.threshold && tuning.turn.threshold <= calibrationLimits.maxTurn, "turn " + tuning.turn.threshold);
  assert.ok(tuning.turn.askAfterMs >= turnDefaults.askAfterMs && tuning.turn.askAfterMs <= calibrationLimits.maxAskMs);
  assert.equal(tuning.turn.ceilingMs, turnDefaults.ceilingMs);
};

test("limits: no room and no voice ever bring a threshold below the approved defaults, nor above the caps", () => {
  for (const rms of [0, 0.0005, 0.004, 0.02, 0.08, 0.5]) for (const prob of [0, 0.1, 0.39, 0.54, 1]) {
    for (const voice of [undefined, 0.001, 0.01, 0.05, 0.2, 0.9]) never(tune({ rms, prob }, voice));
  }
});

test("silence: the room is known in 2 s, and in a quiet room the defaults hold", async () => {
  const room = new Room();
  assert.equal(room.calibrator.calibrating, true);
  room.play(await hear("silencio"), 1.5);
  assert.equal(room.calibrator.calibrating, true);
  room.play(await hear("silencio"), 1);
  assert.equal(room.calibrator.calibrating, false);
  assert.deepEqual(room.records.map((record) => record.motivo), ["ambiente"]);
  assert.deepEqual(room.calibrator.tuning, defaultTuning);
});

test("the first sentences sent measure the person's voice; three are enough", async () => {
  const room = new Room();
  room.play(await hear("silencio"), 2.5);
  for (let sentence = 0; sentence < 4; sentence++) {
    room.calibrator.begin();
    room.play(await hear("fala"));
    room.calibrator.sent();
    room.play(await hear("silencio"), 1);
  }
  assert.deepEqual(room.records.map((record) => record.motivo), ["ambiente", "voz", "voz", "voz"]);
  const last = room.records.at(-1)!;
  assert.ok(last.voz! > 0.01 && last.snrDb! > 15, JSON.stringify(last));
  assert.ok(room.calibrator.tuning.energy > 0);
  assert.equal(room.calibrator.tuning.turn.threshold, turnDefaults.threshold, "a quiet room leaves Smart Turn alone");
  // The person is still heard: nearly every frame that was speech still is.
  const speech = await hear("fala");
  const before = speechFrames(speech, defaultTuning), after = speechFrames(speech, room.calibrator.tuning);
  assert.ok(after >= before * 0.95, `${after} of ${before} frames of the person`);
});

test("a fan turned on later: calibrated again within 7 s by itself, stricter, and the fan is never speech", async () => {
  const room = new Room();
  room.play(await hear("silencio"), 2.5);
  room.calibrator.begin();
  room.play(await hear("fala"));
  room.calibrator.sent();
  room.play(await hear("silencio"), 1);
  const quiet = room.calibrator.tuning;
  const fan = await hear("ruido");
  room.play(fan, 7);
  const changed = room.records.at(-1)!;
  assert.equal(changed.motivo, "ruído mudou");
  assert.ok(changed.snrDb! < room.records.at(-2)!.snrDb!, "the voice is measured against the fan now");
  never(room.calibrator.tuning);
  assert.ok(room.calibrator.tuning.turn.threshold >= quiet.turn.threshold);
  assert.equal(speechFrames(fan, room.calibrator.tuning), 0);
  assert.equal(room.machine.speaking, false);
  const records = room.records.length;
  room.play(fan, 12);
  assert.equal(room.records.length, records, "a steady fan does not calibrate again and again");
  room.play(await hear("silencio"), 7);
  assert.equal(room.records.at(-1)!.motivo, "ruído mudou", "and again when it is turned off");
  assert.ok(room.records.at(-1)!.ruido < changed.ruido);
});

test("the TV: it never teaches the voice nor the room, and after the calibration a TV across the room is heard less", async () => {
  const tv = await hear("tv", 0.35);
  const room = new Room();
  room.play(await hear("silencio"), 2.5);
  // The TV talks for a while and nothing of it is sent to VOID; then the person speaks.
  room.play(tv, 20);
  assert.equal(room.calibrator.voice, undefined, "speech that was not sent is nobody's");
  assert.ok(room.records.every((record) => record.motivo !== "voz"));
  room.calibrator.begin();
  room.play(await hear("fala"));
  room.calibrator.sent();
  never(room.calibrator.tuning);
  const before = speechFrames(tv, defaultTuning, room.calibrator.noise), after = speechFrames(tv, room.calibrator.tuning, room.calibrator.noise);
  assert.ok(before > 0, "with the defaults the quiet TV is speech (" + before + " frames)");
  assert.ok(after <= before * 0.8, `${after} of ${before} frames of the TV`);
  // A loud TV stays what it was: this is the owner's voice's job. It never gets easier.
  const loud = await hear("tv");
  assert.ok(speechFrames(loud, room.calibrator.tuning) <= speechFrames(loud, defaultTuning));
});

test("a TV always on: after 20 s it stops saying it is calibrating, the defaults hold, and the first quiet stretch is measured", () => {
  const room = new Calibrator(() => {}, () => 0);
  for (let at = 0; at < 19_000; at += 40) room.frame(0.03, 0.9, true, 40);
  assert.equal(room.calibrating, true);
  for (let at = 0; at < 1_000; at += 40) room.frame(0.03, 0.9, true, 40);
  assert.equal(room.calibrating, false);
  assert.deepEqual([room.records.length, room.tuning], [0, defaultTuning]);
  for (let at = 0; at < 2_000; at += 40) room.frame(0.002, 0.05, false, 40);
  assert.equal(room.records.length, 1);
});

test("a door or a chair is not another room; a sentence too short or not above the room measures nothing", () => {
  const room = new Calibrator(() => {}, () => 0);
  const feed = (rms: number, ms: number) => { for (let at = 0; at < ms; at += 40) room.frame(rms, 0.05, false, 40); };
  feed(0.002, 2_000);
  feed(0.002, 1_500); feed(0.05, 600); feed(0.002, 3_000);
  assert.equal(room.records.length, 1);
  room.begin();
  for (let i = 0; i < 5; i++) room.frame(0.1, 0.9, true, 40);
  room.sent();
  assert.equal(room.voice, undefined, "200 ms of speech");
  for (let i = 0; i < 20; i++) room.frame(0.0021, 0.9, true, 40);
  room.sent();
  assert.deepEqual(room.tuning, defaultTuning, "a voice at the level of the room is a bad measure");
});

test("what is kept: one record of numbers; anything unreadable is as if there were none; the voiceprint is out of reach", () => {
  const records: CalibrationRecord[] = [];
  const room = new Calibrator((record) => records.push(record), () => 1_798_000_000_000, 0.08);
  for (let i = 0; i < 60; i++) room.frame(0.002, 0.05, false, 40);
  const record = records[0]!;
  assert.equal(record.voz, 0.08, "the level of the last time holds until the first sentences");
  assert.deepEqual(parseCalibration(storeCalibration(record)), record);
  for (const [key, value] of Object.entries(record)) assert.equal(typeof value, key === "motivo" ? "string" : "number", key);
  for (const bad of [null, "", "{", "{}", JSON.stringify({ v: 1, ultima: { at: 1, ruido: 0.1, voz: 9 } }), JSON.stringify({ v: 2, ultima: record })]) {
    assert.equal(parseCalibration(bad), undefined, String(bad));
  }
  assert.match(describeCalibration(record), /ambiente · ruído 0\.0020 .*voz 0\.0800, 32 dB acima.*VAD 0\.55\/0\.4 .*Smart Turn 0\.5 após 250 ms/);
  assert.doesNotMatch(readFileSync("src/web/voice-calibration.ts", "utf8"), /import .*(owner|dono)/);
});

// ---------- inside VoiceInput, with the default flags ----------

async function setup(t: TestContext, options: Parameters<typeof voiceInputHarness>[1] = {}, flags: Partial<VoiceFlags> = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const original = Object.getOwnPropertyDescriptor(globalThis, "performance");
  Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => Date.now() } });
  t.after(() => { if (original) Object.defineProperty(globalThis, "performance", original); });
  voiceTrace.enabled = true;
  voiceTrace.clear();
  t.after(() => { voiceTrace.enabled = false; voiceTrace.clear(); });
  const h = voiceInputHarness(t, { worklet: true, lowTrack: true, turn: { prob: () => 0.9 }, ...options });
  const kept: CalibrationRecord[] = [];
  h.input.configureCalibration(undefined, (record) => kept.push(record));
  h.input.configureFlags({ ...defaultVoiceFlags, ...flags });
  const settle = async () => { for (let i = 0; i < 6; i++) await setImmediate(); };
  let ticks = 0;
  const advance = async (ms: number) => {
    for (let spent = 0; spent < ms; spent += 10) { t.mock.timers.tick(10); if (++ticks % 3 === 0) h.frame(); await settle(); }
  };
  const until = async (condition: () => boolean, what: string, ms = 6_000) => {
    await settle();
    for (let spent = 0; !condition(); spent += 10) { if (spent > ms) throw new Error("timed out waiting for " + what); await advance(10); }
  };
  await settle();
  return { h, kept, advance, until, of: (type: string) => voiceTrace.list().filter((event) => event.type === type) };
}
const recognition = () => RecognitionMock.current as RecognitionMock | null;

test("by default: calibrating on open, measured in the quiet, the voice from the first message, and again when a fan starts", async (t) => {
  let prob = 0.05;
  const { h, kept, advance, until, of } = await setup(t, { vad: { prob: () => prob } });
  h.setLevel(0.002);
  assert.equal(h.state().calibrating, false, "the microphone is off");
  h.input.start("hands-free");
  await until(() => h.state().phase === "listening", "listening");
  await until(() => h.state().calibrating, "calibrating");
  await until(() => !h.state().calibrating, "the room");
  assert.deepEqual(kept.map((record) => record.motivo), ["ambiente"]);
  prob = 0.95;
  h.setLevel(0.1);
  await advance(900);
  recognition()!.final("abre o uso");
  prob = 0.05;
  h.setLevel(0.002);
  await until(() => h.sent.length === 1, "the message");
  assert.equal(of("turno.fim").at(-1)!.data.por, "modelo", "Smart Turn closed it");
  assert.deepEqual(kept.map((record) => record.motivo), ["ambiente", "voz"]);
  assert.equal(kept[1]!.voz, 0.1);
  h.setLevel(0.03);
  await advance(8_000);
  assert.equal(kept.at(-1)!.motivo, "ruído mudou");
  assert.equal(h.sent.length, 1, "the fan said nothing");
  assert.equal(of("turno.fim").length, 1);
  assert.deepEqual(h.state().calibrations, kept, "the panel shows them all");
  assert.equal(of("calibracao").length, kept.length);
  h.input.stop();
  assert.equal(h.state().calibrating, false);
});

test("calibration off: the defaults, and nothing measured or kept", async (t) => {
  const { h, kept, advance, until } = await setup(t, { vad: { prob: () => 0.05 } }, { calibracao: false });
  h.input.start("hands-free");
  await until(() => h.state().phase === "listening", "listening");
  await advance(3_000);
  assert.equal(h.state().calibrating, false);
  assert.deepEqual(kept, []);
});

test("every model failing, by default: the listening of before, no error, nothing calibrating", async (t) => {
  const { h, kept, advance, until, of } = await setup(t, { vad: "fail", turn: "fail", lowTrack: false });
  h.input.configureEngine(true);
  h.input.start("hands-free");
  await until(() => h.state().phase === "listening", "listening");
  await until(() => of("vad.erro").length === 1 && of("turno.erro").length === 1, "the failures");
  assert.equal(RecognitionMock.tracks.at(-1), undefined, "the service on its own microphone");
  h.setLevel(0.1);
  await advance(300);
  recognition()!.final("abre o uso");
  h.setLevel(0);
  await until(() => h.sent.length === 1, "the message");
  assert.equal(of("turno.fim").at(-1)!.data.por, "pausa");
  assert.equal(h.state().error, "");
  assert.equal(h.state().calibrating, false);
  assert.deepEqual(kept, []);
});

for (const how of ["breaks", "stops answering"]) test(`a VAD that ${how} while listening does not leave VOID deaf: the volume takes over`, async (t) => {
  let broken = false;
  const { h, advance, until, of } = await setup(t, { vad: { prob: () => !broken ? 0.05 : how === "breaks" ? Promise.reject(new Error("wasm")) : new Promise<number>(() => {}) } });
  h.input.start("hands-free");
  await until(() => of("vad.carregado").length === 1, "the model");
  await advance(200);
  broken = true;
  await until(() => of("vad.erro").length === 1, "the failure noticed");
  h.setLevel(0.1);
  await advance(300);
  recognition()!.final("abre o uso");
  h.setLevel(0);
  await until(() => h.sent.length === 1, "the message");
});

test("Smart Turn that stops answering: after two sentences closed by the ceiling, the pause rule for the rest of the page", async (t) => {
  let prob = 0.05;
  const { h, advance, until, of } = await setup(t, { vad: { prob: () => prob } });
  h.hangTurn();
  h.input.start("hands-free");
  await until(() => of("turno.modelo").length === 1, "the model");
  for (const [index, por] of ["silencio", "silencio", "pausa"].entries()) {
    prob = 0.95; h.setLevel(0.1);
    await advance(600);
    recognition()!.final("frase número " + index);
    prob = 0.05; h.setLevel(0);
    await until(() => h.sent.length === index + 1, "sentence " + index);
    assert.equal(of("turno.fim").at(-1)!.data.por, por);
    await advance(300);
  }
  assert.match(String(of("turno.erro")[0]!.data.motivo), /sem resposta/);
});

test("VOID's track that the service takes and hears nothing in: after two sentences without a word, its own microphone; a track that worked stays", async (t) => {
  for (const works of [false, true]) await t.test(works ? "worked once" : "never worked", async (t) => {
    let prob = 0.05;
    const { h, advance, until, of } = await setup(t, { vad: { prob: () => prob } });
    h.input.configureEngine(true);
    h.input.start("hands-free");
    await until(() => h.state().phase === "listening" && of("vad.carregado").length === 1, "listening");
    assert.equal(RecognitionMock.tracks.at(-1), h.lowTrack);
    if (works) {
      prob = 0.95; h.setLevel(0.1);
      await advance(600);
      recognition()!.final("abre o uso");
      prob = 0.05; h.setLevel(0);
      await until(() => h.sent.length === 1, "the message");
      await advance(300);
    }
    for (let sentence = 0; sentence < 2; sentence++) {
      const ends = of("turno.fim").length;
      prob = 0.95; h.setLevel(0.1);
      await advance(900);
      prob = 0.05; h.setLevel(0);
      await until(() => of("turno.fim").length > ends, "the end");
      await advance(3_500);
    }
    assert.equal(RecognitionMock.tracks.at(-1), works ? h.lowTrack : undefined);
    assert.equal(of("rec.trilha").some((event) => event.data.motivo === "sem texto"), !works);
  });
});

test("an error of the service on a track that never gave a word: the same sentence again, on its own microphone", async (t) => {
  const { h, until } = await setup(t, { vad: { prob: () => 0.05 } });
  h.input.configureEngine(true);
  h.input.start("hands-free");
  await until(() => h.state().phase === "listening", "listening");
  assert.equal(RecognitionMock.tracks.at(-1), h.lowTrack);
  recognition()!.onerror?.({ error: "audio-capture" });
  await until(() => RecognitionMock.tracks.at(-1) === undefined, "the retry");
  assert.equal(h.state().error, "");
  assert.equal(h.state().phase, "listening");
});
