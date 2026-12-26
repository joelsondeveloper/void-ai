/**
 * Listening helpers shared by the browser microphone (web/app/voice-input.ts) and the server configuration.
 * Pure functions and small value classes only: no audio, no timers, no logging. Transcripts never leave them.
 */
import { panelRegistry } from "./ui-contracts.ts";

// ---------- wake word ----------

/** What pt-BR recognizers commonly hear for "Void". VOID_WAKE_WORDS replaces this list. */
export const defaultWakeWords: readonly string[] = Object.freeze(["void", "voide", "vóide", "voy", "voyd", "boid", "boide", "boi", "voi"]);
/**
 * Weak forms: how "void" sounds spelled in Portuguese ("voide", "vóide", "vói") and likely mishearings ("boi"…). They
 * wake only at the start (or after a greeting), in either mode. Only "void" itself, and any word VOID_WAKE_WORDS adds,
 * is strong: in the "anywhere" mode it wakes at any position. "vou" and "vô" are never wake words: they are too common.
 */
export const weakWakeWords: readonly string[] = Object.freeze(["voide", "vóide", "voy", "voyd", "boid", "boide", "boi", "voi"]);
/** Wake words that are also everyday words: on a phone, where the touch already woke VOID, they are not taken off. */
export const commonWakeWords: readonly string[] = Object.freeze(["boi", "voi"]);
/** VOID_WAKE_MODE: "anywhere" (default) also wakes on a strong form in the middle of a sentence; "start" never does. */
export type WakeMode = "anywhere" | "start";
export const parseWakeMode = (raw: string | undefined): WakeMode => raw?.trim().toLowerCase() === "start" ? "start" : "anywhere";
/** A greeting may come before the wake word: "ei void", "e aí void". */
export const wakeGreetings: readonly string[] = Object.freeze(["ei", "oi", "olá", "fala", "e aí", "eaí", "ok", "okay", "hey", "alô", "opa"]);

const fold = (word: string) => word.normalize("NFD").replace(/\p{M}+/gu, "").toLocaleLowerCase("pt-BR");
const tokens = (text: string) => [...text.matchAll(/[\p{L}\p{N}]+/gu)];
const phrase = (text: string) => tokens(text).map(([word]) => fold(word));

/** VOID_WAKE_WORDS: comma-separated, at most 32 entries of 32 characters. Empty or invalid keeps the defaults. */
export function parseWakeWords(raw: string | undefined): string[] {
  const list = (raw ?? "").split(",").map((word) => word.trim().replace(/\s+/g, " "))
    .filter((word) => word.length <= 32 && /[\p{L}\p{N}]/u.test(word));
  return list.length ? [...new Set(list)].slice(0, 32) : [...defaultWakeWords];
}

export interface WakeMatch {
  /**
   * What is sent. At the start: what came after the wake word (may be empty: "void" alone). In the middle of a
   * sentence: the whole sentence, wake word included ("me ajuda num projeto void").
   */
  command: string;
  wake: string;
  greeting: string | null;
  position: "start" | "inside";
}

/** The length in tokens of the longest entry of `list` that starts at token `at`, or 0. */
function sequenceAt(words: string[], list: string[][], at: number) {
  let best = 0;
  for (const entry of list) {
    if (entry.length > best && entry.every((word, index) => words[at + index] === word)) best = entry.length;
  }
  return best;
}

/**
 * The wake policy. Whole words only, accents and case ignored: "avoid" and "devoide" never wake.
 * - Any wake word that is the first word of the utterance, or the first after a greeting ("ei void"), wakes; the
 *   wake word (and greeting) is dropped and the rest is the command.
 * - In the "anywhere" mode, a strong form (not in weakWakeWords) also wakes in the middle of a sentence, and then the
 *   whole sentence is the command: "você poderia me ajudar num projeto void" is sent as said.
 */
