// Phase 3 of the Stark interface (0.4.4): the Workspace on the black field. No ring, no brand mark, no "Singularity OS":
// the particle orb is the only state indicator, the top bar is a 48 px strip with the state in words, messages have no
// bubbles and Operações is an instrument panel of the HUD kit. The docked orb never covers text, a control or the focus.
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


/**
 * Everything the person can read or click that sits under the docked orb's circle (plus 4 px): every line of text and
 * every clickable control, each cut to what its scroll containers and the viewport actually show. Text and controls
 * inside the orb or inside a window (windows are above the orb) are skipped.
 */
function shownUnderOrb(page) {
  return page.evaluate(() => {
    const orb = document.querySelector('.void-core[data-docked="true"]');
    if (!orb) return ["no docked orb"];
    const o = orb.getBoundingClientRect(), cx = o.left + o.width / 2, cy = o.top + o.height / 2, r = o.width / 2 + 4;
    const visible = (node, rect) => {
      let box = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
      box = { left: Math.max(box.left, 0), top: Math.max(box.top, 0), right: Math.min(box.right, innerWidth), bottom: Math.min(box.bottom, innerHeight) };
      for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (style.display === "none" || style.visibility === "hidden") return null;
        if (style.overflowX !== "visible" || style.overflowY !== "visible") {
          const p = parent.getBoundingClientRect();
          box = { left: Math.max(box.left, p.left), top: Math.max(box.top, p.top), right: Math.min(box.right, p.right), bottom: Math.min(box.bottom, p.bottom) };
        }
      }
      return box.right - box.left > 1 && box.bottom - box.top > 1 ? box : null;
    };
    const touches = (box) => {
      const dx = Math.max(box.left - cx, 0, cx - box.right), dy = Math.max(box.top - cy, 0, cy - box.bottom);
      return dx * dx + dy * dy < r * r;
    };
    const skip = (node) => orb.contains(node) || node.parentElement?.closest("[role=dialog], .sr-only, .hud-sr");
    const found = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim() || skip(node)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const line of range.getClientRects()) {
        const box = visible(node, line);
        if (box && touches(box)) { found.push("text: " + node.textContent.trim().slice(0, 40)); break; }
      }
    }
    for (const control of document.querySelectorAll("a[href], button, input, select, textarea, summary, [role=button], [tabindex]")) {
      if (skip(control)) continue;
      const box = visible(control, control.getBoundingClientRect());
      if (box && touches(box)) found.push("control: " + (control.getAttribute("aria-label") || control.textContent || control.tagName).trim().slice(0, 40));
    }
    return [...new Set(found)];
  });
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
    // Nothing of the label is clipped (the tilde of "DECISÃO" was, with a line height of 1): the same pixels with the
    // overflow let free.
    await page.evaluate(() => document.fonts.ready);
    const label = page.locator(".ws-state");
    const area = await label.boundingBox();
    const clip = { x: area.x - 4, y: Math.max(0, area.y - 8), width: area.width + 8, height: area.height + 16 };
    const clipped = await page.screenshot({ clip });
    await label.evaluate((element) => { element.style.overflow = "visible"; });
    assert.ok((await page.screenshot({ clip })).equals(clipped), "the state label shows its accents whole");
    await label.evaluate((element) => { element.style.overflow = ""; });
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
    // With the system asking for less motion and nothing saved, Efeitos starts on Reduzido (0.4.11): no dot grid.
    assert.equal(await page.evaluate(() => document.documentElement.dataset.effects), "reduced");
    assert.equal(await page.locator(".wide").evaluate((element) => getComputedStyle(element).backgroundImage), "none");
    // The dot grid shows with Completo and is off with reduced effects.
    await page.evaluate(() => { delete document.documentElement.dataset.effects; });
    assert.notEqual(await page.locator(".wide").evaluate((element) => getComputedStyle(element).backgroundImage), "none");
    await page.evaluate(() => document.documentElement.setAttribute("data-effects", "reduced"));
    assert.equal(await page.locator(".wide").evaluate((element) => getComputedStyle(element).backgroundImage), "none");
  });

  test("Workspace · the docked orb never covers text, a control or the focus, with Operações scrolled anywhere (desktop, laptop and phone)", { timeout: 120_000 }, async (t) => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 640 }, { width: 820, height: 1000 }, { width: 390, height: 844 }]) {
      const page = await start(t, viewport);
      // Every result open, so Operações is long and scrolls.
      for (const summary of await page.locator(".workspace .hud-disclosure > summary").all()) if (await summary.isVisible()) await summary.click();
      for (const at of ["top", "middle", "bottom"]) {
        await page.evaluate((at) => {
          for (const area of document.querySelectorAll(".workspace, .scroll-area")) {
            area.scrollTop = at === "top" ? 0 : at === "middle" ? (area.scrollHeight - area.clientHeight) / 2 : area.scrollHeight;
          }
        }, at);
        assert.deepEqual(await shownUnderOrb(page), [], `${viewport.width} px, scrolled to the ${at}: nothing shown under the orb`);
      }
      await page.locator("body").click({ position: { x: 2, y: 2 } });
      assert.deepEqual(await focusUnderOrb(page), [], `${viewport.width} px: no focused control under the orb`);
      assert.deepEqual(await shownUnderOrb(page), [], `${viewport.width} px, after tabbing: nothing shown under the orb`);
    }
  });

  test("Workspace · phone: one pane, Operações and Sessões as full-screen sheets, the orb in the top strip", { timeout: 45_000 }, async (t) => {
    const page = await start(t, { width: 390, height: 844 });
    const orb = await page.locator('.void-core[data-docked="true"]').boundingBox();
    assert.ok(orb.y < 48 && orb.x > 300, "the orb sits in the top strip: " + JSON.stringify(orb));
    const composer = await page.locator(".composer").boundingBox();
    assert.ok(composer.y > orb.y + orb.height, "the orb is clear of the composer");
    assert.equal(await page.getByRole("region", { name: "Workspace" }).isVisible(), false, "Operações is not a pane on a phone");
    // The top links scroll sideways; the edge with links past it fades, and the fade moves with the scroll.
    const links = page.getByRole("group", { name: "Painéis" });
    assert.equal(await links.getAttribute("data-more"), "end");
    assert.notEqual(await links.evaluate((element) => getComputedStyle(element).maskImage), "none");
    await links.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
    await page.waitForFunction(() => document.querySelector(".view-toggle")?.getAttribute("data-more") === "start");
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
    await page.getByRole("dialog", { name: "Sessões" }).locator(".new-session").waitFor();
    if (captures) await page.screenshot({ path: join(captures, "fase3-sessoes-390.png") });
  });
}
