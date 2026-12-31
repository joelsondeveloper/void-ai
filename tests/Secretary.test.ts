/**
 * The secretary: phrases, one open question per session, and notices spoken once. The clock is simulated; no model, no
 * network. Everything runs on SQLite and, in CI, on Postgres, where the twenty claims use separate connections.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { capabilities } from "../src/desktop/catalog.js";
import { DesktopStore } from "../src/desktop/DesktopStore.js";
import { grounded, matching, SecretaryService, subject } from "../src/secretary/SecretaryService.js";
import { secretaryLimits, SecretaryStore } from "../src/secretary/SecretaryStore.js";
import { defaultZone as zone, instant, wallClock } from "../src/secretary/time.js";
import type { Database } from "../src/storage/database.js";
import { SqliteDatabase } from "../src/storage/sqlite.js";
import { webAuthSettings } from "../src/web/app.js";
import { createWebHandler } from "../src/web/api.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { postgresSchema, withoutPostgres } from "./support/postgres.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const minute = 60_000, hour = 60 * minute;
const at = (day: string, h: number, m = 0) => instant(day, h * 60 + m, zone);
/** Saturday, 10:00. */
const start = at("2026-12-26", 10);
const stamp = (time: number) => { const { day, minute: m } = wallClock(time, zone); return `${day} ${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };

for (const backend of ["sqlite", "postgres"] as const) {
  const skip = backend === "postgres" && withoutPostgres;
  const check = (name: string, body: (kit: Awaited<ReturnType<typeof setup>>) => Promise<void>) => test(`[${backend}] ${name}`, { skip }, async (t) => body(await setup(t)));

  async function setup(t: TestContext) {
    const opened: { close(): Promise<void> }[] = [];
    t.after(async () => { for (const item of opened) await item.close(); });
    let connect: () => Database;
    if (backend === "sqlite") {
      const file = join(tempDirectory("void-secretary-"), "s.sqlite");
      connect = () => { const db = new SqliteDatabase(file); opened.push(db); return db; };
    } else { const isolated = await postgresSchema(t); connect = () => isolated.connect(); }
    const clock = { now: start };
    const now = () => clock.now;
    const instance = (readOnly = false) => {
      const db = connect(), desktop = new DesktopStore(db, now);
      return { desktop, service: new SecretaryService(new SecretaryStore(db, now, { readOnly }), desktop, now) };
    };
    const { desktop, service } = instance();
    const say = async (message: string, sessionId = "s") => await service.command({ sessionId, message }) ?? "";
    const speak = async (device: string, from = service) => { const claim = await from.claim(device); return claim && (await from.start(claim.token, device))?.text; };
    const next = async () => (await service.store.upcoming()).map(({ dueAt, text }) => `${stamp(dueAt)} ${text}`);
    return { clock, desktop, service, instance, say, speak, next };
  }

  check("a sim heard with no touch cancels nothing and leaves the question open", async ({ service, say, next }) => {
    await say("me lembra de tomar o remédio às 15h");
    await say("cancela o do remédio");
    assert.match(await service.command({ sessionId: "s", message: "sim", handsFree: true }) ?? "", /eu não confirmo/);
    assert.equal((await next()).length, 1);
    assert.equal(await say("sim"), "Cancelado: tomar o remédio.");
  });

  check("a reminder is created at once, said back with its date, listed, and cancelled only with a sim", async ({ say, next }) => {
    assert.match(await say("Me lembra de tomar o remédio às 15h"), /^Certo: hoje, às 15h: tomar o remédio\./);
    assert.match(await say("void, amanhã às 9h me lembra de ligar pra minha mãe"), /amanhã, domingo, às 9h: ligar pra sua mãe/);
    assert.match(await say("cria um lembrete para renovar a carteira dia 10 às 14h"), /domingo, 10 de janeiro de 2027, às 14h: renovar a carteira/);
    assert.match(await say("me lembra todo dia útil às 7 de treinar"), /toda semana, de segunda a sexta, às 7h, começando segunda, 28 de dezembro, às 7h: treinar/);
    assert.deepEqual(await next(), ["2026-12-26 15:00 tomar o remédio", "2026-12-27 09:00 ligar pra minha mãe", "2026-12-28 07:00 treinar", "2027-01-10 14:00 renovar a carteira"]);
    assert.match(await say("o que você vai me lembrar?"), /4 lembretes: tomar o remédio, hoje, às 15h/);
    assert.match(await say("meus lembretes de amanhã"), /1 lembrete para amanhã: ligar pra sua mãe/);
    assert.match(await say("cancela o do remédio"), /^Cancelo "tomar o remédio", de hoje, às 15h\?/);
    assert.equal((await next()).length, 4, "nothing before the sim");
    assert.equal(await say("não"), "Certo, continua marcado.");
    await say("cancela o do remédio");
    assert.equal(await say("sim"), "Cancelado: tomar o remédio.");
    assert.equal(await say("sim"), "", "a second sim is conversation");
    assert.match(await say("muda o lembrete do cachorro para as 8h da manhã"), /Não achei/);
    assert.match(await say("muda o lembrete do treino para as 8h da manhã"), /^Mudei: treinar, toda semana, de segunda a sexta, às 8h/);
    assert.equal((await next())[1], "2026-12-28 08:00 treinar");
  });

  check("a missing or doubtful time is asked, and the answer completes it", async ({ clock, say, next }) => {
    assert.equal(await say("me lembra de pagar a luz"), "Quando eu te lembro de pagar a luz?");
    assert.match(await say("amanhã às 9h"), /amanhã, domingo, às 9h: pagar a luz/);
    clock.now = at("2026-12-26", 20);
    assert.equal(await say("me lembra de sair às 3"), "Às 3h da manhã ou às 15h?");
    assert.match(await say("da tarde"), /amanhã, domingo, às 15h: sair/);
    clock.now = at("2026-12-27", 1);
    assert.match(await say("me lembra amanhã às 16h de ligar"), /domingo ou segunda\?/);
    assert.match(await say("segunda"), /amanhã, segunda, às 16h: ligar/);
    await say("me lembra de comprar pão");
    assert.equal(await say("deixa pra lá"), "Certo, deixei pra lá.");
    await say("me lembra de comprar pão");
    assert.equal(await say("qual é a capital da França"), "", "another subject goes on to the conversation");
    assert.deepEqual(await next(), ["2026-12-27 09:00 pagar a luz", "2026-12-27 15:00 sair", "2026-12-28 16:00 ligar"]);
  });

  check("what is not for the secretary stays with the memory, the Link and the conversation", async ({ say, next }) => {
    for (const text of ["lembra que eu moro em Recife", "lembra que amanhã eu viajo às 9h", "você lembra de mim?", "me lembra como faz um for em Python", "me lembra qual era o filme",
      "timer de 10 minutos", "me acorda às 7", "abre o spotify", "sim", "não", "ok", "pode falar", "cancela o desligamento", "o trabalho foi puxado", "terminei o livro", "passa pro celular",
      "anota aí: gosto de café", "coloca na lista de reprodução foco", "bom dia"]) assert.equal(await say(text), "", text);
    assert.deepEqual(await next(), []);
    assert.match(await say("quando eu chegar em casa me lembra de ligar o forno"), /Lembrete por lugar ainda não funciona/);
  });

  check("one open question per session, shared with the Link: sim answers the last one, without a paired device", async ({ desktop, say, next }) => {
    await say("me lembra de tomar o remédio às 15h");
    await say("cancela o do remédio");
    await desktop.ask("s", { kind: "delete", id: "r", name: "foco" });
    assert.equal(await say("sim"), "", "the Link asked last");
    assert.equal((await next()).length, 1);
    await say("cancela o do remédio");
    assert.equal(await say("sim", "outra-sessao"), "", "another session's sim is not this one's");
    assert.match(await say("sim"), /^Cancelado/);
    // "ok" to an action of the Link waiting for confirmation is not an answer to a notice.
    const { code } = await desktop.createPairingCode();
    const paired = await desktop.pair({ code, name: "PC", platform: "windows", capabilities: [...capabilities] });
    assert.ok("device" in paired);
  });

  check("twenty devices at the same time: exactly one speaks", async ({ clock, say, instance }) => {
    await say("me lembra de tomar o remédio às 15h");
    const services = Array.from({ length: backend === "postgres" ? 20 : 4 }, () => instance().service);
    clock.now = at("2026-12-26", 15);
    const claims = await Promise.all(Array.from({ length: 20 }, (_, index) => services[index % services.length]!.claim(`aparelho-${index}`)));
    const won = claims.filter((claim) => claim !== undefined);
    assert.equal(won.length, 1);
    assert.equal(won[0]!.text, "Lembrete: tomar o remédio.");
  });

  check("a device that dies before speaking gives its turn back; after speaking, nobody repeats", async ({ clock, service, say, speak }) => {
    await say("me lembra de tomar o remédio às 15h");
    assert.equal(await service.claim("aparelho-1"), undefined, "not yet");
    clock.now = at("2026-12-26", 15);
    const first = await service.claim("aparelho-1");
    assert.ok(first);
    clock.now += 30_000;
    assert.equal(await service.claim("aparelho-2"), undefined);
    clock.now += 20_000;
    const second = await service.claim("aparelho-2");
    assert.ok(second, "the lease of 45 s is over");
    assert.equal(await service.start(first.token, "aparelho-1"), undefined, "the old token speaks nothing");
    assert.equal(await service.start(second.token, "aparelho-1"), undefined, "nor does another device with the token");
    assert.equal((await service.start(second.token, "aparelho-2"))?.text, "Lembrete: tomar o remédio.");
    assert.equal((await service.start(second.token, "aparelho-2"))?.text, "Lembrete: tomar o remédio.", "its answer was lost: the same device asks again");
    clock.now += hour;
    assert.equal(await speak("aparelho-3"), undefined);
  });

  check("cancelled or moved elsewhere, even after the claim: it is not spoken", async ({ clock, service, say, speak }) => {
    await say("me lembra de tomar o remédio às 15h");
    clock.now = at("2026-12-26", 15);
    const claim = await service.claim("aparelho-1");
    await say("cancela o do remédio");
    await say("sim");
    assert.equal(await service.start(claim!.token, "aparelho-1"), undefined);
    await say("me lembra de sair às 16h");
    await say("muda o lembrete de sair para as 17h");
    clock.now = at("2026-12-26", 16);
    assert.equal(await speak("aparelho-1"), undefined);
    clock.now = at("2026-12-26", 17);
    assert.equal(await speak("aparelho-1"), "Lembrete: sair.");
  });

  check("late: nobody gave it, and the first device says so, all in one sentence, even days later", async ({ clock, service, say, speak }) => {
    await say("me lembra do dentista às 15h");
    clock.now = at("2026-12-26", 15, 20);
    assert.equal(await speak("aparelho-1"), "Não avisado na hora: dentista, às 15h. Já faz 20 minutos.");
    assert.equal(await speak("aparelho-2"), undefined);
    for (const [index, h] of [16, 17, 18, 19, 20].entries()) await say(`me lembra da coisa ${"klmnp"[index]} às ${h}h`);
    clock.now = at("2026-12-26", 21);
    const text = await speak("aparelho-2");
    assert.match(text!, /^Você tinha 5 lembretes não avisados na hora: coisa k, às 16h; .*coisa p, às 20h\.$/);
    assert.equal(await speak("aparelho-1"), undefined);
    await say("me lembra de regar as plantas às 22h");
    clock.now = at("2026-12-31", 9);
    assert.deepEqual((await service.sync()).notices.map(({ text: said }) => said), ["regar as plantas"]);
    assert.match((await speak("aparelho-1"))!, /^Não avisado na hora: regar as plantas, .*às 22h\. Já faz 4 dias\.$/);
    assert.equal(await speak("aparelho-2"), undefined);
    // Snoozed, it was given before: late, but not as if nobody had said it.
    await say("me lembra de sair às 10h");
    clock.now = at("2026-12-31", 10);
    await speak("aparelho-1");
    await say("adia 10 minutos");
    clock.now = at("2026-12-31", 10, 30);
    assert.equal(await speak("aparelho-1"), "Você tinha um lembrete às 10h: sair. Já faz 30 minutos.");
    await say("feito");
    // Given more than a week late, it still waits for "Feito" on the card and in the panel.
    await say("me lembra de ligar pro contador às 11h");
    clock.now = at("2027-01-10", 15);
    assert.match((await speak("aparelho-1"))!, /^Não avisado na hora: ligar pro contador, .*Já faz 10 dias\.$/);
    assert.equal((await service.sync()).open.length, 1);
    assert.deepEqual((await service.overview()).unanswered.map(({ text: said }) => said), ["ligar pro contador"]);
    clock.now = at("2027-01-18", 15);
    assert.deepEqual((await service.sync()).open, []);
  });

  check("a recurring reminder: only the last one missed counts, and the next one is already waiting", async ({ clock, service, say, speak, next }) => {
    await say("me lembra todo dia às 11h de beber água");
    clock.now = at("2026-12-30", 11, 30);
    assert.equal(await speak("aparelho-1"), "Não avisado na hora: beber água, às 11h. Já faz 30 minutos.");
    assert.deepEqual(await next(), ["2026-12-31 11:00 beber água"]);
    assert.equal(await say("feito"), "Certo, feito por hoje.");
    // Weekly and away for days: said late, and it goes on.
    await say("me lembra toda sexta às 9h de mandar o relatório");
    clock.now = at("2027-01-04", 12);
    assert.match((await speak("aparelho-1"))!, /mandar o relatório/);
    assert.ok((await next()).includes("2027-01-08 09:00 mandar o relatório"));
    // Overdue and not given: only the sync that changes something raises the revision.
    clock.now = at("2027-01-07", 12);
    await service.sync();
    const revisions: number[] = [];
    for (let time = 0; time < 3; time++) revisions.push((await service.sync()).revision);
    assert.equal(new Set(revisions).size, 1, revisions.join());
  });

  check("important: comes back every ten minutes, three times, until there is an answer", async ({ clock, say, speak, next }) => {
    assert.match(await say("me lembra de tomar o antibiótico às 15h, é importante"), /insisto até você responder/);
    clock.now = at("2026-12-26", 15);
    assert.equal(await speak("a-aparelho"), "Lembrete: tomar o antibiótico.");
    clock.now += 9 * minute;
    assert.equal(await speak("a-aparelho"), undefined);
    for (let time = 1; time <= secretaryLimits.insistTimes; time++) {
      clock.now = at("2026-12-26", 15, 10 * time);
      assert.equal(await speak(`aparelho-${time}`), "De novo, porque é importante: tomar o antibiótico.");
    }
    clock.now += hour;
    assert.equal(await speak("a-aparelho"), undefined, "three times, no more");
    await say("me lembra de desligar o forno às 18h");
    assert.match(await say("é importante"), /insisto/);
    clock.now = at("2026-12-26", 18);
    await speak("a-aparelho");
    assert.equal(await say("já fiz"), "Certo, feito.");
    assert.deepEqual(await next(), [], "answered: nothing else comes");
  });

  check("told: two devices without internet give the same important notice; it is said once and insists once", async ({ clock, instance, service, say, next }) => {
    await say("me lembra de tomar o antibiótico às 15h, é importante");
    const [key] = (await service.store.upcoming()).map((notice) => notice.key);
    clock.now = at("2026-12-26", 15, 3);
    const other = instance().service;
    const changed = await Promise.all([service.store.told([key!], at("2026-12-26", 15), "link-a"), other.store.told([key!], at("2026-12-26", 15), "link-b")]);
    assert.deepEqual(changed.sort(), [0, 1]);
    assert.deepEqual(await next(), ["2026-12-26 15:13 tomar o antibiótico"]);
    assert.equal(await say("feito"), "Certo, feito.");
    assert.deepEqual(await next(), []);
  });

  check("told: a recurring one given without internet, now or before the table had it, and the time nobody gave is still said", async ({ clock, instance, service, say, speak, next }) => {
    await say("me lembra todo dia às 15h de beber água");
    const [first, second] = (await service.sync(true)).notices.map(({ key }) => key);
    // The phone gave today's, and says so a day later: tomorrow's, which nobody gave, is not skipped.
    clock.now = at("2026-12-27", 15, 20);
    assert.equal(await service.store.told([first!], at("2026-12-26", 15), "link-a"), 1);
    assert.equal(await speak("aparelho-1"), "Não avisado na hora: beber água, às 15h. Já faz 20 minutos.");
    assert.equal(await service.store.told([second!], at("2026-12-27", 15), "link-a"), 0);
    assert.deepEqual(await next(), ["2026-12-28 15:00 beber água"]);
    // Two in a row, by two devices at once: each counts once, and the next one is waiting.
    const keys = (await service.sync(true)).notices.map(({ key }) => key);
    clock.now = at("2026-12-29", 15, 3);
    const other = instance().service;
    const changed = await Promise.all([service, other].map((one, index) => one.store.told(keys, at("2026-12-29", 15), `link-${index}`)));
    assert.deepEqual([keys.length, changed.sort()], [2, [0, 2]]);
    assert.equal(await speak("aparelho-1"), undefined);
    assert.deepEqual(await next(), ["2026-12-30 15:00 beber água"]);
  });

  check("important and recurring: one answer is for every ring of that time, and for no other time", async ({ clock, service, say, speak, next }) => {
    await say("me lembra todo dia às 15h de tomar o remédio, é importante");
    const rings = async (day: string) => {
      for (const m of [0, 10, 20]) { clock.now = at(day, 15, m); assert.ok(await speak("aparelho-1"), `${day} 15:${m}`); }
      return (await service.sync()).open.filter((key) => key.split(":")[2] === String(at(day, 15))).sort();
    };
    const open = async () => (await service.sync()).open.length;
    const panel = async () => (await service.overview()).unanswered.length;
    // Nobody answered the first day: it stays, whatever is said of the next ones.
    assert.equal((await rings("2026-12-26")).length, 3);
    clock.now = at("2026-12-26", 16);
    await speak("aparelho-1");
    const left = await open();
    // "Feito" on the last ring.
    const second = await rings("2026-12-27");
    assert.equal(second.length, 3);
    assert.equal(await service.answer(second[2]!, "done", 10), 1);
    assert.deepEqual([await open(), await panel(), await next()], [left, left, ["2026-12-28 15:00 tomar o remédio"]]);
    // "Adiar" for every ring, oldest first, as the phone does: one return, ten minutes after the press.
    const third = await rings("2026-12-28"), pressed = clock.now;
    const taken: number[] = [];
    for (const key of third) taken.push(await service.answer(key, "snoozed", 10, pressed));
    assert.deepEqual(taken, [1, 0, 0]);
    assert.deepEqual([await open(), await next()], [left, ["2026-12-28 15:30 tomar o remédio", "2026-12-29 15:00 tomar o remédio"]]);
    clock.now = at("2026-12-28", 15, 30);
    assert.ok(await speak("aparelho-1"));
    // By voice, too.
    await say("feito");
    assert.deepEqual([await open(), await next()], [left, ["2026-12-29 15:00 tomar o remédio"]]);
  });

  check("adia: the last notice, with whatever was said together with it", async ({ clock, service, say, speak, next }) => {
    assert.equal(await say("adia 15 minutos"), "Não há aviso recente para adiar.");
    await say("me lembra de sair às 15h");
    clock.now = at("2026-12-26", 15);
    await speak("aparelho-1");
    assert.match(await say("adia 15 minutos"), /^Adiado: sair, hoje, às 15h15/);
    clock.now = at("2026-12-26", 15, 15);
    assert.equal(await speak("aparelho-2"), "Lembrete: sair.");
    assert.match(await say("me lembra de novo à noite"), /^Adiado: sair, hoje, às 20h/);
    clock.now = at("2026-12-26", 20);
    await speak("aparelho-1");
    await say("adia");
    assert.deepEqual(await next(), ["2026-12-26 20:10 sair"]);
    clock.now += 10 * minute;
    const claim = await service.claim("aparelho-1");
    await service.start(claim!.token, "aparelho-1");
    assert.equal(await service.answer(claim!.keys[0]!, "done", 10), 1);
    assert.equal(await service.answer(claim!.keys[0]!, "done", 10), 0, "once");
  });

  check("hours by voice: shift, exceptions, commute, sleep, and how each hour is announced", async ({ clock, service, say }) => {
    assert.equal(await say("meu turno mudou para 12h às 21h40, de segunda a sexta"), "Certo, seu turno agora é das 12h às 21h40, de segunda a sexta.");
    assert.equal(await say("meu trajeto é de 2 horas na ida e 1h40 na volta"), "Certo, trajeto de 2h na ida e 1h40 na volta.");
    assert.equal(await say("durmo da meia-noite às 8h"), "Certo, seu sono é das 0h às 8h.");
    assert.match(await say("quais são os meus horários?"), /Turno: de segunda a sexta, das 12h às 21h40\. Trajeto: 2h na ida e 1h40 na volta\. Sono: das 0h às 8h\./);
    assert.match(await say("me lembra segunda às 13h de ligar pro banco"), /eu só notifico, sem falar/);
    assert.match(await say("me lembra segunda às 14h de tomar o remédio, é importante"), /insisto/);
    clock.now = at("2026-12-28", 13);
    assert.equal(await service.claim("aparelho-3", ["speak"]), undefined, "it cannot notify, so it does not take the notice");
    assert.equal((await service.claim("aparelho-1", ["notify"]))?.manner, "notify");
    clock.now = at("2026-12-28", 14);
    const both = await service.claim("aparelho-1");
    assert.deepEqual([both?.manner, both?.text, both?.more], ["speak", "Lembrete: tomar o remédio.", true]);
    // A night shift cuts the sleep: proposed, and kept only with a sim.
    assert.match(await say("sexta eu trabalho das 22h às 6h"), /Certo: sexta, 1 de janeiro de 2027, você trabalha das 22h às 6h do dia seguinte\. Isso invade o seu sono\. Ajusto para das 7h40 às 15h40\?/);
    assert.equal((await service.store.schedule()).sleepDays["2027-01-02"], undefined);
    assert.equal(await say("sim"), "Certo, ajustei o seu sono.");
    assert.deepEqual((await service.store.schedule()).sleepDays["2027-01-02"], { start: 460, end: 940 });
    assert.equal(await say("amanhã eu folgo"), "Certo, folga: amanhã, terça.");
    assert.equal((await service.store.schedule()).days["2026-12-29"], null);
    assert.match(await say("quarta entro às 14h"), /quarta, 30 de dezembro, você trabalha das 14h às 21h40/);
    assert.match(await say("meu turno mudou para 14h às 22h"), /das 14h às 22h, de segunda a sexta/);
    const { week, days } = await service.store.schedule();
    assert.deepEqual([week[1], days], [{ start: 840, end: 1320 }, { "2026-12-29": null }], "the new pattern replaces the exceptions; the day off stays");
  });

  check("não perturbe holds, and what was held comes out in one notice", async ({ clock, service, say, speak }) => {
    await say("me lembra de regar as plantas às 15h");
    await say("me lembra de ligar pro João às 16h");
    await say("me lembra de tomar o remédio às 17h, é importante");
    assert.match(await say("não perturbe até as 18h"), /fico quieto até às 18h/);
    clock.now = at("2026-12-26", 16, 30);
    assert.equal(await speak("aparelho-1"), undefined);
    assert.deepEqual((await service.sync()).notices.map(({ at: time }) => stamp(time)), ["2026-12-26 18:00", "2026-12-26 18:00", "2026-12-26 17:00"]);
    clock.now = at("2026-12-26", 17);
    assert.equal(await speak("aparelho-1"), "Lembrete: tomar o remédio.");
    await say("feito");
    assert.equal(await say("pode falar"), "Certo, voltei a falar.");
    assert.match((await speak("aparelho-1"))!, /^Você tinha 2 lembretes não avisados na hora: regar as plantas, às 15h; ligar pro João, às 16h\.$/);
  });

  check("não perturbe por 2 horas is a length, not 14h", async ({ service, say }) => {
    await say("não perturbe por 2 horas");
    assert.equal(stamp((await service.store.schedule()).override!.until), "2026-12-26 12:00");
    assert.match(await say("me faz um lembrete pra amanhã às 10 da manhã: reunião com o contador"), /amanhã, domingo, às 10h: reunião com o contador/);
    assert.match(await say("cria um lembrete"), /^Lembrar do quê, e quando\?/);
    assert.equal(await say("cancela o lembrete do Remédio"), "Não achei lembrete com \"Remédio\".");
  });

  check("tasks: add, deadline, priority, finish, remove with a sim", async ({ say }) => {
    assert.equal(await say("o que falta?"), "Não falta nada: a sua lista está vazia.");
    assert.equal(await say("Anota na lista: comprar pão"), "Anotado na lista: comprar pão.");
    assert.equal(await say("coloca pagar a luz até sexta na minha lista"), "Anotado na lista: pagar a luz, até sexta, 1 de janeiro de 2027.");
    assert.equal(await say("a prioridade de hoje é revisar o contrato"), "Certo, a prioridade de hoje é revisar o contrato.");
    assert.equal(await say("o que falta?"), "Faltam 3 tarefas: revisar o contrato (prioridade de hoje); pagar a luz (até sexta, 1 de janeiro de 2027); comprar pão.");
    assert.equal(await say("terminei o contrato"), "Feito: revisar o contrato. Faltam 2 tarefas.");
    assert.equal(await say("tira comprar pão da lista"), "Tiro \"comprar pão\" da lista?");
    assert.equal(await say("sim"), "Tirei da lista: comprar pão.");
    assert.equal(await say("minhas tarefas"), "Falta 1 tarefa: pagar a luz (até sexta, 1 de janeiro de 2027).");
  });

  check("a preview neither writes nor speaks, whatever its copy of the database has", async ({ clock, service, say, instance }) => {
    await say("me lembra de tomar o remédio às 15h");
    const preview = instance(true).service;
    clock.now = at("2026-12-26", 15);
    assert.equal(await preview.claim("aparelho-1"), undefined);
    const synced = await preview.sync();
    assert.deepEqual([synced.enabled, synced.notices], [false, []]);
    for (const text of ["me lembra de sair às 18h", "me lembra de sair", "meu turno mudou para 14h às 22h", "anota na lista: pão"]) {
      assert.match((await preview.command({ sessionId: "p", message: text }))!, /^Esta é uma prévia/, text);
    }
    assert.equal(await preview.store.sweep(), 0);
    assert.equal((await service.store.upcoming()).length, 1);
    assert.ok(await service.claim("aparelho-1"), "production still has it");
  });

  check("the daily cleanup keeps what is active", async ({ clock, service, say, speak, next }) => {
    await say("me lembra de sair às 15h");
    await say("me lembra todo ano dia 5 de maio às 9h de dar parabéns");
    clock.now = at("2026-12-26", 15);
    await speak("aparelho-1");
    await say("feito");
    clock.now += 91 * 24 * hour;
    assert.ok(await service.store.sweep() >= 2);
    assert.deepEqual(await next(), ["2027-05-05 09:00 dar parabéns"]);
  });

  check("the model's tool only repeats the user's numbers, and not after reading outside text", async ({ service, next }) => {
    const run = async (message: string, request: string, untrusted = false) =>
      service.tools({ sessionId: "s", message, untrusted: () => untrusted })[0]?.run({ request }, new AbortController().signal);
    assert.equal(service.tools({ sessionId: "s", message: "conta uma piada" }).length, 0, "not offered for nothing");
    const message = "tenho consulta às três da tarde e não posso esquecer";
    assert.match((await run(message, "me lembra da consulta às 15h"))!, /^Certo: hoje, às 15h: consulta/);
    assert.match((await run(message, "me lembra da consulta às 16h"))!, /^Recusado: há número/);
    assert.match((await run(message, "me lembra da consulta às 15h", true))!, /^Recusado: este turno leu texto de fora/);
    assert.match((await run("cancela o lembrete da consulta", "cancela o lembrete da consulta"))!, /^Cancelo "consulta"/);
    assert.match((await run("cancela o lembrete da consulta", "sim"))!, /^Recusado: o sim ou o não é do usuário/);
    assert.equal((await next()).length, 1);
  });
}

test("subjects, matches and numbers", () => {
  assert.deepEqual(subject(" de tomar o remédio, é importante!"), { text: "tomar o remédio", important: true });
  assert.deepEqual(subject("de ler o documento importante"), { text: "ler o documento importante", important: false });
  assert.deepEqual(matching(["tomar o remédio", "comprar remédio do gato"], (text) => text, "remédio do gato"), ["comprar remédio do gato"]);
  assert.equal(grounded("me lembra às 7h30", "me lembra às sete e meia"), true);
  assert.equal(grounded("me lembra dia 12", "me lembra amanhã"), false);
});

const site = "void.example";
function host(t: TestContext, readOnly = false, auth = false) {
  const clock = { now: start };
  const runtime = createWebRuntime({ filename: join(tempDirectory("void-secretary-api-"), "web.sqlite"), mockDelay: 0, periodicPurge: false, secretary: { now: () => clock.now, readOnly } });
  t.after(() => runtime.close());
  const settings = auth ? webAuthSettings({ VOID_HOSTED: "1", VOID_AUTH_PASSWORD_HASH: "scrypt:15:8:1:AAAAAAAAAAAAAAAAAAAAAA:" + "A".repeat(43), VOID_SESSION_SECRET: "x".repeat(40) } as unknown as NodeJS.ProcessEnv) : undefined;
  const handler = createWebHandler(runtime, { hosted: true, auth: settings });
  const post = (path: string, payload: object, origin = "https://" + site) => handler(new Request(`https://${site}/api/${path}`, { method: "POST",
    headers: { host: site, origin, "content-type": "application/json" }, body: JSON.stringify(payload) }));
  return { clock, runtime, handler, post };
}