export function matchWake(text: string, wakeWords: readonly string[] = defaultWakeWords, mode: WakeMode = "anywhere"): WakeMatch | null {
  const found = tokens(text);
  const words = found.map(([word]) => fold(word));
  const wakes = wakeWords.map(phrase).filter((entry) => entry.length);
  const greeting = sequenceAt(words, wakeGreetings.map(phrase), 0);
  for (const start of greeting ? [greeting, 0] : [0]) {
    const length = sequenceAt(words, wakes, start);
    if (!length) continue;
    const last = found[start + length - 1]!;
    return {
      command: text.slice(last.index + last[0].length).replace(/^[\s\p{P}\p{S}]+/u, "").trim(),
      wake: found.slice(start, start + length).map(([word]) => word).join(" "),
      greeting: start ? found.slice(0, start).map(([word]) => word).join(" ") : null,
      position: "start",
    };
  }
  if (mode !== "anywhere") return null;
  const weak = new Set(weakWakeWords.map((word) => phrase(word).join(" ")));
  const strong = wakes.filter((entry) => !weak.has(entry.join(" ")));
  for (let at = 1; at < words.length; at++) {
    const length = sequenceAt(words, strong, at);
    if (!length) continue;
    return { command: text.trim(), wake: found.slice(at, at + length).map(([word]) => word).join(" "), greeting: null, position: "inside" };
  }
  return null;
}

// ---------- vocabulary ----------

/** Names the recognizer should expect: sent as contextual-biasing phrases where the browser supports them. */
export const vocabulary: readonly string[] = Object.freeze([
  "Void", "workspace", "Meiva", "Florarte", "Remix", "Next.js", "Tavily", "ElevenLabs", "OpenRouter", "TypeScript",
  ...new Set(Object.values(panelRegistry)),
]);
/** A moderate boost on the spec's 0 to 10 scale (1 is neutral): hints, not overrides. */
export const vocabularyBoost = 3;
/**
 * The wake word gets more: the local pack heard "void" as "o lava" or "vou lavar". Not the maximum, so that "vou"
 * stays "vou" (and "vou" never wakes anyway).
 */
export const wakeBoost = 6;
/** The phrases for SpeechRecognition.phrases: each name once, the wake word with its own boost. */
export function biasPhrases(): { phrase: string; boost: number }[] {
  return vocabulary.map((phrase) => ({ phrase, boost: phrase === "Void" ? wakeBoost : vocabularyBoost }));
}

/**
 * Post-recognition corrections, applied to the text that is sent and never to common words alone.
 * Each source is matched as whole words, accents and case ignored. VOID_VOICE_CORRECTIONS adds or overrides entries.
 */
export const defaultCorrections: readonly (readonly [string, string])[] = Object.freeze(([
  ["uor space", "workspace"], ["uork space", "workspace"], ["uorkspace", "workspace"], ["work space", "workspace"],
  ["next js", "Next.js"], ["nexty js", "Next.js"], ["next jota esse", "Next.js"],
  ["eleven labs", "ElevenLabs"], ["élevem labs", "ElevenLabs"], ["open router", "OpenRouter"], ["open rauter", "OpenRouter"],
  ["tavili", "Tavily"], ["távili", "Tavily"], ["ri mix", "Remix"], ["rimix", "Remix"], ["mei va", "Meiva"],
  ["flor arte", "Florarte"], ["type script", "TypeScript"], ["taipe script", "TypeScript"], ["taip script", "TypeScript"],
] as [string, string][]).map(([from, to]) => Object.freeze([from, to] as const)));

/** VOID_VOICE_CORRECTIONS: "ouvido=certo;outro ouvido=outro certo". At most 64 entries; malformed entries are skipped. */
export function parseCorrections(raw: string | undefined): [string, string][] {
  const extra = (raw ?? "").split(";").flatMap((entry) => {
    const [from, to, ...rest] = entry.split("=").map((part) => part.trim().replace(/\s+/g, " "));
    return from && to && !rest.length && from.length <= 64 && to.length <= 64 && phrase(from).length ? [[from, to] as [string, string]] : [];
  }).slice(0, 64);
  const merged = new Map<string, [string, string]>(defaultCorrections.map(([from, to]) => [phrase(from).join(" "), [from, to]]));
  for (const [from, to] of extra) merged.set(phrase(from).join(" "), [from, to]);
  return [...merged.values()];
}

