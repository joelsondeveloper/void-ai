import { readFileSync } from "node:fs";
import { listeningPage } from "./voice-listening-scenarios.mjs";

/** The page inside the PC app (desktop-app/): the shell the app injects, and the tray mode, where the page is hidden. */
export function desktopTests(test, open, assert) {
  test("PC app · hidden in the tray, VOID wakes, answers and obeys the listening switch", { timeout: 60_000 }, async (t) => {
    const { page, sent, live, talk, finishAudio } = await listeningPage(t, open, { asleep: true, setup: (page) => page.addInitScript(() => {
      window.shellReports = [];
      window.voidDesktop = { listening: true, report: (report) => { window.shellReports.push(report); } };
    }) });
    const until = (check) => page.waitForFunction(check);
    await until(() => window.inputMock.live === 1);
    // The tray mode: IsVisible=false hides the page.
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    assert.equal(await live(), 1, "the microphone stays open");
    // Longer than an idle event stream lives (30 s): the message has to reopen it with the page still hidden.
    await page.waitForTimeout(32_000);
    await talk("void que horas são");
    for (let i = 0; i < 50 && !sent.length; i++) await page.waitForTimeout(100);
    assert.deepEqual(sent, ["que horas são"]);
    await finishAudio();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("void:desktop", { detail: { listening: false } })));
    await until(() => window.inputMock.live === 0);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("void:desktop", { detail: { listening: true } })));
    await until(() => window.inputMock.live === 1);
    assert.deepEqual(await page.evaluate(() => window.shellReports), [], "the tray's own commands are not reported back");
  });

  test("PC app · Mostrar bolinha flutuante, on by default, tells the app at once and a reloaded page still knows; a browser has no such switch", { timeout: 45_000 }, async (t) => {
    const bridge = readFileSync("desktop-app/src-tauri/src/bridge.js", "utf8").replace("__ORIGIN__", "location.origin").replace("__LISTENING__", '"off"')
      .replace("__MINI__", "true").replace("__BUBBLE__", "true");
    const page = await open(t, { width: 1280, height: 800 });
    const choice = async () => {
      const settings = page.getByRole("group", { name: "Painéis" }).getByRole("button", { name: "Configurações" });
      const workspace = page.getByRole("button", { name: "Abrir workspace" });
      // A reloaded page opens where it was: already in the Workspace.
      await settings.or(workspace).first().waitFor();
      if (await workspace.count()) await workspace.click();
      await settings.click();
      const panel = page.getByRole("dialog", { name: "Painel de controle" });
      await panel.getByRole("tab", { name: "Aparência" }).click();
      await panel.getByRole("switch", { name: "Sons de interface" }).waitFor();
      return panel.getByRole("switch", { name: "Mostrar bolinha flutuante" });
    };
    assert.equal(await (await choice()).count(), 0);
    await page.addInitScript(() => {
      window.shellReports = [];
      window.__TAURI_INTERNALS__ = { invoke: async (_, { report }) => { window.shellReports.push(report); } };
    });
    await page.addInitScript({ content: bridge });
    await page.reload();
    const bubble = await choice();
    assert.equal(await bubble.getAttribute("aria-checked"), "true");
    await bubble.click();
    assert.equal(await bubble.getAttribute("aria-checked"), "false");
    assert.deepEqual(await page.evaluate(() => window.shellReports.filter(({ type }) => type === "bubble")), [{ type: "bubble", on: false }]);
    await page.reload();
    assert.equal(await (await choice()).getAttribute("aria-checked"), "false");

    // The reminders on a locked screen: without the text until the person asks for it.
    const panel = page.getByRole("dialog", { name: "Painel de controle" });
    await panel.getByRole("tab", { name: "Secretário" }).click();
    const text = panel.getByRole("switch", { name: "Mostrar o texto na tela bloqueada" });
    assert.equal(await text.getAttribute("aria-checked"), "false");
    await text.click();
    assert.equal(await text.getAttribute("aria-checked"), "true");
    assert.deepEqual(await page.evaluate(() => [window.voidDesktop.lockText, window.shellReports.filter(({ type }) => type === "lock-text")]), [true, [{ type: "lock-text", on: true }]]);
  });

  test("PC app · without the local speech pack, as in WebView2: it opens asleep, void wakes it, dorme puts it back, and the page's button lasts one page", { timeout: 60_000 }, async (t) => {
    // The bridge the app really injects, with its IPC replaced.
    const bridge = readFileSync("desktop-app/src-tauri/src/bridge.js", "utf8").replace("__ORIGIN__", "location.origin").replace("__LISTENING__", '"on"').replace("__MINI__", "true").replace("__BUBBLE__", "true");
    const { page, sent, live, talk, finishAudio } = await listeningPage(t, open, { asleep: true, setup: async (page) => {
      await page.addInitScript(() => {
        sessionStorage.setItem("mic-test-pack", "unavailable");
        window.shellReports = [];
        window.__TAURI_INTERNALS__ = { invoke: async (_, { report }) => { window.shellReports.push(report); } };
      });
      await page.addInitScript({ content: bridge });
    } });
    const asleep = () => page.getByText(/diga “VOID”/).first().waitFor();
    const reported = () => page.evaluate(() => window.shellReports.filter(({ type }) => type !== "core"));
    /** The states the mini-VOID was told, in order. */
    const states = () => page.evaluate(() => window.shellReports.filter(({ type }) => type === "core").map(({ mode }) => mode)
      .filter((mode, i, all) => mode !== all[i - 1]));
    await asleep();
    assert.equal(await live(), 1);
    await talk("que horas são");
    assert.deepEqual(sent, [], "asleep, nothing is sent without the name");
    await talk("void que horas são");
    for (let i = 0; i < 50 && !sent.length; i++) await page.waitForTimeout(100);
    assert.deepEqual(sent, ["que horas são"]);
    const starts = await page.evaluate(() => window.inputMock.starts);
    await finishAudio();
    // The recognizer reopens after the reply, and the level meter learns the room again.
    await page.waitForFunction((before) => window.inputMock.starts > before && window.inputMock.live === 1, starts);
    await page.clock.runFor(1_600);
    await talk("pode dormir");
    await asleep();
    assert.equal(sent.length, 1, "the page answers it: the model is not asked");
    assert.equal(await live(), 1, "still waiting for its name");
    assert.deepEqual(await reported(), [], "sleeping is not turning the listening off");
    const seen = await states();
    assert.ok(seen.indexOf("sleep") < seen.indexOf("speak") && seen.includes("listen"), seen.join());
    assert.equal(seen.at(-1), "sleep");
    await page.getByRole("button", { name: "Desligar microfone" }).first().click();
    await page.waitForFunction(() => window.inputMock.live === 0);
    assert.deepEqual(await reported(), [{ type: "listening", on: false }]);
    assert.equal((await states()).at(-1), "off");
    await page.reload();
    await asleep();
    assert.equal(await live(), 1, "as in a browser, the next page waits for void again");
  });
}
