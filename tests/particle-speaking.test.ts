// The speaking state of the particle core: a loud real voice must not blow the circle up to the edge of the screen,
// and the center keeps only a faint halo. The engine runs frame by frame on a recording canvas.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ParticleEngine, speechLevel, speaking, type CoreTone } from "../web/app/particle-core.ts";

const width = 1280, height = 800;

function run(tone: CoreTone) {
  Object.assign(globalThis, { window: { devicePixelRatio: 1 } });
  let particles: number[] = [];
  let rings: number[] = [];
  let halo = 0;
  const context = {
    fillRect: (x: number, y: number, w: number, h: number) => {
      if (w < 20) particles.push(Math.hypot(x + w / 2 - width / 2, y + h / 2 - height * 0.4));
    },
    createRadialGradient: () => ({ addColorStop: (stop: number, color: string) => {
      if (stop === 0) halo = Math.max(halo, Number(color.slice(color.lastIndexOf(",") + 1, -1)));
    } }),
    beginPath: () => {}, stroke: () => {},
    arc: (_x: number, _y: number, radius: number) => { rings.push(radius); },
    ellipse: (_x: number, _y: number, radius: number) => { rings.push(radius); },
  };
  const canvas = { clientWidth: width, clientHeight: height, width, height, getContext: () => context };
  const engine = new ParticleEngine(canvas as unknown as HTMLCanvasElement,
    () => ({ mode: "speak", tone, dim: "2d", level: () => 1, docked: false, count: 1600 }), { reduced: false });
  let now = performance.now();
  const frames = (n: number) => { for (let i = 0; i < n; i++) engine.frame(now += 16); };
  frames(300); // Settle.
  particles = []; rings = []; halo = 0;
  frames(300);
  const most = (values: number[]) => values.reduce((a, b) => Math.max(a, b), 0);
  return { far: most(particles), ring: most(rings), halo };
}

test("speaking · a voice at full level keeps the circle and its rings inside the screen, with a faint halo", () => {
  for (const tone of ["neutro", "animado"] as const) {
    const { far, ring, halo } = run(tone);
    // The center is at 40% of the height: that is the distance to the top edge.
    assert.ok(far <= height * 0.38, `${tone}: particles reach ${far}`);
    assert.ok(far >= height * 0.31, `${tone}: the circle still reacts (${far})`);
    assert.ok(ring > 0 && ring < height * 0.4, `${tone}: rings reach ${ring}`);
    assert.ok(halo > 0 && halo <= 0.025, `${tone}: halo alpha ${halo}`);
  }
});

test("particles · a frame stamped before the last one never turns a radius negative", () => {
  Object.assign(globalThis, { window: { devicePixelRatio: 1 } });
  const radii: number[] = [];
  const context = {
    fillRect: () => {}, beginPath: () => {}, stroke: () => {}, arc: () => {}, ellipse: () => {},
    createRadialGradient: (_x0: number, _y0: number, _r0: number, _x1: number, _y1: number, r1: number) => {
      radii.push(r1);
      return { addColorStop: () => {} };
    },
  };
  const canvas = { clientWidth: width, clientHeight: height, width, height, getContext: () => context };
  let mode: "think" | "error" = "think";
  const engine = new ParticleEngine(canvas as unknown as HTMLCanvasElement,
    () => ({ mode, tone: "neutro", dim: "2d", level: () => 0, docked: false, count: 100 }), { reduced: false });
  const start = performance.now();
  engine.frame(start);
  mode = "error"; // A wider and dimmer target: running backwards shrinks the radius and keeps the glow.
  engine.frame(start - 2000);
  engine.frame(start - 1984);
  assert.ok(radii.length > 0 && radii.every((radius) => radius >= 0), `radii: ${radii.join(", ")}`);
});

test("speaking · the meter is compressed: quiet stays small and loud tops out", () => {
  assert.equal(speechLevel(0), 0);
  assert.equal(speechLevel(1), speaking.ceiling);
  assert.equal(speechLevel(7), speaking.ceiling);
  assert.ok(speechLevel(0.4) < speaking.ceiling / 4);
});
