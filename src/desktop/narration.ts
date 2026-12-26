/**
 * The spoken answer to an action of the Void Link (PC and Android), of a routine or of Spotify.
 *
 * The action runs first, without waiting for any model. Then the host sends the conversation model a minimal,
 * structured fact (what was done, on which kind of device, the status and a failure reason in plain words) and the
 * model says it in one or two short sentences, in the VOID's voice. Whatever fails (the model, its 2.5 s, the paid
 * quota), the fixed sentence of the server is said instead; the action is never undone nor repeated for the answer.
 *
 * What never reaches the model: what the clipboard holds, titles, artists and device names of Spotify, full file
 * paths, links and tokens. The fact is built from fixed words of this module and the user's own short names (an app,
 * a routine), and `safeFact` cleans it once more before it leaves.
 */
import { duration } from "./catalog.js";

/** The statuses a narrated fact may have. */
export type NarratedStatus = "feito" | "falhou" | "aguardando confirmação" | "pausado" | "offline";
/** The device by its kind only: never its name. */
export type NarratedTarget = "PC" | "celular" | "outro aparelho";

export interface NarratedFact {
  /** What was asked, in fixed words: "abrir chrome", "pausar o Spotify", "rodar a rotina modo foco". */
  action: string;
  target?: NarratedTarget;
  status: NarratedStatus;
  /** Why it failed, or what is missing, in plain words. */
  reason?: string;
  /** A short fixed note the user needs ("é só dar o play"). */
  note?: string;
  /** A routine: how many steps ran. */
  steps?: { done: number; total: number };
}

/** A confirmation the model may word: the question must name the action and the target, or the fixed one is said. */
export interface NarratedQuestion {
  /** Words of the action, one of which the question must contain ("fech", "deslig"). */
  verbs: RegExp;
  /** The object of the action, when it has one (the app name): the question must contain it too. */
  object?: string;
  target?: NarratedTarget;
  /** Appended when the question does not say how to answer. */
  answer: string;
}

/** A fixed sentence, and the fact it reports when the model may say it instead. */
export interface Spoken {
  text: string;
  /** What only the user sees (the clipboard): shown on the screen, never sent to a model nor kept in the conversation. */
  shown?: string;
  fact?: NarratedFact;
  ask?: NarratedQuestion;
}

