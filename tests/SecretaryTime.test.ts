/** The secretary's dates and hours: Portuguese phrases to instants, recurrence, shifts, sleep. A fixed clock. */
import assert from "node:assert/strict";
import test from "node:test";
import { dayTurn, emptySchedule, mannerAt, momentAt, nightAt, readSchedule, type Schedule, sleepProposal } from "../src/secretary/schedule.js";
import { defaultZone as zone, instant, nextOccurrence, readWhen, type Rule, sayRule, wallClock, type WhenContext } from "../src/secretary/time.js";

/** Saturday, 26 December 2026, 10:00 in Recife. */
const saturday = instant("2026-12-26", 600, zone);
const at = (day: string, hour: number, minute = 0) => instant(day, hour * 60 + minute, zone);
const context = (now = saturday, schedule: Schedule = emptySchedule(zone)): WhenContext => ({ now, zone, early: schedule.early, evening: schedule.evening,
  dayTurn: dayTurn(schedule, wallClock(now, zone).day), asleep: (time) => nightAt(schedule, time) });
const stamp = (time: number) => { const { day, minute } = wallClock(time, zone); return `${day} ${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`; };

test("instants and wall clocks agree, also where the clock changes", () => {
  assert.equal(new Date(at("2026-12-26", 15)).toISOString(), "2026-12-26T18:00:00.000Z");
  assert.equal(stamp(at("2026-12-26", 25)), "2026-12-27 01:00");
  const lisbon = "Europe/Lisbon";
  for (const day of ["2026-03-28", "2026-03-29", "2026-10-24", "2026-10-25"]) assert.deepEqual(wallClock(instant(day, 720, lisbon), lisbon), { day, minute: 720 });
});

test("one-time phrases: the instant and the subject that is left", () => {
  const table: [string, string, string][] = [
    ["de tomar o remédio às 15h", "2026-12-26 15:00", "de tomar o remédio"],
    ["às 15h30 de tomar o remédio", "2026-12-26 15:30", "de tomar o remédio"],
    ["de sair às 15:45", "2026-12-26 15:45", "de sair"],
    ["de ligar às três da tarde", "2026-12-26 15:00", "de ligar"],
    ["de ligar às três e meia da tarde", "2026-12-26 15:30", "de ligar"],
    ["de ligar às 3", "2026-12-26 15:00", "de ligar"],
    ["de ligar às 9", "2026-12-26 21:00", "de ligar"],
    ["de sair às dez pras três da tarde", "2026-12-26 14:50", "de sair"],
    ["de almoçar ao meio-dia e meia", "2026-12-26 12:30", "de almoçar"],
    ["de dormir à meia-noite", "2026-12-27 00:00", "de dormir"],
    ["de dormir hoje à meia-noite", "2026-12-27 00:00", "de dormir"],
    ["às 8 da manhã de ver isso", "2026-12-27 08:00", "de ver isso"],
    ["daqui a 2 horas de beber água", "2026-12-26 12:00", "de beber água"],
    ["daqui a duas horas de beber água", "2026-12-26 12:00", "de beber água"],
    ["daqui a meia hora de tirar o bolo", "2026-12-26 10:30", "de tirar o bolo"],
    ["daqui a uma hora e meia de sair", "2026-12-26 11:30", "de sair"],
    ["daqui a 1h40 de sair", "2026-12-26 11:40", "de sair"],
    ["em 20 minutos de desligar o forno", "2026-12-26 10:20", "de desligar o forno"],
    ["daqui a 3 dias de renovar", "2026-12-29 10:00", "de renovar"],
    ["daqui a 2 semanas às 14h de renovar", "2027-01-09 14:00", "de renovar"],
    ["amanhã de pagar a luz", "2026-12-27 08:00", "de pagar a luz"],
    ["amanhã cedo de pagar a luz", "2026-12-27 08:00", "de pagar a luz"],
    ["amanhã de manhã de pagar a luz", "2026-12-27 08:00", "de pagar a luz"],
    ["hoje à noite de ligar pra minha mãe", "2026-12-26 20:00", "de ligar pra minha mãe"],
    ["depois de amanhã às 9h de levar o carro", "2026-12-28 09:00", "de levar o carro"],
    ["sexta às 18h de comprar pão", "2027-01-01 18:00", "de comprar pão"],
    ["na segunda-feira às 10h de mandar o relatório", "2026-12-28 10:00", "de mandar o relatório"],
    ["sábado às 9h da manhã de lavar o carro", "2027-01-02 09:00", "de lavar o carro"],
    ["sábado às 16h de lavar o carro", "2026-12-26 16:00", "de lavar o carro"],
    ["sexta que vem às 8h de ver isso", "2027-01-01 08:00", "de ver isso"],
    ["dia 10 às 14h de pagar", "2027-01-10 14:00", "de pagar"],
    ["dia 31 às 14h de pagar", "2026-12-31 14:00", "de pagar"],
    ["10 de janeiro às 14h de pagar", "2027-01-10 14:00", "de pagar"],
    ["dia primeiro de fevereiro às 14h de pagar", "2027-02-01 14:00", "de pagar"],
    ["10/01 às 14h de pagar", "2027-01-10 14:00", "de pagar"],
    ["29 de fevereiro às 14h de pagar", "2028-02-29 14:00", "de pagar"],
    ["às 15h de comprar as 3 coisas da lista", "2026-12-26 15:00", "de comprar as 3 coisas da lista"],
    ["de ligar pro cliente às 14 e 30", "2026-12-26 14:30", "de ligar pro cliente"],
    ["que amanhã às 15h tenho dentista", "2026-12-27 15:00", "que tenho dentista"],
    ["de estudar 2 horas amanhã às 19h", "2026-12-27 19:00", "de estudar 2 horas"],
    ["de estudar 2h amanhã", "2026-12-27 08:00", "de estudar 2h"],
    ["reunião amanhã 15h", "2026-12-27 15:00", "reunião"],
    ["daqui a pouco de beber água", "2026-12-26 10:30", "de beber água"],
    ["de comprar 2 pães às 17h", "2026-12-26 17:00", "de comprar 2 pães"],
  ];
  for (const [phrase, when, rest] of table) {
    const read = readWhen(phrase, context());
    assert.equal(read.when?.kind, "once", `${phrase}: ${JSON.stringify(read)}`);
    assert.deepEqual([stamp((read.when as { at: number }).at), read.rest], [when, rest], phrase);
  }
});

