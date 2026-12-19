// Phase 1 of the Stark interface (0.4.1): the HUD kit gallery (/dev/hud). Accessibility (axe, no serious or critical
// violation), the keyboard reaches and drives every control with the white focus ring, the window traps the focus,
// every primitive exposes its silhouette, and the gallery is black, white and grays only.
// Shares the mock server of singularity.test.mjs (started with VOID_HUD_GALLERY=1).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import sharp from "sharp";

const axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

export async function axe(page, include = "body") {
  await page.evaluate(axeSource);
  return page.evaluate(async (include) => {
    const result = await window.axe.run(include, { resultTypes: ["violations"] });
    return result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      .map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).slice(0, 3).join(" | ")}`);
  }, include);
}

/** The largest difference between the color channels of any pixel: 0 is a pure gray. */
export async function maxChroma(png) {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  let max = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    max = Math.max(max, Math.abs(data[i] - data[i + 1]), Math.abs(data[i + 1] - data[i + 2]), Math.abs(data[i] - data[i + 2]));
  }
  return max;
}

const kinds = ["stack", "grid", "frame", "button", "segmented", "switch", "slider", "select", "field", "tabs", "disclosure", "stat", "meter",
  "chart", "table", "list", "timeline", "chip", "alert", "decipher"];

export function hudTests(test, openGallery, assert, captures) {
  test("hud kit · the gallery has no serious accessibility violation (axe), on a computer, on a phone and with the window open", { timeout: 90_000 }, async (t) => {
    const page = await openGallery(t, { width: 1280, height: 900 });
    assert.deepEqual(await axe(page), [], "desktop");
    await page.getByRole("button", { name: "Abrir janela" }).click();
    await page.getByRole("dialog", { name: "Painel de controle" }).waitFor();
    assert.deepEqual(await axe(page, "[role=dialog]"), [], "window");
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.deepEqual(await axe(page), [], "390 px");
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - innerWidth,
      small: [...document.querySelectorAll("button, select, input:not([type=range]), summary, [tabindex='0']")]
        .filter((element) => element.closest("#gallery-main, .gallery-head") && !element.matches(".hud-table-wrap, .hud-tabpanel"))
        .map((element) => ({ name: element.getAttribute("aria-label") ?? element.textContent?.trim(), box: element.getBoundingClientRect() }))
        .filter(({ box }) => box.width && (box.width < 44 || box.height < 44)).map(({ name, box }) => `${name} ${box.width}×${box.height}`),
      tinyText: [...document.querySelectorAll("#gallery-main *")].filter((element) => {
        const own = [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim());
        return own && !element.closest(".hud-sr") && parseFloat(getComputedStyle(element).fontSize) < 12;
      }).map((element) => element.textContent.slice(0, 20)),
    }));
    assert.equal(layout.overflow, 0, "no sideways scroll at 390 px");
    assert.deepEqual(layout.small, [], "every target at least 44 × 44 px");
    assert.deepEqual(layout.tinyText, [], "no text under 12 px");
  });

  test("hud kit · the keyboard reaches every control with the white 2 px ring, and drives tabs, segmented controls and the window", { timeout: 90_000 }, async (t) => {
    const page = await openGallery(t, { width: 1280, height: 900 });
    await page.locator("body").click({ position: { x: 2, y: 2 } });
    const seen = [];
    for (let step = 0; step < 80; step++) {
      await page.keyboard.press("Tab");
      const focus = await page.evaluate(() => {
        const element = document.activeElement;
        if (!element || element === document.body) return null;
        const style = getComputedStyle(element);
        const ring = element.closest(".hud-alert[data-tone=falha]") ? "rgb(0, 0, 0)" : "rgb(255, 255, 255)";
        // A field's name is its <label>, not its text content (an input has none, a select has every option).
        const label = element.getAttribute("aria-label") ?? element.labels?.[0]?.textContent
          ?? (element.getAttribute("aria-labelledby") && document.getElementById(element.getAttribute("aria-labelledby"))?.textContent) ?? element.textContent ?? "";
        return { name: label.trim().slice(0, 30), tag: element.tagName,
          ring: style.outlineStyle === "solid" && style.outlineWidth === "2px" && style.outlineColor === ring };
      });
      if (!focus) break;
      seen.push(focus);
    }
    const names = seen.map((focus) => focus.name);
    for (const expected of ["Salvar", "Apagar memória", "Fechar", "Foco", "Voz", "Como devo te chamar", "Mostrar detalhes técnicos", "Abrir janela"]) {
      assert.ok(names.some((name) => name.startsWith(expected) || name.includes(expected)) || names.includes(expected), `Tab reaches ${expected}: ${names.join(", ")}`);
    }
    assert.deepEqual(seen.filter((focus) => !focus.ring).map((focus) => focus.name), [], "every focused control shows the 2 px ring");
    assert.equal(names.filter((name) => name.startsWith("Esquecer:")).length, 1, "the list of 240 memories is one tab stop (roving focus)");

    const list = page.getByRole("list", { name: /^Memórias/ });
    const focused = () => page.evaluate(() => document.activeElement.getAttribute("aria-label"));
    await list.getByRole("button").first().focus();
    assert.equal(await focused(), "Esquecer: Prefere respostas curtas pela manhã");
    await page.keyboard.press("ArrowDown");
    assert.equal(await focused(), "Esquecer: Projeto VOID: interface em preto e branco", "↓ moves to the next row");
    await page.keyboard.press("End");
    assert.match(await focused(), /\(240\)$/, "End reaches the last of 240, scrolling the virtual list");
    await page.keyboard.press("ArrowUp");
    assert.match(await focused(), /\(239\)$/, "↑ moves back");
    await page.keyboard.press("Home");
    assert.equal(await focused(), "Esquecer: Prefere respostas curtas pela manhã", "Home returns to the first");
    assert.equal(await list.locator("[tabindex='0']").count(), 1, "exactly one control of the list is in the tab order");

    const voz = page.getByRole("tab", { name: "Voz" });
    await voz.focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Aparência", "arrows move between tabs");
    await page.keyboard.press("Enter");
    assert.equal(await page.getByRole("tab", { name: "Aparência" }).getAttribute("aria-selected"), "true", "Enter opens the tab");
    await page.keyboard.press("End");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Avançado");

    await page.getByRole("radio", { name: "Foco" }).focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.getByRole("radio", { name: "Workspace" }).getAttribute("aria-checked"), "true", "arrows choose in a segmented control");

    const opener = page.getByRole("button", { name: "Abrir janela" });
    await opener.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Painel de controle" });
    await dialog.waitFor();
    for (let step = 0; step < 14; step++) {
      await page.keyboard.press("Tab");
      assert.ok(await page.evaluate(() => !!document.activeElement.closest("[role=dialog]")), "the focus stays in the window");
    }
    const handle = dialog.getByRole("button", { name: "Mover janela (setas)" });
    const before = await dialog.boundingBox();
    await handle.focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Shift+ArrowDown");
    const after = await dialog.boundingBox();
    assert.equal(Math.round(after.x - before.x), -16, "an arrow nudges the window 16 px");
    assert.equal(Math.round(after.y - before.y), 64, "Shift + arrow nudges it 64 px");
    await dialog.getByRole("button", { name: "Encostar à esquerda" }).click();
    assert.ok((await dialog.boundingBox()).x < 40, "the dock button moves it without dragging");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Abrir janela", "Esc closes and the focus returns");
  });

  test("hud kit · every primitive exposes its silhouette from the layout, reproducible with a seed and inside its own box", { timeout: 60_000 }, async (t) => {
    const page = await openGallery(t, { width: 1280, height: 900 });
    const report = await page.evaluate((kinds) => kinds.map((kind) => {
      const element = document.querySelector(`[data-hud="${kind}"]`);
      if (!element) return { kind, missing: true };
      element.setAttribute("data-probe", kind);
      const first = window.__hudGallery.silhouette(`[data-probe="${kind}"]`);
      const second = window.__hudGallery.silhouette(`[data-probe="${kind}"]`);
      const box = element.getBoundingClientRect();
      const outside = first.samples.filter((point) => point.x < box.left - 2 || point.x > box.right + 2 || point.y < box.top - 2 || point.y > box.bottom + 2);
      return { kind, shape: first.segments + first.points, same: JSON.stringify(first.samples) === JSON.stringify(second.samples), outside: outside.length };
    }), kinds);
    for (const entry of report) {
      assert.ok(!entry.missing, `the gallery shows a ${entry.kind}`);
      assert.ok(entry.shape > 0, `${entry.kind} has a silhouette`);
      assert.ok(entry.same, `${entry.kind}: the same seed gives the same targets`);
      assert.equal(entry.outside, 0, `${entry.kind}: the targets fall inside its box`);
    }
    const whole = await page.evaluate(() => window.__hudGallery.silhouette("#gallery-main"));
    assert.ok(whole.segments > 200, `the whole gallery has a detailed silhouette (${whole.segments} segments)`);
    assert.equal(await page.locator("canvas").count(), 0, "no rasterizing: the silhouettes come from the layout, not a canvas copy of the page");
  });

  test("hud kit · the gallery is black, white and grays only, also with every state on screen; prints for the PR", { timeout: 90_000 }, async (t) => {
    for (const [name, viewport] of [["desktop", { width: 1280, height: 900 }], ["390", { width: 390, height: 844 }]]) {
      const page = await openGallery(t, viewport);
      await page.getByRole("tab", { name: "Avançado" }).click();
      const png = await page.screenshot({ fullPage: true });
      assert.ok(await maxChroma(png) <= 2, `${name}: every pixel is a gray`);
      if (captures) await page.screenshot({ path: join(captures, `void-hud-gallery-${name}.png`), fullPage: true });
      if (name === "desktop") {
        await page.getByRole("button", { name: "Abrir janela" }).click();
        await page.getByRole("dialog").waitFor();
        assert.ok(await maxChroma(await page.screenshot()) <= 2, "the window is gray too");
        if (captures) await page.screenshot({ path: join(captures, "void-hud-window-desktop.png") });
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        await page.getByRole("switch", { name: /^Silhuetas/ }).click();
        await page.locator(".gallery-overlay").waitFor();
        assert.ok(await maxChroma(await page.screenshot()) <= 2, "the silhouette overlay is gray too");
        if (captures) await page.screenshot({ path: join(captures, "void-hud-silhouettes-desktop.png") });
      }
    }
  });

  test("hud kit · with reduced motion nothing keeps moving, and Efeitos Parado stops the kit's animations", { timeout: 60_000 }, async (t) => {
    const page = await openGallery(t, { width: 1280, height: 900 });
    const running = () => page.evaluate(() => document.getAnimations().filter((animation) =>
      animation.playState === "running" && animation.effect?.getTiming().iterations === Infinity).length);
    assert.equal(await running(), 0, "prefers-reduced-motion: no endless animation");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    assert.ok(await running() > 0, "with motion allowed, the running dash and the pulse animate");
    await page.getByRole("radio", { name: "Parado" }).click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.effects), "still");
    assert.equal(await running(), 0, "Efeitos Parado: no endless animation");
    await page.getByRole("button", { name: "Abrir janela" }).click();
    const title = await page.getByRole("dialog").locator(".hud-decipher").textContent();
    assert.equal(title, "Painel de controle", "Parado: the title appears deciphered at once");
  });

  test("hud kit · the window hides what is behind it, buttons follow the hierarchy, the window bar names every icon, chart axes and tab edges", { timeout: 90_000 }, async (t) => {
    const page = await openGallery(t, { width: 1280, height: 900 });

    // 1. Behind an open window, white text is not legible: the window's own background, over white, against itself over black.
    await page.getByRole("button", { name: "Abrir janela" }).click();
    const dialog = page.getByRole("dialog", { name: "Painel de controle" });
    await dialog.waitFor();
    const behind = await dialog.evaluate((element) => {
      const [r, g, b, a = 1] = getComputedStyle(element).backgroundColor.match(/[\d.]+/g).map(Number);
      const lum = (channel) => { const c = channel / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
      const over = (base) => lum(r * a + base * (1 - a)) * 0.2126 + lum(g * a + base * (1 - a)) * 0.7152 + lum(b * a + base * (1 - a)) * 0.0722;
      return { alpha: a, ratio: (over(255) + 0.05) / (over(0) + 0.05), gray: r === g && g === b };
    });
    assert.ok(behind.gray, "the window background is a gray");
    assert.ok(behind.alpha >= 0.92, `the window is nearly opaque (alpha ${behind.alpha})`);
    assert.ok(behind.ratio < 1.05, `white text behind the window shows at ${behind.ratio.toFixed(3)}:1, under 1.05:1`);

    // 3. The window bar: every icon has a name and a tip that shows on keyboard focus; the two dock icons are different.
    const bar = await dialog.locator(".hud-window-controls .hud-button").evaluateAll((buttons) => buttons.map((button) => ({
      name: button.getAttribute("aria-label"), tip: button.dataset.tip, path: button.querySelector("path")?.getAttribute("d") })));
    assert.equal(bar.length, 5);
    for (const button of bar) assert.ok(button.name && button.tip === button.name, `${button.name}: aria-label and tip`);
    const docks = bar.filter((button) => button.name.startsWith("Encostar"));
    assert.equal(docks.length, 2);
    assert.notEqual(docks[0].path, docks[1].path, "docking left and right have different icons");
    const left = dialog.getByRole("button", { name: "Encostar à esquerda" });
    await dialog.getByRole("button", { name: "Mover janela (setas)" }).focus();
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Encostar à esquerda");
    await page.waitForFunction(() => getComputedStyle(document.activeElement, "::after").opacity === "1");
    assert.equal(await left.evaluate((button) => getComputedStyle(button, "::after").content), '"Encostar à esquerda"', "the tip shows on focus");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });

    // 2. Button hierarchy: primary filled white, secondary outline, destructive outline with the alert icon, and the confirm
    // button of the confirmation inverted.
    const look = (name) => page.getByRole("button", { name, exact: true }).first().evaluate((button) => {
      const style = getComputedStyle(button);
      return { background: style.backgroundColor, color: style.color, border: style.borderTopColor, icon: !!button.querySelector(".hud-icon") };
    });
    const white = "rgb(255, 255, 255)", none = "rgba(0, 0, 0, 0)";
    const primary = await look("Salvar"), secondary = await look("Cancelar"), destructive = await look("Apagar memória");
    assert.equal(primary.background, white, "primary is filled white");
    assert.equal(primary.color, "rgb(0, 0, 0)", "with black text");
    assert.equal(secondary.background, none, "secondary is an outline");
    assert.equal(destructive.background, none, "destructive is an outline");
    assert.ok(destructive.icon, "destructive carries the alert icon");
    assert.equal(await page.getByRole("button", { name: "Apagar memória" }).getAttribute("aria-expanded"), "true");
    const confirm = await look("Apagar de vez");
    assert.equal(confirm.background, white, "only the confirm step of a destructive action is inverted");
    assert.ok(confirm.icon, "and it keeps the alert icon");

    // 4. Chart axes on the 12 px mono label scale, the same weight as every label.
    const axis = await page.locator(".hud-chart-axis .hud-label").evaluateAll((labels) => labels.map((label) => {
      const style = getComputedStyle(label);
      return `${style.fontSize} ${style.fontWeight} ${style.fontFamily.split(",")[0]}`;
    }));
    const reference = await page.locator(".hud-frame-title").first().evaluate((label) => {
      const style = getComputedStyle(label);
      return `${style.fontSize} ${style.fontWeight} ${style.fontFamily.split(",")[0]}`;
    });
    assert.ok(axis.length >= 14, "both charts have axis labels");
    assert.deepEqual([...new Set(axis)], [reference], "axis labels match the other labels");
    assert.match(reference, /^12px /);
  });

  test("hud kit · on a phone, a tab list with tabs hidden past an edge fades that edge", { timeout: 60_000 }, async (t) => {
    const page = await openGallery(t, { width: 390, height: 844 });
    const list = page.getByRole("tablist", { name: /./ }).first();
    await list.evaluate((element) => { element.scrollLeft = 0; });
    await page.waitForFunction(() => document.querySelector(".hud-tablist")?.dataset.more === "end");
    assert.notEqual(await list.evaluate((element) => getComputedStyle(element).maskImage), "none", "the end edge fades");
    await list.evaluate((element) => { element.scrollLeft = element.scrollWidth / 2 - element.clientWidth / 2; });
    await page.waitForFunction(() => document.querySelector(".hud-tablist")?.dataset.more === "start end");
    await list.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
    await page.waitForFunction(() => document.querySelector(".hud-tablist")?.dataset.more === "start");
    const wide = await openGallery(t, { width: 1280, height: 900 });
    assert.equal(await wide.locator(".hud-tablist").first().getAttribute("data-more"), null, "nothing fades when every tab fits");
  });
}
