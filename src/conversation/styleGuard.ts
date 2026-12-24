/**
 * Camadas 3 e 4 da personalidade. As travas (sem modelo) corrigem o que o personagem nunca faz: emoji, nome do
 * usuário repetido, resposta longa demais, exclamações em série. Quando uma trava age, o desvio vira o lembrete do
 * turno seguinte, uma linha específica perto do fim do prompt.
 */
import { exampleReplies } from "./dialogExamples.js";

export type Drift = "emoji" | "name" | "long" | "exclamations" | "copy" | "repeat";

export interface StyleContext {
  voice: boolean;
  /** The user's name, from the memory profile, if known. */
  userName?: string | undefined;
  /** The name already appeared in an earlier reply of this conversation: no more uses. */
  nameUsed: boolean;
  /** Research, code or an explicit request for detail: no length cut. */
  allowLong: boolean;
  /** Free conversation (turnKind.ts): the longer limits. */
  talk?: boolean;
  /** The previous reply of this conversation, for the repetition check. */
  previous?: string | undefined;
}

export const lengthLimits = Object.freeze({ text: 110, voice: 45, talkText: 190, talkVoice: 110 });

const emoji = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{20E3}\u{200D}]/gu;
const tidy = (text: string) => text.replace(/[ \t]+([.,;:!?…])/g, "$1").replace(/[ \t]{2,}/g, " ").replace(/[ \t]+\n/g, "\n").trim();
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const capitalize = (text: string) => text.replace(/^(\s*)(\p{Ll})/u, (_all, space: string, letter: string) => space + letter.toLocaleUpperCase("pt-BR"));
const countWords = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** Removes the name past the allowed count: ", Ana" and "Ana, " go; the sentence stays readable. */
function trimName(text: string, name: string, allowed: number): string {
  const pattern = new RegExp("(?<![\\p{L}])" + escape(name) + "(?![\\p{L}])", "giu");
  let seen = 0;
  const marks: number[] = [];
  for (const match of text.matchAll(pattern)) if (++seen > allowed) marks.push(match.index);
  for (const index of marks.reverse()) {
    const before = text.slice(0, index), after = text.slice(index + name.length);
    const comma = before.match(/,\s*$/);
    if (comma) { text = before.slice(0, -comma[0].length) + after; continue; }
    const lead = after.match(/^\s*,\s*/);
    if (lead && (/^\s*$/.test(before) || /[.!?…]\s*$/.test(before))) { text = before + capitalize(after.slice(lead[0].length)); continue; }
  }
  return text;
}

