// The renderer's eval harness (0.4.6): draw a DisplaySchema v2 on the display bench (/dev/display, the host's own
// renderer), photograph it and audit what the screen shows: every computed color a gray, every pixel a gray, no
// serious accessibility violation (axe), nothing wider than the stage. Shared by the browser tests and
// scripts/eval-render.ts (which runs it over the displays the models produced in eval:roles).
import { axe, maxChroma } from "./hud-scenarios.mjs";

/** Opens the bench on the server the page is on (or `base`). */
export async function openBench(page, base = new URL(page.url()).origin) {
  await page.goto(base + "/dev/display");
  await page.locator("html[data-bench=ready]").waitFor();
}

/** Shows a schema as the host would (validated, broken pieces as placeholders). Returns the validation. */
export async function showDisplay(page, value) {
  const result = await page.evaluate((value) => window.__displayBench.show(value), value);
  await page.locator(".display-bench-stage").first().waitFor();
  // Two frames: the HUD primitives measure their silhouettes after layout.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return result;
}

/** The colors the browser computed for the stage and everything in it that are not grays (R = G = B). */
export function offPalette(page, selector = ".display-bench-stage") {
  return page.evaluate((selector) => {
    const found = new Set();
    for (const root of document.querySelectorAll(selector)) {
      for (const node of [root, ...root.querySelectorAll("*")]) {
        const style = getComputedStyle(node);
        for (const value of [style.color, style.backgroundColor, style.borderTopColor, style.borderRightColor, style.borderBottomColor,
          style.borderLeftColor, style.outlineColor, style.fill, style.stroke]) {
          const match = value?.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/);
          if (match && !(match[1] === match[2] && match[2] === match[3])) found.add(node.tagName.toLowerCase() + " " + value);
        }
      }
    }
    return [...found];
  }, selector);
}

export async function auditDisplay(page, { path, selector = ".display-bench-stage" } = {}) {
  const stage = page.locator(selector).first();
  const png = await stage.screenshot(path ? { path } : {});
  return {
    colors: await offPalette(page, selector),
    chroma: await maxChroma(png),
    axe: await axe(page, selector),
    // A wide table scrolls inside its own region; the page itself never scrolls sideways.
    overflow: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    placeholders: await page.locator(selector + " .display-placeholder").count(),
  };
}
