// The secretary on the page (docs/research/secretary.md, phase 1B): two real browsers, one reminder, one voice. The
// reminder goes straight to the server's database, already due, so nothing here waits for a clock.
import { join } from "node:path";
import { SecretaryStore } from "../../src/secretary/SecretaryStore.ts";
import { wallClock } from "../../src/secretary/time.ts";
import { SqliteDatabase } from "../../src/storage/sqlite.ts";
import { axe } from "./hud-scenarios.mjs";

const speechMock = (page) => page.addInitScript(() => {
  window.said = [];
  const engine = new EventTarget();
  engine.getVoices = () => [{ name: "Daniel", lang: "pt-BR", voiceURI: "daniel", localService: true }];
  engine.speak = (utterance) => { window.said.push(utterance.text); utterance.onstart?.(); setTimeout(() => utterance.onend?.(), 50); };
  engine.cancel = () => {};
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
});
const size = { width: 1280, height: 800 };

export function secretaryTests(test, { open, assert, captures, database }) {
  const remind = async (t, text) => {
    const db = new SqliteDatabase(database());
    const store = new SecretaryStore(db);
    const made = await store.createReminder({ text, at: Date.now() - 1_000, zone: "America/Recife", important: false });
    // Whatever happens here, the other scenarios of this server see no notice.
    t.after(async () => { await store.cancelReminders([made.id]); await db.close(); });
    return store;
  };
  const notice = (page) => page.getByRole("region", { name: "Aviso do secretário" });

  test("secretary · two browsers open: one speaks, the other stays quiet, and Feito ends it", { timeout: 45_000 }, async (t) => {
    const pages = [await open(t, size, speechMock), await open(t, size, speechMock)];
    for (const page of pages) await page.locator(".focus-brand").click();
    const store = await remind(t, "tomar o remédio");
    await Promise.all(pages.map((page) => page.evaluate(() => { window.dispatchEvent(new Event("focus")); })));
    const said = async () => (await Promise.all(pages.map((page) => page.evaluate(() => window.said)))).flat();
    await Promise.race(pages.map((page) => notice(page).waitFor()));
    await pages[0].waitForTimeout(1_500);
    assert.deepEqual(await said(), ["Lembrete: tomar o remédio."]);
    const shown = await Promise.all(pages.map((page) => notice(page).count()));
    assert.deepEqual([...shown].sort(), [0, 1], "only who spoke shows it");
    const winner = pages[shown.indexOf(1)];
    if (captures) await winner.screenshot({ path: join(captures, "secretary-card.png") });
    await notice(winner).getByRole("button", { name: "Feito" }).click();
    await notice(winner).waitFor({ state: "detached" });
    assert.deepEqual(await store.reminders(), []);
    assert.equal((await said()).length, 1);
  });

  test("secretary · a page the browser keeps silent takes nothing: it shows a card, and Ouvir speaks", { timeout: 45_000 }, async (t) => {
    const store = await remind(t, "ligar para o banco");
    const page = await open(t, { width: 390, height: 844 }, async (page) => {
      await speechMock(page);
      // Playwright runs its own reads as user gestures; here only a real press counts, as in a browser.
      await page.addInitScript(() => {
        const activation = { hasBeenActive: false };
        Object.defineProperty(navigator, "userActivation", { configurable: true, value: activation });
        window.addEventListener("pointerdown", () => { activation.hasBeenActive = true; }, true);
      });
    });
    await notice(page).getByText("Lembrete: ligar para o banco.").waitFor();
    assert.deepEqual(await page.evaluate(() => window.said), []);
    assert.equal((await store.upcoming())[0].status, "pending", "another device may still say it");
    assert.deepEqual(await axe(page, ".secretary-card"), []);
    if (captures) await page.screenshot({ path: join(captures, "secretary-silent-phone.png") });
    await notice(page).getByRole("button", { name: "Ouvir" }).click();
    await page.waitForFunction(() => window.said.length === 1);
    assert.equal(await notice(page).getByRole("button", { name: "Ouvir" }).count(), 0);
    await notice(page).getByRole("button", { name: "Dispensar" }).click();
    await notice(page).waitFor({ state: "detached" });
  });

  test("secretary · at work, the page without permission leaves the notice to the one that notifies", { timeout: 45_000 }, async (t) => {
    const allowed = (permission) => async (page) => {
      await speechMock(page);
      await page.addInitScript((permission) => {
        window.notified = [];
        window.Notification = class { static permission = permission; constructor(_title, { body, tag }) { window.notified.push(body + (tag ?? "")); setTimeout(() => this.onshow?.(), 10); } close() {} };
      }, permission);
    };
    const pages = [await open(t, size, allowed("default")), await open(t, size, allowed("granted"))];
    const db = new SqliteDatabase(database());
    // The other scenarios of this server have no hours.
    t.after(async () => { await db.run("DELETE FROM secretary_schedule"); await db.close(); });
    const schedule = new SecretaryStore(db), { day } = wallClock(Date.now(), (await schedule.schedule()).zone);
    await schedule.setDays("day", [{ key: day, span: { start: 0, end: 1440 } }]);
    const store = await remind(t, "ligar para o banco");
    // The one without permission is in use and asks first.
    await pages[0].locator(".focus-brand").click();
    await pages[0].evaluate(() => { window.dispatchEvent(new Event("focus")); });
    await notice(pages[0]).waitFor();
    assert.equal((await store.upcoming())[0].status, "pending");
    await pages[1].evaluate(() => { window.dispatchEvent(new Event("focus")); });
    await pages[1].waitForFunction(() => window.notified.length === 1);
    await notice(pages[1]).waitFor();
    assert.deepEqual(await pages[1].evaluate(() => window.notified), ["Lembrete: ligar para o banco."], "no tag: a second notice does not replace it");
    assert.deepEqual(await Promise.all(pages.map((page) => page.evaluate(() => [window.notified.length, window.said.length]))), [[0, 0], [1, 0]]);
    await pages[0].evaluate(() => { window.dispatchEvent(new Event("focus")); });
    await notice(pages[0]).waitFor({ state: "detached" });
  });

  test("secretary · the panel lists, cancels after a second click and turns Não perturbe on and off", { timeout: 45_000 }, async (t) => {
    const db = new SqliteDatabase(database());
    t.after(() => db.close());
    const store = new SecretaryStore(db);
    await store.createReminder({ text: "renovar a carteira", at: Date.now() + 86_400_000, zone: "America/Recife", important: true });
    await store.addTask({ title: "comprar pão" });
    const page = await open(t, size);
    await page.getByRole("button", { name: "Abrir workspace" }).click();
    await page.getByRole("group", { name: "Painéis" }).getByRole("button", { name: "Configurações" }).click();
    const panel = page.getByRole("dialog", { name: "Painel de controle" });
    await panel.getByRole("tab", { name: "Secretário" }).click();
    await panel.getByText("renovar a carteira").waitFor();
    if (captures) await page.screenshot({ path: join(captures, "secretary-panel.png") });
    await panel.getByRole("button", { name: "Cancelar renovar a carteira" }).click();
    assert.equal((await store.reminders()).length, 1, "the first click only asks");
    await panel.getByRole("button", { name: "Confirmar o cancelamento de renovar a carteira" }).click();
    await panel.getByText("Lembrete cancelado.").waitFor();
    await panel.getByRole("button", { name: "Concluir comprar pão" }).click();
    await panel.getByText("Tarefa concluída.").waitFor();
    const quiet = panel.getByRole("switch", { name: "Não perturbe" });
    await quiet.click();
    await panel.getByText(/^Certo, fico quieto até/).waitFor();
    assert.equal(await quiet.isChecked(), true);
    await quiet.click();
    await panel.getByText("Certo, voltei a falar.").waitFor();
    assert.deepEqual([(await store.reminders()).length, (await store.tasks()).length, (await store.schedule()).override], [0, 0, null]);
  });
}
