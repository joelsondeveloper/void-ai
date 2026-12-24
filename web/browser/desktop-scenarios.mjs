import { listeningPage } from "./voice-listening-scenarios.mjs";

/** The page inside the PC app (desktop-app/): the shell the app injects, and the tray mode, where the page is hidden. */
export function desktopTests(test, open, assert) {
  test("PC app · hidden in the tray, VOID wakes, answers and obeys the listening switch", { timeout: 60_000 }, async (t) => {
    const { page, sent, live, talk, finishAudio } = await listeningPage(t, open, { asleep: true, setup: () => {
      window.shellReports = [];
      window.voidDesktop = { listening: true, report: (report) => { window.shellReports.push(report); } };
    } });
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
}
