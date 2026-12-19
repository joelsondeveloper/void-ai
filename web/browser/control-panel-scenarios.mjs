// Phase 2 of the Stark interface (0.4.2): the Control Panel. One window with seven tabs in plain words; the technical
// names (environment variables, diagnostics) only in Avançado, folded. Modal: the focus stays inside and Esc gives it back
// to the control that opened it. Over the Focus it is a side sheet, and the core moves to the free side and stays lit.
// Shares the mock server of singularity.test.mjs.
import { join } from "node:path";
import sharp from "sharp";
import { axe, maxChroma } from "./hud-scenarios.mjs";

const tabNames = ["Voz", "Aparência", "Respostas", "Uso", "Memória", "Pesquisas", "Avançado"];
/** An environment variable's name, the way the server reads it (VOID_BARGE_IN, ELEVENLABS_MODEL_ID). */
const technical = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]{2,}\b/;

/** Lit pixels (any channel above 60) in a region of the screen: every layer on top of the canvas counts. */
async function litPixels(page, clip) {
  const { data, info } = await sharp(await page.screenshot({ clip })).raw().toBuffer({ resolveWithObject: true });
  let lit = 0;
  for (let i = 0; i < data.length; i += info.channels) if (Math.max(data[i], data[i + 1], data[i + 2]) > 60) lit++;
  return lit;
}

export function controlPanelTests(test, open, assert, captures, command) {
  test("Control Panel · seven tabs in plain words, technical names only in Avançado (folded), focus kept inside, Esc gives it back", { timeout: 45_000 }, async (t) => {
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

    for (const name of tabNames) {
      await panel.getByRole("tab", { name, exact: true }).click();
      const body = panel.getByRole("tabpanel");
      // The panels that load something are read once they have it.
      if (name === "Uso") await body.getByRole("article", { name: "OpenRouter" }).waitFor();
      if (name === "Memória") await body.getByText("A memória está vazia.").waitFor();
      if (name === "Pesquisas") await body.getByText(/pesquisas/).first().waitFor();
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
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Aparência");
    await page.keyboard.press("Enter");
    assert.equal(await panel.getByRole("tab", { selected: true }).textContent(), "Aparência");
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
