/**
 * The voice state machine (docs/voice.md, "Máquina de estados da voz"). Pure: no DOM, no timers, the time comes in
 * with each event. The particle core and the status text are derived from `stateOf()` only, never from whether the
 * microphone happens to be open.
 *
 * - desligado: microphone closed. Leaves by a click on the microphone (→ acordado) or a typed message (→ pensando).
 * - dormindo: microphone open, listening for "void" (computer only). A phrase with "void" or a click → acordado; a
 *   phrase without it stays here and raises a notice, never a silent drop.
 * - acordado: everything said is sent. The window (5 min by default) is renewed by each turn.
 * - pensando / falando: VOID works or speaks; at the end, back to the state it came from: acordado (renewed) after a
 *   spoken turn; dormindo or desligado after a message typed there.
 * - The window running out, or "pode dormir", goes back to dormindo with the microphone still open. Only the user turns
 *   the microphone off. On a phone (touch profile, no continuous listening) there is no dormindo: → desligado.
 */
export type VoiceState = "desligado" | "dormindo" | "acordado" | "pensando" | "falando";
export type VoiceBase = "desligado" | "dormindo" | "acordado";
export type VoiceNotice = "" | "dormindo" | "toque";

export const noticeText: Record<Exclude<VoiceNotice, "">, string> = {
  dormindo: "Dormindo — diga “void” ou clique no microfone",
  toque: "Toque para falar",
};

export type VoiceSnapshot = {
  base: VoiceBase;
  /** The end of the awake window (the caller's clock), 0 when not awake. Kept across a short pause of the microphone. */
  awakeUntil: number;
  /** The microphone session is on: only the user (or an error) turns it off; a pause of the page keeps it wanted. */
  mic: boolean;
  /** Touch profile: no continuous listening, so asleep is the microphone off. */
  touch: boolean;
  processing: boolean;
  playback: boolean;
  /** "pode dormir" arrived while VOID was still working or speaking: applied at the end. */
  sleepPending: boolean;
  notice: VoiceNotice;
};

export const initialVoice = (): VoiceSnapshot => ({
  base: "desligado", awakeUntil: 0, mic: false, touch: false, processing: false, playback: false, sleepPending: false, notice: "",
});

export function stateOf(snapshot: VoiceSnapshot): VoiceState {
  return snapshot.playback ? "falando" : snapshot.processing ? "pensando" : snapshot.base;
}

export type VoiceEvent =
  /** The microphone session opened: by a click (→ acordado) or by itself with permission already granted (→ dormindo). */
  | { type: "ligar"; by: "clique" | "automatico"; at: number; idleMs: number; touch: boolean }
  /** "void" heard, a click while asleep, or talking over a reply: awake until `until`. Also renews an open window. */
  | { type: "acordar"; by: string; until: number }
  /** A final phrase. `wake`: it has "void" in it. The result says whether it is sent. */
  | { type: "frase"; wake: boolean; at: number; idleMs: number }
  | { type: "processando"; on: boolean; at: number; idleMs: number }
  | { type: "falando"; on: boolean; at: number; idleMs: number }
  /** "pode dormir" (after the reply), or anything that ends the window now. */
  | { type: "dormir"; by: string }
  /** The clock: an awake window that ran out goes to sleep, unless the person is in the middle of a sentence. */
  | { type: "tick"; at: number; talking?: boolean }
  /** The page paused the microphone (hidden tab, settings): the window survives a short pause. */
  | { type: "pausar" }
  /** The user turned the microphone off, or an error it cannot recover from. */
  | { type: "desligar"; by: string };

export type VoiceStep = { next: VoiceSnapshot; from: VoiceState; to: VoiceState; send: boolean; why: string };

/** Ends the awake window: dormindo with the microphone open, desligado on a phone or with the microphone off. */
function asleep(s: VoiceSnapshot): VoiceSnapshot {
  const wasAwake = s.base === "acordado";
  const base: VoiceBase = s.mic && !s.touch ? "dormindo" : "desligado";
  return { ...s, base, awakeUntil: 0, sleepPending: false, mic: base === "desligado" && s.touch ? false : s.mic,
    notice: s.touch && wasAwake ? "toque" : "" };
}

