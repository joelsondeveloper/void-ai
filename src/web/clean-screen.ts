/**
 * Tela limpa (0.3.3): only the particle core on a dark screen, no text and no buttons. Pure rules, no DOM: the saved
 * preference (per device), the shortcut, how long the revealed controls, the alert line and the caption stay, and
 * which messages are worth a line at all. docs/clean-screen.md.
 */
export const cleanScreenKey = "void:clean-screen";
/** The controls revealed by the top edge, Esc or a long press stay this long, then hide again. */
export const revealMs = 4_000;
/** A line for an error that needs the user (microphone denied, no connection, quota) fades after this. */
export const alertMs = 6_000;
/** The reply as a caption, only when it is not heard (voice off or failed), fades after this. */
export const captionMs = 8_000;
/** The mouse this close to the top edge (CSS pixels) reveals the controls. */
export const revealEdge = 48;
/** A touch held this long on the core reveals the controls instead of waking VOID. */
export const longPressMs = 550;

type Store = Pick<Storage, "getItem" | "setItem">;

/** Saved per device: off unless this browser saved "on". Storage that throws (private mode, blocked) reads as off. */
export function readCleanScreen(storage: Store | undefined): boolean {
  try { return storage?.getItem(cleanScreenKey) === "on"; }
  catch { return false; }
}

/** Saves the choice for this device; a storage that throws only loses the memory, never the current page. */
export function writeCleanScreen(storage: Store | undefined, on: boolean): void {
  try { storage?.setItem(cleanScreenKey, on ? "on" : "off"); }
  catch { /* This page still switches; the next visit starts from the default. */ }
}

/**
 * The shortcut: Ctrl+. (or ⌘+. on a Mac). Not a plain letter, because any letter opens the text bar in Focus, and not
 * the space bar, which opens it too; Ctrl+K is the command overlay.
 */
export function isCleanShortcut(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): boolean {
  return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === ".";
}

export const cleanShortcutLabel = "Ctrl+.";

export type AlertInput = {
  /** The microphone permission was refused, and the error the voice input shows for it. */
  micDenied: boolean;
  micError: string;
  /** The event stream is reconnecting, or the server could not be reached. */
  offline: boolean;
  /** The last turn failed: its category and the text the interface shows for it. */
  failure?: { category: string; text: string } | undefined;
};

/** Turn failures that mean a limit was reached: the user has to wait or change something. */
const quotaFailures = new Set(["rate_limited", "budget_exceeded"]);

/**
 * The one line the clean screen shows, only for an error the user has to act on; everything else is the particles
 * (the error state of the core, the shiver). Empty when there is nothing to say.
 */
export function actionAlert({ micDenied, micError, offline, failure }: AlertInput): string {
  if (offline) return "Sem conexão com o VOID. Tentando de novo…";
  if (micDenied) return micError || "O acesso ao microfone foi recusado. Confira a permissão deste site no navegador.";
  if (failure && quotaFailures.has(failure.category)) return failure.text;
  return "";
}

export type CaptionInput = {
  /** The voice output is on in Settings. */
  voiceEnabled: boolean;
  /** The reply was not heard (skipped, blocked, failed) or the voice reported an error. */
  notHeard: boolean;
};

/** With a working voice the reply is only heard; otherwise it shows as a short caption under the core. */
export function showCaption({ voiceEnabled, notHeard }: CaptionInput): boolean {
  return !voiceEnabled || notHeard;
}

/** A caption is short: the end of the reply, at most `max` characters, cut at a word. */
export function captionText(reply: string, max = 220): string {
  const text = reply.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const tail = text.slice(-max);
  const space = tail.indexOf(" ");
  return "…" + (space > 0 && space < 40 ? tail.slice(space + 1) : tail);
}