test("no time in it, or two readings: nothing is guessed", () => {
  for (const phrase of ["de comprar 3 pães", "de ligar para o João", "de levar as 2 caixas", "de ver o segundo episódio"]) {
    assert.equal(readWhen(phrase, context()).when, undefined, phrase);
  }
  for (const phrase of ["às 15h ou às 16h de ligar", "hoje de ligar", "hoje às 9 da manhã de ligar", "30/02 às 9h de pagar", "às 27h de sair"]) {
    assert.equal(readWhen(phrase, context()).when?.kind, "ask", phrase);
  }
  // 20h: "às 3" would be in the night.
  const late = readWhen("de sair às 3", context(at("2026-12-26", 20))).when;
  assert.ok(late?.kind === "ask");
  assert.deepEqual(late.options.map(({ at: time }) => stamp(time)), ["2026-12-27 03:00", "2026-12-27 15:00"]);
  // 1h, not slept yet: "amanhã" is today or tomorrow.
  const night = readWhen("amanhã às 15h de ligar", context(at("2026-12-27", 1))).when;
  assert.ok(night?.kind === "ask");
  assert.deepEqual(night.options.map(({ at: time }) => stamp(time)), ["2026-12-27 15:00", "2026-12-28 15:00"]);
});

test("recurring phrases, with their next times", () => {
  const next = (rule: Rule, count: number) => { const found: string[] = []; for (let time = saturday; found.length < count;) { const step = nextOccurrence(rule, time, zone); if (step === undefined) break; found.push(stamp(step)); time = step; } return found; };
  const table: [string, string, string[]][] = [
    ["todo dia às 7h de tomar o remédio", "de tomar o remédio", ["2026-12-27 07:00", "2026-12-28 07:00"]],
    ["todo dia útil às 7 de tomar o remédio", "de tomar o remédio", ["2026-12-28 07:00", "2026-12-29 07:00"]],
    ["de segunda a sexta às 7h de treinar", "de treinar", ["2026-12-28 07:00", "2026-12-29 07:00"]],
    ["toda segunda e quarta às 19h de treinar", "de treinar", ["2026-12-28 19:00", "2026-12-30 19:00", "2027-01-04 19:00"]],
    ["de regar as plantas a cada 3 dias às 9h", "de regar as plantas", ["2026-12-29 09:00", "2027-01-01 09:00"]],
    ["todo dia 31 às 9h de pagar o cartão", "de pagar o cartão", ["2026-12-31 09:00", "2027-01-31 09:00", "2027-02-28 09:00", "2027-03-31 09:00"]],
    ["todo dia 5 de maio às 9h de dar parabéns", "de dar parabéns", ["2027-05-05 09:00", "2028-05-05 09:00"]],
    ["todo ano dia 29 de fevereiro às 9h de dar parabéns", "de dar parabéns", ["2027-02-28 09:00", "2028-02-29 09:00"]],
    ["todo dia às 21h até dia 28 de ler", "de ler", ["2026-12-26 21:00", "2026-12-27 21:00", "2026-12-28 21:00"]],
    ["a cada 2 horas de beber água", "de beber água", ["2026-12-26 12:00", "2026-12-26 14:00"]],
  ];
  for (const [phrase, rest, times] of table) {
    const read = readWhen(phrase, context());
    assert.ok(read.when?.kind === "repeat", `${phrase}: ${JSON.stringify(read)}`);
    assert.equal(read.rest, rest, phrase);
    assert.deepEqual(next(read.when.rule, times.length), times, phrase);
    assert.equal(stamp(read.when.at), times[0], phrase);
    assert.ok(sayRule(read.when.rule, "2026-12-26").length > 5);
  }
  assert.equal(readWhen("todo dia às 3 de tomar o remédio", context()).when?.kind, "ask");
  const water = readWhen("a cada 2 horas de beber água", context()).when;
  assert.ok(water?.kind === "repeat");
  assert.equal(stamp(nextOccurrence(water.rule, at("2026-12-26", 22, 30), zone, (time) => { const { minute } = wallClock(time, zone); return minute < 480; })!), "2026-12-27 08:00", "not during the night");
  const medicine = readWhen("de 8 em 8 horas de tomar o antibiótico", context()).when;
  assert.ok(medicine?.kind === "repeat");
  assert.equal(stamp(nextOccurrence(medicine.rule, at("2026-12-26", 22), zone, () => true)!), "2026-12-27 02:00", "a medicine never skips a dose");
});

