// Phase 3 of the Stark interface (0.4.4): the Workspace on the black field. No ring, no brand mark, no "Singularity OS":
// the particle orb is the only state indicator, the top bar is a 48 px strip with the state in words, messages have no
// bubbles and Operações is an instrument panel of the HUD kit. The docked orb never covers the focused control.
// Shares the mock server of singularity.test.mjs.
import { join } from "node:path";
import { axe, maxChroma } from "./hud-scenarios.mjs";

/**
 * Tabs through the page and returns the controls whose focus ring (the box plus the outline's 5 px) touched the docked
 * orb's circle when they had the focus. Controls inside the orb itself and inside a window (above the orb) are skipped.
 */
async function focusUnderOrb(page, presses = 90) {
  const covered = [];
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press("Tab");
    const hit = await page.evaluate(() => {
      const target = document.activeElement;
      const orb = document.querySelector('.void-core[data-docked="true"]');
      if (!(target instanceof HTMLElement) || target === document.body || !orb || orb.contains(target) || target.closest("[role=dialog]")) return null;
      const a = target.getBoundingClientRect(), b = orb.getBoundingClientRect();
      const ring = 5, cx = b.left + b.width / 2, cy = b.top + b.height / 2, r = b.width / 2;
      const dx = Math.max(a.left - ring - cx, 0, cx - a.right - ring), dy = Math.max(a.top - ring - cy, 0, cy - a.bottom - ring);
      return dx * dx + dy * dy < r * r ? (target.getAttribute("aria-label") || target.textContent || target.tagName).trim().slice(0, 40) : null;
    });
    if (hit && !covered.includes(hit)) covered.push(hit);
  }
  return covered;
}

export function workspaceTests(test, openWorkspace, assert, captures, command) {
  const start = async (t, viewport) => {
    const page = await openWorkspace(t, viewport);
    await command(page, "Analise esta função com falha simulada.");
    await page.locator('.ws-state[data-run="approval"]').waitFor();
    return page;
  };

  test("Workspace · the black field: no ring, brand mark or Singularity OS; a 48 px strip with the state in words; only grays", { timeout: 45_000 }, async (t) => {
    const page = await start(t, { width: 1440, height: 900 });
    assert.equal(await page.title(), "VOID");
    assert.equal(await page.locator(".singularity, .brand-mark, .conversation-top, .field, .mobile-tabs").count(), 0);
    assert.equal(await page.getByText(/Singularity|Spatial workspace/).count(), 0);
    const strip = await page.locator(".topbar").boundingBox();
    assert.equal(Math.round(strip.height), 48);
    // The state in words beside the wordmark: the run waits for a decision while the core rests.
    assert.equal(await page.locator(".ws-state").textContent(), "Aguardando sua decisão");
    // Operações with the kit: the decision is an alert in the decision tone, the timeline and the models are kit pieces.
    const operations = page.getByRole("region", { name: "Workspace" });
    await operations.locator('.hud-alert[data-tone="decisao"]').getByText("Limite de chamadas").waitFor();
    assert.equal(await operations.locator('[data-hud="timeline"]').count(), 1);
    assert.equal(await operations.getByRole("table", { name: "Modelos" }).count(), 1);
    // Messages without bubbles: no background behind them, a thin line on the left of the user's.
    const user = await page.locator(".user-message").first().evaluate((element) => {
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, line: style.borderLeftWidth };
    });
    assert.deepEqual(user, { background: "rgba(0, 0, 0, 0)", line: "1px" });
    // The composer is the Focus pill.
    assert.ok(Number.parseFloat(await page.locator(".composer").evaluate((element) => getComputedStyle(element).borderTopLeftRadius)) >= 22);
    assert.deepEqual(await axe(page), []);
    await page.evaluate(() => document.fonts.ready);
    const shot = await page.screenshot();
    assert.ok(await maxChroma(shot) <= 2, "every pixel of the Workspace is a gray");
    if (captures) await page.screenshot({ path: join(captures, "fase3-workspace-desktop.png") });
    // The dot grid is off with reduced effects.
    assert.notEqual(await page.locator(".wide").evaluate((element) => getComputedStyle(element).backgroundImage), "none");
    await page.evaluate(() => document.documentElement.setAttribute("data-effects", "reduced"));
    assert.equal(await page.locator(".wide").evaluate((element) => getComputedStyle(element).backgroundImage), "none");
  });

  test("Workspace · the docked orb never covers the focused control (desktop, laptop and phone)", { timeout: 90_000 }, async (t) => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 640 }, { width: 390, height: 844 }]) {
      const page = await start(t, viewport);
      await page.locator("body").click({ position: { x: 2, y: 2 } });
      assert.deepEqual(await focusUnderOrb(page), [], `${viewport.width} px: no control under the orb`);
    }
  });

  test("Workspace · phone: one pane, Operações and Sessões as full-screen sheets, the orb in the top strip", { timeout: 45_000 }, async (t) => {
    const page = await start(t, { width: 390, height: 844 });
    const orb = await page.locator('.void-core[data-docked="true"]').boundingBox();
    assert.ok(orb.y < 48 && orb.x > 300, "the orb sits in the top strip: " + JSON.stringify(orb));
    const composer = await page.locator(".composer").boundingBox();
    assert.ok(composer.y > orb.y + orb.height, "the orb is clear of the composer");
    assert.equal(await page.getByRole("region", { name: "Workspace" }).isVisible(), false, "Operações is not a pane on a phone");
    await page.evaluate(() => document.fonts.ready);
    if (captures) await page.screenshot({ path: join(captures, "fase3-workspace-390.png") });
    await page.getByRole("button", { name: "Operações", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Operações" });
    await sheet.getByRole("button", { name: "Autorizar e retomar" }).waitFor();
    const box = await sheet.boundingBox();
    assert.deepEqual([box.x, box.y, box.width, box.height].map(Math.round), [0, 0, 390, 844]);
    assert.deepEqual(await axe(page), []);
    if (captures) await page.screenshot({ path: join(captures, "fase3-operacoes-390.png") });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Abrir sessões" }).click();
    await page.getByRole("dialog", { name: "Sessões" }).getByRole("button", { name: "Nova sessão" }).waitFor();
    if (captures) await page.screenshot({ path: join(captures, "fase3-sessoes-390.png") });
  });
}
