import type { CoreMode } from "./particle-core.ts";

/**
 * The page inside the VOID's PC app (desktop-app/, docs/research/desktop-app.md). The app injects `window.voidDesktop`
 * before the page loads and speaks to it with "void:desktop" events; in a browser none of this exists and nothing here
 * changes anything. The page can only report what follows: it gets no other power over the app or the PC.
 */
export type ShellReport =
  /**
   * The person turned the microphone on or off in the page: the tray menu follows. Off is for this page only, as in a
   * browser: the next one opens asleep, waiting for "void". Only the tray's own switch is kept.
   */
  | { type: "listening"; on: boolean }
  /** The recognizer of this WebView does not work here: the app opens the VOID in an Edge window. */
  | { type: "recognition-failed"; reason: string }
  /** What VOID is doing and how loud, 0 to 1, for the mini-VOID. No audio and no words. */
  | { type: "core"; mode: CoreMode; level: number }
  /** "Mostrar bolinha flutuante": the app keeps it on this PC, and shows or hides the mini-VOID at once. */
  | { type: "bubble"; on: boolean }
  /** "Mostrar o texto na tela bloqueada", for the reminders on this PC. */
  | { type: "lock-text"; on: boolean };

export interface DesktopShell {
  /** The tray's switch, not the page's own microphone button. */
  readonly listening: boolean;
  /** Someone can see the mini-VOID now. Undefined in an app from before it existed. */
  readonly mini?: boolean;
  /** Whether the mini-VOID opens with the app. Undefined in an app without this choice. */
  readonly bubble?: boolean;
  /** False while the window is minimized or behind another one. Undefined in an app that does not tell. */
  readonly seen?: boolean;
  /** Windows is locked. Undefined in an app that does not tell. */
  readonly locked?: boolean;
  /** A reminder says what it is about on a locked screen. Undefined in an app that gives no notices by itself. */
  readonly lockText?: boolean;
  report(report: ShellReport): void;
}

/** Between two volumes, in ms: 15 a second. */
export const coreEveryMs = 66;

/** Tells the app the state once, and the volume only while there is a voice to follow and someone sees the mini-VOID. */
export function followCore(shell: DesktopShell | undefined, mode: CoreMode, level: () => number): () => void {
  if (shell?.mini === undefined) return () => {};
  shell.report({ type: "core", mode, level: 0 });
  if (!shell.mini || (mode !== "listen" && mode !== "speak")) return () => {};
  const timer = setInterval(() => shell.report({ type: "core", mode, level: level() }), coreEveryMs);
  return () => clearInterval(timer);
}

export const desktopEvent = "void:desktop";

export const desktopShell = () => (globalThis as { voidDesktop?: DesktopShell }).voidDesktop;

/**
 * The page went out of sight and must let the microphone go. Not in the PC app: there, a hidden page is the tray mode,
 * and it keeps listening until the menu says otherwise.
 */
export const pageAway = () => document.hidden && !desktopShell();

/** Awake, the person is certainly talking to VOID. Asleep, noise and TV also count as sound, so it takes many more. */
export const missesAwake = 3;
export const missesInARow = 20;
/** Sound shorter than this (a click, a cough) says nothing about the recognizer. */
export const missMinMs = 600;
export const offlineRetryMs = 30_000;

/** Failures of the recognizer itself. Denied permission and a lost microphone are not: Edge would not fix them. */
const recognizerFault = (reason: string) => !/not-allowed|NotAllowedError|audio-capture/.test(reason) || /service-not-allowed/.test(reason);

export interface WatchDeps {
  /** Whether the VOID's server answers: without internet the recognizer fails too, and Edge would not help. */
  online(): Promise<boolean>;
  report(reason: string): void;
  /** The internet is back: listen again. */
  resume(): void;
  wait?: (run: () => void, ms: number) => ReturnType<typeof setTimeout>;
}

/** Decides when this WebView's recognizer is broken, from what VoiceInput sees. Only exists inside the PC app. */
export class RecognizerWatch {
  private awake = 0;
  private row = 0;
  private busy = false;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: WatchDeps) {}

  /** Any text: the recognizer works. */
  heard() { this.awake = this.row = 0; }

  /** An utterance with real sound that came back without a word. */
  missed(awake: boolean) {
    this.row++;
    if (awake) this.awake++;
    if (this.awake < missesAwake && this.row < missesInARow) return;
    const count = this.row;
    this.heard();
    void this.judge(count + " falas com som e sem texto", false);
  }

  /** The recognizer gave up after its own retries, and the microphone stopped. */
  failed(reason: string) {
    if (recognizerFault(reason)) void this.judge(reason, true);
  }

  /** `stopped`: the microphone is off, so without internet someone has to turn it on again. */
  private async judge(reason: string, stopped: boolean) {
    if (this.busy || this.closed) return;
    this.busy = true;
    const online = await this.deps.online().catch(() => false);
    this.busy = false;
    if (this.closed) return;
    if (online) this.deps.report(reason);
    else if (stopped) this.retry();
  }

  private retry() {
    clearTimeout(this.timer);
    const wait = this.deps.wait ?? ((run: () => void, ms: number) => setTimeout(run, ms));
    this.timer = wait(() => {
      if (this.closed) return;
      void this.deps.online().catch(() => false).then((online) => {
        if (this.closed) return;
        if (online) this.deps.resume();
        else this.retry();
      });
    }, offlineRetryMs);
  }

  /** The person decided about the listening: a pending retry no longer applies. */
  cancel() { clearTimeout(this.timer); this.timer = undefined; this.heard(); }

  close() { this.closed = true; this.cancel(); }
}

/** A static file of this origin, never from the cache: it touches neither the API nor the database. */
export const serverAnswers = async () =>
  (await fetch("/icon.svg", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(8_000) })).ok;
