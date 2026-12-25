// Phase 5 of the Stark interface (0.4.8): what the renderer shows surges from the core's particles (addendum B), the
// boot, Efeitos Parado freezing the core, interface sounds (off by default, never on hover), the trimmed area under the
// composer and the frame rate with the CPU slowed 4x. Shares the mock server of singularity.test.mjs.
import { join } from "node:path";
import sharp from "sharp";

const display = { version: 2, title: "Custo do mês", root: "raiz", elements: {
  raiz: { type: "Stack", props: {}, children: ["topo", "semanas"] },
  topo: { type: "Grid", props: { columns: 2 }, children: ["gasto", "cota"] },
  gasto: { type: "Stat", props: { label: "Gasto", value: 12.4, unit: "US$" } },
  cota: { type: "Meter", props: { label: "Cota mensal", value: 12.4, max: 20 } },
  semanas: { type: "Chart", props: { title: "Por semana", summary: "Gasto semanal.", points: [{ label: "S1", value: 2.1 }, { label: "S2", value: 3.8 }] } },
} };

/** Lit pixels (any channel over 60) in a rectangle of a page screenshot. */
async function lit(page, clip) {
  const { data, info } = await sharp(await page.screenshot({ clip })).raw().toBuffer({ resolveWithObject: true });
  let count = 0;
  for (let i = 0; i < data.length; i += info.channels) if (Math.max(data[i], data[i + 1], data[i + 2]) > 60) count++;
  return count;
}

/** A digest of a canvas's pixels, to tell "nothing moved" from "it moved". */
const canvasDigest = (page, selector) => page.locator(selector).evaluate((canvas) => {
  const context = canvas.getContext("2d");
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let hash = 0;
  for (let i = 0; i < data.length; i += 16) hash = (hash * 31 + data[i]) >>> 0;
  return hash;
});

