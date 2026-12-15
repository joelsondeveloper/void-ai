// Phase 0 of the Stark interface (0.4): the self-hosted fonts load under the pages' policy, the tokens reach the page,
// the focus ring is the white 2 px one, and the core can be drawn deterministically for screenshots.
// Shares the mock server of singularity.test.mjs.
import sharp from "sharp";

/** The canvas pixels after `frames` frames of the seeded core, as a data URL (no layer on top counts here). */
async function seededCore(open, t, seed, frames = 90) {
  const page = await open(t, { width: 1280, height: 800 }, async (page) => {
    await page.addInitScript((seed) => { window.__VOID_CORE_TEST__ = { seed }; }, seed);
  });
  await page.waitForFunction(() => typeof window.__voidCore?.step === "function");
  const mode = await page.locator(".void-core").getAttribute("data-mode");
  const pixels = await page.evaluate((frames) => {
    window.__voidCore.step(frames);
    return document.querySelector(".void-core canvas").toDataURL("image/png");
  }, frames);
  // Still: the clock is stopped, so the canvas does not change until the next step.
  await page.waitForTimeout(300);
  const again = await page.evaluate(() => document.querySelector(".void-core canvas").toDataURL("image/png"));
  return { page, mode, pixels, still: pixels === again };
}

/** Lit pixels in the canvas (any channel above 60), counted from the image itself. */
async function litCanvas(dataUrl) {
  const { data, info } = await sharp(Buffer.from(dataUrl.split(",")[1], "base64")).raw().toBuffer({ resolveWithObject: true });
  let lit = 0;
  for (let i = 0; i < data.length; i += info.channels) if (Math.max(data[i], data[i + 1], data[i + 2]) > 60) lit++;
  return lit;
}

export function foundationTests(test, open, assert, captures) {
  test("foundation · the self-hosted fonts load under font-src 'self', and the tokens and the white focus ring reach the page", { timeout: 60_000 }, async (t) => {
    const fontResponses = [];
    const page = await open(t, { width: 1280, height: 800 }, async (page) => {
      page.on("response", (response) => { if (response.url().endsWith(".woff2")) fontResponses.push(response); });
    });
    const policy = await page.evaluate(async () => (await fetch(location.href)).headers.get("content-security-policy"));
    assert.match(policy, /font-src 'self'(;|$)/, "the pages keep font-src 'self'");
    const fonts = await page.evaluate(async () => {
      const style = getComputedStyle(document.documentElement);
      const family = (name) => style.getPropertyValue(name).split(",")[0].trim();
      const ui = family("--font-space-grotesk"), mono = family("--font-jetbrains-mono");
      await Promise.all([document.fonts.load("500 16px " + ui), document.fonts.load("400 12px " + mono)]);
      await document.fonts.ready;
      const loaded = [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replace(/["']/g, ""));
      return { ui, mono, loaded, uiCheck: document.fonts.check("500 16px " + ui), monoCheck: document.fonts.check("400 12px " + mono),
        shell: getComputedStyle(document.querySelector(".focus-shell")).fontFamily, bg: style.getPropertyValue("--v-bg").trim(),
        focus: style.getPropertyValue("--v-focus").trim() };
    });
    assert.ok(fonts.ui && fonts.mono, "the font variables are set on <html> " + JSON.stringify(fonts));
    assert.ok(fonts.loaded.includes(fonts.ui.replace(/["']/g, "")) && fonts.uiCheck, "Space Grotesk loaded " + JSON.stringify(fonts));
    assert.ok(fonts.loaded.includes(fonts.mono.replace(/["']/g, "")) && fonts.monoCheck, "JetBrains Mono loaded " + JSON.stringify(fonts));
    assert.ok(fonts.shell.replace(/["']/g, "").startsWith(fonts.ui.replace(/["']/g, "")), "Focus is written in Space Grotesk: " + fonts.shell);
    assert.equal(fonts.bg, "#000");
    assert.equal(fonts.focus, "#fff");
    assert.ok(fontResponses.length >= 1, "the fonts come from this origin");
    for (const response of fontResponses) {
      assert.equal(response.status(), 200, response.url());
      assert.equal(new URL(response.url()).origin, new URL(page.url()).origin, "self-hosted: " + response.url());
    }
    // The focus ring: white, 2 px, on the first control reached by Tab.
    await page.keyboard.press("Tab");
    const ring = await page.evaluate(() => {
      const style = getComputedStyle(document.activeElement);
      return { width: style.outlineWidth, color: style.outlineColor, style: style.outlineStyle, tag: document.activeElement.tagName };
    });
    assert.deepEqual({ width: ring.width, color: ring.color, style: ring.style }, { width: "2px", color: "rgb(255, 255, 255)", style: "solid" },
      "focus ring on " + ring.tag);
    if (captures) await page.screenshot({ path: captures + "/void-foundation-focus.png" });
  });

  test("foundation · the seeded core draws the same pixels for the same seed, other pixels for another, and stays lit", { timeout: 90_000 }, async (t) => {
    const first = await seededCore(open, t, 42);
    const second = await seededCore(open, t, 42);
    const other = await seededCore(open, t, 43);
    assert.equal(first.mode, second.mode);
    assert.ok(first.still, "the clock is stopped between steps");
    assert.equal(first.pixels, second.pixels, "the same seed and steps give the same canvas");
    assert.notEqual(first.pixels, other.pixels, "another seed gives another canvas");
    const lit = await litCanvas(first.pixels);
    assert.ok(lit > 300, "the seeded core is lit (" + lit + " pixels)");
  });
}
