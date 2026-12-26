/**
 * The user's hours: a weekly pattern of shifts with exceptions by date, the commute, the sleep and "não perturbe".
 * Everything here is pure; SecretaryStore keeps it. Times are minutes of the user's day.
 */
import { addDays, clockFrom, clockPattern, dayIn, type Day, durationFrom, durationPattern, flat, instant, joinWords, minuteMs,
  sayDay, sayMinute, sayWeekdays, wallClock, weekday, weekdaysIn, weekStart } from "./time.js";

/** `end` past 1440 is a shift that crosses midnight: it belongs to the day it starts. */
export interface Span { start: number; end: number }

export interface Schedule {
  zone: string;
  /** The shift of each weekday (0 is Sunday). Absent: does not work. */
  week: Partial<Record<number, Span>>;
  /** Exceptions: another shift that day, or null for a day off. */
  days: Record<Day, Span | null>;
  commute: { go: number; back: number };
  /** The night that ends on a day; `start` is negative when it begins the evening before. */
  sleep: Span | null;
  sleepWeek: Partial<Record<number, Span>>;
  sleepDays: Record<Day, Span>;
  /** What "cedo" and "à noite" mean. */
  early: number;
  evening: number;
  /** Said by the user, over the hours: "não perturbe até as 18h" (quiet) or "pode falar" (open). */
  override: { mode: "quiet" | "open"; until: number } | null;
}

export const emptySchedule = (zone: string): Schedule => ({ zone, week: {}, days: {}, commute: { go: 0, back: 0 }, sleep: null, sleepWeek: {},
  sleepDays: {}, early: 8 * 60, evening: 20 * 60, override: null });

export type Moment = "free" | "work" | "sleep";
export type Manner = "speak" | "notify" | "hold";

export const shiftOf = (schedule: Schedule, day: Day): Span | undefined =>
  day in schedule.days ? schedule.days[day] ?? undefined : schedule.week[weekday(day)];
export const sleepOf = (schedule: Schedule, day: Day): Span | undefined =>
  schedule.sleepDays[day] ?? schedule.sleepWeek[weekday(day)] ?? schedule.sleep ?? undefined;
/** The shift with the way there and back. */
const away = (schedule: Schedule, day: Day): Span | undefined => {
  const shift = shiftOf(schedule, day);
  return shift && { start: shift.start - schedule.commute.go, end: shift.end + schedule.commute.back };
};

/** What the user is doing at an instant, and when it ends. Work wins over sleep: a shift cuts the night. */
export function momentAt(schedule: Schedule, at: number): { moment: Moment; until?: number } {
  const { day } = wallClock(at, schedule.zone);
  const inside = (spans: (day: Day) => Span | undefined) => {
    for (const near of [addDays(day, -1), day, addDays(day, 1)]) {
      const span = spans(near);
      if (!span) continue;
      const end = instant(near, span.end, schedule.zone);
      if (at >= instant(near, span.start, schedule.zone) && at < end) return end;
    }
    return undefined;
  };
  const work = inside((near) => away(schedule, near));
  if (work !== undefined) return { moment: "work", until: work };
  const sleep = inside((near) => sleepOf(schedule, near));
  return sleep === undefined ? { moment: "free" } : { moment: "sleep", until: sleep };
}

/** When the user's day turns: when they wake up, or 4h without a configured sleep. */
export function dayTurn(schedule: Schedule, day: Day): number {
  const end = sleepOf(schedule, day)?.end;
  return end !== undefined && end > 0 && end <= 14 * 60 ? end : 4 * 60;
}

/** Whether a time without "da manhã" is likely a mistake: inside the sleep, or before 6h when none is configured. */
export const nightAt = (schedule: Schedule, at: number): boolean => {
  const { day, minute } = wallClock(at, schedule.zone);
  return sleepOf(schedule, day) ? momentAt(schedule, at).moment === "sleep" : minute < 6 * 60;
};

