// Phase 2 of the Stark interface (0.4.3): the Control Panel. One window with nine tabs in plain words; the technical
// names (environment variables, diagnostics) only in Avançado, folded. Modal: the focus stays inside and Esc gives it back
// to the control that opened it. Over the Focus it is a side sheet, and the core moves to the free side and stays lit.
// Shares the mock server of singularity.test.mjs.
import assert from "node:assert/strict";
import { join } from "node:path";
import sharp from "sharp";
import { axe, maxChroma } from "./hud-scenarios.mjs";

const tabNames = ["Voz", "Secretário", "Aparência", "Respostas", "Uso", "Memória", "Pesquisas", "Segurança", "Avançado"];
/** An environment variable's name, the way the server reads it (VOID_BARGE_IN, ELEVENLABS_MODEL_ID). */
const technical = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]{2,}\b/;

/** Lit pixels (any channel above 60) in a region of the screen: every layer on top of the canvas counts. */
async function litPixels(page, clip) {
  const { data, info } = await sharp(await page.screenshot({ clip })).raw().toBuffer({ resolveWithObject: true });
  let lit = 0;
  for (let i = 0; i < data.length; i += info.channels) if (Math.max(data[i], data[i + 1], data[i + 2]) > 60) lit++;
  return lit;
}

/**
 * What shows through the panel: the rectangles of the panel's own text lines are sampled with the panel's contents
 * hidden, so only its background is left there. Every pixel must be the sheet's own color (--v-sheet, #060606); the
 * largest channel difference from it is returned (0 or 1 means nothing behind the panel shows through).
 */
async function showThrough(page, panel) {
  const clips = await panel.evaluate((element) => {
    const body = element.querySelector(".hud-window-body");
    // Inside the body and 4 px clear of the window's edges, where its own focus ring is drawn.
    const box = body.getBoundingClientRect(), frame = element.getBoundingClientRect();
    const area = { left: Math.max(box.left, frame.left + 4), top: Math.max(box.top, frame.top + 4),
      right: Math.min(box.right, frame.right - 4), bottom: Math.min(box.bottom, frame.bottom - 4) };
    const boxes = [];
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const line of range.getClientRects()) {
        const x1 = Math.max(line.left, area.left), y1 = Math.max(line.top, area.top);
        const x2 = Math.min(line.right, area.right), y2 = Math.min(line.bottom, area.bottom);
        if (x2 - x1 >= 4 && y2 - y1 >= 4) boxes.push({ x: Math.ceil(x1), y: Math.ceil(y1), width: Math.floor(x2 - x1) - 1, height: Math.floor(y2 - y1) - 1 });
      }
    }
    for (const child of element.children) child.style.visibility = "hidden";
    return boxes;
  });
  let worst = 0;
  for (const clip of clips.slice(0, 60)) {
    const { data, info } = await sharp(await page.screenshot({ clip })).raw().toBuffer({ resolveWithObject: true });
    for (let i = 0; i < data.length; i += info.channels) {
      worst = Math.max(worst, Math.abs(data[i] - 6), Math.abs(data[i + 1] - 6), Math.abs(data[i + 2] - 6));
    }
  }
  await panel.evaluate((element) => { for (const child of element.children) child.style.visibility = ""; });
  assert.ok(clips.length >= 5, "the panel has text lines to sample (" + clips.length + ")");
  return worst;
}

