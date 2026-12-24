import type { Snapshot, Turn } from "./contracts.js";
import { acronyms, terms } from "./voice-lexicon.ts";

/** Reply text as it should be spoken. The text on screen is never changed: this runs only on the way to the voice. */
export function speakableText(text: string): string {
  const prose = text.replace(/\r\n?/g, "\n")
    // The fixed sources line under a researched reply is for the screen, not for the voice.
    .replace(/^Fontes: \d+ · pesquisa de \d{2}\/\d{2}\/\d{4}\.[^\n]*$/gmu, "")
    .replace(/^Esta pesquisa é de há \d+ dias?\. Diga "atualiza" para pesquisar de novo\.$/gmu, "")
    .replace(/^ {0,3}(~{3,}|\x60{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))/gm, "\n")
    .replace(/^(?: {4}|\t).+$/gm, "")
    .replace(/^.*\|.*\n[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*(?:\n.*\|.*)*/gm, "")
    .replace(/(\x60+)[^\n]*?\1/g, "")
    .replace(/^[ \t]*\[[^\]\n]+\]:[ \t]*.+$/gm, "")
    .replace(/!?\[([^\]\n]*)\]\([^()\n]*(?:\([^()\n]*\)[^()\n]*)*\)/g, "$1")
    .replace(/!?\[([^\]\n]+)\]\[[^\]\n]*\]/g, "$1")
    .replace(/<?(?:[a-z][a-z\d+.-]*:\/\/|www\.)[^\s<>]+>?/gi, (url) => url.match(/[.!?,;:]+$/)?.[0] ?? "")
    .replace(/<\/?[a-z][^>\n]*>/gi, "")
    .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$|^[ \t]*={2,}$/gm, "")
    .replace(/^[ \t]*(?:>+[ \t]*|#{1,6}[ \t]+|[-+*•][ \t]+|\d+[.)][ \t]+)/gm, "")
    .replace(/[*_~#]+/g, "");
  return spoken(prose)
    .replace(/[ \t]+([,.!?;:])/g, "$1")
    .replace(/([,;:])(?:[ \t]*[,;:])+/g, "$1")
    .replace(/^[ \t]*[,;:.]+[ \t]*/gm, "")
    .split(/\n+/).map((line) => line.trim()).filter((line) => /[\p{L}\p{N}]/u.test(line))
    .join("\n").replace(/[ \t]+/g, " ");
}

// ---------- numbers ----------

const units = ["zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "doze", "treze",
  "catorze", "quinze", "dezesseis", "dezessete", "dezoito", "dezenove"];
const tens = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"];
const hundreds = ["", "cento", "duzentos", "trezentos", "quatrocentos", "quinhentos", "seiscentos", "setecentos", "oitocentos", "novecentos"];

function feminineWord(word: string) {
  return word === "um" ? "uma" : word === "dois" ? "duas" : word.replace(/entos$/, "entas");
}

function belowThousand(n: number, feminine: boolean): string {
  if (n === 100) return "cem";
  const parts: string[] = [];
  const h = Math.floor(n / 100), rest = n % 100;
  if (h) parts.push(hundreds[h]!);
  if (rest) parts.push(rest < 20 ? units[rest]! : tens[Math.floor(rest / 10)]! + (rest % 10 ? " e " + units[rest % 10]! : ""));
  const words = parts.join(" e ");
  return feminine ? words.split(" ").map(feminineWord).join(" ") : words;
}

/** A non-negative integer in pt-BR words, up to 999 999 999 999. Larger or invalid values stay as digits. */
export function numberWords(value: number, feminine = false): string {
  if (!Number.isSafeInteger(value) || value < 0 || value >= 1e12) return String(value);
  if (value === 0) return "zero";
  const groups: [number, string, string][] = [[1e9, "bilhão", "bilhões"], [1e6, "milhão", "milhões"], [1e3, "mil", "mil"]];
  const parts: string[] = [];
  let rest = value;
  for (const [size, one, many] of groups) {
    const count = Math.floor(rest / size);
    rest %= size;
    if (!count) continue;
    if (size === 1e3) parts.push(count === 1 ? "mil" : belowThousand(count, feminine) + " mil");
    else parts.push(belowThousand(count, false) + " " + (count === 1 ? one : many));
  }
  if (rest) parts.push(belowThousand(rest, feminine));
  if (parts.length === 1) return parts[0]!;
  // "mil e duzentos", "mil e vinte", but "mil duzentos e trinta".
  const last = parts.pop()!;
  return parts.join(" ") + (rest && (rest < 100 || rest % 100 === 0) ? " e " : " ") + last;
}

const months = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const digits = (text: string) => Number(text.replace(/\./g, ""));

function money(integer: string, cents: string | undefined, one: string, many: string) {
  const whole = digits(integer);
  const fraction = cents ? Number(cents) : 0;
  const amount = whole >= 1e6 ? String(whole) + " " + many : whole === 1 ? "um " + one : numberWords(whole) + " " + many;
  if (!fraction) return amount;
  const centavos = (fraction === 1 ? "um centavo" : numberWords(fraction) + " centavos");
  return whole ? amount + " e " + centavos : centavos;
}

const unitNames: Record<string, [string, string]> = {
  kB: ["quilobyte", "quilobytes"], KB: ["quilobyte", "quilobytes"], MB: ["megabyte", "megabytes"], GB: ["gigabyte", "gigabytes"],
  TB: ["terabyte", "terabytes"], ms: ["milissegundo", "milissegundos"], km: ["quilômetro", "quilômetros"], kg: ["quilo", "quilos"],
  GHz: ["gigahertz", "gigahertz"], MHz: ["megahertz", "megahertz"], Mbps: ["megabit por segundo", "megabits por segundo"],
};
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const unitPattern = new RegExp("(?<![\\p{L}\\p{N}.,])(\\d+(?:,\\d+)?)\\s?(" + Object.keys(unitNames).map(escape).join("|") + ")(?![\\p{L}\\p{N}])", "gu");
const acronymPattern = new RegExp("(?<![\\p{L}\\p{N}_.])(" + Object.keys(acronyms).sort((a, b) => b.length - a.length).map(escape).join("|") + ")(?![\\p{L}\\p{N}_])", "gu");
const termEntries = new Map(Object.entries(terms).map(([key, value]) => [key.toLocaleLowerCase("pt-BR"), value]));
const termPattern = new RegExp("(?<![\\p{L}\\p{N}_.])(" + Object.keys(terms).sort((a, b) => b.length - a.length).map(escape).join("|") + ")(?![\\p{L}\\p{N}_]|\\.[\\p{L}])", "giu");

/** Numbers, dates, units, symbols and foreign words, written the way a pt-BR voice should read them. */
function spoken(text: string): string {
  return text
    // Emoji and pictographs, skin tones, joiners and variation selectors: read badly or not at all.
    .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u{FE0E}\u{FE0F}\u{200D}\u{20E3}]/gu, "")
    .replace(/[•◦▪▫►▶◀◆◇★☆✓✔✗✘※¶§|\\^{}[\]]/gu, " ")
    .replace(/\s*(?:→|⇒|->|=>)\s*/g, ", ")
    .replace(/\s+&\s+/g, " e ")
    // Ellipses and spaced dashes are pauses.
    .replace(/[ \t]*(?:…|\.{3,})[ \t]*(?=[\p{L}\p{N}])/gu, ", ")
    .replace(/[ \t]*(?:…|\.{3,})/g, ".")
    .replace(/[ \t]+[—–-][ \t]+/g, ", ")
    .replace(/[—–]/g, ", ")
    .replace(/[ \t]*\([ \t]*([^()\n]*?)[ \t]*\)/g, ", $1,")
    // Money before thousands separators are removed: "R$ 1.234,56".
    .replace(/(?<![\p{L}\p{N}])R\$\s?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{2}))?(?![\d,])/gu, (_, integer: string, cents?: string) => money(integer, cents, "real", "reais"))
    .replace(/(?<![\p{L}\p{N}])(?:US\$|\$)\s?(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,](\d{2}))?(?![\d,])/gu, (_, integer: string, cents?: string) =>
      money(integer.replace(/,/g, "."), cents, "dólar", "dólares"))
    .replace(/(?<![\p{L}\p{N}])€\s?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{2}))?(?![\d,])/gu, (_, integer: string, cents?: string) => money(integer, cents, "euro", "euros"))
    // Versions: "v26.13.1" and "26.13.1"; "1.000" and "12.500.000" are pt-BR thousands.
    .replace(/(?<![\p{L}\p{N}.])v(\d+(?:\.\d+){1,3})(?![\p{L}\p{N}]|\.\d)/giu, (_, version: string) => "versão " + version.split(".").join(" ponto "))
    .replace(/(?<![\p{L}\p{N}.,])(\d+(?:\.\d+){1,3})(?![\p{L}\p{N}]|[.,]\d)/gu, (number: string) => {
      const [first, ...groups] = number.split(".");
      return first!.length <= 3 && groups.every((group) => group.length === 3) ? number.replace(/\./g, "") : number.split(".").join(" ponto ");
    })
    // Dates: "16/11/2026", "16/11".
    .replace(/(?<![\p{L}\p{N}/])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\p{L}\p{N}/])|(?<![\p{L}\p{N}/])(\d{2})\/(\d{2})(?![\p{L}\p{N}/])/gu,
      (match, d1?: string, m1?: string, year?: string, d2?: string, m2?: string) => {
        const day = Number(d1 ?? d2), month = Number(m1 ?? m2);
        if (day < 1 || day > 31 || month < 1 || month > 12) return match;
        return (day === 1 ? "primeiro" : String(day)) + " de " + months[month - 1] + (year ? " de " + year : "");
      })
    // Times: "14h30", "24h", "14:30".
    .replace(/(?<![\p{L}\p{N}:])(\d{1,2})(?:h(\d{2})?|:(\d{2}))(?![\p{L}\p{N}:])/gu, (match, h: string, m1?: string, m2?: string) => {
      const hours = Number(h), minutes = Number(m1 ?? m2 ?? 0);
      if (hours > 24 || minutes > 59 || (m2 !== undefined && hours > 23)) return match;
      const spokenHours = numberWords(hours, true) + (hours === 1 ? " hora" : " horas");
      return minutes ? spokenHours + " e " + numberWords(minutes) + (minutes === 1 ? " minuto" : " minutos") : spokenHours;
    })
    .replace(/(\d+(?:,\d+)?)\s?%/g, (_, number: string) => number.replace(",", " vírgula ") + " por cento")
    .replace(unitPattern, (_, number: string, unit: string) => {
      const [one, many] = unitNames[unit]!;
      return number.replace(",", " vírgula ") + " " + (number === "1" ? one : many);
    })
    .replace(/(?<![\p{L}\p{N},.])(\d+),(\d+)(?![\p{L}\p{N}]|,\d)/gu, "$1 vírgula $2")
    .replace(/(?<=\p{L})\/(?=\p{L})/gu, " ")
    .replace(acronymPattern, (word: string) => acronyms[word] ?? word)
    .replace(termPattern, (word: string) => termEntries.get(word.toLocaleLowerCase("pt-BR")) ?? word);
}