/** Rewrites only the configured sequences, matched word by word with nothing but spaces between them. */
export function applyCorrections(text: string, corrections: readonly (readonly [string, string])[] = defaultCorrections): string {
  const found = tokens(text);
  const words = found.map(([word]) => fold(word));
  const entries = corrections.map(([from, to]) => ({ from: phrase(from), to })).filter(({ from }) => from.length)
    .sort((a, b) => b.from.length - a.from.length);
  let output = "", cursor = 0;
  for (let i = 0; i < found.length;) {
    const entry = entries.find(({ from }) => from.every((word, k) => words[i + k] === word &&
      (k === 0 || /^\s+$/.test(text.slice(found[i + k - 1]!.index + found[i + k - 1]![0].length, found[i + k]!.index)))));
    if (!entry) { i++; continue; }
    const first = found[i]!, last = found[i + entry.from.length - 1]!;
    output += text.slice(cursor, first.index) + entry.to;
    cursor = last.index + last[0].length;
    i += entry.from.length;
  }
  return output + text.slice(cursor);
}

// ---------- end of utterance ----------

/**
 * An adaptive volume threshold. It estimates the room's background level in the first moments of a capture and
 * keeps following it, so a fan or an air conditioner above the old fixed 0.015 no longer counts as speech forever.
 */
export class NoiseGate {
  private readonly frames: number[] = [];
  private floor: number | undefined;
  constructor(private readonly options = { calibrationMs: 1_500, fallback: 0.015, min: 0.006, max: 0.08, ratio: 2.5, margin: 0.006 },
    /** The room's level, when the passive calibration already knows it: no need to measure it again. */
    known?: number) { this.floor = known; }

  /** The estimated background level, once enough frames were seen. */
  get noise(): number | undefined {
    if (this.floor !== undefined) return this.floor;
    return this.frames.length >= 5 ? percentile(this.frames, 0.3) : undefined;
  }

  get threshold(): number {
    const noise = this.noise;
    const { fallback, min, max, ratio, margin } = this.options;
    if (noise === undefined) return fallback;
    const adaptive = Math.min(max, Math.max(min, noise * ratio, noise + margin));
    // While still measuring the room, never stricter than the old fixed threshold: speech right after the click counts.
    return this.floor === undefined ? Math.min(fallback, adaptive) : adaptive;
  }

  /**
   * Feeds one frame's RMS level; true when it is louder than the background. `frozen` (strict barge-in, while VOID
   * speaks): once measured, the floor does not move, so VOID's own echo never raises it.
   */
  observe(rms: number, elapsedMs: number, frozen = false): boolean {
    const loud = rms >= this.threshold;
    if (frozen && this.floor !== undefined) return loud;
    if (this.floor === undefined) {
      this.frames.push(rms);
      if (elapsedMs >= this.options.calibrationMs && this.frames.length >= 5) this.floor = percentile(this.frames, 0.3);
      return loud;
    }
    // Quiet frames follow the room quickly; loud ones creep in slowly, so a noise that starts later is learned in seconds.
    this.floor += (rms - this.floor) * (loud ? 0.003 : rms < this.floor ? 0.3 : 0.05);
    return loud;
  }
}

function percentile(values: readonly number[], rank: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(rank * sorted.length))]!;
}

/** A trailing word that says the sentence goes on: "e", "mas", "então", "que", "tipo", "pra", "de"… */
const connectors = new Set(["e", "mas", "entao", "que", "tipo", "pra", "para", "de", "do", "da", "dos", "das", "com", "ou",
  "porque", "se", "quando", "como", "o", "a", "os", "as", "um", "uma", "no", "na", "em", "pro", "nem", "ate", "sobre"]);
