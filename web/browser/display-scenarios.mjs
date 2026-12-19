// Phase 4 of the Stark interface (0.4.6): DisplaySchema v2 drawn by the host with the HUD kit. The catalog's examples
// are photographed and audited on the display bench (grays only, axe clean, no sideways scroll, desktop and 390 px);
// a broken schema shows its good pieces and placeholders; buttons and forms act only on a real gesture; and the
// console opens a v2 display and sends a button's message as the person's own.
// Shares the mock server of singularity.test.mjs (started with VOID_HUD_GALLERY=1).
import { join } from "node:path";
import { auditDisplay, openBench, showDisplay } from "./display-audit.mjs";

const backup = { version: 2, title: "Backup", root: "aviso", elements: {
  aviso: { type: "Alert", props: { title: "Backup não concluído", text: "O disco ficou sem espaço.", tone: "falha" }, children: ["repetir"] },
  repetir: { type: "Button", props: { label: "Tentar de novo", action: { name: "enviar_mensagem", text: "Tente o backup de novo." } } },
} };

export function displayTests(test, { open, assert, captures, command, enterWorkspace }) {
  for (const [name, viewport] of [["desktop", { width: 1280, height: 900 }], ["390", { width: 390, height: 844 }]]) {
    test(`renderer v2 · the catalog's examples are grays only, axe clean and fit at ${name}`, { timeout: 60_000 }, async (t) => {
      const page = await open(t, viewport);
      await openBench(page);
      const stages = page.locator(".display-bench-stage");
      assert.ok(await stages.count() >= 5);
      const result = await auditDisplay(page);
      for (const index of Array.from({ length: await stages.count() }, (_, i) => i)) {
        const audit = await auditDisplay(page, { selector: `.display-bench-stage:nth-child(${index + 1})` });
        assert.deepEqual(audit.colors, [], `example ${index + 1}: computed colors`);
        assert.ok(audit.chroma <= 2, `example ${index + 1}: every pixel a gray (largest channel difference ${audit.chroma})`);
        assert.deepEqual(audit.axe, [], `example ${index + 1}: axe`);
        assert.equal(audit.placeholders, 0);
      }
      assert.equal(result.overflow, false, "no sideways scroll");
      // Money reads the pt-BR way, and a title the first piece already carries is not drawn twice.
      const custo = stages.filter({ has: page.getByRole("region", { name: "Custo do mês" }) });
      await custo.getByText("US$\u00a012,40", { exact: true }).waitFor();
      assert.equal(await custo.getByText("US$", { exact: true }).count(), 0, "no trailing currency unit");
      const planos = stages.filter({ has: page.getByRole("region", { name: "Planos" }) });
      await planos.getByRole("cell", { name: "R$\u00a019,00" }).waitFor();
      await planos.getByRole("columnheader", { name: "Preço", exact: true }).waitFor();
      for (const title of ["Planos", "Deploy", "Backup"]) {
        assert.equal(await stages.filter({ has: page.getByRole("region", { name: title }) }).locator(".display-title").count(), 0, `${title}: one heading`);
      }
      assert.equal(await custo.locator(".display-title").count(), 1);
      if (captures) await page.screenshot({ path: join(captures, `fase4-displays-${name}.png`), fullPage: true });
    });
  }

  test("renderer v2 · a broken schema shows its good pieces and a placeholder; the first schema still draws", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 900, height: 800 });
    await openBench(page);
    const result = await showDisplay(page, { version: 2, title: "Meio quebrado", root: "r", elements: {
      r: { type: "Stack", props: {}, children: ["ok", "ruim"] },
      ok: { type: "Stat", props: { label: "Total", value: 12, unit: "R$" } },
      ruim: { type: "Carousel", props: { color: "red" } },
    } });
    assert.equal(result.shown, true);
    assert.deepEqual(result.issues.map(({ code }) => code), ["UNKNOWN_TYPE"]);
    const stage = page.locator(".display-bench-stage");
    await stage.getByText("Total").waitFor();
    assert.equal(await stage.getByRole("note").innerText(), "PEÇA INDISPONÍVEL");
    const audit = await auditDisplay(page);
    assert.deepEqual(audit.colors, []);
    assert.deepEqual(audit.axe, []);
    if (captures) await stage.screenshot({ path: join(captures, "fase4-placeholder.png") });

    await showDisplay(page, { title: "Saldo", blocks: [{ kind: "bar_chart", title: "Variação", points: [{ label: "Março", value: -2 }, { label: "Abril", value: 3 }] }] });
    const bars = stage.locator(".hud-chart-bar");
    assert.equal(await bars.count(), 2);
    const [down, up] = await bars.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect()));
    const zero = await stage.locator(".hud-chart-zero").evaluate((node) => node.getBoundingClientRect().top);
    assert.ok(down.top >= zero - 1 && up.bottom <= zero + 1, "a negative bar hangs below the zero line, a positive one stands on it");
  });

  test("renderer v2 · a button or form acts only on a real gesture, and says what it sends", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 900, height: 800 });
    await openBench(page);
    const actions = () => page.evaluate(() => window.__displayBench.actions);
    const form = (await import("../../src/web/display-catalog.ts")).displayExamples.find(({ display }) => display.root === "form").display;
    await showDisplay(page, form);
    // A script dispatching a submit event is not a gesture. (requestSubmit fires a trusted event; the host also asks for
    // user activation, which Playwright's evaluate always grants, so that half is not testable here.)
    await page.getByRole("form", { name: "Registrar despesa" }).evaluate((node) => node.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true })));
    assert.deepEqual(await actions(), [], "a scripted submit sends nothing");
    await page.getByRole("textbox", { name: "Descrição" }).fill("Feira");
    await page.getByRole("spinbutton", { name: "Valor (R$)" }).fill("42.5");
    await page.getByRole("combobox", { name: "Categoria" }).selectOption("Transporte");
    await page.getByRole("button", { name: "Registrar" }).click();
    assert.equal((await actions()).length, 1);
    assert.equal((await actions())[0].text, "Registre esta despesa:\nDescrição: Feira\nValor (R$): 42.5\nCategoria: Transporte");
    if (captures) await page.locator(".display-bench-stage").screenshot({ path: join(captures, "fase4-form.png") });

    await showDisplay(page, backup);
    const button = page.getByRole("button", { name: "Tentar de novo" });
    assert.equal(await button.getAttribute("title"), "Envia ao VOID: Tente o backup de novo.");
    // A script clicking for the person is not a gesture (an untrusted event), even right after a real one.
    await button.evaluate((node) => node.click());
    assert.equal((await actions()).length, 1);
    await button.click();
    assert.deepEqual((await actions())[1], { name: "enviar_mensagem", text: "Tente o backup de novo." });
    const audit = await auditDisplay(page);
    assert.deepEqual(audit.axe, []);
  });

  test("renderer v2 · the console opens a v2 display and a click sends the button's message as the person's", { timeout: 40_000 }, async (t) => {
    const page = await open(t, { width: 1280, height: 800 });
    await enterWorkspace(page);
    await command(page, "Exibir " + JSON.stringify(backup));
    const dialog = page.getByRole("dialog", { name: "Visualização" });
    await dialog.getByText("Backup não concluído").waitFor();
    if (captures) await page.screenshot({ path: join(captures, "fase4-console-display.png") });
    await dialog.getByRole("button", { name: "Tentar de novo" }).click();
    await page.locator(".user-message").filter({ hasText: "Tente o backup de novo." }).waitFor();
  });
}