/** Cuts at the last sentence end within the limit. Without one inside the limit, the reply stays whole. */
function cut(text: string, limit: number): string {
  if (countWords(text) <= limit) return text;
  let kept = "";
  for (const sentence of text.match(/[^.!?…]+[.!?…]+["')\]]*\s*/g) ?? []) {
    if (countWords(kept + sentence) > limit) break;
    kept += sentence;
  }
  return kept.trim() || text;
}

/** Applies the guards; `drift` names the ones that changed the reply. */
export function guardStyle(reply: string, context: StyleContext): { text: string; drift: Drift[] } {
  const drift: Drift[] = [];
  let text = reply;
  const noEmoji = text.replace(emoji, "");
  if (noEmoji !== text) { drift.push("emoji"); text = tidy(noEmoji); }
  // "!!" becomes "!", and only the first exclamation of a reply stays one. Code (`...`, ```...```) is left alone.
  let exclamations = 0;
  const calm = text.split(/(```[\s\S]*?```|`[^`\n]*`)/).map((part, index) => index % 2 ? part
    : part.replace(/!{2,}/g, "!").replace(/!(?!=)/g, () => (++exclamations === 1 ? "!" : "."))).join("");
  if (calm !== text) { drift.push("exclamations"); text = calm; }
  if (context.userName && context.userName.length >= 2) {
    const named = trimName(text, context.userName, context.nameUsed ? 0 : 1);
    if (named !== text) { drift.push("name"); text = tidy(named); }
  }
  if (!context.allowLong) {
    const short = cut(text, context.talk ? context.voice ? lengthLimits.talkVoice : lengthLimits.talkText
      : context.voice ? lengthLimits.voice : lengthLimits.text);
    if (short !== text) { drift.push("long"); text = short; }
  }
  // Detect only: the text stays, the next turn's reminder asks to vary.
  if (copiesExample(text)) drift.push("copy");
  if (context.previous && repeats(text, context.previous)) drift.push("repeat");
  return { text, drift };
}

const tokens = (text: string) => text.toLocaleLowerCase("pt-BR").replace(/[^\p{L}\p{N}\s]+/gu, " ").split(/\s+/).filter(Boolean);
/** How many words in a row a reply must share with an example to count as a copy. */
export const copyRun = 6;
const grams = (words: readonly string[], n: number) => words.length < n ? [] : words.slice(0, words.length - n + 1).map((_, i) => words.slice(i, i + n).join(" "));
const exampleGrams = new Set(exampleReplies.flatMap((reply) => grams(tokens(reply), copyRun)));

/** Six or more words in a row taken from an example of the bank. */
export const copiesExample = (reply: string) => grams(tokens(reply), copyRun).some((gram) => exampleGrams.has(gram));

const sentencesOf = (text: string) => text.split(/(?<=[.!?…])\s+/).map((sentence) => tokens(sentence).join(" ")).filter(Boolean);

/** The same opening ("Sinto muito", "Entendo") or the same closing line as the previous reply. */
export function repeats(reply: string, previous: string): boolean {
  const now = tokens(reply), before = tokens(previous);
  if (now.length < 3 || before.length < 3) return false;
  if (now.slice(0, 2).join(" ") === before.slice(0, 2).join(" ")) return true;
  const last = sentencesOf(reply).at(-1), lastBefore = sentencesOf(previous).at(-1);
  return !!last && last === lastBefore && last.split(" ").length >= 3;
}

const driftLines: Record<Drift, string> = {
  long: "respostas longas demais; volte a frases curtas e frias",
  emoji: "sem emoji",
  exclamations: "exclamações demais; afirme com calma",
  name: "o nome do usuário já foi usado nesta conversa; não repita",
  copy: "a última resposta copiou um exemplo; use o estilo com palavras suas",
  repeat: "a última resposta abriu ou fechou igual à anterior; varie a abertura e a assinatura",
};

/** Camada 3: one specific line near the end of the prompt, adjusted to the drift from turn 6 or after a guard acted. */
export function reminderLine(turn: number, drift: readonly Drift[], talk = false): string {
  if (drift.length) {
    return "Lembrete: " + [...new Set(drift)].map((kind) => talk && kind === "long" ? "a última resposta passou do ponto; corte o que não acrescenta" : driftLines[kind]).join("; ") + ".";
  }
  if (talk) return "Lembrete: mantenha a voz do VOID, calma e firme, sem emoji e sem exclamação; ironia só sobre a situação; tema delicado pede calma, sem teatro.";
  if (turn >= 6) return "Lembrete: conversa longa; mantenha a voz do começo: frases curtas, afirmativas e frias, sem emoji e sem exclamação.";
  return "Lembrete: frases curtas e afirmativas; ironia só sobre o problema; tema delicado pede calma, sem teatro.";
}

/** The user's name in the memory profile ("Se chama Ana", "Meu nome é Rui"). */
export function userNameFrom(profile: readonly { text: string }[]): string | undefined {
  for (const { text } of profile) {
    // Case-insensitive by hand: with the i flag, \p{Lu} would also take a lowercase word.
    const match = text.match(/(?:[Ss]e chama|[Mm]e chamo|[Mm]eu nome [ée]|[Nn]ome (?:d[oa] usu[áa]ri[oa] )?[ée]|[Cc]hama-se)\s+(\p{Lu}[\p{L}'-]+)/u);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

/** The user asked for length: detail, a list, step by step, code. */
export const asksForDetail = (message: string) =>
  /(?<!\p{L})(?:detalh|explica(?:r)? (?:melhor|direito|em detalhe)|passo a passo|lista|liste|exemplos?|c[óo]digo|completo|aprofund|tudo sobre)/iu.test(message);
