/**
 * The touch profile's rules: a phone has one microphone, and the browser's recognizer wants it for itself. One
 * recognizer session is one turn. Pure helpers, so they can be tested without a browser.
 */
import { commonWakeWords, matchWake } from "./voice-listening.ts";

/** This many recognizer sessions in a row without a result stop the microphone with a reason, never a silent loop. */
export const maxMuteTurns = 3;

export type FinalResult = { index: number; text: string; confidence: number | undefined };

const words = (text: string) => text.normalize("NFD").replace(/\p{M}+/gu, "").toLocaleLowerCase("pt-BR").match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The turn's text, from final results only. Android reports partial text as "final" with confidence 0, and may repeat
 * a phrase as a longer one ("abre", "abre o", "abre o uso"): the first kind is dropped, the second replaced.
 */
export function finalText(results: readonly FinalResult[]): string {
  const parts = new Map<number, string>();
  for (const { index, text, confidence } of results) {
    if (confidence === 0 || !words(text).length) continue;
    parts.set(index, text.trim());
  }
  const kept: string[] = [];
  for (const [, text] of [...parts].sort(([a], [b]) => a - b)) {
    const previous = words(kept.at(-1) ?? ""), next = words(text);
    if (previous.length && previous.every((word, index) => next[index] === word)) kept[kept.length - 1] = text;
    else kept.push(text);
  }
  return kept.join(" ");
}

/**
 * The touch is the wake word, so "void" at the start is only a name: it is taken off. Words that are real ones in
 * Portuguese ("boi", "voi") stay, because nothing needed waking here. Empty when only the name was said.
 */
export function withoutWakeWord(text: string, wakeWords: readonly string[]): string {
  const common = new Set(commonWakeWords.map((word) => words(word).join(" ")));
  const match = matchWake(text, wakeWords.filter((word) => !common.has(words(word).join(" "))), "start");
  return match ? match.command : text;
}

export type SpeechSign = "start" | "sound" | "speech" | "result" | "silence" | "end";

/**
 * A level for the particles without reading the microphone, which the recognizer holds: each of its events moves a
 * target, the level follows it, and every result is a small pulse. It shows that VOID hears, not how loud it is.
 */
export class SyntheticLevel {
  private target = 0;
  private value = 0;
  private pulseAt = -Infinity;
  private at = 0;

  sign(sign: SpeechSign, now: number) {
    this.read(now);
    if (sign === "result") { this.pulseAt = now; this.target = Math.max(this.target, 0.35); }
    else this.target = { start: 0.04, sound: 0.2, speech: 0.4, silence: 0.04, end: 0 }[sign];
  }

  read(now: number): number {
    const elapsed = Math.max(0, now - this.at);
    this.at = now;
    this.value += (this.target - this.value) * (1 - Math.exp(-elapsed / 120));
    const pulse = 0.35 * Math.exp(-Math.max(0, now - this.pulseAt) / 180);
    const breath = this.target > 0.1 ? 0.06 * Math.sin(now / 90) : 0;
    return Math.min(1, Math.max(0, this.value + pulse + breath));
  }
}
