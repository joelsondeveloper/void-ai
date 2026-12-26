/**
 * Dates of the secretary, in Portuguese and in the user's time zone. The code does the arithmetic, never a model:
 * "amanhã às 3 da tarde" becomes an instant here, or a question when it could mean two things.
 */

export const defaultZone = "America/Recife";
export const minuteMs = 60_000;
export const hourMs = 60 * minuteMs;
export const dayMs = 24 * hourMs;

/** A calendar day, "2026-12-26", in the user's zone. */
export type Day = string;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string) {
  let found = formatters.get(zone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(zone, found);
  }
  return found;
}

/** The wall clock at an instant: the day and the minutes since its midnight. */
export function wallClock(at: number, zone: string): { day: Day; minute: number } {
  const parts: Record<string, string> = {};
  for (const { type, value } of formatter(zone).formatToParts(at)) parts[type] = value;
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

const dayNumber = (day: Day) => Date.parse(day + "T00:00:00Z") / dayMs;
export const addDays = (day: Day, count: number): Day => new Date((dayNumber(day) + count) * dayMs).toISOString().slice(0, 10);
export const daysBetween = (from: Day, to: Day): number => dayNumber(to) - dayNumber(from);
/** 0 is Sunday. */
export const weekday = (day: Day): number => new Date(dayNumber(day) * dayMs).getUTCDay();
/** The Monday of its week. */
export const weekStart = (day: Day): Day => addDays(day, -((weekday(day) + 6) % 7));

/** The instant of a wall-clock time. `minute` may be negative or past 24 h: it runs over to the neighbouring day. */
export function instant(day: Day, minute: number, zone: string): number {
  const wanted = dayNumber(day) * dayMs + minute * minuteMs;
  let at = wanted;
  // Twice: the second pass settles the offset around a change of daylight saving time.
  for (let pass = 0; pass < 2; pass++) {
    const seen = wallClock(at, zone);
    at += wanted - (dayNumber(seen.day) * dayMs + seen.minute * minuteMs);
  }
  return at;
}

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const dayOf = (year: number, month: number, date: number): Day =>
  `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
const partsOf = (day: Day) => { const [year, month, date] = day.split("-").map(Number); return { year: year!, month: month!, date: date! }; };

// --- Recurrence ----------------------------------------------------------------------------------------------------

export interface Rule {
  every: "hour" | "day" | "week" | "month" | "year";
  interval: number;
  /** The first day it may happen; the interval counts from here. */
  start: Day;
  minute: number;
  /** "week": the weekdays. */
  days?: number[];
  /** "month" and "year". A date the month does not have (31, 29/02) falls on its last day. */
  date?: number;
  month?: number;
  /** The last day, included. */
  until?: Day;
}

export const skipsNight = (rule: Rule): boolean => rule.every === "hour" && rule.interval <= 3;

/** The first occurrence strictly after an instant, or undefined when the rule has ended. */
export function nextOccurrence(rule: Rule, after: number, zone: string, asleep: (at: number) => boolean = () => false): number | undefined {
  const last = rule.until ? instant(rule.until, 24 * 60, zone) : Infinity;
  const valid = (at: number) => at > after && at < last ? at : undefined;
  if (rule.every === "hour") {
    const first = instant(rule.start, rule.minute, zone), step = rule.interval * hourMs;
    let at = first + Math.max(0, Math.floor((after - first) / step) + 1) * step;
    // "a cada 2 horas" (water, stretching) is not for the night. "de 8 em 8 horas" is a medicine: it never skips one.
    for (let guard = 0; guard < 48 && skipsNight(rule) && asleep(at); guard++) at += step;
    return valid(at);
  }
  const from = wallClock(after, zone).day > rule.start ? wallClock(after, zone).day : rule.start;
  if (rule.every === "day" || rule.every === "week") {
    const base = rule.every === "week" ? weekStart(rule.start) : rule.start;
    for (let day = from, guard = 0; guard < 7 * rule.interval + 8; guard++, day = addDays(day, 1)) {
      const matches = rule.every === "day" ? daysBetween(base, day) % rule.interval === 0
        : (rule.days ?? [weekday(rule.start)]).includes(weekday(day)) && (daysBetween(base, weekStart(day)) / 7) % rule.interval === 0;
      const at = matches ? instant(day, rule.minute, zone) : 0;
      if (at > after) return valid(at);
    }
    return undefined;
  }
  const start = partsOf(rule.start), now = partsOf(from);
  const step = rule.every === "year" ? 12 * rule.interval : rule.interval;
  const origin = start.year * 12 + (rule.every === "year" ? rule.month ?? start.month : start.month) - 1;
  let index = origin + Math.max(0, Math.floor((now.year * 12 + now.month - 1 - origin) / step)) * step;
  for (let guard = 0; guard < 4; guard++, index += step) {
    const year = Math.floor(index / 12), month = index % 12 + 1;
    const day = dayOf(year, month, Math.min(rule.date ?? start.date, daysInMonth(year, month)));
    const at = instant(day, rule.minute, zone);
    if (day >= rule.start && at > after) return valid(at);
  }
  return undefined;
}

// --- Saying it -----------------------------------------------------------------------------------------------------

export const weekdayNames = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"] as const;
const monthNames = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"] as const;

/** 930 → "15h30". */
export function sayMinute(minute: number): string {
  const wrapped = ((minute % 1440) + 1440) % 1440, rest = wrapped % 60;
  return `${Math.floor(wrapped / 60)}h${rest ? String(rest).padStart(2, "0") : ""}`;
}

export function sayDay(day: Day, today: Day): string {
  const { year, month, date } = partsOf(day), distance = daysBetween(today, day);
  const full = `${date} de ${monthNames[month - 1]}${year === partsOf(today).year ? "" : ` de ${year}`}`;
  if (distance === 0) return "hoje";
  if (distance === 1) return `amanhã, ${weekdayNames[weekday(day)]}`;
  if (distance === -1) return "ontem";
  return `${weekdayNames[weekday(day)]}, ${full}`;
}

/** "hoje, às 15h"; "sexta, 1 de janeiro de 2027, às 9h30". */
export function sayWhen(at: number, now: number, zone: string): string {
  const { day, minute } = wallClock(at, zone);
  return `${sayDay(day, wallClock(now, zone).day)}, às ${sayMinute(minute)}`;
}

export function sayDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / minuteMs)), hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (!hours) return minutes === 1 ? "1 minuto" : `${minutes} minutos`;
  return `${hours === 1 ? "1 hora" : `${hours} horas`}${rest ? ` e ${rest} min` : ""}`;
}

export const joinWords = (words: readonly string[]) =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} e ${words.at(-1)}`;

/** "de segunda a sexta", "segunda e quarta". */
export function sayWeekdays(days: readonly number[]): string {
  const order = [...new Set(days)].sort((a, b) => (a + 6) % 7 - (b + 6) % 7);
  if (order.length === 7) return "todos os dias";
  const run = order.length > 2 && order.every((day, index) => !index || (day + 6) % 7 === (order[index - 1]! + 6) % 7 + 1);
  return run ? `de ${weekdayNames[order[0]!]} a ${weekdayNames[order.at(-1)!]}` : joinWords(order.map((day) => weekdayNames[day]!));
}

export function sayRule(rule: Rule, today: Day): string {
  const n = rule.interval, at = `às ${sayMinute(rule.minute)}`;
  const until = rule.until ? `, até ${sayDay(rule.until, today)}` : "";
  switch (rule.every) {
    case "hour": return `a cada ${n === 1 ? "hora" : `${n} horas`}${skipsNight(rule) ? ", menos no seu sono" : ""}${until}`;
    case "day": return `${n === 1 ? "todo dia" : `a cada ${n} dias`}, ${at}${until}`;
    case "week": {
      const days = rule.days ?? [weekday(rule.start)];
      const said = days.length === 7 ? "todo dia" : sayWeekdays(days);
      return `${n === 1 ? "toda semana" : `a cada ${n} semanas`}, ${said}, ${at}${until}`;
    }
    case "month": return `${n === 1 ? "todo mês" : `a cada ${n} meses`}, dia ${rule.date}, ${at}${until}`;
    case "year": return `todo ano, ${rule.date} de ${monthNames[(rule.month ?? 1) - 1]}, ${at}${until}`;
  }
}

// --- Reading it ----------------------------------------------------------------------------------------------------

/** Lower case and without accents, one character for each of the original: positions are the same in both. */
export const flat = (text: string): string => Array.from({ length: text.length }, (_, index) =>
  text[index]!.normalize("NFD")[0]!.toLowerCase()[0] ?? text[index]!).join("");

const units: Record<string, number> = { zero: 0, um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8,
  nove: 9, dez: 10, onze: 11, doze: 12, treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19 };
const tens: Record<string, number> = { vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50 };
const small = "um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove";
const numberWord = `(?:(?:vinte|trinta|quarenta|cinquenta)(?:\\s+e\\s+(?:${small})(?![a-z]))?|${Object.keys(units).sort((a, b) => b.length - a.length).join("|")})(?![a-z])`;
const count = `(?:\\d{1,3}|${numberWord})`;

export function numberOf(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  return text.split(/\s+e\s+/).reduce((sum, word) => sum + (tens[word] ?? units[word] ?? 0), 0);
}

/** Every number said in a text, in digits or in words. */
export const numbersIn = (text: string): number[] =>
  [...flat(text).matchAll(new RegExp(`\\d+|(?<![a-z])${numberWord}`, "g"))].map(([found]) => numberOf(found));

const hourWord = "(?:vinte\\s+e\\s+(?:uma|um|duas|dois|tres)|vinte|dezenove|dezoito|dezessete|dezesseis|quinze|quatorze|catorze|treze|doze|onze|dez|nove|oito|sete|seis|cinco|quatro|tres|duas|uma|zero)(?![a-z])";
const minuteWord = "(?:(?:vinte|trinta|quarenta|cinquenta)(?:\\s+e\\s+cinco)?|quinze|dez|cinco)(?![a-z])";
const period = "(?:da|de|na|pela)\\s+(manha|tarde|noite|madrugada)(?![a-z])";
/** A time of day. Groups: noon, midnight, hour, the mark after it, minutes, "e meia" or minutes in words, period. */
export const clockPattern = `(?:(meio[- ]dia)|(meia[- ]noite)|(?<![\\d:/])(\\d{1,2}|${hourWord})(?![\\d/])(?:\\s*(horas?(?![a-z])|hrs?(?![a-z])|h(?![a-z])|:(?=\\s?\\d))(?:\\s?([0-5]\\d)(?!\\d))?)?)` +
  `(?:\\s+e\\s+(meia(?![a-z])|[0-5]?\\d(?![\\d:h])(?=\\s*(?:min|d[ae]\\s|[,.|]|$))|${minuteWord})(?:\\s*min(?:utos)?(?![a-z]))?)?(?:\\s+${period})?`;
const clockGroups = 7;

export interface Clock {
  minute: number;
  /** "às 3" without "da tarde": it may be 3h or 15h. */
  vague: boolean;
  /** "12 da noite" and "meia-noite" are the start of the next day. */
  midnight: boolean;
}

/** The time in a match of clockPattern whose groups start at `first`. */
export function clockFrom(match: RegExpExecArray | RegExpMatchArray, first = 1): Clock | undefined {
  const [noon, midnight, hourText, mark, digits, extra, part] = match.slice(first, first + clockGroups);
  const more = digits ? Number(digits) : extra ? extra === "meia" ? 30 : numberOf(extra) : 0;
  if (noon) return { minute: 720 + more, vague: false, midnight: false };
  if (midnight) return { minute: more, vague: false, midnight: true };
  let hour = numberOf(hourText!);
  if (hour === 24 && !more) return { minute: 0, vague: false, midnight: true };
  if (hour > 23 || more > 59) return undefined;
  const late = part === "noite" && hour === 12;
  if (late) hour = 0;
  else if ((part === "tarde" || part === "noite") && hour < 12) hour += 12;
  // "07:00", "0h" and "15h" say which one they are.
  const plain = !part && hour >= 1 && hour < 12 && !hourText!.startsWith("0") && !(mark === ":");
  return { minute: hour * 60 + more, vague: plain, midnight: late };
}

/** A length of time: "2 horas", "1h40", "uma hora e meia", "meia hora", "20 min". Groups: 4. */
export const durationPattern = `(?:(meia\\s+hora)|(${count})\\s*(?:horas?(?![a-z])|hrs?(?![a-z])|h(?![a-z]))(?:\\s*(?:e\\s+)?(meia(?![a-z])|\\d{1,2}(?!\\d)|${minuteWord})(?:\\s*min(?:utos?)?(?![a-z]))?)?|(${count})\\s*(?:minutos?|min)(?![a-z]))`;
export const durationGroups = 4;
export function durationFrom(match: RegExpExecArray | RegExpMatchArray, first = 1): number {
  const [half, hours, extra, minutes] = match.slice(first, first + durationGroups);
  if (half) return 30;
  if (minutes) return numberOf(minutes);
  return numberOf(hours!) * 60 + (extra ? extra === "meia" ? 30 : numberOf(extra) : 0);
}

const weekdayWord = "(?:domingos?|segundas?|tercas?|quartas?|quintas?|sextas?|sabados?)(?:-?\\s?feiras?)?(?![a-z])";
const weekdayIndex = (word: string) => ["dom", "seg", "ter", "qua", "qui", "sex", "sab"].indexOf(word.slice(0, 3));
const monthWord = "(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)";
const monthIndex = (word: string) => monthNames.findIndex((name) => flat(name) === word) + 1;
const weekdayList = `${weekdayWord}(?:\\s*(?:,|e|,\\s*e)\\s*(?:n?[ao]s?\\s+)?${weekdayWord})*`;
const weekdayRange = `(?:de\\s+|da\\s+)?(${weekdayWord})\\s+(?:a|ate)\\s+(?:a\\s+|o\\s+)?(${weekdayWord})`;

/** The weekdays of "de segunda a sexta", "dias úteis", "segunda, quarta e sexta", with where they were said. */
export function weekdaysIn(text: string): { days: number[]; index: number; length: number } | undefined {
  const range = new RegExp(`(?<![a-z])${weekdayRange}`).exec(text);
  if (range) {
    const days = [];
    for (let day = weekdayIndex(range[1]!), end = weekdayIndex(range[2]!); ; day = (day + 1) % 7) { days.push(day); if (day === end) break; }
    return { days, index: range.index, length: range[0].length };
  }
  const fixed = /(?<![a-z])(?:(?:os\s+|nos\s+|todos os\s+)?dias?\s+(?:uteis|util|de semana)|(?:no\s+|nos\s+)?(?:fim|fins|final) de semana)(?![a-z])/.exec(text);
  if (fixed) return { days: /util|uteis|dias? de/.test(fixed[0]) ? [1, 2, 3, 4, 5] : [6, 0], index: fixed.index, length: fixed[0].length };
  const list = new RegExp(`(?<![a-z])(?:n?[ao]s?\\s+)?${weekdayList}`).exec(text);
  if (!list) return undefined;
  const days = [...list[0].matchAll(new RegExp(weekdayWord, "g"))].map(([word]) => weekdayIndex(word));
  return { days: [...new Set(days)], index: list.index, length: list[0].length };
}

export interface WhenContext {
  now: number;
  zone: string;
  /** What "cedo" and "à noite" mean, in minutes of the day. */
  early: number;
  evening: number;
  /** When the user's day turns: before it, "amanhã" may be the day that already began. */
  dayTurn: number;
  asleep(at: number): boolean;
}

export type When =
  | { kind: "once"; at: number }
  | { kind: "repeat"; rule: Rule; at: number }
  /** Two readings: `options` are what the user may answer. */
  | { kind: "ask"; question: string; options: { words: string[]; at: number }[] };

/** Takes the pieces it understood out of a text; what is left is the subject. */
class Reader {
  readonly source: string;
  text: string;
  constructor(source: string) { this.source = source.normalize("NFC"); this.text = flat(this.source); }
  cut(index: number, length: number) { this.text = this.text.slice(0, index) + "\uE000".repeat(length) + this.text.slice(index + length); }
  take(pattern: string): RegExpExecArray | undefined {
    const match = new RegExp(`(?<![a-z0-9])(?:${pattern})`).exec(this.text);
    if (!match) return undefined;
    this.cut(match.index, match[0].length);
    return match;
  }
  rest(): string {
    let left = "";
    for (let index = 0; index < this.text.length; index++) left += this.text[index] === "\uE000" ? "\uE000" : this.source[index];
    return left.replace(/\s*\uE000+\s*/g, " ").replace(/\s+([,.;!?])/g, "$1").replace(/\s+/g, " ").trim();
  }
}

/** The next day with this date of the month (and month, and year) that exists, from a day on. */
function dateFrom(today: Day, date: number, month?: number, year?: number): Day | undefined {
  if (date < 1 || date > 31 || (month !== undefined && (month < 1 || month > 12))) return undefined;
  const now = partsOf(today);
  if (year !== undefined) return date <= daysInMonth(year, month!) ? dayOf(year, month!, date) : undefined;
  for (let step = 0; step < 12 * 9; step++) {
    const index = now.year * 12 + now.month - 1 + step, y = Math.floor(index / 12), m = index % 12 + 1;
    if (month !== undefined && m !== month) continue;
    if (date <= daysInMonth(y, m) && dayOf(y, m, date) >= today) return dayOf(y, m, date);
  }
  return undefined;
}

const yearOf = (text: string | undefined) => text === undefined ? undefined : Number(text) < 100 ? 2000 + Number(text) : Number(text);
const weekdayFrom = (today: Day, index: number, skipToday: boolean) => {
  const ahead = (index - weekday(today) + 7) % 7;
  return addDays(today, ahead || (skipToday ? 7 : 0));
};

/** Takes one calendar day out of the text: "amanhã", "sexta que vem", "dia 10 de janeiro", "10/01". */
function takeDay(reader: Reader, today: Day): { day: Day; said: string } | "invalid" | undefined {
  const found = (day: Day | undefined, said: string) => day ? { day, said } : "invalid" as const;
  if (reader.take("depois de amanha(?![a-z])")) return found(addDays(today, 2), "depois");
  if (reader.take("(?:(?:para|pra|pro)\\s+)?amanha(?![a-z])")) return found(addDays(today, 1), "amanha");
  if (reader.take("(?:(?:para|pra)\\s+)?hoje(?![a-z])")) return found(today, "hoje");
  const slash = reader.take("(?:(?:no|para o|pro)\\s+)?(?:dia\\s+)?(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}|\\d{2}))?(?!\\d)");
  if (slash) return found(dateFrom(today, Number(slash[1]), Number(slash[2]), yearOf(slash[3])), "data");
  const named = reader.take(`(?:(?:no|para o|pro)\\s+)?(?:dia\\s+)?(${count}|primeiro)\\s+de\\s+${monthWord}(?:\\s+de\\s+(\\d{4}))?(?![a-z0-9])`);
  if (named) return found(dateFrom(today, named[1] === "primeiro" ? 1 : numberOf(named[1]!), monthIndex(named[2]!), yearOf(named[3])), "data");
  const next = reader.take(`(?:n?[ao]\\s+|pr[ao]\\s+|para\\s+[ao]\\s+)?(?:(?:proxim[ao])\\s+(${weekdayWord})|(${weekdayWord})\\s+(?:que vem|da semana que vem))`);
  if (next) {
    const index = weekdayIndex((next[1] ?? next[2])!);
    const day = /da semana/.test(next[0]) ? addDays(weekStart(today), 7 + (index + 6) % 7) : weekdayFrom(today, index, true);
    return found(day, "semana");
  }
  const plain = reader.take(`(?:n?[ao]\\s+|nest[ae]\\s+|ess[ae]\\s+|est[ae]\\s+|pr[ao]\\s+|para\\s+(?:[ao]\\s+)?)?(${weekdayWord})`);
  if (plain) return found(weekdayFrom(today, weekdayIndex(plain[1]!), false), "semana");
  const date = reader.take(`(?:no\\s+|para o\\s+|pro\\s+)?dia\\s+(${count}|primeiro)(?!\\s*(?:h|:|/|min))(?![a-z0-9])(\\s+do\\s+mes que vem)?`);
  if (date) {
    const from = date[2] ? nextMonth(today, 1) : today;
    return found(dateFrom(from, date[1] === "primeiro" ? 1 : numberOf(date[1]!)), "dia");
  }
  if (reader.take("(?:n?a\\s+|pra\\s+|para a\\s+)?(?:semana que vem|proxima semana)(?![a-z])")) return found(addDays(today, 7), "data");
  if (reader.take("(?:n?o\\s+|pro\\s+|para o\\s+)?(?:mes que vem|proximo mes)(?![a-z])")) return found(nextMonth(today), "data");
  return undefined;
}

function nextMonth(day: Day, date = partsOf(day).date): Day {
  const { year, month } = partsOf(day), index = year * 12 + month;
  const y = Math.floor(index / 12), m = index % 12 + 1;
  return dayOf(y, m, Math.min(date, daysInMonth(y, m)));
}

/** One day said in a text, for the schedule ("sexta", "amanhã", "dia 10"). */
export function dayIn(text: string, today: Day): Day | undefined {
  const found = takeDay(new Reader(text), today);
  return found && found !== "invalid" ? found.day : undefined;
}

const partOfDay = "(?:(?:n?a|de|pela|a)\\s+(manha|tarde|noite)|(bem\\s+cedo|cedo|cedinho))(?![a-z])";
const clockEnd = "(?=\\s*(?:$|\\uE000|[,.:;!?|]|(?:de|do|da|dos|das|para|pra|pro|que|hoje|amanha|depois|tod[oa]s?|no|na|e|em|ate|eu|me|por|dia|a cada)(?![a-z])))";
const maxAhead = 5 * 366 * dayMs;

/**
 * Reads when something happens and what is left of the text. `when` is undefined when nothing was said about it.
 * Two different times or days ("às 15h ou às 16h") are a question too: picking one would be a guess.
 */
export function readWhen(source: string, context: WhenContext): { when: When | undefined; rest: string } {
  const reader = new Reader(source);
  const when = read(reader, context);
  return { when, rest: reader.rest() };
}

const ask = (question: string): When => ({ kind: "ask", question, options: [] });

function read(reader: Reader, context: WhenContext): When | undefined {
  const { now, zone } = context;
  const { day: today, minute: minuteNow } = wallClock(now, zone);

  const repeat = takeRepeat(reader, today);
  const relative = repeat ? undefined
    : reader.take(`(?:daqui\\s+(?:a|ha|uns|umas)?\\s*(?:uns\\s+|umas\\s+)?|dentro de\\s+|em\\s+|depois de\\s+)${durationPattern}`);
  if (relative) return { kind: "once", at: now + Math.max(1, durationFrom(relative)) * minuteMs };
  if (!repeat && reader.take("daqui a (?:um )?pouco(?![a-z])")) return { kind: "once", at: now + 30 * minuteMs };
  const ahead = repeat ? undefined : reader.take(`(?:daqui\\s+a?|dentro de|em)\\s*(${count})\\s+(dias?|semanas?|mes(?:es)?)(?![a-z])`);

  let until: Day | undefined;
  if (repeat) {
    const mark = /(?<![a-z])ate\s+(?!as?\s+\d|as?\s+(?:meia|meio)|\d{1,2}\s*(?:h|:))/.exec(reader.text);
    if (mark) {
      const tail = new Reader(reader.text.slice(mark.index + 4));
      const day = takeDay(tail, today);
      if (day === "invalid") return ask("Essa data final não existe. Até quando?");
      // The day must come right after "até", or it belongs to something else.
      const start = tail.text.indexOf("\uE000");
      if (day && start >= 0 && !tail.text.slice(0, start).trim()) {
        until = day.day;
        reader.cut(mark.index, 4 + tail.text.lastIndexOf("\uE000") + 1);
      }
    }
  }

  let day = ahead ? { day: addAmount(today, numberOf(ahead[1]!), ahead[2]!), said: "conta" } : repeat?.date === undefined ? takeDay(reader, today) : undefined;
  if (day === "invalid") return ask("Essa data não existe no calendário. Qual é o dia?");
  if (day && !ahead) {
    const second = takeDay(reader, today);
    if (second && second !== "invalid" && second.day !== day.day) return ask("Você disse dois dias. Qual deles?");
  }

  // A time needs a mark ("às", "h", "da tarde"), or "comprar 3 pães" would be an appointment.
  const marked = `(?:(?:para|pra|la|por volta|ate)\\s+)?(?:as|a|pras|pelas|das)\\s+${clockPattern}${clockEnd}`;
  // Without "às", "2h" and "2 horas" are how long something takes: "estudar 2h" has no time.
  const bare = `(?:(?:para|pro|pra|ao|as|a|pras|pelas)\\s+)?(?=meio[- ]dia|meia[- ]noite|(?<=(?:^|\\s)(?:as|a|pras|pelas)\\s+)(?:\\d{1,2}|${hourWord})\\s*(?:h|horas?)(?![a-z])|(?![1-4]\\s*h(?!\\s?\\d))\\d{1,2}\\s*(?:h(?![a-z])|hrs?(?![a-z])|:\\d)|(?:\\d{1,2}|${hourWord})(?:\\s+e\\s+\\S+)?\\s+da\\s+(?:manha|tarde|noite|madrugada))${clockPattern}`;
  const before = reader.take(`(?:as\\s+)?(${count})(?:\\s+min(?:utos)?)?\\s+(?:para|pra)\\s*(?:as?|s)?\\s+${clockPattern}${clockEnd}`);
  let clock: Clock | undefined;
  if (before) {
    clock = clockFrom(before, 2);
    if (clock) clock = { ...clock, minute: (clock.minute - numberOf(before[1]!) + 1440) % 1440 };
  } else {
    const said = reader.take(marked) ?? reader.take(bare);
    if (said) {
      clock = clockFrom(said);
      if (!clock) return ask("Esse horário não existe. Que horas?");
    }
  }
  if (clock) {
    const other = reader.take(marked) ?? reader.take(bare);
    if (other) return ask("Você disse mais de um horário. Qual deles?");
  }
  const part = reader.take(`(?:(?:hoje|amanha)\\s+)?${partOfDay}`);
  if (part) {
    const word = part[2] ? "cedo" : part[1]!;
    if (!clock) clock = { minute: word === "tarde" ? 15 * 60 : word === "noite" ? context.evening : context.early, vague: false, midnight: false };
    else if (clock.vague) clock = { ...clock, vague: false, minute: clock.minute + (word === "tarde" || word === "noite" ? 720 : 0) };
  }

  if (repeat) return repeating(repeat, { clock, day: day?.day, until, today, minuteNow, context });
  if (!day && !clock) return undefined;

  // Past midnight and before waking up, "amanhã" is either the day that began or the next one.
  if (day?.said === "amanha" && minuteNow < context.dayTurn) {
    const minute = clock?.minute ?? context.early;
    const [near, far] = [instant(today, minute, zone), instant(day.day, minute, zone)];
    if (near > now) {
      const names = [weekdayNames[weekday(today)]!, weekdayNames[weekday(day.day)]!];
      return { kind: "ask", question: `Já passou da meia-noite. Amanhã é ${names[0]} ou ${names[1]}?`,
        options: [{ words: [flat(names[0]!), "hoje"], at: near }, { words: [flat(names[1]!)], at: far }] };
    }
  }
  if (!clock) {
    if (day!.said === "conta") clock = { minute: minuteNow, vague: false, midnight: false };
    else if (day!.said === "hoje") return ask("Hoje, a que horas?");
    else clock = { minute: context.early, vague: false, midnight: false };
  }
  // "hoje à meia-noite" is the midnight that comes.
  const base = (day?.day ?? today), shift = clock.midnight && base === today ? 1440 : 0;
  const readings = [clock.minute + shift, ...(clock.vague ? [clock.minute + 720] : [])].map((minute) => instant(base, minute, zone));
  let coming = readings.filter((at) => at > now);
  if (!coming.length) {
    if (!day) coming = readings.map((_, index) => instant(addDays(today, 1), clock!.minute + 720 * index, zone));
    else if (day.said === "semana") coming = readings.map((_, index) => instant(addDays(day!.day, 7), clock!.minute + 720 * index, zone));
    else return ask("Esse horário já passou. Para quando fica?");
  }
  const [first] = coming as [number];
  if (first - now > maxAhead) return ask("Isso fica longe demais. Me diga uma data dentro de cinco anos.");
  if (clock.vague && context.asleep(first)) {
    const later = coming[1] ?? first + 12 * hourMs;
    const [a, b] = [wallClock(first, zone).minute, wallClock(later, zone).minute];
    const morning = a < 720 ? [a, b] : [b, a];
    return { kind: "ask", question: `Às ${sayMinute(morning[0]!)} da manhã ou às ${sayMinute(morning[1]!)}?`, options: [first, later].map((at) => ({
      at, words: wallClock(at, zone).minute < 720 ? ["manha", "madrugada", "cedo"] : ["tarde", "noite"] })) };
  }
  return { kind: "once", at: first };
}

function addAmount(today: Day, amount: number, unit: string): Day {
  if (unit.startsWith("dia")) return addDays(today, amount);
  if (unit.startsWith("semana")) return addDays(today, 7 * amount);
  let day = today;
  const { date } = partsOf(today);
  for (let step = 0; step < Math.min(amount, 120); step++) day = nextMonth(day, date);
  return day;
}

type Repeat = Pick<Rule, "every" | "interval" | "days" | "date" | "month">;

function takeRepeat(reader: Reader, today: Day): Repeat | undefined {
  const amount = reader.take(`(?:a cada|cada|de)\\s+(${count})\\s+(?:em\\s+${count}\\s+)?(horas?|h|dias?|semanas?|mes(?:es)?|anos?)(?![a-z])`);
  if (amount && (/^(?:a )?cada/.test(amount[0]) || /\sem\s/.test(amount[0]))) {
    const interval = Math.max(1, numberOf(amount[1]!)), unit = amount[2]!;
    const { date, month } = partsOf(today);
    if (unit.startsWith("h")) return { every: "hour", interval };
    if (unit.startsWith("d")) return { every: "day", interval };
    if (unit.startsWith("s")) return { every: "week", interval };
    return unit.startsWith("m") ? { every: "month", interval, date } : { every: "year", interval, date, month };
  }
  if (reader.take("(?:a cada|cada|de)\\s+hora(?:\\s+em\\s+hora)?(?![a-z])|toda\\s+hora(?![a-z])")) return { every: "hour", interval: 1 };
  const yearly = reader.take(`(?:todo\\s+ano,?\\s+(?:n?o\\s+)?(?:dia\\s+)?|todo\\s+dia\\s+)(${count}|primeiro)\\s+de\\s+${monthWord}(?![a-z])(?:\\s+de\\s+todo\\s+ano)?`);
  if (yearly) return { every: "year", interval: 1, date: yearly[1] === "primeiro" ? 1 : numberOf(yearly[1]!), month: monthIndex(yearly[2]!) };
  const monthly = reader.take(`(?:tod(?:o|os os)\\s+mes(?:es)?,?\\s+(?:n?o\\s+)?dia\\s+|todo\\s+dia\\s+|mensalmente,?\\s+(?:no\\s+)?dia\\s+)(${count}|primeiro)(?!\\s*(?:h|:|/))(?![a-z0-9])(?:\\s+do\\s+mes)?`);
  if (monthly) return { every: "month", interval: 1, date: monthly[1] === "primeiro" ? 1 : numberOf(monthly[1]!) };
  if (reader.take("(?:todo|todos os|nos|em)\\s+dias?\\s+(?:util|uteis|de semana)(?![a-z])")) return { every: "week", interval: 1, days: [1, 2, 3, 4, 5] };
  if (reader.take("(?:todo|todos os)\\s+(?:fim|fins|finais|final)\\s+de\\s+semana(?![a-z])")) return { every: "week", interval: 1, days: [6, 0] };
  const named = new RegExp(`(?<![a-z])(?:tod[oa]s?\\s+(?:[ao]s\\s+)?)(?=${weekdayWord})|(?<![a-z])(?=de\\s+${weekdayWord}\\s+(?:a|ate)\\s+(?:a\\s+|o\\s+)?${weekdayWord})`).exec(reader.text);
  if (named) {
    const found = weekdaysIn(reader.text.slice(named.index));
    if (found) {
      reader.cut(named.index, found.index + found.length);
      return { every: "week", interval: 1, days: found.days };
    }
  }
  if (reader.take("tod(?:o|os os)\\s+(?:santo\\s+)?dias?(?![a-z])|diariamente(?![a-z])")) return { every: "day", interval: 1 };
  if (reader.take("tod(?:a|as as)\\s+semanas?(?![a-z])|semanalmente(?![a-z])")) return { every: "week", interval: 1 };
  if (reader.take("tod(?:o|os os)\\s+(?:mes|meses)(?![a-z])|mensalmente(?![a-z])")) return { every: "month", interval: 1, date: partsOf(today).date };
  return undefined;
}

function repeating(repeat: Repeat, said: { clock: Clock | undefined; day: Day | undefined; until: Day | undefined; today: Day; minuteNow: number;
  context: WhenContext }): When {
  const { clock, context, today } = said;
  if ((repeat.date !== undefined && (repeat.date < 1 || repeat.date > 31)) ||
      (repeat.every === "year" && repeat.date! > daysInMonth(2024, repeat.month!))) return ask("Essa data não existe no calendário. Qual é o dia?");
  const start = said.day ?? today;
  if (repeat.every === "hour") {
    const rule: Rule = { ...repeat, start, minute: clock?.minute ?? said.minuteNow, ...(said.until ? { until: said.until } : {}) };
    const at = nextOccurrence(rule, context.now, context.zone, context.asleep);
    return at === undefined ? ask("Essa repetição já teria acabado. Até quando ela vai?") : { kind: "repeat", rule, at };
  }
  // For a habit, "às 7" is 7h and "às 3" is a question: nobody means every dawn without saying so.
  if (clock?.vague && clock.minute < 5 * 60) return ask(`Todo dia às ${sayMinute(clock.minute)} da madrugada ou às ${sayMinute(clock.minute + 720)}? Diga o horário completo.`);
  const days = repeat.every === "week" && !repeat.days ? [weekday(start)] : repeat.days;
  const { date, month } = partsOf(start);
  const rule: Rule = { ...repeat, start, minute: clock?.minute ?? context.early, ...(days ? { days } : {}),
    ...(repeat.date !== undefined && said.day ? { date, ...(repeat.month === undefined ? {} : { month }) } : {}),
    ...(said.until ? { until: said.until } : {}) };
  const at = nextOccurrence(rule, context.now, context.zone);
  return at === undefined ? ask("Essa repetição já teria acabado. Até quando ela vai?") : { kind: "repeat", rule, at };
}