export type NoticeKind = "reminder" | "initiative";

/** How a notice reaches the user at an instant. "hold": it waits until `until`. */
export function mannerAt(schedule: Schedule, at: number, notice: { kind: NoticeKind; important: boolean }): { manner: Manner; until?: number } {
  if (notice.important) return { manner: "speak" };
  const { override } = schedule;
  if (override && at < override.until) return override.mode === "quiet" ? { manner: "hold", until: override.until } : { manner: "speak" };
  const { moment, until } = momentAt(schedule, at);
  if (moment === "work") return { manner: "notify" };
  if (moment === "sleep" && notice.kind === "initiative") return { manner: "hold", ...(until === undefined ? {} : { until }) };
  return { manner: "speak" };
}

// --- Reading what the user says about their hours ------------------------------------------------------------------

export type ScheduleChange =
  | { kind: "week"; days: number[]; span: Span; whole: boolean }
  | { kind: "days"; days: Day[]; span: Span | null }
  | { kind: "edge"; days: Day[]; weekly?: number[]; edge: "start" | "end"; minute: number }
  | { kind: "commute"; go?: number; back?: number }
  | { kind: "sleep"; span: Span }
  | { kind: "word"; word: "early" | "evening"; minute: number }
  | { kind: "show" }
  | { kind: "help"; text: string };

const range = new RegExp(`(?<![a-z0-9])(?:(?:das|da|de|entre)\\s+(?:as\\s+)?)?${clockPattern}\\s*(?:as|a|ate as|ate a|ate|e|-)\\s+${clockPattern}`);

/** "das 14h às 22h". A shift "das 8 às 5" ends at 17h; one "das 22h às 6h" ends the next day. */
function spanIn(text: string): (Span & { index: number; length: number }) | undefined {
  const match = range.exec(text);
  if (!match) return undefined;
  const from = clockFrom(match, 1), to = clockFrom(match, 8);
  if (!from || !to) return undefined;
  let end = to.minute;
  if (end <= from.minute && from.vague && to.vague) end += 720;
  if (end <= from.minute) end += 1440;
  return { start: from.minute, end, index: match.index, length: match[0].length };
}

const filler = /^(?:void|entao|oi|ola|ei|olha|por favor|agora|eu|vou|e|o|a|so|ta|na|no|pra|para|mim|ok|bom|que|sempre|normalmente|meu|minha)$/;
/** The words that remain after what was understood, or true when only filler does. */
const nothingElse = (text: string, known: RegExp) => text.replace(known, " ").split(/[\s,.!;:]+/).every((word) => !word || filler.test(word));

const weekWords = /(?<![a-z])(?:(?:n?ess[ae]|n?est[ae]|dess[ae]|dest[ae])\s+semana|(?:n?a\s+)?(?:semana que vem|proxima semana))(?![a-z])/;
const dayWords = /(?<![a-z])(?:hoje|depois de amanha|amanha|(?:n?[ao]\s+|n?ess[ae]\s+|n?est[ae]\s+|proxim[ao]\s+)?(?:domingo|segunda|terca|quarta|quinta|sexta|sabado)(?:-?\s?feira)?(?:\s+que vem)?|(?:no\s+)?dia\s+\d{1,2}(?:\s+de\s+[a-z]+)?|(?:no\s+dia\s+)?\d{1,2}\/\d{1,2})(?![a-z])/;