/** A trailing word that usually closes a command. */
const closers = new Set(["configuracoes", "uso", "limites", "memoria", "pesquisas", "workspace", "sessoes", "conversa", "focus",
  "obrigado", "obrigada", "valeu", "pronto", "isso", "sim", "nao", "ok", "agora", "favor"]);

export type UtteranceShape = "complete" | "neutral" | "incomplete";

/** How finished the words so far sound. `final` is true when the recognizer closed the last segment. */
export function utteranceShape(text: string, final: boolean): UtteranceShape {
  const words = phrase(text);
  const last = words.at(-1);
  if (!last) return "neutral";
  if (connectors.has(last)) return "incomplete";
  return final || closers.has(last) ? "complete" : "neutral";
}

/** The silence that ends an utterance. `ceilingMs` is the user's "pause between phrases" setting: never exceeded. */
export function pauseFor(shape: UtteranceShape, ceilingMs: number): number {
  if (shape === "incomplete") return ceilingMs;
  const wait = shape === "complete" ? Math.max(450, Math.round(ceilingMs * 0.4)) : Math.max(600, Math.round(ceilingMs * 0.65));
  return Math.min(wait, ceilingMs);
}

/** After stop(), how long to wait for the recognizer's last final result. Longer while a partial is still open. */
export function finalWaitMs(partialPending: boolean): number {
  return partialPending ? 4_000 : 1_500;
}

// ---------- barge-in ----------

/** Hesitations and single letters: sound, not a request. */
const fillers = new Set(["ah", "ahn", "aham", "eh", "hum", "hm", "hmm", "mm", "mhm", "uh", "uhm", "uhum", "oh", "ô", "hã", "han"]);
/** At this share of the heard words found in what VOID is saying, what was heard is VOID's own voice coming back. */
const echoShare = 0.6;

/** Phase 2, strict barge-in: words that only say "I am listening" and never interrupt on their own (pt-BR, inferred). */
const backchannels = new Set(["ta", "tá", "sim", "ok", "okay", "certo", "beleza", "entendi", "isso", "legal", "show", "uhum", "aham",
  "hum", "ah", "ahn", "oi", "nossa", "verdade", "claro", "pois", "exato"]);

/** Said alone, they stop VOID at once: the order is the interruption itself, not a message (the wake word too). */
const stopWords = new Set(["para", "pare", "parou", "espera", "espere", "pera", "chega", "silencio"]);

/** `stop`: only stop words, so there is nothing to send. */
export type BargeVerdict = { commit: true; stop?: true } | { commit: false; reason: "sem palavras" | "ruído" | "wake" | "eco" | "poucas palavras" };

/** Only stop words or the wake word, hesitations aside ("espera, para", "void"). */
export function onlyStops(text: string, wakeWords: readonly string[] = defaultWakeWords): boolean {
  const names = new Set(wakeWords.map(phrase).filter((entry) => entry.length === 1).map(([word]) => word!));
  const words = phrase(text).filter((word) => word.length > 1 && !fillers.has(word));
  return words.length > 0 && words.length <= 4 && words.every((word) => stopWords.has(word) || names.has(word));
}

/** The recognizer mishears VOID's own voice by an ending ("parar", "parabéns" → "para"): the same first letters count. */
const soundsLike = (word: string, said: string) => word === said ||
  (word.length >= 4 && said.length >= 4 && word.slice(0, 4) === said.slice(0, 4));

/**
 * Whether what the microphone heard over VOID's voice is the user talking to VOID (commit: stop the voice, the text is
 * the next message) or not: no words, only hesitations, only the wake word, or VOID's own voice heard back (echo).
 * `speaking`: the part VOID is saying now and the one before. Words are compared folded (no accents, no case).
 */
