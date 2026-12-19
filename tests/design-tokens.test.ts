import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { colorCounts, isGray, scanColorLiterals } from "../src/web/color-literals.ts";
import { contrast, designTokens, over, parseColor, tokensStylesheet, type DesignToken } from "../src/web/design-tokens.ts";
import { seededRandom } from "../web/app/particle-core.ts";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([a-z]:)/i, "$1");
const css = readFileSync(new URL("../web/app/tokens.css", import.meta.url), "utf8");

/** The custom properties of the first `:root { ... }` block of tokens.css, in order. */
function rootBlock(): [string, string][] {
  const block = /:root\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  return [...block.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]);
}

const black: [number, number, number] = [0, 0, 0];
const solid = (token: DesignToken, background = black) => {
  const color = parseColor(designTokens[token]);
  assert.ok(color, token + " is a color");
  return over(color, background);
};

test("design tokens · tokens.css and design-tokens.ts are the same list, in the same order, with the same values", () => {
  assert.deepEqual(rootBlock(), Object.entries(designTokens));
  assert.match(tokensStylesheet(), /^:root\{color-scheme:dark;--v-bg:#000;/);
});

test("design tokens · monochrome: every color token, and every color inside a token, is a gray", () => {
  for (const [name, value] of Object.entries(designTokens)) {
    for (const literal of value.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi) ?? []) {
      assert.equal(isGray(literal), true, "--" + name + " uses " + literal + ", which is not a gray");
    }
  }
  // The research's hue tokens are gone (addendum A): no accent, no alert.
  assert.ok(!/--v-(accent|alert)/.test(css), "no accent or alert token");
});

test("design tokens · contrast: text, controls and focus meet WCAG AA over the field, the panel and a selected row", () => {
  const panel = solid("v-panel");
  const selected = solid("v-fill-2");
  for (const [name, background] of [["field", black], ["panel", panel], ["selected row", selected]] as const) {
    for (const text of ["v-fg", "v-fg-2", "v-fg-3", "v-fg-4"] as const) {
      const ratio = contrast(solid(text, background), background);
      assert.ok(ratio >= 4.5, `${text} over the ${name}: ${ratio.toFixed(2)}:1, the target is 4.5:1`);
    }
    for (const line of ["v-line-ui", "v-line-strong", "v-focus"] as const) {
      const ratio = contrast(solid(line, background), background);
      assert.ok(ratio >= 3, `${line} over the ${name}: ${ratio.toFixed(2)}:1, the target is 3:1`);
    }
  }
  const inverted = contrast(solid("v-invert-fg"), solid("v-invert-bg"));
  assert.ok(inverted >= 4.5, "inverted block: " + inverted.toFixed(2));
  // Decorative lines stay under 3:1 on purpose: they must never be the border of a control.
  for (const line of ["v-line-deco", "v-line"] as const) assert.ok(contrast(solid(line), black) < 3, line + " is decorative only");
});

test("design tokens · a window or sheet (--v-sheet) is fully opaque: nothing behind it shows through", () => {
  const sheet = parseColor(designTokens["v-sheet"]);
  assert.ok(sheet, "v-sheet is a color");
  assert.equal(sheet.alpha, 1, "no alpha: text behind a window must not show at all");
  assert.equal(contrast(solid("v-sheet", [255, 255, 255]), solid("v-sheet")), 1, "white behind and black behind give the same pixel");
  // And the window's own text keeps AA over it.
  assert.ok(contrast(solid("v-fg-4"), solid("v-sheet")) >= 4.5, "the faintest text still reads on the sheet");
});

test("design tokens · contrast math matches known WCAG values", () => {
  assert.equal(contrast([255, 255, 255], [0, 0, 0]).toFixed(1), "21.0");
  assert.equal(contrast(solid("v-fg-4"), black).toFixed(1), "6.1");
  assert.deepEqual(parseColor("#ffffff40"), { rgb: [255, 255, 255], alpha: 64 / 255 });
  assert.deepEqual(parseColor("rgb(6 6 6 / .92)"), { rgb: [6, 6, 6], alpha: 0.92 });
  assert.equal(isGray("#a8e9ff"), false);
  assert.equal(isGray("rgba(${cr},${cg},${cb},0)"), undefined);
});

test("color ratchet · literal colors outside tokens.css may only fall", () => {
  const ratchet = JSON.parse(readFileSync(new URL("./color-ratchet.json", import.meta.url), "utf8")) as { literals: number; notGray: number };
  const literals = scanColorLiterals(root);
  const now = colorCounts(literals);
  assert.ok(literals.every((literal) => !literal.file.endsWith("tokens.css")), "tokens.css is not counted");
  for (const key of ["literals", "notGray"] as const) {
    assert.ok(now[key] <= ratchet[key], `${key}: ${now[key]} color literals, the ceiling is ${ratchet[key]}. Use a token from web/app/tokens.css.`);
    assert.equal(now[key], ratchet[key], `${key} fell to ${now[key]}: lower tests/color-ratchet.json to lock it in.`);
  }
});

test("particle core · the seeded generator is deterministic and spread over [0, 1)", () => {
  const a = seededRandom(7), b = seededRandom(7), c = seededRandom(8);
  const first = Array.from({ length: 1000 }, a);
  assert.deepEqual(first, Array.from({ length: 1000 }, b));
  assert.notDeepEqual(first.slice(0, 5), Array.from({ length: 5 }, c));
  assert.ok(first.every((value) => value >= 0 && value < 1));
  const mean = first.reduce((sum, value) => sum + value, 0) / first.length;
  assert.ok(Math.abs(mean - 0.5) < 0.05, "mean " + mean);
});
