import { finalText, type FinalResult, type SpeechSign } from "../../src/web/voice-turns.ts";
import type { TraceData, TraceType } from "../../src/web/voice-trace.ts";

type TurnResult = { isFinal: boolean; 0: { transcript: string; confidence?: number } };
/** The part of the browser's recognizer a turn uses. */
export type TurnRecognition = {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number; processLocally?: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<TurnResult> }) => void) | null;
  onstart: (() => void) | null; onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onaudiostart?: (() => void) | null; onsoundstart?: (() => void) | null; onspeechstart?: (() => void) | null;
  onspeechend?: (() => void) | null; onaudioend?: (() => void) | null;
  start(): void; abort(): void;
};

/** `text`: only what the recognizer closed as final. `results`: everything it delivered; 0 is a mute session. */
export type TurnOutcome = { text: string; results: number; error: string };

export type TurnEvents = {
  started(): void;
  partial(text: string): void;
  sign(sign: SpeechSign): void;
  trace(type: TraceType, data?: TraceData): void;
  /** Once, and never after abort(). */
  ended(outcome: TurnOutcome): void;
};

const startTimeoutMs = 8_000;
/** A recognizer that goes this long without any event is stuck: Android ends a quiet session by itself in about 5 s. */
const stuckTimeoutMs = 20_000;

/**
 * One turn on a phone: one recognizer session, one sentence, no other microphone open. It starts, shows the partial
 * text, and ends by itself when the person stops talking. The next turn is a new RecognizerTurn.
 */
export class RecognizerTurn {
  private readonly finals: FinalResult[] = [];
  private results = 0;
  private error = "";
  private over = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly openedAt = performance.now();
  /** The person is in the middle of a sentence: the awake window must not cut it. */
  speaking = false;

  constructor(private readonly recognition: TurnRecognition, private readonly events: TurnEvents) {}

  /** Synchronous, so the first one runs inside the tap. */
  start() {
    const { recognition, events } = this;
    recognition.lang = "pt-BR";
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    if ("processLocally" in recognition) recognition.processLocally = false;
    events.trace("rec.inicio", { motor: "navegador", continuo: false, micAberto: false });
    this.watch(startTimeoutMs);
    recognition.onstart = () => {
      events.trace("rec.onstart", { ms: this.elapsed() });
      this.watch();
      events.sign("start");
      events.started();
    };
    recognition.onaudiostart = () => { this.watch(); events.trace("rec.audiostart"); };
    recognition.onsoundstart = () => { this.watch(); events.trace("rec.soundstart"); events.sign("sound"); };
    recognition.onspeechstart = () => { this.watch(); this.speaking = true; events.trace("rec.speechstart"); events.sign("speech"); };
    recognition.onspeechend = () => { this.watch(); events.trace("rec.speechend"); events.sign("silence"); };
    recognition.onaudioend = () => { this.watch(); events.trace("rec.audioend"); };
    recognition.onresult = ({ resultIndex, results }) => {
      this.watch();
      const open: string[] = [];
      for (let index = resultIndex; index < results.length; index++) {
        const result = results[index];
        const text = result?.[0]?.transcript.trim() ?? "";
        if (!result || !text) continue;
        const confidence = result[0]?.confidence;
        this.results++;
        this.speaking = true;
        events.trace("rec.resultado", { indice: index, final: result.isFinal, confianca: confidence, texto: text });
        if (result.isFinal) this.finals.push({ index, text, confidence });
        if (!result.isFinal || confidence === 0) open.push(text);
      }
      events.sign("result");
      events.partial([finalText(this.finals), ...open].filter(Boolean).join(" "));
    };
    recognition.onerror = ({ error }) => {
      events.trace("rec.erro", { codigo: error, ms: this.elapsed() });
      this.error = error;
      // The browser reports the end right after; a short wait covers one that does not.
      this.watch(1_000);
    };
    recognition.onend = () => this.finish(this.error || "onend");
    try { recognition.start(); }
    catch (error) {
      this.error = "start · " + (error instanceof Error ? error.name : "erro desconhecido");
      events.trace("rec.erro", { codigo: this.error });
      // Never inside start(): the caller is still setting the turn up.
      this.watch(0);
    }
  }

  /** Lets the microphone go at once. `ended` is not called. */
  abort() {
    if (this.over) return;
    this.events.trace("rec.abortado", { ms: this.elapsed() });
    this.close();
  }

  private elapsed() { return Math.round(performance.now() - this.openedAt); }

  private watch(ms = stuckTimeoutMs) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.finish(this.error || "tempo limite"), ms);
  }

  private close() {
    this.over = true;
    this.speaking = false;
    clearTimeout(this.timer);
    const { recognition } = this;
    recognition.onstart = recognition.onresult = recognition.onerror = recognition.onend = null;
    recognition.onaudiostart = recognition.onsoundstart = recognition.onspeechstart = recognition.onspeechend = recognition.onaudioend = null;
    try { recognition.abort(); } catch { /* Already ended. */ }
    this.events.sign("end");
  }

  private finish(reason: string) {
    if (this.over) return;
    this.events.trace("rec.fim", { motivo: reason, ms: this.elapsed(), resultados: this.results });
    this.close();
    this.events.ended({ text: finalText(this.finals), results: this.results, error: this.error || (reason === "onend" ? "" : reason) });
  }
}
