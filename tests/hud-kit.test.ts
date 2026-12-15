import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hudGalleryEnabled } from "../src/web/hud-gallery.js";
import { arc, clip, combine, outline, sampleSilhouette } from "../web/app/hud/silhouette.js";
import { seededRandom } from "../web/app/particle-core.js";

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRectReadOnly;

test("hud silhouette: a frame's outline follows its cut corners", () => {
  const plain = outline(rect(0, 0, 100, 50));
  assert.equal(plain.segments.length, 4);
  const cut = outline(rect(0, 0, 100, 50), 12);
  assert.equal(cut.segments.length, 6, "two diagonal cuts add two segments");
  assert.deepEqual(cut.segments[0], { x1: 12, y1: 0, x2: 100, y2: 0 });
  assert.deepEqual(cut.segments[5], { x1: 0, y1: 12, x2: 12, y2: 0 }, "the top-left diagonal closes the path");
  const perimeter = cut.segments.reduce((sum, s) => sum + Math.hypot(s.x2 - s.x1, s.y2 - s.y1), 0);
  assert.ok(Math.abs(perimeter - (300 - 4 * 12 + 2 * Math.hypot(12, 12))) < 1e-9);
});

test("hud silhouette: an arc covers its share of the ring, from 12 o'clock", () => {
  const quarter = arc(0, 0, 10, 0, Math.PI / 2);
  assert.ok(Math.abs(quarter.points[0]!.x) < 1e-9 && Math.abs(quarter.points[0]!.y + 10) < 1e-9, "starts at the top");
  const end = quarter.points.at(-1)!;
  assert.ok(Math.abs(end.x - 10) < 1e-9 && Math.abs(end.y) < 1e-9, "a quarter ends at 3 o'clock");
});

test("hud silhouette: sampling is reproducible with a seed, gives the count asked and stays on the shape", () => {
  const shape = combine(outline(rect(10, 10, 200, 100), 12), arc(300, 60, 40));
  const first = sampleSilhouette(shape, 500, seededRandom(3));
  assert.equal(first.length, 500);
  assert.deepEqual(sampleSilhouette(shape, 500, seededRandom(3)), first, "same seed, same targets");
  assert.notDeepEqual(sampleSilhouette(shape, 500, seededRandom(4)), first);
  for (const point of first) assert.ok(point.x >= 10 - 1e-9 && point.x <= 340 + 1e-9 && point.y >= 10 - 1e-9 && point.y <= 110 + 1e-9);
  assert.deepEqual(sampleSilhouette({ segments: [], points: [] }, 10), [], "an empty shape gives no targets");
});

test("hud silhouette: clipping keeps only what shows inside a scrolled box", () => {
  const shape = { segments: [{ x1: -50, y1: 5, x2: 50, y2: 5 }, { x1: 0, y1: 40, x2: 10, y2: 40 }], points: [{ x: 5, y: 5 }, { x: 5, y: 99 }] };
  const shown = clip(shape, rect(0, 0, 20, 20));
  assert.deepEqual(shown.segments, [{ x1: 0, y1: 5, x2: 20, y2: 5 }]);
  assert.deepEqual(shown.points, [{ x: 5, y: 5 }]);
});

test("hud gallery: never on the Vercel production deployment, always in next dev, in a production build only when asked", () => {
  assert.equal(hudGalleryEnabled({ VERCEL_ENV: "production", NODE_ENV: "production", VOID_HUD_GALLERY: "1" }), false);
  assert.equal(hudGalleryEnabled({ VERCEL_ENV: "preview", NODE_ENV: "production" }), false);
  assert.equal(hudGalleryEnabled({ NODE_ENV: "production" }), false);
  assert.equal(hudGalleryEnabled({ NODE_ENV: "production", VOID_HUD_GALLERY: "1" }), true);
  assert.equal(hudGalleryEnabled({ NODE_ENV: "development" }), true);
});

test("hud styles: only transform, opacity and stroke-dashoffset move, no backdrop blur, durations from the tokens", () => {
  const dir = join(import.meta.dirname, "..", "web", "app", "hud");
  const css = readdirSync(dir).filter((file) => file.endsWith(".css")).map((file) => readFileSync(join(dir, file), "utf8")).join("\n")
    + readFileSync(join(import.meta.dirname, "..", "web", "app", "dev", "hud", "gallery.css"), "utf8");
  assert.doesNotMatch(css, /backdrop-filter/);
  for (const [, value] of css.matchAll(/transition:\s*([^;]+);/g)) {
    if (value === "none") continue;
    for (const part of value!.split(",")) assert.match(part.trim(), /^(transform|opacity|stroke-dashoffset)\s+var\(--v-d\d\)/, `transition ${part}`);
  }
  for (const [, body] of css.matchAll(/@keyframes [\w-]+ \{(.*?)\}\s*\}/gs)) {
    for (const [, property] of body!.matchAll(/([\w-]+)\s*:/g)) assert.ok(["transform", "opacity"].includes(property!), `keyframes animate ${property}`);
  }
  for (const [, value] of css.matchAll(/animation:\s*([^;]+);/g)) {
    if (value === "none") continue;
    assert.match(value!, /var\(--v-d\d\)/, `animation duration from the tokens: ${value}`);
  }
});
