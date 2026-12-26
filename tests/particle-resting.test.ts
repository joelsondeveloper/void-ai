import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { ParticleEngine, resting, type CoreInput } from "../web/app/particle-core.js";

/** A 60 Hz screen on a hand-moved clock: how many frames the core draws in each stretch. */
function screen(t: TestContext) {
  let now = 10_000, drawn = 0, id = 0;
  const frames = new Map<number, (at: number) => void>(), timers = new Map<number, { at: number; run: () => void }>();
  const put = (name: string, value: unknown) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, name, old); else Reflect.deleteProperty(globalThis, name); });
  };
  put("window", { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} });
  put("document", { hidden: false, addEventListener() {}, removeEventListener() {} });
  put("requestAnimationFrame", (run: (at: number) => void) => { frames.set(++id, run); return id; });
  put("cancelAnimationFrame", (which: number) => frames.delete(which));
  put("setTimeout", (run: () => void, ms: number) => { timers.set(++id, { at: now + ms, run }); return id; });
  put("clearTimeout", (which: number) => timers.delete(which));
  t.mock.method(performance, "now", () => now);
  const context = { fillRect() {}, createRadialGradient: () => ({ addColorStop() {} }), beginPath() {}, stroke() {}, arc() {}, ellipse() {} };
  const canvas = { clientWidth: 800, clientHeight: 600, width: 800, height: 600, getContext: () => { drawn++; return context; } };
  const input: CoreInput = { mode: "sleep", tone: "neutro", dim: "2d", level: () => 0, docked: false, count: 100 };
  const engine = new ParticleEngine(canvas as unknown as HTMLCanvasElement, () => input, { reduced: false });
  engine.start();
  return { engine, input, seconds(n: number) {
    const before = drawn;
    for (let i = 0; i < n * 60; i++) {
      now += 1000 / 60;
      for (const [which, timer] of [...timers]) if (timer.at <= now) { timers.delete(which); timer.run(); }
      const due = [...frames.values()];
      frames.clear();
      for (const run of due) run(now);
    }
    return Math.round((drawn - before) / n);
  } };
}

test("asleep, the core slows down to 20 frames a second; a change of state is at the screen's pace at once", (t) => {
  const { engine, input, seconds } = screen(t);
  assert.ok(seconds(resting.settleMs / 1000) >= 59, "settles at full pace");
  const slow = seconds(5);
  assert.ok(slow >= 18 && slow <= 22, `resting: ${slow}`);
  input.mode = "listen";
  engine.refresh();
  assert.ok(seconds(5) >= 59, "awake");
  input.mode = "off";
  seconds(4);
  assert.ok(seconds(2) <= 22, "off rests too");
  engine.tremble();
  assert.ok(seconds(1) >= 59, "a shiver is smooth");
});

test("with nobody looking the core draws nothing, and comes back when seen", (t) => {
  const { engine, input, seconds } = screen(t);
  input.mode = "listen";
  seconds(1);
  input.unseen = true;
  engine.refresh();
  seconds(1);
  assert.equal(engine.running, false);
  assert.equal(seconds(3), 0);
  assert.equal(engine.materialize([{ x: 1, y: 1 }]).size, 0, "a window that opens does not wait for particles");
  input.unseen = false;
  engine.refresh();
  assert.ok(seconds(1) >= 59);
});