export function readSchedule(message: string, schedule: Schedule, now: number): ScheduleChange | undefined {
  const text = flat(message.normalize("NFC")).replace(/[~?]/g, " ").replace(/\s+/g, " ").trim();
  if (text.length > 200) return undefined;
  const { day: today } = wallClock(now, schedule.zone);
  if (/^(?:void,?\s+)?(?:qual (?:e |eh )?(?:o )?meu (?:turno|horario)(?: de trabalho)?|quais (?:sao )?(?:os )?meus horarios|meus horarios|meu turno|(?:que horas|quando) eu (?:trabalho|entro|saio))(?: (?:hoje|amanha|essa semana))?$/.test(text)) return { kind: "show" };
  if (message.includes("?")) return undefined;

  if (/(?<![a-z])(?:cedo|a noite)\s+(?:pra mim |para mim )?(?:e|eh|sao|significa|quer dizer)\s+/.test(text)) {
    const clock = new RegExp(`(?:e|eh|sao|significa|quer dizer)\\s+(?:as\\s+|a\\s+)?${clockPattern}$`).exec(text);
    const read = clock && clockFrom(clock);
    if (read) return /cedo/.test(text) ? { kind: "word", word: "early", minute: read.minute }
      : { kind: "word", word: "evening", minute: read.vague ? read.minute + 720 : read.minute };
  }
  if (/(?<![a-z])(?:trajeto|deslocamento|(?:levo|demoro|gasto)\s.*(?:trabalho|servico|trampo|ida|volta|ir|voltar))(?![a-z])/.test(text)) return readCommute(text);
  if (/(?<![a-z])(?:durmo|(?:meu |horario de |hora de )sono|vou dormir|horario de dormir)(?![a-z])/.test(text)) {
    // "durmo à meia-noite e acordo às 8h".
    const span = spanIn(text.replace(/\s+e\s+(?:acordo|levanto)\s+/, " "));
    if (!span) return /^(?:void,?\s+)?meu (?:horario de )?sono/.test(text) ? { kind: "help", text: "Me diga as duas pontas, por exemplo: \"durmo da meia-noite às 8h\"." } : undefined;
    // The night belongs to the day it ends: 23h–7h starts at -60.
    return { kind: "sleep", span: span.end > 1440 ? { start: span.start - 1440, end: span.end - 1440 } : { start: span.start, end: span.end } };
  }

  const working = /(?<![a-z])(?:turno|expediente|horario de trabalho|trabalho|trabalhar|trampo)(?![a-z])/.test(text);
  const off = /(?<![a-z])(?:folgo|folga|folgar|nao (?:vou )?trabalh(?:o|ar))(?![a-z])/.test(text);
  const always = /(?<![a-z])(?:tod[oa]s?|sempre)(?![a-z])/.test(text);
  const week = weekWords.exec(text)?.[0];
  const monday = week && /que vem|proxima/.test(week) ? addDays(weekStart(today), 7) : weekStart(today);
  const named = weekdaysIn(text);
  const single = !named || named.days.length === 1 ? dayWords.exec(text)?.[0] : undefined;
  const usual = Object.keys(schedule.week).map(Number);
  const daysOfWeek = (days: number[]) => Array.from({ length: 7 }, (_, index) => addDays(monday, index))
    .filter((day) => day >= today && days.includes(weekday(day)));
  /** The dates a sentence speaks of, or undefined for the weekly pattern. */
  const dates = (fallback: number[]): Day[] | undefined => {
    if (always) return undefined;
    if (week) return daysOfWeek(named?.days ?? fallback);
    const day = single ? dayIn(single, today) : undefined;
    return day ? [day] : undefined;
  };
  const ended: ScheduleChange = { kind: "help", text: "Esta semana já não tem esses dias. Se for a próxima, diga \"semana que vem\"." };

  if (off) {
    const known = new RegExp(`(?:de\\s+|e\\s+|tenho\\s+|to\\s+|estou\\s+|vou\\s+(?:estar\\s+)?)*(?:folgo|folga|folgar|nao (?:vou )?trabalh(?:o|ar))|${weekWords.source}|${dayWords.source}`, "g");
    const rest = named ? text.slice(0, named.index) + " " + text.slice(named.index + named.length) : text;
    if (!nothingElse(rest, known)) return undefined;
    const days = dates([1, 2, 3, 4, 5, 6, 0]) ?? (named && !always ? daysOfWeek(named.days) : undefined);
    if (days) return days.length ? { kind: "days", days, span: null } : ended;
    return named ? undefined : { kind: "help", text: "Qual dia é a folga?" };
  }

  const edge = new RegExp(`(?:^|\\s)(?:eu\\s+)?(?:vou\\s+)?(entro|entrar|comeco|saio|sair|largo)\\s+(?:do trabalho\\s+|no trabalho\\s+)?(?:as|a|ao)\\s+${clockPattern}(?:\\s+(?:no|do) trabalho)?$|` +
    `^(?:void,?\\s+)?(?:eu\\s+)?(entro|saio|largo)\\s+(?:as|a|ao)\\s+${clockPattern}(?=\\s)`).exec(text);
  if (edge) {
    const offset = edge[1] ? 1 : 9, clock = clockFrom(edge, offset + 1);
    const rest = text.replace(edge[0], " ");
    if (clock && nothingElse(rest, new RegExp(`${weekWords.source}|${dayWords.source}|tod[oa]s?`, "g"))) {
      const days = dates(usual.length ? usual : [1, 2, 3, 4, 5]);
      const start = /^(?:entr|comec)/.test(edge[offset]!);
      return { kind: "edge", days: days ?? (named || single ? [] : [today]), ...(always && named ? { weekly: named.days } : {}), edge: start ? "start" : "end", minute: clock.minute };
    }
  }

  if (!working) return undefined;
  const span = spanIn(text);
  if (!span) {
    return /^(?:void,?\s+)?(?:o\s+)?meu (?:turno|expediente|horario de trabalho) (?:mudou|agora|e |eh |vai)/.test(text)
      ? { kind: "help", text: "Para que horário? Por exemplo: \"meu turno mudou para 14h às 22h, de segunda a sexta\"." } : undefined;
  }
  const clean = { start: span.start, end: span.end };
  const days = dates(usual.length ? usual : [1, 2, 3, 4, 5]);
  if (days) return days.length ? { kind: "days", days, span: clean } : ended;
  return { kind: "week", span: clean, days: named?.days ?? (usual.length ? usual : [1, 2, 3, 4, 5]), whole: !named };
}