/**
 * Words over VOID's voice: commit (interrupt) or why not. `minWords` above 1 is the strict barge-in of Phase 2: that many
 * words that are not a backchannel. `stops` (flag bargeAberto): stop words alone interrupt, and VOID's own voice is also
 * recognized when misheard.
 */
export function bargeVerdict(heard: string, speaking: readonly string[], wakeWords: readonly string[] = defaultWakeWords,
  mode: WakeMode = "anywhere", minWords = 1, stops = false): BargeVerdict {
  if (!phrase(heard).length) return { commit: false, reason: "sem palavras" };
  if (stops) {
    const all = phrase(heard).filter((word) => word.length > 1 && !fillers.has(word));
    if (!all.length) return { commit: false, reason: "ruído" };
    const said = speaking.flatMap(phrase);
    const own = all.filter((word) => !said.some((other) => soundsLike(word, other)));
    // Stop words alone, and not one of them may be VOID's own voice coming back.
    if (own.length === all.length && onlyStops(heard, wakeWords)) return { commit: true, stop: true };
    if (1 - own.length / all.length >= echoShare) return { commit: false, reason: "eco" };
    return minWords > 1 && own.filter((word) => !backchannels.has(word)).length < minWords ? { commit: false, reason: "poucas palavras" } : { commit: true };
  }
  const wake = matchWake(heard, wakeWords, mode);
  const words = phrase(wake?.position === "start" ? wake.command : heard).filter((word) => word.length > 1 && !fillers.has(word));
  if (!words.length) return { commit: false, reason: wake?.position === "start" && !phrase(wake.command).length ? "wake" : "ruído" };
  const echo = new Set(speaking.flatMap(phrase));
  const repeated = words.filter((word) => echo.has(word)).length;
  if (repeated / words.length >= echoShare) return { commit: false, reason: "eco" };
  if (minWords > 1 && words.filter((word) => !backchannels.has(word) && !echo.has(word)).length < minWords) {
    return { commit: false, reason: "poucas palavras" };
  }
  return { commit: true };
}

// ---------- configuration sent to the browser ----------

export interface ListeningConfig {
  wakeWords: string[];
  wakeMode: WakeMode;
  corrections: [string, string][];
  bargeIn: boolean;
  /** VOID_BARGE_CONFIRM_MS: after the voice is lowered (duck), how long real words have to come before it is restored. */
  bargeConfirmMs: number;
  debug: boolean;
}

function confirmMs(raw: string | undefined) {
  const text = raw?.trim() ?? "";
  const value = Number(text);
  return /^\d+$/.test(text) && value >= 500 && value <= 5_000 ? value : 3_000;
}

export const defaultListening = (): ListeningConfig => ({
  wakeWords: [...defaultWakeWords], wakeMode: "anywhere", corrections: defaultCorrections.map(([from, to]) => [from, to]),
  bargeIn: true, bargeConfirmMs: 3_000, debug: false,
});

/**
 * VOID_WAKE_WORDS, VOID_WAKE_MODE=anywhere|start, VOID_VOICE_CORRECTIONS, VOID_BARGE_IN=on|off (default on),
 * VOID_BARGE_CONFIRM_MS (500 to 5000, default 3000), VOID_DEBUG_VOICE=1.
 */
export function listeningConfiguration(env: Readonly<Record<string, string | undefined>>): ListeningConfig {
  return {
    wakeWords: parseWakeWords(env.VOID_WAKE_WORDS),
    wakeMode: parseWakeMode(env.VOID_WAKE_MODE),
    corrections: parseCorrections(env.VOID_VOICE_CORRECTIONS),
    bargeIn: !/^(?:off|0|false|no)$/i.test(env.VOID_BARGE_IN?.trim() ?? ""),
    bargeConfirmMs: confirmMs(env.VOID_BARGE_CONFIRM_MS),
    debug: env.VOID_DEBUG_VOICE?.trim() === "1",
  };
}