// ---------- what is spoken, and in which parts ----------

const abbreviation = /(?:^|\s)(?:Sr|Sra|Srta|Dr|Dra|Prof|etc|ex|aprox|pág|nº|vs)\.$/iu;

/** Sentences of spoken text, kept whole. Lines are sentences too. */
export function sentences(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\n+/)) {
    let current = "";
    for (const piece of line.split(/(?<=[.!?])\s+/u)) {
      current = current ? current + " " + piece : piece;
      if (!abbreviation.test(current)) { out.push(current.trim()); current = ""; }
    }
    if (current.trim()) out.push(current.trim());
  }
  return out.filter((sentence) => /[\p{L}\p{N}]/u.test(sentence));
}

/** Splits a sentence longer than `limit` at a comma, else at a space. */
function bounded(sentence: string, limit: number): string[] {
  const out: string[] = [];
  let rest = sentence;
  while (rest.length > limit) {
    const prefix = rest.slice(0, limit + 1);
    const comma = prefix.lastIndexOf(", ");
    const space = prefix.lastIndexOf(" ");
    const end = comma > limit / 3 ? comma + 1 : space > 0 ? space : limit;
    out.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** The browser's own voice: one sentence at a time (long ones split), so a reply starts quickly and pauses naturally. */
export function sentenceChunks(text: string, limit = 280): string[] {
  return sentences(text).flatMap((sentence) => bounded(sentence, limit));
}

/**
 * ElevenLabs parts: the first sentence alone (it starts playing quickly), then the rest in parts of at most `limit`
 * characters. Few requests keep the per-minute cap, and each part is stitched to the previous one.
 */
export function voiceParts(text: string, limit = 1_000): string[] {
  const chunks = sentenceChunks(text, 250);
  if (!chunks.length) return [];
  const parts = [chunks[0]!];
  let current = "";
  for (const chunk of chunks.slice(1).flatMap((item) => bounded(item, limit))) {
    if (current && current.length + 1 + chunk.length > limit) { parts.push(current); current = ""; }
    current = current ? current + " " + chunk : chunk;
  }
  if (current) parts.push(current);
  return parts;
}

/**
 * What is spoken of a reply when it is over the per-response limit: the research summary when there is one,
 * else the first sentences, and a pointer to the screen. Short replies are spoken whole.
 */
export function voiceScript(text: string, limit: number, summary?: string): string {
  if (text.length <= limit) return text;
  const tail = " A resposta completa está na tela.";
  const budget = Math.max(0, Math.min(600, limit - tail.length));
  const source = summary ? speakableText(summary) : text;
  let spokenText = "";
  for (const sentence of sentenceChunks(source, budget || 1)) {
    if (spokenText && spokenText.length + 1 + sentence.length > budget) break;
    spokenText = spokenText ? spokenText + " " + sentence : sentence;
    if (spokenText.length >= budget) break;
  }
  return (spokenText.slice(0, budget).trim() + tail).trim().slice(0, limit);
}

export function finalReply(snapshot: Snapshot, turn: Turn): string | undefined {
  if (turn.ui) return undefined;
  if (!turn.response || turn.failure || snapshot.active?.turnId === turn.id) return;
  if (!turn.executionId) return turn.response;
  if (!turn.response.startsWith("Execução concluída.\n\n")) return;
  if (snapshot.executions.find(({ id }) => id === turn.executionId)?.status !== "completed") return;
  // The existing persisted format puts the synthesis or the fallback in the second block.
  const body = turn.response.split("\n\n", 2)[1];
  if (!body || /^(?:## Resultados dos especialistas$|Nenhuma etapa concluída\.$|Não consegui concluir a síntese automática\.|Os resultados disponíveis estão abaixo\.|O orçamento da execução não permitiu gerar a síntese\.|Os resultados excederam o tamanho aceito pela síntese\.)/u.test(body)) return;
  return turn.response;
}

/** What the turn has to tell about the paid quotas ("Modo econômico até 14:30: …"), when it has something. */
const quotaNotice = (snapshot: Snapshot, turn: Turn) =>
  snapshot.notices.filter((notice) => notice.turnId === turn.id && notice.type === "quota").map(({ text }) => text).join(" ");

/** The final reply with the quota notice after it: the notice is shown under the answer, but heard with it. */
export function spokenReply(snapshot: Snapshot, turn: Turn): string | undefined {
  const reply = finalReply(snapshot, turn);
  const notice = quotaNotice(snapshot, turn);
  return reply && notice ? reply + "\n\n" + notice : reply;
}

/** The spoken text of a turn within the per-response limit (voiceScript). A long reply is shortened, never the notice. */
export function spokenScript(snapshot: Snapshot, turn: Turn, limit: number, summary?: string): string {
  const whole = speakableText(spokenReply(snapshot, turn) ?? "");
  const notice = speakableText(quotaNotice(snapshot, turn));
  if (whole.length <= limit || !notice || notice.length >= limit / 2) return voiceScript(whole, limit, summary);
  return voiceScript(speakableText(finalReply(snapshot, turn) ?? ""), limit - notice.length - 1, summary) + " " + notice;
}
