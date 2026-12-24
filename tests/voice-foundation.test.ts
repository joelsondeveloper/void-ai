import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { classicVoiceFlags } from "../src/web/voice-flags.ts";
import { voiceTrace } from "../web/app/voice-recorder.ts";
import { RecognitionMock, voiceInputHarness } from "./support/voiceInputHarness.js";

// Voice plan, Phase 1 (docs/research/voice-owner.md): the telemetry events and the microphone held between turns,
// with the real VoiceInput on a fake clock. Every flag is off by default; the old behaviour is checked too.

function fakeClock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const original = Object.getOwnPropertyDescriptor(globalThis, "performance");
  Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => Date.now() } });
  t.after(() => { if (original) Object.defineProperty(globalThis, "performance", original); });
  const settle = async () => { for (let i = 0; i < 5; i++) await setImmediate(); };
  async function until(condition: () => boolean, what: string, ms = 4_000) {
    await settle();
    for (let spent = 0; !condition(); spent += 10) {
      if (spent > ms) throw new Error("timed out waiting for " + what);
      t.mock.timers.tick(10);
      await settle();
    }
  }
  async function advance(ms: number) {
    for (let spent = 0; spent < ms; spent += 10) { t.mock.timers.tick(10); await settle(); }
  }
  return { settle, until, advance };
}

function traced(t: TestContext) {
  voiceTrace.enabled = true;
  voiceTrace.clear();
  t.after(() => { voiceTrace.enabled = false; voiceTrace.clear(); });
  const of = (type: string) => voiceTrace.list().filter((event) => event.type === type);
  return { of, types: () => voiceTrace.list().map((event) => event.type) };
}

const recognition = () => RecognitionMock.current as RecognitionMock | null;

/** Awake by a click, says a sentence, and the console marks VOID as working once it is sent (as console.tsx does). */
async function sendOne(h: ReturnType<typeof voiceInputHarness>, clock: ReturnType<typeof fakeClock>, text: string) {
  const before = h.sent.length;
  h.setLevel(0.1);
  await clock.advance(200);
  recognition()!.final(text);
  h.setLevel(0);
  await clock.until(() => h.sent.length > before, "the message");
  h.input.setProcessing(true);
  h.input.setWorking(true);
  await clock.settle();
}

test("flags off (the default): VOID working closes the microphone, as before; no held capture", async (t) => {
  const clock = fakeClock(t);
  const { of } = traced(t);
  const h = voiceInputHarness(t);
  await clock.settle();
  h.input.start("hands-free");
  await clock.until(() => h.state().phase === "listening", "listening");
  await sendOne(h, clock, "abre o uso");
  assert.equal(of("mic.fechado").length, 1, "the capture closed while VOID works");
  assert.equal(of("fala.inicio").length, 0);
});

test("flag micAberto: the microphone stays open while VOID works (volume only); speech then is a premature cut", async (t) => {
  const clock = fakeClock(t);
  const { of } = traced(t);
  const h = voiceInputHarness(t);
  h.input.configureFlags({ ...classicVoiceFlags, pcm: false, micAberto: true });
  await clock.settle();
  h.input.start("hands-free");
  await clock.until(() => h.state().phase === "listening", "listening");
  await sendOne(h, clock, "abre o uso");
  assert.equal(of("mic.fechado").length, 0, "the capture stays open");
  assert.equal(h.state().phase, "paused");
  assert.equal(recognition(), null, "no recognition while VOID works");
  // The person goes on talking 400 ms after the message left: three loud frames.
  await clock.advance(300);
  h.setLevel(0.1);
  await clock.until(() => of("fala.inicio").length === 1, "the speech after the message");
  const delay = of("fala.inicio")[0]!.data.desdeEnvioMs as number;
  assert.ok(delay > 300 && delay < 2_000, "within the premature window: " + delay);
  h.setLevel(0);
  assert.equal(h.sent.length, 1, "nothing is sent while VOID works");
  // VOID done: recognition comes back on the same microphone, no second getUserMedia.
  h.input.setProcessing(false);
  h.input.setWorking(false);
  await clock.until(() => !!recognition(), "recognition again");
  assert.equal(of("mic.pedido").length, 1, "one getUserMedia for the whole session");
  assert.equal(h.state().phase, "listening");
});

