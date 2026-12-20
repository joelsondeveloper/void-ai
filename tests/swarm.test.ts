// The pure parts of phase 5 (docs/research/stark-ui.md, addendum B): the house curve, the cascade, how many particles a
// shape may borrow, the adaptive particle count and the throttle of the interface sounds.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AdaptiveCount, borrowShare, cascadeDelay, flightDuration, houseEase, particlesFor, soundGap, swarmTiming } from "../web/app/swarm.ts";
import { resetUiSounds, uiSound } from "../web/app/ui-sounds.ts";

test("houseEase follows cubic-bezier(.2,.8,.2,1): ends pinned, monotonic, fast out of the gate", () => {
  assert.equal(houseEase(0), 0);
  assert.equal(houseEase(1), 1);
  assert.equal(houseEase(-1), 0);
  assert.equal(houseEase(2), 1);
  let last = 0;
  for (let i = 1; i <= 100; i++) {
    const value = houseEase(i / 100);
    assert.ok(value >= last - 1e-9, `monotonic at ${i / 100}`);
    last = value;
  }
  // Most of the way in the first half (an ease-out), close to the CSS curve's value at 0.5.
  assert.ok(houseEase(0.5) > 0.85 && houseEase(0.5) < 0.95, String(houseEase(0.5)));
});

test("a cascade spaces elements 40 ms apart and stops growing at the 8th", () => {
  assert.deepEqual([0, 1, 2, 7, 8, 30].map(cascadeDelay), [0, 40, 80, 280, 280, 280]);
  assert.equal(cascadeDelay(-3), 0);
  assert.equal(swarmTiming.cascadeCap, 8);
});

test("flight time stays within 400..700 ms", () => {
  assert.equal(flightDuration(0), 400);
  assert.equal(flightDuration(400), 540);
  assert.equal(flightDuration(5000), 700);
});

test("a shape never borrows more than 40% of the core, and asks for nothing when the budget is spent", () => {
  assert.equal(borrowShare, 0.4);
  assert.equal(particlesFor(10_000, 1600, 0), 640);
  assert.equal(particlesFor(10_000, 1600, 600), 40);
  assert.equal(particlesFor(10_000, 1600, 630), 0, "under 24 particles left: no shape");
  assert.equal(particlesFor(40, 1600, 0), 64, "a small shape still gets a readable minimum");
  assert.equal(particlesFor(1200, 1600, 0), 300, "one particle per ~4 px of outline");
});

test("the adaptive count drops 30% after three slow seconds, never under the floor, and comes back after ten fast ones", () => {
  const adaptive = new AdaptiveCount(1600, 400);
  assert.equal(adaptive.sample(30), 1600);
  assert.equal(adaptive.sample(30), 1600);
  assert.equal(adaptive.sample(30), 1120);
  // A good second in the middle resets the run of slow ones.
  adaptive.sample(30); adaptive.sample(50); adaptive.sample(30);
  assert.equal(adaptive.count, 1120);
  for (let i = 0; i < 30; i++) adaptive.sample(10);
  assert.equal(adaptive.count, 400, "the floor holds");
  for (let i = 0; i < 9; i++) adaptive.sample(60);
  assert.equal(adaptive.count, 400);
  assert.equal(adaptive.sample(60), 571);
  for (let i = 0; i < 100; i++) adaptive.sample(60);
  assert.equal(adaptive.count, 1600, "never past what the page asked for");
  adaptive.reset(800);
  assert.equal(adaptive.count, 800);
});

/** A minimal AudioContext that counts the oscillators started. */
function fakeContext() {
  const started: number[] = [];
  const param = { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  const node = { connect() {} };
  return {
    started,
    context: {
      currentTime: 0,
      destination: node,
      createGain: () => ({ ...node, gain: { ...param } }),
      createOscillator: () => ({ ...node, type: "sine", frequency: { ...param }, start: (at: number) => started.push(at), stop() {} }),
    } as unknown as AudioContext,
  };
}

test("interface sounds: never two in a row, and nothing without an audio context", () => {
  resetUiSounds();
  const { context, started } = fakeContext();
  assert.equal(uiSound(undefined, "open", 0), false);
  assert.equal(uiSound(context, "open", 1000), true);
  assert.equal(started.length, 1);
  assert.equal(uiSound(context, "error", 1000 + soundGap - 1), false, "too soon after the last one");
  assert.equal(uiSound(context, "decision", 1000 + soundGap), true);
  assert.equal(started.length, 3, "the decision knock is two notes");
  resetUiSounds();
});
