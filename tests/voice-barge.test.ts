import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { RecognitionMock, voiceInputHarness } from "./support/voiceInputHarness.js";

// Barge-in with the real VoiceInput: the volume the analyser reads, what the recognizer shows.
const recognition = () => RecognitionMock.current as RecognitionMock | null;

/**
 * A fake clock for VoiceInput: setTimeout, setInterval, Date and performance.now all follow t.mock.timers, so the
 * test never waits on real time and the load of the machine cannot change what the noise gate learns (0.1: this test
 * timed out at "second duck" under the whole suite with real timers). setImmediate stays real, to let promises settle.
 */
function fakeClock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const original = Object.getOwnPropertyDescriptor(globalThis, "performance");
  Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => Date.now() } });
  t.after(() => { if (original) Object.defineProperty(globalThis, "performance", original); });
  const settle = async () => { for (let i = 0; i < 5; i++) await setImmediate(); };
  /** Advances the clock in 10 ms steps until the condition holds, up to `ms` of fake time. */
  async function until(condition: () => boolean, what: string, ms = 4_000) {
    await settle();
    for (let spent = 0; !condition(); spent += 10) {
      if (spent > ms) throw new Error("timed out waiting for " + what);
      t.mock.timers.tick(10);
      await settle();
    }
  }
  /** Lets `ms` of fake time pass, in 10 ms steps. */
  async function advance(ms: number) {
    for (let spent = 0; spent < ms; spent += 10) { t.mock.timers.tick(10); await settle(); }
  }
  return { settle, until, advance };
}

test("barge-in: sound only ducks; echo and silence restore; real words stop the voice and are sent without the wake word", async (t) => {
  const { settle, until } = fakeClock(t);
  const { input, ducks, sent, stops, state, setLevel } = voiceInputHarness(t);
  await settle();
  await input.startAutomatically();
  await until(() => state().phase === "wake", "the wake phase");
  input.setPlayback(true, true);
  await until(() => state().phase === "barge", "monitoring over the voice");
  assert.equal(recognition(), null, "no recognition while only monitoring");

  // Sound past the guard: duck. The voice keeps going, lowered; recognition runs.
  setLevel(0.1);
  await until(() => ducks.length === 1, "duck");
  assert.deepEqual(ducks, [true]);
  assert.ok(recognition(), "recognition over the lowered voice");
  setLevel(0);
  // VOID's own sentence heard back: no commit, and the volume comes back after bargeConfirmMs.
  recognition()!.partial("era uma vez um castelo");
  await until(() => ducks.length === 2, "restore after the echo");
  assert.deepEqual(ducks, [true, false]);
  assert.equal(stops(), 0, "the echo never stops the voice");
  assert.equal(recognition(), null, "recognition off again");

  // Sound and nothing recognized: duck, then restore. Nothing is sent.
  setLevel(0.1);
  await until(() => ducks.length === 3, "second duck");
  setLevel(0);
  await until(() => ducks.length === 4, "restore without words");
  assert.equal(stops(), 0);

  // Real words over the voice: commit. The voice stops and what was said is sent without the wake word.
  setLevel(0.1);
  await until(() => ducks.length === 5, "third duck");
  recognition()!.partial("para, já entendi");
  assert.equal(stops(), 1, "commit stops the voice");
  assert.equal(state().phase, "listening");
  setLevel(0);
  await until(() => sent.length === 1, "the message");
  assert.deepEqual(sent, ["para, já entendi"]);
});

test("barge-in off (VOID_BARGE_IN=off): the microphone closes while VOID speaks and nothing ducks", async (t) => {
  const { settle, until, advance } = fakeClock(t);
  const { input, ducks, state, setLevel } = voiceInputHarness(t, { listening: { bargeIn: false } });
  await settle();
  await input.startAutomatically();
  await until(() => state().phase === "wake", "the wake phase");
  input.setPlayback(true, true);
  assert.equal(state().phase, "paused");
  setLevel(0.1);
  await advance(1_200);
  assert.deepEqual(ducks, []);
});