function readCommute(text: string): ScheduleChange | undefined {
  const all = [...text.matchAll(new RegExp(`(?<![a-z0-9])${durationPattern}`, "g"))].map((match) => ({ minutes: durationFrom(match), at: match.index, end: match.index + match[0].length }));
  if (!all.length) return /^(?:void,?\s+)?(?:o\s+)?meu (?:trajeto|deslocamento)/.test(text)
    ? { kind: "help", text: "Quanto tempo? Por exemplo: \"meu trajeto é de 2 horas na ida e 1h40 na volta\"." } : undefined;
  if (all.some(({ minutes }) => minutes > 6 * 60)) return { kind: "help", text: "Esse trajeto passou de seis horas. Pode repetir o tempo?" };
  const said = (word: string): number | undefined => {
    const index = new RegExp(`(?<![a-z])${word}(?![a-z])`).exec(text)?.index;
    if (index === undefined) return undefined;
    // "2h na ida e 1h40 na volta" or "ida 2h, volta 1h40": the word goes with the length on the side the first one shows.
    const first = Math.min(...["(?:ida|ir)", "(?:volta|voltar)"].map((side) => { const at = new RegExp(`(?<![a-z])${side}(?![a-z])`).exec(text)?.index; return at ?? Infinity; }));
    const wordFirst = first < all[0]!.at;
    return wordFirst ? all.find(({ at }) => at > index)?.minutes : all.filter(({ end }) => end <= index).at(-1)?.minutes;
  };
  const go = said("(?:ida|ir)"), back = said("(?:volta|voltar)");
  if (go === undefined && back === undefined) return { kind: "commute", go: all[0]!.minutes, back: all[0]!.minutes };
  return { kind: "commute", ...(go === undefined ? {} : { go }), ...(back === undefined ? {} : { back }) };
}