export function controlPanelTests(test, open, assert, captures, command) {
  test("Control Panel · nine tabs in plain words, technical names only in Avançado (folded), focus kept inside, Esc gives it back", { timeout: 45_000 }, async (t) => {
    const page = await open(t, { width: 1280, height: 800 });
    await page.getByRole("button", { name: "Abrir workspace" }).click();
    const opener = page.getByRole("group", { name: "Painéis" }).getByRole("button", { name: "Configurações" });
    await opener.focus();
    await page.keyboard.press("Enter");
    const panel = page.getByRole("dialog", { name: "Painel de controle" });
    await panel.waitFor();
    const inside = () => panel.evaluate((element) => element.contains(document.activeElement));
    assert.equal(await inside(), true, "the focus moves into the panel");
    // The core docked in the corner stays under an open window.
    const orb = await page.locator('.void-core[data-docked="true"]').boundingBox();
    const covered = await panel.evaluate((element, [x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return element.contains(hit) || String(hit?.className);
    }, [orb.x + orb.width / 2, orb.y + orb.height / 2]);
    assert.equal(covered, true, "the docked core stays under the window");
    assert.deepEqual((await panel.getByRole("tab").allTextContents()).map((text) => text.trim()), tabNames);
    assert.equal(await panel.getByRole("tab", { selected: true }).textContent(), "Voz");
    // Opaque: behind every line of the panel's text, only the panel's own background (the Workspace is under it here).
    assert.ok(await showThrough(page, panel) <= 1, "nothing behind the window shows through its text (Workspace, Voz)");

    for (const name of tabNames) {
      await panel.getByRole("tab", { name, exact: true }).click();
      const body = panel.getByRole("tabpanel");
      // The panels that load something are read once they have it.
      if (name === "Uso") await body.getByRole("article", { name: "OpenRouter" }).waitFor();
      if (name === "Memória") await body.getByText("A memória está vazia.").waitFor();
      if (name === "Pesquisas") await body.getByText(/pesquisas/).first().waitFor();
      if (name === "Segurança") await body.getByText("Este VOID não pede login").waitFor();
      if (name === "Avançado") {
        assert.equal(await body.locator("details").count() > 0, true);
        assert.equal(await body.locator("details[open]").count(), 0, "Avançado starts folded");
        for (const summary of await body.locator("summary").all()) await summary.click();
        const text = await body.textContent();
        assert.match(text, /VOID_BARGE_IN|VOID_DEBUG_VOICE|ELEVENLABS_MODEL_ID/, "the technical names live here");
        assert.match(text, /VOID_MONTHLY_CREDIT_USD/);
      } else {
        const text = await body.textContent();
        assert.doesNotMatch(text, technical, `no environment variable in ${name}: ${text.match(technical)?.[0]}`);
      }
      assert.deepEqual(await axe(page, "[role=dialog]"), [], `no serious accessibility violation in ${name}`);
      if (captures) await page.screenshot({ path: join(captures, `control-panel-${name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()}.png`) });
    }

    // The arrows move between the tabs and Enter opens one (manual activation); Tab and Shift+Tab never leave the panel.
    await panel.getByRole("tab", { name: "Voz" }).click();
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Secretário");
    await page.keyboard.press("Enter");
    assert.equal(await panel.getByRole("tab", { selected: true }).textContent(), "Secretário");
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    assert.equal(await panel.getByRole("tab", { selected: true }).textContent(), "Voz");
    for (let step = 0; step < 45; step++) {
      await page.keyboard.press("Tab");
      assert.equal(await inside(), true, `Tab ${step + 1} stays in the panel`);
    }
    for (let step = 0; step < 12; step++) {
      await page.keyboard.press("Shift+Tab");
      assert.equal(await inside(), true, `Shift+Tab ${step + 1} stays in the panel`);
    }
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    assert.equal(await opener.evaluate((element) => element === document.activeElement), true, "Esc gives the focus back to Configurações");
  });

  test("Control Panel · over the clean screen it is a side sheet and the core moves to the free side, still lit", { timeout: 40_000 }, async (t) => {
    const page = await open(t, { width: 1280, height: 800 }, (page) => page.addInitScript(() => {
      if (sessionStorage.getItem("panel-clean-test")) return;
      sessionStorage.setItem("panel-clean-test", "1");
      localStorage.setItem("void:clean-screen", "on");
    }));
    const core = page.locator('.void-core[data-docked="false"]');
    await page.locator('[data-clean="true"]').waitFor();
    await page.waitForTimeout(1_200);
    const free = { x: 0, y: 0, width: 680, height: 800 };
    const before = await litPixels(page, { x: 340, y: 0, width: 600, height: 800 });
    assert.ok(before > 400, `the core is lit before the panel (${before})`);

    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Configurações" }).click();
    const panel = page.getByRole("dialog", { name: "Painel de controle" });
    await panel.waitFor();
    assert.deepEqual(await panel.boundingBox(), { x: 680, y: 0, width: 600, height: 800 }, "a sheet against the right edge");
    // The core's canvas moves left by half the sheet: its center is the center of the free side.
    await page.waitForFunction(() => document.querySelector(".void-core").getBoundingClientRect().x === -300);
    await page.waitForTimeout(600);
    const beside = await litPixels(page, free);
    assert.ok(beside > before * 0.6, `the core stays lit beside the panel (${beside} of ${before})`);
    assert.ok(await showThrough(page, panel) <= 1, "nothing of the Focus shows through the side sheet");
    if (captures) await page.screenshot({ path: join(captures, "control-panel-clean.png") });
    // Over the black field every tab is pure black and white: no hue anywhere in the panel.
    for (const name of tabNames) {
      await panel.getByRole("tab", { name, exact: true }).click();
      if (name === "Uso") await panel.getByRole("article", { name: "OpenRouter" }).waitFor();
      if (name === "Avançado") for (const summary of await panel.locator("summary").all()) await summary.click();
      const chroma = await maxChroma(await panel.screenshot());
      assert.ok(chroma <= 2, `${name} is only grays (largest channel difference ${chroma})`);
    }
    await panel.getByRole("tab", { name: "Voz", exact: true }).click();

    // Docked to the left, the core follows to the right.
    await panel.getByRole("button", { name: "Encostar à esquerda" }).click();
    await page.waitForFunction(() => document.querySelector(".void-core").getBoundingClientRect().x === 300);
    await page.waitForTimeout(600);
    assert.ok(await litPixels(page, { x: 600, y: 0, width: 680, height: 800 }) > before * 0.6, "lit on the right side too");

    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.querySelector(".void-core").getBoundingClientRect().x === 0);
    assert.deepEqual(await core.boundingBox(), { x: 0, y: 0, width: 1280, height: 800 });
  });

  test("Control Panel · over the Focus the top controls keep to the free side of the sheet", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 1280, height: 800 });
    await page.locator('.void-core[data-docked="false"]').waitFor();
    await command(page, "abra configurações");
    const panel = page.getByRole("dialog", { name: "Painel de controle" });
    await panel.waitFor();
    const fits = async (edge) => page.locator(".focus-top").evaluate((bar, edge) => [...bar.querySelectorAll("button, span, strong, b, a")]
      .filter((item) => item.getClientRects().length && getComputedStyle(item).visibility !== "hidden")
      .map((item) => [item.textContent?.trim() || item.getAttribute("aria-label"), item.getBoundingClientRect()])
      .filter(([, box]) => edge.side === "right" ? box.right > edge.at : box.left < edge.at).map(([name]) => name), edge);
    assert.deepEqual(await fits({ side: "right", at: 680 }), [], "nothing of the top bar runs under the sheet on the right");
    // The caption and "Clique para falar" under the core follow it to the free side.
    for (const item of await page.locator(".focus-caption-wrap :is(p, span, button)").all()) {
      if (!(await item.isVisible())) continue;
      const box = await item.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= 680, `under the core, on the free side: ${await item.textContent()}`);
    }
    if (captures) await page.screenshot({ path: join(captures, "control-panel-focus-top.png") });
    await panel.getByRole("button", { name: "Encostar à esquerda" }).click();
    assert.deepEqual(await fits({ side: "left", at: 600 }), [], "nor under the sheet on the left");
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    const bar = await page.locator(".focus-top").boundingBox();
    assert.ok(bar.x < 40 && bar.x + bar.width > 1240, "the bar spans the screen again once the panel closes");
  });

  test("Control Panel · on a phone it covers the screen, the tabs scroll and nothing overflows", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 390, height: 844 });
    await page.locator('.void-core[data-docked="false"]').waitFor();
    await command(page, "abra configurações");
    const panel = page.getByRole("dialog", { name: "Painel de controle" });
    await panel.waitFor();
    assert.deepEqual(await panel.boundingBox(), { x: 0, y: 0, width: 390, height: 844 });
    assert.equal(await page.locator(".void-core").evaluate((element) => element.getBoundingClientRect().x), 0, "the core does not move under a full-screen sheet");
    assert.equal(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.ok(await showThrough(page, panel) <= 1, "nothing of the Focus shows through the sheet on a phone");
    if (captures) await page.screenshot({ path: join(captures, "control-panel-390.png") });
    await panel.getByRole("tab", { name: "Avançado" }).click();
    await panel.getByRole("tab", { name: "Avançado" }).evaluate((element) => {
      const box = element.getBoundingClientRect();
      if (box.right > innerWidth + 1) throw new Error("the selected tab is out of view: " + box.right);
    });
    if (captures) await page.screenshot({ path: join(captures, "control-panel-390-avancado.png") });
    for (const button of await panel.locator(".hud-window-bar button").all()) {
      if (!(await button.isVisible())) continue;
      const box = await button.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44, "targets of at least 44 px on a phone");
    }
  });
}