test("flag micAberto: switched off while VOID works, the held capture is released", async (t) => {
  const clock = fakeClock(t);
  const { of } = traced(t);
  const h = voiceInputHarness(t);
  h.input.configureFlags({ ...classicVoiceFlags, pcm: false, micAberto: true });
  await clock.settle();
  h.input.start("hands-free");
  await clock.until(() => h.state().phase === "listening", "listening");
  await sendOne(h, clock, "abre o uso");
  h.input.configureFlags({ ...classicVoiceFlags, pcm: false, micAberto: false });
  await clock.settle();
  assert.equal(of("mic.fechado").length, 1);
});

test("speech after a message is traced once, and not at all after 10 s", async (t) => {
  const clock = fakeClock(t);
  const { of } = traced(t);
  const h = voiceInputHarness(t);
  h.input.configureFlags({ ...classicVoiceFlags, pcm: false, micAberto: true });
  await clock.settle();
  h.input.start("hands-free");
  await clock.until(() => h.state().phase === "listening", "listening");
  await sendOne(h, clock, "abre o uso");
  await clock.advance(11_000);
  h.setLevel(0.1);
  await clock.advance(400);
  assert.equal(of("fala.inicio").length, 0, "too late to be a cut");
});

test("barge-in telemetry: provisional, undone with the reason, confirmed with its time", async (t) => {
  const clock = fakeClock(t);
  const { of } = traced(t);
  const h = voiceInputHarness(t);
  await clock.settle();
  await h.input.startAutomatically();
  await clock.until(() => h.state().phase === "wake", "the wake phase");
  h.input.setPlayback(true, true);
  await clock.until(() => h.state().phase === "barge", "monitoring");
  h.setLevel(0.1);
  await clock.until(() => of("barge.provisorio").length === 1, "duck");
  h.setLevel(0);
  recognition()!.partial("era uma vez um castelo");
  await clock.until(() => of("barge.desfeito").length === 1, "restore");
  assert.equal(of("barge.desfeito")[0]!.data.motivo, "eco");
  assert.ok((of("barge.provisorio")[0]!.data.limiar as number) >= 0.025);
  h.setLevel(0.1);
  await clock.until(() => of("barge.provisorio").length === 2, "second duck");
  h.setLevel(0);
  recognition()!.partial("espera um pouco por favor");
  await clock.until(() => of("barge.confirmado").length === 1, "commit");
  assert.equal(typeof of("barge.confirmado")[0]!.data.ms, "number");
});

test("the noise floor goes to the trace every 5 s, apart while VOID speaks; the end of an utterance carries its shape", async (t) => {
  const clock = fakeClock(t);
  const { of } = traced(t);
  const h = voiceInputHarness(t);
  await clock.settle();
  h.setLevel(0.004);
  h.input.start("hands-free");
  await clock.until(() => h.state().phase === "listening", "listening");
  await clock.advance(5_200);
  const noise = of("ruido");
  assert.equal(noise.length, 1);
  assert.equal(noise[0]!.data.piso, 0.004);
  assert.equal(noise[0]!.data.falando, undefined);
  h.setLevel(0.1);
  await clock.advance(200);
  recognition()!.final("abre o uso");
  h.setLevel(0.004);
  await clock.until(() => of("turno.fim").length === 1, "the end of the utterance");
  assert.equal(of("turno.fim")[0]!.data.por, "pausa");
  assert.equal(of("turno.fim")[0]!.data.forma, "complete");
  assert.equal(typeof of("turno.fim")[0]!.data.pausaMs, "number");
});

test("flag pcm without AudioWorklet (this harness): the failure is traced and the microphone goes on as before", async (t) => {
  const clock = fakeClock(t);
  const { of } = traced(t);
  const h = voiceInputHarness(t);
  h.input.configureFlags({ ...classicVoiceFlags, pcm: true, micAberto: false });
  await clock.settle();
  h.input.start("hands-free");
  await clock.until(() => h.state().phase === "listening", "listening");
  await clock.until(() => of("pcm.erro").length === 1, "the tap's failure");
  assert.match(String(of("pcm.erro")[0]!.data.motivo), /AudioWorklet/);
  assert.equal(h.state().error, "");
  assert.ok(recognition(), "recognition unaffected");
});