export function finishTests(test, { open, assert, captures, command, enterWorkspace }) {
  test("materialization · a display surges from the core's particles, then the real element shows and the particles go home", { timeout: 60_000 }, async (t) => {
    const page = await open(t, { width: 1280, height: 800 }, (page) => page.addInitScript(() => {
      window.__VOID_CORE_TEST__ = { seed: 7 };
      localStorage.setItem("void:effects", "full");
    }), undefined, undefined, { reducedMotion: "no-preference" });
    await enterWorkspace(page);
    await page.evaluate(() => window.__voidCore.step(30));
    await command(page, "Exibir " + JSON.stringify(display));
    const section = page.getByRole("region", { name: "Custo do mês" });
    await section.waitFor({ state: "attached" });
    // The real content is in the DOM from the start, busy and invisible, while particles draw its shape.
    await page.waitForFunction(() => window.__voidCore.materializing() > 0);
    assert.equal(await section.getAttribute("aria-busy"), "true");
    assert.equal(await section.getAttribute("data-materialize"), "pending");
    assert.equal(await section.evaluate((node) => getComputedStyle(node).opacity), "0");
    await page.evaluate(() => window.__voidCore.step(18));
    const box = await section.boundingBox();
    const area = { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(Math.min(box.height, 400)) };
    const midway = await lit(page, area);
    assert.ok(midway > 40, `particles are drawing the shape (${midway} lit pixels over the invisible element)`);
    if (captures) await page.screenshot({ path: join(captures, "fase5-materializacao-meio.png") });
    // Near the end of the flight the particles hold the shape (outline, lines of text, bars).
    await page.evaluate(() => window.__voidCore.step(22));
    if (captures) await page.screenshot({ path: join(captures, "fase5-materializacao-forma.png") });
    // Every primitive's own drawing is in the shape (the meter's track, the chart's bars), not only the lines of text.
    assert.ok(await page.evaluate(() => window.__voidShape.segments.filter((s) => s.x1 === s.x2).length) >= 6, "the bars and the meter track have vertical edges in the shape");
    // The shape closes: the element fades in and stops being busy; then the particles fly home.
    await page.evaluate(() => window.__voidCore.step(18));
    await page.waitForFunction(() => document.querySelector("[aria-label='Custo do mês']")?.getAttribute("data-materialize") === "shown");
    assert.equal(await section.getAttribute("aria-busy"), null);
    await page.waitForTimeout(400);
    assert.equal(await section.evaluate((node) => getComputedStyle(node).opacity), "1");
    await section.getByText("US$\u00a012,40").waitFor();
    await page.evaluate(() => window.__voidCore.step(60));
    assert.equal(await page.evaluate(() => window.__voidCore.materializing()), 0, "every borrowed particle is home");
    // The core is still lit in its corner.
    const orb = await page.locator(".void-core").boundingBox();
    assert.ok(await lit(page, { x: Math.round(orb.x), y: Math.round(orb.y), width: Math.round(orb.width), height: Math.round(orb.height) }) > 30);
    if (captures) await page.screenshot({ path: join(captures, "fase5-materializacao-fim.png") });
  });

  test("materialization · Parado and less motion show the element at once, with no particles flying", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 1280, height: 800 });
    await enterWorkspace(page);
    await command(page, "Exibir " + JSON.stringify(display));
    const section = page.getByRole("region", { name: "Custo do mês" });
    await section.waitFor();
    assert.equal(await section.getAttribute("data-materialize"), "shown");
    assert.equal(await section.getAttribute("aria-busy"), null);
  });

  test("Efeitos Parado · the core holds one image per state and nothing moves", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 1000, height: 700 }, (page) => page.addInitScript(() => localStorage.setItem("void:effects", "still")),
      undefined, undefined, { reducedMotion: "no-preference" });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.effects), "still");
    await page.waitForTimeout(1200);
    const first = await canvasDigest(page, ".void-core canvas");
    await page.mouse.move(500, 300);
    await page.waitForTimeout(900);
    assert.equal(await canvasDigest(page, ".void-core canvas"), first, "the core did not move, not even under the mouse");
    const { width, height } = page.viewportSize();
    assert.ok(await lit(page, { x: width / 2 - 200, y: height * 0.4 - 200, width: 400, height: 400 }) > 300, "the core still shows its shape");
    if (captures) await page.screenshot({ path: join(captures, "fase5-parado.png") });
  });

  test("boot · the wordmark deciphers and the controls come in a short cascade, then the marks go", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 1280, height: 800 }, (page) => page.addInitScript(() => localStorage.setItem("void:effects", "full")),
      undefined, undefined, { reducedMotion: "no-preference" });
    const shell = page.locator("main.focus-shell");
    await shell.waitFor();
    assert.equal(await page.locator(".focus-brand .hud-sr").innerText(), "VOID", "a screen reader reads the word, never the glyphs");
    await page.waitForFunction(() => !document.querySelector("[data-boot]"), undefined, { timeout: 4000 });
    assert.equal(await page.locator(".focus-brand .hud-decipher").innerText(), "VOID");
  });

  test("interface sounds · off by default; when on, one for opening a panel and none on hover", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 1440, height: 900 }, (page) => page.addInitScript(() => { window.__VOID_SOUND_LOG__ = []; }));
    page.setDefaultTimeout(8000);
    await enterWorkspace(page);
    await page.getByRole("button", { name: "Uso" }).click();
    await page.getByRole("dialog", { name: "Painel de controle" }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__VOID_SOUND_LOG__), [], "off by default");
    const panel = page.getByRole("dialog", { name: "Painel de controle" });
    await panel.getByRole("tab", { name: "Aparência" }).click();
    const toggle = panel.getByRole("switch", { name: "Sons de interface" });
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    await toggle.click();
    await panel.getByRole("button", { name: "Fechar" }).click();
    for (const name of ["Configurações", "Uso", "Memória", "Pesquisas"]) await page.getByRole("button", { name, exact: true }).hover();
    assert.deepEqual(await page.evaluate(() => window.__VOID_SOUND_LOG__), [], "nothing on hover");
    await page.getByRole("button", { name: "Memória", exact: true }).click();
    await panel.waitFor();
    assert.deepEqual(await page.evaluate(() => window.__VOID_SOUND_LOG__), ["open"]);
  });

  test("composer · nothing under it but the voice status and at most one action", { timeout: 30_000 }, async (t) => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const page = await open(t, viewport);
      await enterWorkspace(page);
      const wrap = page.locator(".composer-wrap");
      const text = await wrap.innerText();
      assert.doesNotMatch(text, /Enter para enviar|Chat em simulação local|apenas modelos gratuitos/);
      assert.ok(await wrap.locator(".voice-indicator button").count() <= 1, `one action at most: ${await wrap.locator(".voice-indicator").innerText()}`);
      assert.equal(await page.locator("#composer").getAttribute("aria-describedby"), "composer-hint");
      // The orb docks in about half a second: the print waits for it to settle into its ring.
      if (captures) await page.waitForTimeout(1_500);
      if (captures) await page.screenshot({ path: join(captures, `fase5-workspace-${viewport.width === 390 ? "390" : "desktop"}.png`) });
    }
  });

  test("performance · frame rate and particle count with the CPU slowed 4x and a panel open", { timeout: 60_000 }, async (t) => {
    const page = await open(t, { width: 1280, height: 800 }, (page) => page.addInitScript(() => localStorage.setItem("void:effects", "full")),
      undefined, undefined, { reducedMotion: "no-preference" });
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    t.after(() => session.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => {}));
    await page.locator(".focus-tool", { hasText: "Abrir workspace" }).waitFor();
    await command(page, "abre as configurações");
    await page.getByRole("dialog", { name: "Painel de controle" }).waitFor();
    // The mouse keeps the core moving: at rest it draws 20 times a second by design.
    for (let i = 0; i < 80; i++) { await page.mouse.move(300 + i * 2, 300); await page.waitForTimeout(100); }
    const core = page.locator(".void-core");
    const fps = Number(await core.getAttribute("data-fps"));
    const count = Number(await core.getAttribute("data-count"));
    t.diagnostic(`4x CPU, panel open: ${fps} fps, ${count} particles`);
    assert.ok(fps >= 20, `at least 20 fps headless with the CPU slowed 4x (${fps})`);
    assert.ok(count >= 400 && count <= 1600, `the adaptive count stays between 400 and 1600 (${count})`);
  });
}