export const narrationLimits = Object.freeze({ timeoutMs: 2_500, lateMs: 4_000, maxOutputTokens: 120, maxChars: 320, field: 80 });

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Paths, links, Spotify URIs, e-mail addresses and token-like strings: none of them is ever said to a model. */
const unsafe = [
  /\b[a-z]:[\\/][^\s"]*/gi, // C:\Users\…, D:/…
  /\\\\[^\s"]+/g, // \\server\share
  /(?:^|\s)~?\/(?:[^\s/"]+\/)+[^\s"]*/g, // /home/user/…
  /\b(?:https?|file|spotify|voidlink):\S*/gi,
  /\b(?:open\.spotify\.com|spotify\.link)\S*/gi,
  /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g,
  /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g, // tokens, keys, ids
];

/** One field of a fact: no path, link or token, one line, short. */
export function safeText(value: string, max: number = narrationLimits.field): string {
  let text = value.replace(/[\r\n\t]+/g, " ");
  for (const pattern of unsafe) text = text.replace(pattern, " ");
  text = text.replace(/\s{2,}/g, " ").replace(/\s+([,.;:])/g, "$1").trim();
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

/** The fact as it is sent: every text field cleaned, nothing else added. */
export function safeFact(fact: NarratedFact): NarratedFact {
  return {
    action: safeText(fact.action) || "a ação",
    ...(fact.target ? { target: fact.target } : {}),
    status: fact.status,
    ...(fact.reason && safeText(fact.reason) ? { reason: safeText(fact.reason, 120) } : {}),
    ...(fact.note && safeText(fact.note) ? { note: safeText(fact.note) } : {}),
    ...(fact.steps ? { steps: { done: fact.steps.done, total: fact.steps.total } } : {}),
  };
}

/** The structured result a model gets, as JSON: also the tool result of the conversation's Void Link tools. */
export function factJson(fact: NarratedFact): string {
  return JSON.stringify(safeFact(fact));
}

/** A failure detail of the Link (free text of the executor) in plain words: no path, link or token, one short line. */
export function plainReason(detail: string | undefined): string {
  const text = safeText(detail ?? "", 100).replace(/[.\s]+$/, "");
  return text || "erro desconhecido";
}

export const targetOf = (place: "phone" | "computer"): NarratedTarget => place === "phone" ? "celular" : "PC";

const targetWords: Record<NarratedTarget, RegExp> = {
  PC: /\b(?:pc|computador|notebook|desktop)\b/,
  celular: /\b(?:celular|telefone|smartphone|android)\b/,
  "outro aparelho": /\baparelho\b/,
};

/** The system prompt of the narration: the VOID's voice and the rules of a spoken result. */
export function narrationPrompt(voice: string | undefined): string {
  return [
    "VOID_NARRATION. Você é o VOID. Uma ação acabou de ser executada, ou tentada, no aparelho do usuário.",
    "Diga o resultado ao usuário em uma ou duas frases curtas, próprias para serem lidas em voz alta, em português do Brasil, no seu tom.",
    "Use só os fatos do JSON. Não invente detalhes, nomes, números nem próximos passos. Não diga que algo foi feito se o status não for \"feito\".",
    "status: feito (deu certo), falhou (não deu; diga o motivo), pausado (o Void Link está pausado), offline (o aparelho não respondeu ou não pode receber), " +
      "aguardando confirmação (nada foi feito ainda).",
    "Com \"aguardando confirmação\", faça uma única pergunta: se o usuário confirma a ação no aparelho (cite os dois). Não fale de prazo. Nos outros casos, não pergunte nada.",
    "Sem listas, Markdown, emoji, aspas de citação, colchetes ou marcador de tom. Não repita o JSON nem o nome dos campos.",
    voice ? "\nSua voz:\n" + voice : "",
  ].filter(Boolean).join("\n");
}

/** The model's sentence, or undefined when it cannot be said: empty, too long, leaking or not a fitting question. */
export function acceptNarration(raw: string, spoken: Spoken): string | undefined {
  const text = raw.replace(/\[tom:[^\]]*\]/gi, "").replace(/[*_#`>]+/g, "").replace(/\s+/g, " ").trim();
  if (!text || text.length > narrationLimits.maxChars) return undefined;
  // Anything a fact may not carry must not come back either (a model that read it elsewhere, or invented it).
  if (unsafe.some((pattern) => { pattern.lastIndex = 0; const found = pattern.test(text); pattern.lastIndex = 0; return found; })) return undefined;
  const sentences = text.split(/(?<=[.!?…])\s+/).filter(Boolean);
  if (sentences.length > 3) return undefined;
  const asks = text.includes("?");
  const { ask, fact } = spoken;
  if (!ask) return asks && fact?.status !== "falhou" && fact?.status !== "offline" && fact?.status !== "pausado" ? undefined : text;
  // A confirmation: one question that names the action and the device, or the fixed one.
  const folded = fold(text);
  if (!asks) return undefined;
  if (!ask.verbs.test(folded)) return undefined;
  if (ask.object && !folded.includes(fold(ask.object))) return undefined;
  if (ask.target && !targetWords[ask.target].test(folded)) return undefined;
  return /\bsim\b/.test(folded) ? text : `${text} ${ask.answer}`;
}

/** What the narration needs from the host: one model call with a deadline. Throws or returns the raw text. */
export type NarrationModel = (request: { system: string; fact: string; signal: AbortSignal }) => Promise<string>;

export interface NarrationOutcome {
  text: string;
  /** "model" when the sentence came from the model; otherwise why the fixed one was said. */
  source: "model" | "fixed" | "timeout" | "failed" | "rejected";
}

/**
 * The sentence to say for a spoken result. Without a fact, or when the model fails, takes longer than the limit or
 * writes something that cannot be said, the fixed sentence. Never throws.
 */
export async function narrate(spoken: Spoken, model: NarrationModel | undefined, voice?: string,
  timeoutMs: number = narrationLimits.timeoutMs): Promise<NarrationOutcome> {
  if (!spoken.fact || !model) return { text: spoken.text, source: "fixed" };
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"timeout">((resolve) => { timer = setTimeout(() => { controller.abort(); resolve("timeout"); }, timeoutMs); });
  try {
    const answer = await Promise.race([model({ system: narrationPrompt(voice), fact: factJson(spoken.fact), signal: controller.signal }), late]);
    if (answer === "timeout") return { text: spoken.text, source: "timeout" };
    const accepted = acceptNarration(answer, spoken);
    return accepted ? { text: accepted, source: "model" } : { text: spoken.text, source: "rejected" };
  } catch {
    return { text: spoken.text, source: controller.signal.aborted ? "timeout" : "failed" };
  } finally {
    clearTimeout(timer);
  }
}

// --- From the catalog to the fact

/** Actions whose answer is the data itself (a list, the clipboard, the PC's status): their fixed answer is said. */
export const speaksData: ReadonlySet<string> = new Set(["clipboard.read", "app.list", "file.find", "downloads.recent", "system.status"]);
/** Actions that carry the user's text (a notification included): no detail of theirs is ever part of a fact. */
const carriesText: ReadonlySet<string> = new Set(["clipboard.read", "clipboard.write", "keyboard.type", "notify"]);

/** The action in fixed words. Never a path, a link or a Spotify search. */
export function actionWords(name: string, params: Record<string, unknown>, summary: string): string {
  switch (name) {
    case "spotify.search": return "abrir a busca no Spotify";
    case "spotify.play": return "abrir no Spotify a playlist salva";
    case "web.open": {
      try { return `abrir o site ${new URL(String(params.url)).hostname.replace(/^www\./, "")}`; } catch { return "abrir um site"; }
    }
    case "folder.add": return `cadastrar a pasta "${String(params.name)}"`;
    case "file.open": return "abrir o arquivo";
    case "clipboard.write": return "copiar um texto";
    // The phone's own actions (docs/research/android-link.md, section 10): fixed words, never the user's label or text.
    case "notify": return "mostrar uma notificação";
    case "alarm.set": return /^\d{2}:\d{2}$/.test(String(params.time)) ? `criar um alarme para as ${String(params.time)}` : "criar um alarme";
    case "timer.set": return typeof params.seconds === "number" ? `começar um timer de ${duration(params.seconds)}` : "começar um timer";
    case "media.playPause": return "tocar ou pausar a música";
    case "system.status": return "ver a bateria e a rede";
    default: return summary;
  }
}

/** The reasons the phone's app gives for a text it could not copy or show: fixed words, so they may enter a fact. */
const textFailures = /^(?:o Android não deixou copiar (?:agora|com o app fechado)(?:\. Ligue "Exibir sobre outros apps" no app Void Link)?|texto inválido|notificação inválida|as notificações do Void Link estão desligadas\. Ligue no app)$/;
/** Why an action failed, in plain words. A text action says only one of the app's fixed reasons, never the text. */
export function failureOf(name: string, detail: string | undefined): string {
  if (!carriesText.has(name)) return plainReason(detail);
  return detail && textFailures.test(detail) ? plainReason(detail) : "erro desconhecido";
}

/** What a Link detail may add to a fact: nothing for text actions, the cleaned sentence for the rest. */
export function linkDetail(name: string, detail: string | undefined): string | undefined {
  if (carriesText.has(name) || !detail) return undefined;
  const text = safeText(detail, 120);
  return text || undefined;
}

const verbs: Record<string, RegExp> = {
  "app.close": /\b(?:fech|encerr)/, "system.sleep": /\b(?:suspend|dorm|hibern|repous)/, "system.restart": /\breinici/,
  "system.shutdown": /\bdeslig/, "keyboard.type": /\b(?:digit|escrev)/, "folder.add": /\b(?:cadastr|adicion|salv|registr)/,
};

/** The confirmation of a catalog action: the question must name the verb, the object (app or folder) and the device. */
export function questionFor(name: string, params: Record<string, unknown>, target: NarratedTarget | undefined, answer: string): NarratedQuestion {
  const object = name === "app.close" || name === "folder.add" ? String(params.name) : undefined;
  const stem = fold(name.split(".").pop() ?? "").slice(0, 4);
  return { verbs: verbs[name] ?? new RegExp("\\b" + stem), ...(object ? { object } : {}), ...(target ? { target } : {}), answer };
}