test("the API: a page syncs, claims, starts and answers; bad input and other origins are refused", async (t) => {
  const { clock, runtime, handler, post } = host(t);
  // Without any paired device: the message reaches the secretary through the conversation itself.
  const session = await (await post("sessions", {})).json() as { id: string };
  assert.equal((await post(`sessions/${session.id}/messages`, { id: "0f7f2f5e-1d1c-4a83-9d5c-1f6f0a4b7c11", message: "me lembra de tomar o remédio às 15h", effort: "auto" })).status, 202);
  for (let wait = 0; wait < 200 && !(await runtime.secretary.store.upcoming()).length; wait++) await new Promise((resolve) => { setTimeout(resolve, 10); });
  const synced = await (await post("secretary/sync", {})).json() as { enabled: boolean; now: number; notices: { at: number; text: string }[] };
  assert.deepEqual([synced.enabled, synced.now, synced.notices.map(({ text }) => text)], [true, start, ["tomar o remédio"]]);
  clock.now = at("2026-12-26", 15);
  const { claim } = await (await post("secretary/claim", { device: "navegador-1" })).json() as { claim: { token: string; keys: string[] } };
  assert.deepEqual(await (await post("secretary/claim", { device: "navegador-2" })).json(), { claim: null });
  const { speak } = await (await post("secretary/start", { device: "navegador-1", token: claim.token })).json() as { speak: { text: string } };
  assert.equal(speak.text, "Lembrete: tomar o remédio.");
  assert.deepEqual((await (await post("secretary/sync", {})).json() as { open: string[] }).open, claim.keys, "said, and still open");
  // The audio is only for the device that started it, and never of a text the page sends. No voice is set up here.
  assert.equal((await post("secretary/speech", { device: "navegador-2", token: claim.token })).status, 404);
  assert.equal((await post("secretary/speech", { device: "navegador-1", token: claim.token, text: "outra coisa" })).status, 400);
  assert.equal((await post("secretary/speech", { device: "navegador-1", token: claim.token })).status, 503);
  assert.deepEqual(await (await post("secretary/answer", { key: claim.keys[0], answer: "done" })).json(), { ok: true });
  const overview = await (await handler(new Request(`https://${site}/api/secretary`, { headers: { host: site } }))).json() as { reminders: unknown[] };
  assert.deepEqual(overview.reminders, []);
  await runtime.secretary.store.addTask({ title: "comprar pão" });
  const read = async () => await (await handler(new Request(`https://${site}/api/secretary`, { headers: { host: site } }))).json() as
    { quiet: string | null; tasks: { id: string }[]; reminders: { id: string; text: string; when: string }[] };
  assert.deepEqual(await (await post("secretary/tasks", { id: (await read()).tasks[0]!.id, status: "done" })).json(), { ok: true });
  await runtime.secretary.command({ sessionId: "p", message: "me lembra de ligar pra minha mãe às 18h" });
  assert.deepEqual((await read()).reminders.map(({ text, when }) => [text, when]), [["ligar pra sua mãe", "hoje, às 18h"]]);
  assert.match((await (await post("secretary/quiet", { on: true })).json() as { text: string }).text, /^Certo, fico quieto até/);
  assert.ok((await read()).quiet);
  await post("secretary/quiet", { on: false });
  assert.equal((await read()).quiet, null);
  assert.deepEqual(await (await post("secretary/reminders", { id: (await read()).reminders[0]!.id, action: "cancel" })).json(), { ok: true });
  assert.deepEqual([(await read()).reminders, (await read()).tasks], [[], []]);
  for (const [path, payload] of [["tasks", { id: "x", status: "done" }], ["quiet", { on: "sim" }], ["reminders", { id: claim.keys[0] }], ["claim", {}], ["claim", { device: "x" }], ["claim", { device: "navegador-1", can: [] }], ["claim", { device: "navegador-1", can: ["hold"] }], ["start", { device: "navegador-1", token: "curto" }], ["answer", { key: "plano:1", answer: "done" }],
    ["answer", { key: claim.keys[0], answer: "snoozed", minutes: 0 }], ["sync", { text: "fale isto" }]] as const) assert.equal((await post(`secretary/${path}`, payload)).status, 400, path);
  assert.equal((await post("secretary/outra", {})).status, 404);
  assert.equal((await post("secretary/sync", {}, "https://evil.example")).status, 403);
});

test("the API asks for the login, and a preview says it is off", async (t) => {
  assert.equal((await host(t, false, true).post("secretary/sync", {})).status, 401);
  const { post } = host(t, true);
  assert.equal((await (await post("secretary/sync", {})).json() as { enabled: boolean }).enabled, false);
  assert.deepEqual(await (await post("secretary/claim", { device: "navegador-1" })).json(), { claim: null });
});