test("what the user says about their hours", () => {
  const schedule = emptySchedule(zone);
  const read = (text: string, now = saturday, known = schedule) => readSchedule(text, known, now);
  const evening = { start: 14 * 60, end: 22 * 60 };
  assert.deepEqual(read("meu turno mudou para 14h às 22h"), { kind: "week", days: [1, 2, 3, 4, 5], span: evening, whole: true });
  assert.deepEqual(read("Meu turno agora é das 12h às 21h40, de segunda a sexta"), { kind: "week", days: [1, 2, 3, 4, 5], span: { start: 720, end: 1300 }, whole: false });
  assert.deepEqual(read("semana que vem eu trabalho das 14h às 22h"), { kind: "days", span: evening, days: ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"] });
  assert.deepEqual(read("essa semana eu trabalho das duas da tarde às dez da noite", at("2026-12-30", 9)), { kind: "days", span: evening, days: ["2026-12-30", "2026-12-31", "2027-01-01"] });
  assert.equal(read("essa semana eu trabalho das 14h às 22h")?.kind, "help", "Saturday: no weekday left");
  assert.deepEqual(read("sexta eu trabalho das 22h às 6h"), { kind: "days", days: ["2027-01-01"], span: { start: 1320, end: 1800 } });
  assert.deepEqual(read("trabalho das 8 às 5"), { kind: "week", days: [1, 2, 3, 4, 5], span: { start: 480, end: 1020 }, whole: true });
  for (const text of ["amanhã eu folgo", "amanhã é folga", "tô de folga amanhã", "não trabalho amanhã"]) assert.deepEqual(read(text), { kind: "days", days: ["2026-12-27"], span: null }, text);
  assert.deepEqual(read("sexta entro às 6"), { kind: "edge", days: ["2027-01-01"], edge: "start", minute: 360 });
  assert.deepEqual(read("meu trajeto é de ~2h na ida e ~1h40 na volta"), { kind: "commute", go: 120, back: 100 });
  assert.deepEqual(read("trajeto: ida 2 horas, volta uma hora e quarenta"), { kind: "commute", go: 120, back: 100 });
  assert.deepEqual(read("levo 50 minutos pro trabalho"), { kind: "commute", go: 50, back: 50 });
  assert.deepEqual(read("durmo da meia-noite às 8h"), { kind: "sleep", span: { start: 0, end: 480 } });
  assert.deepEqual(read("eu durmo à meia-noite e acordo às 8h"), { kind: "sleep", span: { start: 0, end: 480 } });
  assert.deepEqual(read("levo 2 horas pra ir e 1h40 pra voltar do trabalho"), { kind: "commute", go: 120, back: 100 });
  assert.deepEqual(read("meu sono é das 23h às 7h"), { kind: "sleep", span: { start: -60, end: 420 } });
  assert.deepEqual(read("cedo pra mim é às 9h"), { kind: "word", word: "early", minute: 540 });
  assert.equal(read("quais são os meus horários?")?.kind, "show");
  for (const text of ["o trabalho foi puxado hoje", "eu trabalho com programação", "não trabalho bem com pressão", "amanhã entro às 6 no médico", "que horas o mercado abre?"]) assert.equal(read(text), undefined, text);
});

test("the table of quiet hours, line by line", () => {
  const schedule: Schedule = { ...emptySchedule(zone), week: { 1: { start: 720, end: 1300 }, 5: { start: 1320, end: 1800 } }, commute: { go: 120, back: 100 }, sleep: { start: 0, end: 480 } };
  const free = at("2026-12-28", 9), work = at("2026-12-28", 13), going = at("2026-12-28", 10, 30), asleep = at("2026-12-28", 3);
  const manner = (time: number, kind: "reminder" | "initiative", important = false) => mannerAt(schedule, time, { kind, important }).manner;
  assert.deepEqual([free, work, going, asleep].map((time) => manner(time, "reminder")), ["speak", "notify", "notify", "speak"]);
  assert.deepEqual([free, work, going, asleep].map((time) => manner(time, "reminder", true)), ["speak", "speak", "speak", "speak"]);
  assert.deepEqual([free, work, going, asleep].map((time) => manner(time, "initiative")), ["speak", "notify", "notify", "hold"]);
  assert.equal(mannerAt(schedule, asleep, { kind: "initiative", important: false }).until, at("2026-12-28", 8));
  // The shift of Friday that ends on Saturday at 6h is one shift, and its way back is still away.
  assert.deepEqual(momentAt(schedule, at("2027-01-02", 5)), { moment: "work", until: at("2027-01-02", 7, 40) });
  assert.deepEqual(momentAt({ ...schedule, days: { "2026-12-28": null } }, work), { moment: "free" });
  const quiet: Schedule = { ...schedule, override: { mode: "quiet", until: at("2026-12-28", 9, 30) } };
  assert.deepEqual(mannerAt(quiet, free, { kind: "reminder", important: false }), { manner: "hold", until: at("2026-12-28", 9, 30) });
  assert.equal(mannerAt(quiet, free, { kind: "reminder", important: true }).manner, "speak");
  assert.equal(mannerAt({ ...schedule, override: { mode: "open", until: at("2026-12-28", 23) } }, work, { kind: "reminder", important: false }).manner, "speak");
  // The night after that shift moves, with the same eight hours.
  assert.deepEqual(sleepProposal(schedule, ["2027-01-01"]), [{ day: "2027-01-02", span: { start: 460, end: 940 } }]);
  assert.deepEqual(sleepProposal(schedule, ["2026-12-28"]), []);
  assert.equal(dayTurn(schedule, "2026-12-28"), 480);
  assert.equal(dayTurn(emptySchedule(zone), "2026-12-28"), 240);
});