export const saySpan = ({ start, end }: Span) => `das ${sayMinute(start)} às ${sayMinute(end)}${end > 1440 ? " do dia seguinte" : ""}`;
export const saySleep = ({ start, end }: Span) => `das ${sayMinute(start)} às ${sayMinute(end)}`;
const sayMinutes = (minutes: number) => minutes < 60 ? `${minutes} min` : sayMinute(minutes);

export function sayDays(days: readonly Day[], today: Day): string {
  return days.length === 1 ? sayDay(days[0]!, today) : `${sayWeekdays(days.map(weekday))}, de ${days[0]!.slice(8)}/${days[0]!.slice(5, 7)} a ${days.at(-1)!.slice(8)}/${days.at(-1)!.slice(5, 7)}`;
}

/** Everything known about the hours, for "quais são os meus horários?". */
export function describeSchedule(schedule: Schedule, now: number): string {
  const { day: today } = wallClock(now, schedule.zone);
  const groups = new Map<string, number[]>();
  for (const [day, span] of Object.entries(schedule.week)) if (span) groups.set(saySpan(span), [...groups.get(saySpan(span)) ?? [], Number(day)]);
  const parts = [...groups].map(([span, days]) => `Turno: ${sayWeekdays(days)}, ${span}.`);
  const ahead = Object.entries(schedule.days).filter(([day]) => day >= today).sort(([a], [b]) => a < b ? -1 : 1).slice(0, 7);
  if (ahead.length) parts.push(`Exceções: ${joinWords(ahead.map(([day, span]) => `${sayDay(day, today)}: ${span ? saySpan(span) : "folga"}`))}.`);
  if (schedule.commute.go || schedule.commute.back) parts.push(`Trajeto: ${sayMinutes(schedule.commute.go)} na ida e ${sayMinutes(schedule.commute.back)} na volta.`);
  if (schedule.sleep) parts.push(`Sono: ${saySleep(schedule.sleep)}.`);
  if (schedule.override && schedule.override.until > now && schedule.override.mode === "quiet") {
    parts.push(`Não perturbe até ${sayMinute(wallClock(schedule.override.until, schedule.zone).minute)}.`);
  }
  return parts.length ? parts.join(" ")
    : "Ainda não sei os seus horários. Diga, por exemplo: \"meu turno é das 14h às 22h, de segunda a sexta\", \"meu trajeto é de 1 hora\" e \"durmo da meia-noite às 8h\".";
}

/**
 * Nights a shift cuts into, with the same length of sleep moved out of its way: after a shift that ends late, or
 * before one that starts early. The user confirms before anything is kept.
 */
export function sleepProposal(schedule: Schedule, days: readonly Day[]): { day: Day; span: Span }[] {
  const found: { day: Day; span: Span }[] = [];
  const nights = [...new Set(days.flatMap((day) => [day, addDays(day, 1)]))].sort();
  for (const day of nights) {
    const sleep = sleepOf(schedule, day);
    if (!sleep) continue;
    const before = away(schedule, addDays(day, -1)), after = away(schedule, day);
    const free = before ? before.end - 1440 : -Infinity, busy = after ? after.start : Infinity;
    if (free <= sleep.start && busy >= sleep.end) continue;
    const length = sleep.end - sleep.start;
    const start = free > sleep.start ? free : Math.max(busy - length, free);
    const end = Math.min(start + length, busy);
    // Less than three hours is no night: the user decides that one.
    if (end - start >= 180) found.push({ day, span: { start, end } });
  }
  return found;
}

/** Minutes until an override ends, for the reply. */
export const overrideUntil = (schedule: Schedule, now: number): number => {
  const { day, minute } = wallClock(now, schedule.zone);
  const turn = dayTurn(schedule, day);
  const wake = instant(minute < turn ? day : addDays(day, 1), minute < turn ? turn : dayTurn(schedule, addDays(day, 1)), schedule.zone);
  return Math.max(wake, now + minuteMs);
};