function awake(s: VoiceSnapshot, until: number): VoiceSnapshot {
  return { ...s, base: "acordado", awakeUntil: until, notice: "" };
}

export function transition(s: VoiceSnapshot, event: VoiceEvent): VoiceStep {
  const from = stateOf(s);
  let next = s, send = false, why: string = event.type;
  switch (event.type) {
    case "ligar": {
      const on = { ...s, mic: true, touch: event.touch, notice: "" as const };
      const resume = s.awakeUntil > event.at;
      if (event.by === "clique") { next = awake(on, Math.max(s.awakeUntil, event.at + event.idleMs)); why = "clique no microfone"; }
      else if (resume) { next = awake(on, s.awakeUntil); why = "retomada com a janela aberta"; }
      else if (event.touch) { next = { ...on, mic: false, base: "desligado", awakeUntil: 0 }; why = "celular: só o toque liga"; }
      else { next = { ...on, base: "dormindo", awakeUntil: 0 }; why = "escuta aberta sozinha"; }
      break;
    }
    case "acordar":
      if (!s.mic && s.base === "desligado") break;
      next = awake({ ...s, sleepPending: event.by === "barge-in" ? false : s.sleepPending }, event.until);
      why = event.by;
      break;
    case "frase":
      if (s.base === "desligado") { why = "frase com o microfone desligado"; break; }
      if (s.base === "acordado" || event.wake) {
        next = awake(s, event.at + event.idleMs);
        send = true;
        why = s.base === "acordado" ? "frase acordado" : "“void” na frase";
      } else {
        next = { ...s, notice: "dormindo" };
        why = "frase sem “void”";
      }
      break;
    case "processando":
    case "falando": {
      const flags = event.type === "processando" ? { processing: event.on } : { playback: event.on };
      next = { ...s, ...flags };
      why = event.type + (event.on ? "" : " · fim");
      if (event.on) { next.notice = ""; break; }
      if (next.processing || next.playback) break;
      // The end of the turn: back to where it was. A spoken turn was acordado, and comes back renewed; a typed one
      // from dormindo or desligado does not wake VOID (the room is not sent because someone typed).
      if (next.sleepPending) { next = asleep(next); why = "pode dormir"; }
      else if (next.base === "acordado") next = awake(next, event.at + event.idleMs);
      break;
    }
    case "dormir":
      if (s.processing || s.playback) { next = { ...s, sleepPending: s.base === "acordado" || s.mic }; why = event.by + " · depois da resposta"; break; }
      next = asleep(s);
      why = event.by;
      break;
    case "tick":
      if (s.base === "acordado" && !s.processing && !s.playback && !event.talking && s.awakeUntil && event.at >= s.awakeUntil) {
        next = asleep(s);
        why = "fim da janela";
      }
      break;
    case "pausar":
      next = { ...s, base: "desligado" };
      break;
    case "desligar":
      next = { ...s, base: "desligado", mic: false, awakeUntil: 0, sleepPending: false, notice: s.touch ? "toque" : "" };
      why = event.by;
      break;
  }
  return { next, from, to: stateOf(next), send, why };
}

/** What is left of the window for the countdown: held at the whole window while VOID works or speaks. */
export function awakeLeft(s: VoiceSnapshot, at: number, idleMs: number) {
  if (!s.awakeUntil || s.base !== "acordado") return 0;
  return s.processing || s.playback ? idleMs : Math.max(0, s.awakeUntil - at);
}

/** The machine, with the last transitions for ?debug=voz. */
export class VoiceMachine {
  snapshot: VoiceSnapshot = initialVoice();
  constructor(private readonly onStep: (step: VoiceStep) => void = () => {}) {}
  get state() { return stateOf(this.snapshot); }
  dispatch(event: VoiceEvent): VoiceStep {
    const step = transition(this.snapshot, event);
    const changed = JSON.stringify(step.next) !== JSON.stringify(this.snapshot);
    this.snapshot = step.next;
    if (changed || step.send) this.onStep(step);
    return step;
  }
}
