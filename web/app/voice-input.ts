import { appShell } from "./app-shell.ts";
import { desktopShell, missMinMs, pageAway, type RecognizerWatch } from "./desktop-shell.ts";
import { detectBrowser, embeddedAdvice, describePolicy, speechRecognitionOf, type BrowserInfo, type PolicyReport } from "../../src/web/voice-diagnostics.ts";
import { formatData, type TraceData, type TraceType } from "../../src/web/voice-trace.ts";
import { sleepRequest } from "../../src/web/voice-sleep.ts";
import { maxMuteTurns, SyntheticLevel, withoutWakeWord } from "../../src/web/voice-turns.ts";
import { audioContextClass, audioEngine } from "./audio-engine.ts";
import { MicSession, requestMicrophone } from "./mic-session.ts";
import type { PcmTap } from "./pcm-tap.ts";
import { loadSilero, VadRunner, type VadLoader } from "./vad.ts";
import { loadSmartTurn, type TurnJudge, type TurnLoader } from "./turn.ts";
import { turnStep } from "../../src/web/turn-decision.ts";
import { ModelAwayError } from "./model-worker.ts";
import { loadOwnerModel, type OwnerJudge, type OwnerLoader } from "./owner.ts";
import { loadWakeModel, type WakeJudge, type WakeLoader } from "./wake.ts";
import { Calibrator, defaultTuning, type CalibrationRecord } from "../../src/web/voice-calibration.ts";
import { WakeWindow } from "../../src/web/voice-wake.ts";
import { cosine } from "../../src/web/voice-owner.ts";
import { PreRoll, pcmRate } from "../../src/web/voice-pcm.ts";
import type { VadEvent } from "../../src/web/voice-vad.ts";
import { defaultVoiceFlags, type VoiceFlags } from "../../src/web/voice-flags.ts";
import { RecognizerTurn, type TurnOutcome } from "./recognizer-turn.ts";
import { voiceTrace } from "./voice-recorder.ts";
import { keepOwner, ownerFilter, type Piece, pieceVerdict, WordClock, wordsOf } from "../../src/web/owner-filter.ts";
import { awakeLeft, noticeText, VoiceMachine, type VoiceEvent, type VoiceState } from "../../src/web/voice-state.ts";
import {
  applyCorrections, bargeVerdict, defaultListening, finalWaitMs, matchWake, NoiseGate, onlyStops, pauseFor, utteranceShape, biasPhrases, wakeBoost,
  type ListeningConfig,
} from "../../src/web/voice-listening.ts";

type Pack = "available" | "downloadable" | "downloading" | "unavailable";
const permissionGesture = "Clique para retomar a escuta e confirme o acesso ao microfone se o navegador pedir.";
const micDenied = "O acesso ao microfone foi recusado. Confira a permissão deste site no navegador e tente novamente.";
const localMisses = "O reconhecimento local não entendeu as últimas falas. Você pode experimentar o serviço do navegador.";

type PackOptions = { langs: string[]; processLocally: true };
type Alternative = { transcript: string; confidence?: number };
type Result = { isFinal: boolean; length?: number; 0: Alternative; [index: number]: Alternative | undefined };
type Recognition = {
  lang: string;
  processLocally: boolean;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  phrases?: unknown[];
  onresult: ((event: { resultIndex: number; results: ArrayLike<Result> }) => void) | null;
  onstart: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  /** Not every browser reports these; they only feed the trace. */
  onaudiostart?: (() => void) | null;
  onsoundstart?: (() => void) | null;
  onspeechstart?: (() => void) | null;
  onspeechend?: (() => void) | null;
  onaudioend?: (() => void) | null;
  start(track?: MediaStreamTrack): void;
  stop(): void;
  abort(): void;
};
type Speech = {
  new(): Recognition;
  available?(options: PackOptions): Promise<Pack>;
  install?(options: PackOptions): Promise<boolean>;
};
type PhraseConstructor = new (phrase: string, boost?: number) => unknown;

const packOptions: PackOptions = { langs: ["pt-BR"], processLocally: true };
const speechText = /[\p{L}\p{N}]/u;
const normalize = (text: string) => text.normalize("NFKC").toLocaleLowerCase("pt-BR")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** After playback starts, the speaker's own first syllables are not an interruption. */
const bargeGuardMs = 700;
/** Speech must last this long over the reply to interrupt it. */
const bargeSustainMs = 280;
/** Flag bargeAberto: a sound too short to be a sentence may be "para": this long for its word to arrive. */
const shortBargeMs = 1_200;
/** With the VAD (Phase 2), two frames of speech over the reply duck it: the misfire check gives it back if it was short. */
const vadBargeMs = 80;
const frameMs = 40;
const round2 = (value: number | undefined) => value === undefined ? undefined : Math.round(value * 100) / 100;
/** How often the room's noise floor goes to the trace (Phase 1 telemetry), while a capture is open. */
const noiseEveryMs = 5_000;
/** Speech starting this soon after a message was sent is traced with the delay (premature cuts). */
const afterSendMs = 10_000;
/** A recognizer hiccup (a refused start, a dropped connection, quick ends) is retried this many times, later each time. */
const maxRetries = 3;
const retryDelayMs = 400;
const packTimeoutMs = 4_000;
/** Touch profile: the pause before the next turn's start(), so the recognizer has let the microphone go. */
const nextTurnMs = 500;
/** Touch profile: a message that was sent but did not put VOID to work (refused) reopens the microphone after this. */
const refusedTurnMs = 1_500;
/** A pause of the microphone (hidden tab, settings open) longer than this ends the awake window. */
const hiddenGraceMs = 120_000;
const clock = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
};

/** What a recognizer's error code means to the person. */
function recognitionMessage(error: string, local: boolean) {
  return error === "language-not-supported" && local
    ? "O pacote local pt-BR deixou de estar disponível. Verifique o pacote em Configurações."
    : error === "not-allowed" || error === "service-not-allowed"
      ? "O navegador bloqueou o reconhecimento de fala " + (local ? "local" : "do navegador") + " após abrir o microfone. Verifique as permissões e políticas do navegador."
      : error === "audio-capture" ? "O reconhecimento perdeu a entrada de áudio. Verifique o dispositivo e tente novamente."
        : error === "network" ? "O serviço de reconhecimento do navegador não respondeu. Verifique a conexão e tente novamente."
          : "O reconhecimento de fala foi interrompido. Clique para retomar.";
}

export type InputStatus = "checking" | "unavailable" | Pack;
export type InputPhase = "off" | "starting" | "wake" | "listening" | "transcribing" | "paused" | "barge";
export type InputState = {
  status: InputStatus; packError: string; phase: InputPhase; mode: "manual" | "hands-free" | null;
  engine: "local" | "browser" | null; browserSupported: boolean; captureIssue: string;
  permission: PermissionState | "unknown"; error: string; code: string;
  /** What the recognizer is hearing right now (partial). Shown, never sent. */
  partial: string;
  /** The last final phrase the recognizer delivered, as heard. */
  heard: string;
  /** The last failure, kept for the diagnostics panel after the error itself is cleared. */
  failure: string;
  /** The local engine keeps returning nothing for real sound: the user may choose the browser engine. */
  suggestBrowser: boolean;
  /**
   * What is left of the awake window, to the second; 0 asleep (only the wake word is heard). While VOID works or
   * speaks the window is held, and this is the whole window.
   */
  awakeMs: number;
  /** The voice state machine (src/web/voice-state.ts): the only source of the core's animation and the status text. */
  voice: VoiceState;
  /** A discreet notice from the machine ("Dormindo — diga “void”…", "Toque para falar"), or empty. */
  notice: string;
  /** Phrases heard asleep without "void", counted (the clean screen shivers the particles for each). */
  refusals: number;
  /** Flag calibracao: the microphone is open and the room is still being measured. */
  calibrating: boolean;
  /** Every calibration of this page, newest last (numbers only), for ?debug=voz. */
  calibrations: readonly CalibrationRecord[];
};
type PolicyDocument = Document & {
  permissionsPolicy?: { allowsFeature(feature: string): boolean; features?(): string[] };
  featurePolicy?: { allowsFeature(feature: string): boolean; features?(): string[] };
};
/** A phone or tablet: the first sound must start from a tap, because nothing can be unlocked without one. */
export function touchDevice() {
  return !!window.matchMedia?.("(pointer: coarse)").matches;
}
/** What the Settings diagnostics screen shows about this browser, read at the moment it is opened. */
export type VoiceEnvironment = {
  secure: boolean; browser: BrowserInfo; advice: string; policy: PolicyReport; permission: PermissionState | "unknown";
};
export async function voiceEnvironment(): Promise<VoiceEnvironment> {
  const doc = document as PolicyDocument;
  const browser = detectBrowser(navigator.userAgent);
  return {
    secure: window.isSecureContext, browser, advice: embeddedAdvice(browser),
    policy: describePolicy(doc.permissionsPolicy ?? doc.featurePolicy), permission: await microphonePermission(),
  };
}
export function policyBlocks(feature: string) {
  const doc = document as PolicyDocument;
  const policy = doc.permissionsPolicy ?? doc.featurePolicy;
  return policy?.features?.().includes(feature) && !policy.allowsFeature(feature);
}
async function microphonePermission() {
  return (await navigator.permissions?.query({ name: "microphone" as PermissionName }).catch(() => undefined))?.state ?? "unknown";
}
/**
 * pauseMs is the ceiling of the adaptive pause: an unfinished sentence waits this long, a finished one less. idleMs is
 * the awake window after the wake word, renewed by each message. hiddenGraceMs: a microphone pause longer than this
 * (hidden tab, settings open) ends the window (2 minutes by default).
 */
export type InputSettings = { pauseMs: number; idleMs: number; hiddenGraceMs?: number };

/** VOID's voice as barge-in sees it: lower it while checking (duck), stop it (commit), and what it is saying (echo). */
export interface BargeVoice {
  duck(on: boolean): void;
  stop(): void;
  speaking(): string[];
  /** The voice can be lowered mid-sentence (ElevenLabs audio); the system voice (speechSynthesis) cannot. */
  duckable?(): boolean;
  /** Which voice is speaking and, for the system voice in place of ElevenLabs, why: only for the debug log. */
  source?(): { voz: string; motivo?: string | undefined } | undefined;
}
const silentVoice: BargeVoice = { duck() {}, stop() {}, speaking: () => [] };

/** One sentence's acoustic wake word observation; late answers land on their own sentence, never the next. */
type WakeSentence = { asleep: boolean; peak: number | undefined; steps: number; calls: number; ms: number; chain: Promise<void> };

type Capture = {
  mic: MicSession;
  gate: NoiseGate;
  openedAt: number;
  recognition?: Recognition;
  timer?: ReturnType<typeof setInterval>;
  readyTimer?: ReturnType<typeof setTimeout>;
  endTimer?: ReturnType<typeof setTimeout>;
  restartTimer?: ReturnType<typeof setTimeout>;
  text: string[];
  /** When each word of each entry of `text` showed up, and of the open partial: what the owner's filter goes by. */
  times: number[][];
  partialTimes: number[];
  clock: WordClock;
  /** Words that showed up until here are not the person's: VOID's own voice, from before the duck. */
  since: number;
  /** The open partial result, kept so the last fragment is never lost when the final does not come. */
  partial: string;
  startedAt: number;
  lastSound: number;
  soundFrames: number;
  /** The loudest moment since the recognizer started, for the trace: sound here and no result there is a lost microphone. */
  peak: number;
  /** The volume detector, not only the recognizer, heard speech in this utterance. */
  heardSound: boolean;
  /** The recognizer delivered words (even only the wake word) in this utterance. */
  transcribed: boolean;
  closing: boolean;
  shortEnds: number;
  /** Recoverable recognizer failures in a row, without a result in between. */
  retries: number;
  /** Barge-in watch while VOID speaks: only the volume detector runs, no recognition. */
  monitoring: boolean;
  monitorStart: number;
  bargeFrames: number;
  /**
   * Sound over VOID's voice (duck): the voice is lowered and recognition runs on the open capture until real words
   * arrive (commit) or `bargeConfirmMs` passes (restore). `reason`: why nothing committed yet, for the debug log.
   */
  barge?: { since: number; until: number; reason: string; said: Set<string> } | undefined;
  /** Flag bargeAberto: recognition also runs while only watching over VOID's voice. */
  overVoice?: boolean;
  /** The words over VOID's voice were only an order to stop: they are not a message. */
  stopped?: boolean;
  /**
   * Flag micAberto: VOID is working and the microphone stays open, volume only, no recognition. Speech heard here is
   * traced (fala.inicio): a message that was cut before the person finished.
   */
  held: boolean;
  heldFrames: number;
  /** Flag pcm: the 16 kHz frames of this same microphone (pcm-tap.ts). */
  tap?: PcmTap;
  /** Flag trilhaUnica: this same microphone at 16 kHz, for the browser's recognition service. */
  speechTrack?: MediaStreamTrack;
  /** The recognizer running now was given `speechTrack`. */
  onTrack?: boolean;
  trackAsked?: boolean;
  /** Flag vad: Silero on the tap's frames (vad.ts). Until it loads, or if it fails, the volume alone decides. */
  vad?: VadRunner | undefined;
  /**
   * Flag fimDeTurno: the last 8 s of the tap's audio, how much of it belongs to the current utterance, and the model's
   * state for the current stretch of silence. `stretch` counts the times speech came back: an answer about an older
   * silence is dropped.
   */
  /** Flag vozDoDono with a voiceprint enrolled: the last 8 s of audio and how much belongs to the current utterance. */
  owner?: { ring: PreRoll; samples: number; voiced: number;
    /** Flag filtroDono: the judged pieces, the one being heard, the ones being judged, and whether the voice heard now
     * is someone else's (it does not start a sentence nor hold one open). `heardAt`: the last sound of speech. */
    pieces: Piece[]; piece?: { from: number; samples: number; voicedMs: number; voiced: number } | undefined;
    pending: Set<Promise<void>>; foreign: boolean; heardAt: number } | undefined;
  /** Flag wakeAcustico: the 120 ms windows, the last four kept from before the sentence (its first 1.44 s), and the
   * sentence's peak. `chain` ends when every step sent for this sentence has its answer. */
  wake?: { window: WakeWindow; before: Float32Array[]; sentence: WakeSentence | undefined } | undefined;
  turn?: { ring: PreRoll; samples: number; running: boolean; answer: number | undefined; stretch: number; lastProb?: number | undefined; inferMs?: number | undefined };
  /** The noise floor's trace window: since when, the RMS sum and count, the peak, and the PCM tap's RMS. */
  noise: { since: number; sum: number; count: number; peak: number; pcmSum: number; pcmCount: number };
};

export class VoiceInput {
  private state: InputState = {
    status: "checking", packError: "", phase: "off", mode: null, engine: null, browserSupported: false,
    captureIssue: "", permission: "unknown", error: "", code: "", partial: "", heard: "", failure: "", suggestBrowser: false,
    awakeMs: 0, voice: "desligado", notice: "", refusals: 0, calibrating: false, calibrations: [],
  };
  private settings: InputSettings = { pauseMs: 2_000, idleMs: 300_000 };
  private listening: ListeningConfig = defaultListening();
  private capture: Capture | undefined;
  private audio: { context: AudioContext; ready: Promise<boolean> } | undefined;
  /** The browser's own recognizer takes over when the local pt-BR one is unavailable. On unless the user turned it off. */
  private browserFallback = true;
  private preferBrowser = false;
  private phrasesUnsupported = false;
  /** Whether the last recognizer got the phrase hints, for ?debug=voz. */
  private hints = "";
  private generation = 0;
  private disposed = false;
  /** The voice state machine owns the awake window; this class feeds it events and follows it. */
  private readonly machine = new VoiceMachine((step) => this.trace("estado", { de: step.from, para: step.to, motivo: step.why }));
  /** The end of the awake window (performance.now() time), 0 asleep. */
  private get awakeUntil() { return this.machine.snapshot.awakeUntil; }
  private awakeTimer: ReturnType<typeof setInterval> | undefined;
  /** The microphone was paused (stopActive) while awake: when, and whether the tab was hidden. */
  private suspended: { at: number; hidden: boolean } | undefined;
  private processing = false;
  private playback = false;
  private audible = false;
  private emptyEnds = 0;
  private resumeTimer: ReturnType<typeof setTimeout> | undefined;
  private previous: { text: string; at: number } | undefined;
  /**
   * The touch profile (a phone on the browser's recognizer): each turn is one recognizer session and VOID opens no
   * capture of its own, because the two fight for the one microphone and the recognizer goes deaf without an error.
   */
  private turns = false;
  private turn: RecognizerTurn | undefined;
  private muteTurns = 0;
  private readonly synthetic = new SyntheticLevel();
  /** The voice plan's flags (src/web/voice-flags.ts). */
  private flags: VoiceFlags = defaultVoiceFlags;
  /** The VAD's load was traced once on this page (the model is loaded once). */
  private vadTraced = false;
  /** The model failed on the last capture: the volume alone decides, and nothing is calibrated. */
  private vadFailed = false;
  /** Flag fimDeTurno: the loaded model (one per page); undefined until it loads, or after it failed (pause rule). */
  private turnJudge: TurnJudge | undefined;
  /** Flag vozDoDono: the enrolled voiceprint (from owner-store.ts, through the console), and the loaded model. */
  private ownerPrint: Float32Array | undefined;
  private ownerJudge: OwnerJudge | undefined;
  private wakeJudge: WakeJudge | undefined;
  private wakeLoading = false;
  /**
   * Flag trilhaUnica: the browser service refused VOID's track, failed with it or heard nothing in it, on this page: it
   * is not asked again. Once a word came through the track, silence is not its fault any more (`trackProven`).
   */
  private trackRefused = false;
  private trackProven = false;
  private trackMisses = 0;
  /** Smart Turn did not answer before the 3 s ceiling, this many times in a row. */
  private turnStuck = 0;
  /** Smart Turn failed while judging: it is not loaded again on this page. */
  private turnGone = false;
  /** Flag calibracao: one per page, so a new capture starts from what the last one measured. */
  private calibrator = new Calibrator((record) => this.calibrated(record));
  private keepCalibration: ((record: CalibrationRecord) => void) | undefined;
  /** When the last message by voice was sent, until speech starts again: the premature-cut telemetry. */
  private lastSent = 0;

  constructor(
    private readonly speech: Speech | undefined,
    private readonly update: (state: InputState) => void,
    private readonly submit: (text: string) => void,
    private readonly authorizeHandsFree: () => void,
    /** VOID's voice, for barge-in: lowered while checking, stopped when the user really talks over it. */
    private readonly voice: BargeVoice = silentVoice,
    /** Flag vad: where the model comes from (the tests pass a fake). */
    private readonly vadLoader: VadLoader = loadSilero,
    /** Flag fimDeTurno: where Smart Turn comes from (the tests pass a fake). */
    private readonly turnLoader: TurnLoader = loadSmartTurn,
    /** Flag vozDoDono: where CAM++ comes from (the tests pass a fake). */
    private readonly ownerLoader: OwnerLoader = loadOwnerModel,
    /** Flag wakeAcustico: where the wake word models come from (the tests pass a fake). */
    private readonly wakeLoader: WakeLoader = loadWakeModel,
  ) {
    this.set({
      // In the Android app there is no browser service to choose: the recognizer is the phone's, always.
      browserSupported: !!speech && !appShell(),
      captureIssue: !window.isSecureContext ? "Abra o VOID em localhost ou por HTTPS para usar o microfone."
        : policyBlocks("microphone") ? "A política desta página bloqueia o microfone. Abra o VOID diretamente em uma aba."
          : !navigator.mediaDevices?.getUserMedia || !audioContextClass() ? "Este navegador não oferece captura de áudio compatível." : "",
    });
    void this.checkPack();
  }

  private set(change: Partial<InputState>) {
    if (this.disposed) return;
    if (change.error) change.failure = change.error;
    this.state = { ...this.state, ...change };
    this.update(this.state);
  }

  /** VOID_DEBUG_VOICE=1 only: what was heard and why, in this browser's console. Nothing is stored or sent. */
  private debug(...parts: unknown[]) {
    if (this.listening.debug) console.debug("[voz]", ...parts);
    if (voiceTrace.enabled) voiceTrace.add("voz", { texto: parts.filter(Boolean).join(" ") });
  }

  /** A step of the capture or the recognizer: kept for ?debug=voz, and on the console with VOID_DEBUG_VOICE=1. */
  private trace(type: TraceType, data: TraceData = {}) {
    voiceTrace.add(type, data);
    if (this.listening.debug) console.debug("[voz]", type, formatData(data));
  }

  private async checkPack(install = false) {
    this.set({ status: "checking", packError: "" });
    try {
      if (policyBlocks("on-device-speech-recognition")) {
        this.set({ status: "unavailable", packError: "A política desta página bloqueia o reconhecimento local. Abra o VOID diretamente em uma aba." });
        return;
      }
      if (!this.speech?.available || !("processLocally" in new this.speech())) {
        this.set({ status: "unavailable", packError: "Este navegador não oferece reconhecimento local de fala compatível." });
        return;
      }
      const installed = !install || await this.speech.install?.(packOptions).catch(() => false);
      // A browser that never answers must not keep the microphone closed: the browser engine is the way out.
      const status = await Promise.race([
        this.speech.available(packOptions),
        new Promise<"unavailable">((resolve) => setTimeout(() => resolve("unavailable"), packTimeoutMs)),
      ]);
      this.set({
        status: ["available", "downloadable", "downloading"].includes(status) ? status : "unavailable",
        packError: !installed && status !== "available" && status !== "downloading"
          ? "Não foi possível instalar o pacote pt-BR. Tente novamente ou use o teclado." : "",
      });
    } catch {
      this.set({ status: "unavailable", packError: "Não foi possível consultar o pacote local pt-BR. Verifique a política do navegador ou tente novamente." });
    }
  }

  install() {
    if (this.state.status !== "checking" && !this.state.mode) {
      void this.checkPack(this.state.status === "downloadable");
    }
  }

  configure(settings: InputSettings) {
    const previous = this.settings;
    this.settings = settings;
    if (this.awakeUntil && this.state.mode === "hands-free" && settings.idleMs !== previous.idleMs) {
      this.wake(this.awakeUntil + settings.idleMs - previous.idleMs, "configuração");
    } else this.syncAwake();
  }

  /** Opens or renews the awake window until `until`: everything said is sent, without the wake word. */
  private wake(until: number, reason: string) {
    this.suspended = undefined;
    this.debug("acordado: sim, " + clock(until - performance.now()) + " (" + reason + ")");
    if (this.flags.fimDeTurno) this.turnJudge?.warm?.();
    this.dispatch({ type: "acordar", by: reason, until });
  }

  /**
   * Every change of the voice state goes through here: the machine decides, this follows. Leaving acordado for
   * dormindo (or desligado on a phone) stops sending, and on a phone closes the microphone.
   */
  private dispatch(event: VoiceEvent) {
    const wasAwake = this.machine.snapshot.awakeUntil > 0;
    const step = this.machine.dispatch(event);
    const notice = step.next.notice ? noticeText[step.next.notice] : "";
    if (step.to !== this.state.voice || notice !== this.state.notice) this.set({ voice: step.to, notice });
    if (wasAwake && !step.next.awakeUntil && event.type !== "desligar" && event.type !== "pausar") {
      this.debug("acordado: não (" + step.why + ")");
      this.suspended = undefined;
      // On a phone nothing listens for the name: asleep is the microphone off, and the next touch wakes VOID.
      if (this.turns) this.halt("", step.why);
      if (this.state.mode === "hands-free" && this.state.phase === "listening") this.set({ phase: "wake" });
    }
    this.syncAwake();
    return step;
  }

  /** Ends the awake window: VOID waits for its name again. */
  private sleep(reason: string) {
    this.suspended = undefined;
    this.dispatch({ type: "dormir", by: reason });
  }

  /** "Dorme": the page's own answer, nothing is sent. The microphone stays on where the wake word can bring VOID back. */
  private sleepNow() {
    this.sleep("pediu para dormir");
    if (this.state.mode === "manual") this.stop();
  }

  /**
   * The model ended the conversation (ui.voiceSleep). The farewell is still to be spoken: the window ends when the turn
   * is over and VOID has finished speaking. The microphone stays on in hands-free mode, so the wake word still works.
   */
  sleepAfterReply() {
    if (!this.awakeUntil) return;
    this.dispatch({ type: "dormir", by: "pode dormir" });
  }

  /**
   * VOID is working on a turn (typed or spoken): the machine's pensando. Separate from setProcessing, which only
   * keeps the microphone closed while anything is busy (booting, reconnecting).
   */
  setWorking(working: boolean) {
    if (working === this.machine.snapshot.processing) return;
    this.dispatch({ type: "processando", on: working, at: performance.now(), idleMs: this.windowMs });
  }

  /** The awake window for the mode: a click-to-talk (manual) waits 12 seconds for the first word. */
  private get windowMs() { return this.state.mode === "manual" ? 12_000 : this.settings.idleMs; }

  /** The countdown the interface shows, to the second. Held (the whole window) while VOID works or speaks. */
  private syncAwake() {
    const left = awakeLeft(this.machine.snapshot, performance.now(), this.settings.idleMs);
    const awakeMs = Math.ceil(left / 1000) * 1000;
    if (awakeMs !== this.state.awakeMs) this.set({ awakeMs });
    if (this.awakeUntil && !this.awakeTimer && !this.disposed) this.awakeTimer = setInterval(() => {
      this.syncAwake();
      this.expireTurns();
    }, 1_000);
    else if (!this.awakeUntil && this.awakeTimer) { clearInterval(this.awakeTimer); this.awakeTimer = undefined; }
  }

  /** The server's listening configuration: wake words, corrections, barge-in and debug. */
  configureListening(config: ListeningConfig) {
    this.listening = config;
    if (!config.bargeIn && this.capture?.monitoring) this.reconcile();
  }

  /** The owner's enrolled voiceprint, or undefined (none, or erased). Used only with the flag vozDoDono. */
  configureOwner(print: Float32Array | undefined) {
    this.ownerPrint = print;
    if (!print && this.capture) this.capture.owner = undefined;
  }

  /** The voice level kept on this device, and where each new calibration is kept (numbers only). */
  configureCalibration(voice: number | undefined, keep: (record: CalibrationRecord) => void) {
    this.calibrator = new Calibrator((record) => this.calibrated(record), Date.now, voice);
    this.keepCalibration = keep;
  }

  /** The voice plan's flags. Takes effect on the next capture (pcm) or the next turn (micAberto). */
  configureFlags(flags: VoiceFlags) {
    this.flags = flags;
    const capture = this.capture;
    // Switched off, a piece stops at once; switched on, it starts with the next capture.
    if (!flags.vad && capture?.vad) { capture.vad.close(); capture.vad = undefined; }
    if (capture?.vad) capture.vad.machine.options = this.tuning.vad;
    this.showCalibrating();
    if (!flags.micAberto && this.capture?.held) this.reconcile();
  }

  configureFallback(enabled: boolean) {
    this.browserFallback = enabled;
    if (!enabled && this.state.engine === "browser" && !this.preferBrowser) this.halt();
  }

  /** The user's choice of engine. Switching to the browser engine restarts recognition on the open microphone. */
  configureEngine(browser: boolean) {
    if (browser === this.preferBrowser) return;
    this.preferBrowser = browser;
    this.emptyEnds = 0;
    this.set({ suggestBrowser: false });
    const capture = this.capture;
    if (!this.state.mode) return;
    if (!this.engine || touchDevice()) { this.halt(); return; }
    this.set({ engine: this.engine });
    if (capture && !capture.monitoring) {
      clearTimeout(capture.endTimer);
      clearTimeout(capture.restartTimer);
      this.detach(capture);
      this.reset(capture);
      this.recognize(capture);
    }
  }

  private canStart() { return !this.refusal(); }

  /** Why the microphone cannot open now, or empty. */
  private refusal() {
    return this.state.captureIssue ? "captura indisponível" : this.state.mode ? "já ligado" : this.processing ? "processando"
      : this.playback ? "falando" : pageAway() ? "aba oculta" : this.disposed ? "encerrado"
        : this.state.status === "checking" ? "verificando pacote" : !this.speech ? "sem reconhecimento" : "";
  }

  private get touchTurns() { return touchDevice() && (this.engine === "browser" || (!!appShell() && !!this.engine)); }

  private get engine() {
    if (appShell()) return this.speech && this.state.status === "available" ? "local" : null;
    if (this.preferBrowser && this.speech) return "browser";
    return this.state.status === "available" ? "local" : this.browserFallback ? "browser" : null;
  }

  /**
   * The user turned the microphone off (a "Desligar microfone" or "Encerrar escuta" control). Nothing reopens it by
   * itself until a click does: not the end of a reply, not the page coming back, not Settings closing (0.3.5).
   */
  turnOff(by: "pessoa" | "app" = "pessoa") {
    this.offByUser = true;
    this.watch?.cancel();
    if (by === "pessoa") desktopShell()?.report({ type: "listening", on: false });
    this.trace("toque", { modo: this.state.mode ?? "nenhum", desligar: true });
    this.stop();
  }

  /** The PC app's tray menu turned the listening on: it may open by itself again (startAutomatically). */
  allow() {
    this.offByUser = false;
    this.watch?.cancel();
  }

  /** Only inside the PC app: who notices that this WebView's recognizer is broken (desktop-shell.ts). */
  watch: RecognizerWatch | undefined;

  /** Set by turnOff(), cleared by a click that opens the microphone. Blocks startAutomatically(). */
  private offByUser = false;

  async startAutomatically() {
    if (this.offByUser || !this.canStart() || !this.engine) return;
    if (this.touchTurns) {
      // Only an awake conversation goes on by itself (back from Settings or another app). Asleep, it takes a touch.
      this.forgetLongPause();
      if (this.awakeUntil > performance.now()) this.startTurns("hands-free", "automatico");
      else this.sleep("expirou");
      return;
    }
    const generation = this.generation;
    const permission = await microphonePermission();
    if (generation !== this.generation || this.offByUser || !this.canStart() || !this.engine) return;
    this.set({ permission });
    // On a phone, audio cannot be unlocked after a reload without a touch: ask for it instead of failing in silence.
    const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    if (permission === "granted" && touchDevice() && activation && !activation.hasBeenActive) this.stop(permissionGesture, "toque necessário");
    else if (permission === "granted") this.start("hands-free", "automatico");
    else this.stop(permission === "denied" ? micDenied : permissionGesture, "permissão automática");
  }

  /**
   * Opens the microphone. `by`: a click (→ acordado: the click is the wake word) or by itself with the permission
   * already granted (→ dormindo, listening for "void"; on a phone nothing opens by itself unless the window is open).
   */
  start(mode: NonNullable<InputState["mode"]>, by: "clique" | "automatico" = "clique") {
    const engine = this.engine;
    if (by === "clique") {
      this.trace("toque", { modo: mode, motor: engine ?? "nenhum", recusado: this.refusal() || undefined });
      this.offByUser = false;
      this.watch?.cancel();
      desktopShell()?.report({ type: "listening", on: true });
    } else if (this.offByUser) return;
    if (!this.canStart()) return;
    if (!engine && mode === "manual") return;
    this.forgetLongPause();
    if (this.touchTurns) {
      this.startTurns(mode, by);
      return;
    }
    this.set({ mode });
    this.dispatch({ type: "ligar", by, at: performance.now(), idleMs: this.windowMs, touch: false });
    this.trace("sessao.inicio", { modo: mode, motor: engine ?? "nenhum", acordado: !!this.awakeUntil });
    try {
      if (engine) {
        // Unlock Web Audio in the click, before waiting for the permission prompt.
        this.audio = audioEngine.unlock();
      }
      this.set({ mode, phase: "starting", engine, error: "", code: "", partial: "" });
      void this.open();
    } catch {
      this.stop("O navegador não conseguiu ativar o áudio. Clique para tentar novamente.", "Web Audio · inicialização");
    }
  }

  private forgetLongPause() {
    const paused = this.suspended;
    if (paused && performance.now() - paused.at > (this.settings.hiddenGraceMs ?? hiddenGraceMs)) {
      this.sleep(paused.hidden ? "aba oculta por muito tempo" : "microfone pausado por muito tempo");
    }
    this.suspended = undefined;
  }

  // ---------- the touch profile: one recognizer session per turn ----------

  /** The microphone button while the microphone is already open and asleep: the click wakes VOID. */
  wakeByClick() {
    this.trace("toque", { modo: this.state.mode ?? "nenhum", acordar: true });
    if (!this.state.mode || this.awakeUntil) return;
    this.wake(performance.now() + this.windowMs, "clique no microfone");
    if (this.state.phase === "wake") this.set({ phase: "listening" });
  }

  private startTurns(mode: NonNullable<InputState["mode"]>, by: "clique" | "automatico") {
    this.suspended = undefined;
    this.set({ mode });
    this.dispatch({ type: "ligar", by, at: performance.now(), idleMs: this.windowMs, touch: true });
    if (!this.awakeUntil) { this.set({ mode: null }); return; }
    this.trace("sessao.inicio", { modo: mode, motor: "navegador", perfil: "toque", acordado: !!this.awakeUntil });
    this.turns = true;
    this.muteTurns = 0;
    this.set({ mode, phase: "starting", engine: this.engine ?? "browser", error: "", code: "", partial: "" });
    this.openTurn();
  }

  private openTurn() {
    if (!this.turns || this.turn || !this.canOpen() || !this.speech) return;
    if (!this.awakeUntil) { this.stop(); return; }
    let recognition: Recognition;
    try { recognition = new this.speech(); }
    catch (error) {
      this.stop("Este navegador não conseguiu iniciar o reconhecimento. Confira as opções em Configurações.", "start · " + (error instanceof Error ? error.name : "erro desconhecido"));
      return;
    }
    const turn = new RecognizerTurn(recognition, {
      started: () => {
        this.set({ phase: "listening", permission: "granted" });
        if (this.state.mode === "hands-free") this.authorizeHandsFree();
      },
      partial: (partial) => { if (partial !== this.state.partial) this.set({ partial }); },
      sign: (sign) => this.synthetic.sign(sign, performance.now()),
      trace: (type, data) => this.trace(type, data),
      ended: (outcome) => {
        if (this.turn !== turn) return;
        this.turn = undefined;
        this.finishTurn(outcome);
      },
    });
    this.turn = turn;
    turn.start();
  }

  private nextTurn(ms: number) {
    clearTimeout(this.resumeTimer);
    this.resumeTimer = setTimeout(() => this.openTurn(), ms);
  }

  private finishTurn({ text: raw, results, error }: TurnOutcome) {
    this.set({ partial: "", ...(raw ? { heard: raw } : {}) });
    const fatal = error === "not-allowed" || error === "service-not-allowed" || error === "audio-capture" || error === "language-not-supported" ||
      error === "start · NotAllowedError";
    if (fatal && !raw) {
      if (error === "not-allowed") this.set({ permission: "denied" });
      this.stop(error === "not-allowed" ? micDenied : recognitionMessage(error, this.engine === "local"), (this.engine === "local" ? "reconhecimento local · " : "serviço do navegador · ") + error);
      return;
    }
    // Text that never closed as final is not a message either: three of those also stop with a reason.
    this.muteTurns = raw ? 0 : this.muteTurns + 1;
    const text = applyCorrections(withoutWakeWord(raw, this.listening.wakeWords), this.listening.corrections).trim().slice(0, 16_000);
    const key = normalize(text), now = performance.now();
    if (key && !(this.previous?.text === key && now - this.previous.at < 2_000)) {
      this.previous = { text: key, at: now };
      if (sleepRequest(text)) { this.sleepNow(); return; }
      const manual = this.state.mode === "manual";
      this.dispatch({ type: "frase", wake: true, at: now, idleMs: this.windowMs });
      if (manual) this.stop();
      else {
        this.set({ phase: "transcribing" });
        this.nextTurn(refusedTurnMs);
      }
      this.sentAt = this.lastSent = now;
      this.trace("turno.enviado", { caracteres: text.length });
      this.submit(text);
      return;
    }
    if (this.state.mode === "manual") {
      this.stop(error === "network" ? recognitionMessage(error, false) : "Nenhuma fala reconhecida. Toque para tentar de novo.", "serviço do navegador · " + (error || "sem resultado"));
    } else if (this.muteTurns >= maxMuteTurns) {
      this.stop(error === "network" ? recognitionMessage(error, false) : (results ? "Não consegui entender as" : "Não ouvi nada nas") + " últimas " + maxMuteTurns + " tentativas. Toque para tentar de novo.",
        "serviço do navegador · " + maxMuteTurns + " sessões sem resultado" + (error ? " · " + error : ""));
    } else {
      this.trace("rec.reinicio", { motivo: error || "sem texto", emMs: nextTurnMs, mudas: this.muteTurns });
      this.nextTurn(nextTurnMs);
    }
  }

  /** The awake window ran out between sentences: the microphone goes off until the next touch. */
  private expireTurns() {
    if (this.turns && this.awakeUntil) this.dispatch({ type: "tick", at: performance.now(), talking: !!this.turn?.speaking });
  }

  /** Touch profile, before the voice is stopped by a touch: the person goes on talking, even over a farewell. */
  interrupt() {
    this.trace("toque.interrompeu");
    if (this.turns && this.awakeUntil) this.wake(performance.now() + this.settings.idleMs, "barge-in");
  }

  // ---------- the rest is shared or belongs to the open capture ----------

  setProcessing(processing: boolean) {
    if (processing === this.processing) return;
    this.processing = processing;
    this.reconcile();
  }

  /** `playback`: VOID's voice is pending or playing. `audible`: sound is actually coming out, which restarts the echo guard. */
  setPlayback(playback: boolean, audible = playback) {
    const capture = this.capture;
    if (playback && !this.playback && this.sentAt) this.trace("tts.pedido", { desdeEnvioMs: Math.round(performance.now() - this.sentAt) });
    if (audible && !this.audible && capture?.monitoring) capture.monitorStart = performance.now();
    if (playback && audible && !this.audible && voiceTrace.enabled) {
      this.trace("tts.audio", { desdeEnvioMs: this.sentAt ? Math.round(performance.now() - this.sentAt) : undefined, ...this.voice.source?.() });
      this.sentAt = 0;
    }
    this.audible = playback && audible;
    if (playback !== this.machine.snapshot.playback) {
      this.dispatch({ type: "falando", on: playback, at: performance.now(), idleMs: this.settings.idleMs });
    }
    if (playback === this.playback) return;
    this.playback = playback;
    this.reconcile(playback ? 0 : 350);
  }

  /** Barge-in needs an open microphone during playback, which only the hands-free mode keeps. */
  private get bargeIn() {
    return this.listening.bargeIn && this.state.mode === "hands-free" && !this.turns;
  }

  /** VOID's voice is sounding, or its audio is ready: before that there is nothing to interrupt. */
  private get sounding() { return this.audible || (this.voice.duckable?.() ?? true); }

  private reconcile(delay = 0) {
    if (!this.state.mode) return;
    clearTimeout(this.resumeTimer);
    if (this.processing || (this.playback && !this.bargeIn)) {
      // Flag micAberto: while VOID works (not while it speaks without barge-in), the capture stays, volume only.
      if (this.capture && this.flags.micAberto && !(this.playback && !this.bargeIn)) this.hold(this.capture);
      else this.release();
      this.set({ phase: "paused", partial: "" });
    } else if (this.playback) {
      if (this.capture) this.monitor(this.capture);
      else {
        this.set({ phase: "barge", partial: "" });
        this.resumeTimer = setTimeout(() => void this.resume(), 0);
      }
    } else if (this.capture?.held) {
      const capture = this.capture;
      this.resumeTimer = setTimeout(() => {
        if (this.capture !== capture || !capture.held || this.playback || this.processing) return;
        capture.held = false;
        this.reset(capture);
        this.recognize(capture);
      }, delay || 350);
    } else if (this.capture?.monitoring) {
      const capture = this.capture;
      // Keep a short guard interval after stopping output so speaker tails are not transcribed.
      const resume = () => {
        if (this.capture !== capture || !capture.monitoring || this.playback || this.processing) return;
        if (capture.barge && this.flags.bargeAberto) {
          // The reply ended under what the person is saying: the words still have their time to arrive.
          this.checkBarge(capture);
          if (capture.barge) this.resumeTimer = setTimeout(resume, 100);
          if (capture.barge || !capture.monitoring) return;
        }
        if (capture.barge) this.restoreBarge(capture, "fim da fala");
        capture.monitoring = false;
        clearTimeout(capture.readyTimer);
        clearTimeout(capture.restartTimer);
        this.detach(capture);
        this.reset(capture);
        this.recognize(capture);
      };
      this.resumeTimer = setTimeout(resume, delay || 350);
    } else if (!this.capture && (this.state.phase === "paused" || this.state.phase === "barge")) {
      this.resumeTimer = setTimeout(() => void this.resume(), delay || 350);
    }
  }

  private async resume() {
    if (!this.canOpen()) return;
    if (this.turns) { this.muteTurns = 0; this.openTurn(); return; }
    const generation = this.generation;
    const permission = await microphonePermission();
    if (generation !== this.generation || !this.canOpen()) return;
    this.set({ permission });
    if (permission === "granted") void this.open();
    else this.stop(permission === "denied" ? micDenied : permissionGesture, "permissão na retomada");
  }

  private canOpen() {
    return !!this.state.mode && !this.disposed && !pageAway() &&
      !this.capture && !this.processing && (!this.playback || this.bargeIn);
  }

  /** A pause of the microphone (hidden tab, settings open, another session): the awake window survives a short one. */
  stopActive() {
    if (this.state.mode) {
      if (this.awakeUntil) this.suspended = { at: performance.now(), hidden: pageAway() };
      this.halt();
    } else this.generation++;
  }

  /** Turns the microphone off and ends the awake window: the user's choice, or an error it cannot recover from. */
  stop(error = "", code = "") {
    this.halt(error, code);
    this.suspended = undefined;
    this.dispatch({ type: "desligar", by: error ? "erro · " + (code || error) : "microfone desligado" });
  }

  /** Turns the microphone off without ending the awake window. */
  private halt(error = "", code = "") {
    const open = !!this.state.mode;
    if (open) this.trace("sessao.fim", { codigo: code || undefined, erro: error || undefined });
    clearTimeout(this.resumeTimer);
    this.release();
    this.audio = undefined;
    this.previous = undefined;
    this.turns = false;
    this.set({ phase: "off", mode: null, engine: null, error, code, partial: "" });
    if (open) this.dispatch({ type: "pausar" });
  }

  /** When the last spoken message was sent, for the time to the first sound. */
  private sentAt = 0;

  private micLevel = { rms: 0, at: -Infinity };

  /**
   * The microphone's level right now, 0 to 1, from the same analyser the capture reads (the particle core shows it
   * while listening). Zero when no capture has sampled in the last 300 ms.
   */
  level(): number {
    if (this.turns) return this.synthetic.read(performance.now());
    return performance.now() - this.micLevel.at > 300 ? 0 : Math.min(1, this.micLevel.rms * 8);
  }

  dispose() {
    this.disposed = true;
    this.watch?.close();
    this.stop();
  }

  private release() {
    this.generation++;
    this.turn?.abort();
    this.turn = undefined;
    const capture = this.capture;
    this.capture = undefined;
    if (!capture) return;
    if (capture.barge) { capture.barge = undefined; this.voice.duck(false); }
    clearInterval(capture.timer);
    clearTimeout(capture.readyTimer);
    clearTimeout(capture.endTimer);
    clearTimeout(capture.restartTimer);
    capture.vad?.close();
    capture.mic.close();
    if (this.state.calibrating) this.set({ calibrating: false });
    if (capture.tap) this.trace("pcm.fechado", { quadros: capture.tap.frames, segundos: Number((capture.tap.frames * 512 / 16_000).toFixed(1)) });
    this.trace("mic.fechado", { abertoMs: Math.round(performance.now() - capture.openedAt) });
    this.detach(capture);
  }

  private detach(capture: Capture, ended = false) {
    const recognition = capture.recognition;
    if (!recognition) return;
    if (!ended) this.trace("rec.abortado");
    delete capture.recognition;
    recognition.onstart = recognition.onresult = recognition.onerror = recognition.onend = null;
    recognition.onaudiostart = recognition.onsoundstart = recognition.onspeechstart = recognition.onspeechend = recognition.onaudioend = null;
    try { recognition.abort(); } catch { /* Already ended. */ }
  }

  private reset(capture: Capture) {
    capture.text = [];
    capture.times = [];
    capture.partialTimes = [];
    capture.partial = "";
    capture.stopped = false;
    capture.startedAt = capture.lastSound = capture.soundFrames = 0;
    capture.heardSound = capture.transcribed = false;
    capture.closing = false;
  }

  private async open() {
    if (!this.canOpen()) return;
    const generation = this.generation;
    if (!this.playback) this.set({ phase: "starting" });
    let stream: MediaStream;
    const requestedAt = performance.now();
    this.trace("mic.pedido");
    try {
      stream = await requestMicrophone(this.flags.ecoTotal);
    } catch (error) {
      this.trace("mic.erro", { codigo: error instanceof Error ? error.name : "desconhecido" });
      if (generation !== this.generation || !this.canOpen()) return;
      const name = error instanceof Error ? error.name : "erro desconhecido";
      const denied = name === "NotAllowedError" || name === "SecurityError";
      if (denied) this.set({ permission: "denied" });
      this.stop(denied ? micDenied
        : name === "NotFoundError" ? "Nenhum microfone foi encontrado. Conecte um dispositivo e tente novamente."
          : name === "NotReadableError" ? "Não foi possível acessar o dispositivo. Verifique o microfone nas configurações do sistema."
            : "Não foi possível abrir o microfone. Clique para tentar novamente.", "captura · " + name);
      return;
    }

    const granted = (stream.getAudioTracks()[0]?.getSettings?.() ?? {}) as MediaTrackSettings & { echoCancellation?: boolean | string };
    this.trace("mic.aberto", { ms: Math.round(performance.now() - requestedAt), eco: String(granted.echoCancellation ?? "?"),
      ruido: granted.noiseSuppression, agc: granted.autoGainControl, taxa: granted.sampleRate });
    const audio = this.audio;
    if (generation !== this.generation || !this.canOpen()) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.set({ permission: "granted" });
    if (this.state.mode === "hands-free") this.authorizeHandsFree();
    if (!audio) {
      // First-run permission can be saved while the language pack still needs setup.
      stream.getTracks().forEach((track) => track.stop());
      this.stop();
      return;
    }
    try {
      const mic = new MicSession(stream, audio.context, {
        muted: () => this.trace("mic.mudo"),
        unmuted: () => this.trace("mic.voltou"),
        ended: () => {
          this.trace("mic.encerrado");
          if (this.capture?.mic === mic) this.stop("O microfone foi interrompido. Verifique o dispositivo e tente novamente.", "captura · faixa encerrada");
        },
      });
      const capture: Capture = { mic, gate: new NoiseGate(undefined, this.flags.calibracao ? this.calibrator.noise : undefined),
        openedAt: performance.now(), text: [], times: [], partialTimes: [], clock: new WordClock(), since: -Infinity, partial: "", startedAt: 0, lastSound: 0, soundFrames: 0, peak: 0, heardSound: false,
        transcribed: false, closing: false, shortEnds: 0, retries: 0, monitoring: false, monitorStart: 0, bargeFrames: 0,
        held: false, heldFrames: 0, noise: { since: performance.now(), sum: 0, count: 0, peak: 0, pcmSum: 0, pcmCount: 0 } };
      this.capture = capture;
      capture.readyTimer = setTimeout(() => {
        if (this.capture !== capture) return;
        audioEngine.discard(audio.context);
        this.stop("O navegador não ativou o áudio automaticamente. Clique para retomar.", "Web Audio · tempo limite");
      }, 4_000);
      const ready = await audio.ready;
      if (this.capture !== capture) return;
      clearTimeout(capture.readyTimer);
      if (!ready || audio.context.state !== "running") {
        audioEngine.discard(audio.context);
        this.stop("O navegador não conseguiu preparar o áudio. Clique para retomar.", "Web Audio · contexto suspenso");
        return;
      }
      capture.openedAt = capture.noise.since = performance.now();
      capture.timer = setInterval(() => this.sample(capture), frameMs);
      this.showCalibrating();
      if (this.state.engine === "browser") {
        await this.prepareTrack(capture);
        if (this.capture !== capture) return;
      }
      if (this.flags.pcm || this.flags.vad || this.flags.fimDeTurno || this.observingOwner() || this.flags.wakeAcustico) this.attachTap(capture, audio.context);
      if (this.playback) this.monitor(capture);
      else this.recognize(capture);
    } catch {
      if (!this.capture) stream.getTracks().forEach((track) => track.stop());
      this.stop("O navegador não conseguiu conectar o microfone ao áudio. Verifique o dispositivo e tente novamente.", "Web Audio · conexão da captura");
    }
  }

  /**
   * While VOID speaks: the volume watch for barge-in. Its own voice must not become a message: recognition is off, or
   * (flag bargeAberto) runs with nothing of what it hears used until the person's voice lowers VOID's (duck).
   */
  private monitor(capture: Capture) {
    clearTimeout(capture.readyTimer);
    clearTimeout(capture.endTimer);
    clearTimeout(capture.restartTimer);
    if (capture.barge) { capture.barge = undefined; this.voice.duck(false); }
    this.detach(capture);
    this.reset(capture);
    capture.held = false;
    capture.monitoring = true;
    capture.overVoice = false;
    capture.monitorStart = performance.now();
    capture.bargeFrames = 0;
    this.set({ phase: "barge", partial: "" });
  }

  /**
   * DUCK: sound over VOID's voice. Nothing stops yet: the voice goes down and recognition runs on the open capture.
   * Only words that would be sent as a message, and are not VOID's own voice, interrupt (commitBarge).
   */
  private duck(capture: Capture) {
    this.debug("barge: duck");
    this.trace("barge.provisorio", { limiar: Number(Math.max(capture.gate.threshold * 2, 0.025).toFixed(4)),
      rms: Number(capture.mic.level().toFixed(4)) });
    const now = performance.now();
    capture.barge = { since: now, until: now + this.listening.bargeConfirmMs, reason: "sem palavras", said: new Set(this.voice.speaking()) };
    capture.bargeFrames = 0;
    this.reset(capture);
    // What the recognizer heard until now was VOID.
    capture.since = now;
    this.voice.duck(true);
    if (!capture.overVoice) this.recognize(capture);
  }

  /** What was heard over the voice so far: words commit; anything else is kept as the reason for a later restore. */
  private checkBarge(capture: Capture) {
    if (!capture.barge) return;
    const heard = [...capture.text, capture.partial].filter(Boolean).join(" ");
    // Every part said since the duck: the words of one arrive while the next is playing, or after the last.
    for (const part of this.voice.speaking()) capture.barge.said.add(part);
    const open = this.flags.bargeAberto;
    // After the reply, a "sim" is an answer.
    const verdict = bargeVerdict(heard, [...capture.barge.said], this.listening.wakeWords, this.listening.wakeMode,
      this.flags.bargeEstrito && (this.playback || !open) ? 2 : 1, open);
    if (verdict.commit && verdict.stop) { this.commitBarge(capture); capture.stopped = true; return; }
    // With the VAD, words commit only once the speech under them lasted minSpeechMs (a "real" start).
    if (verdict.commit && capture.vad && !capture.vad.machine.real) { if (capture.barge) capture.barge.reason = "vad: fala curta"; }
    else if (verdict.commit) this.commitBarge(capture);
    else if (capture.barge) capture.barge.reason = verdict.reason;
  }

  /** COMMIT: the user is talking to VOID. The voice stops and what is being said becomes the next message, no wake word. */
  private commitBarge(capture: Capture) {
    const now = performance.now();
    this.debug("barge: commit");
    this.trace("barge.confirmado", { ms: capture.barge ? Math.round(now - capture.barge.since) : undefined });
    const speaking = this.playback;
    capture.barge = undefined;
    capture.monitoring = capture.overVoice = false;
    this.playback = this.audible = false;
    clearTimeout(this.resumeTimer);
    // Talking over a reply is talking to VOID: no wake word needed for what follows, even over a farewell.
    this.wake(now + this.settings.idleMs, "barge-in");
    this.dispatch({ type: "falando", on: false, at: now, idleMs: this.settings.idleMs });
    capture.startedAt ||= now;
    capture.lastSound = now;
    capture.heardSound = true;
    if (capture.owner) capture.owner.voiced = capture.owner.samples;
    this.set({ phase: "listening" });
    if (speaking || !this.flags.bargeAberto) this.voice.stop();
    else this.voice.duck(false);
  }

  /** RESTORE: no real words in time (noise, echo, nothing). The voice goes back up; nothing is sent. */
  private restoreBarge(capture: Capture, reason: string) {
    this.debug("barge: restore (" + reason + ")");
    this.trace("barge.desfeito", { motivo: reason, ms: capture.barge ? Math.round(performance.now() - capture.barge.since) : undefined });
    capture.barge = undefined;
    if (!capture.overVoice) {
      clearTimeout(capture.readyTimer);
      clearTimeout(capture.restartTimer);
      this.detach(capture);
    }
    this.reset(capture);
    capture.bargeFrames = 0;
    capture.monitorStart = performance.now();
    this.voice.duck(false);
    if (this.state.partial) this.set({ partial: "" });
  }

  private recognize(capture: Capture) {
    if (this.capture !== capture || capture.closing || capture.held || (capture.monitoring && !capture.barge && !capture.overVoice) || !this.speech) return;
    const local = this.state.engine === "local";
    try {
      const track = capture.mic.track;
      if (!track || track.readyState !== "live") throw new Error("audio-track");
      const recognition = new this.speech();
      capture.recognition = recognition;
      recognition.lang = "pt-BR";
      if ("processLocally" in recognition) recognition.processLocally = local;
      recognition.continuous = true;
      // Partial results only show the text and detect the wake word and speech early. Only finals are sent.
      recognition.interimResults = true;
      recognition.maxAlternatives = 3;
      const Phrase = (globalThis as { SpeechRecognitionPhrase?: PhraseConstructor }).SpeechRecognitionPhrase;
      // Contextual biasing (Chrome 142 and later): only where the browser has it; never required.
      let hints = typeof Phrase !== "function" ? "sem suporte" : this.phrasesUnsupported ? "recusadas pelo reconhecedor" : "aplicadas";
      if (hints === "aplicadas") {
        try { recognition.phrases = biasPhrases().map(({ phrase, boost }) => new Phrase!(phrase, boost)); }
        catch { this.phrasesUnsupported = true; hints = "recusadas pelo reconhecedor"; }
      }
      if (hints !== this.hints) {
        this.hints = hints;
        this.trace("dicas", { estado: hints, void: hints === "aplicadas" ? wakeBoost : undefined });
      }
      const seen = new Set<number>();
      const clock = capture.clock = new WordClock();
      const openedAt = performance.now();
      let received = 0;
      capture.peak = 0;
      this.trace("rec.inicio", { motor: local ? "local" : "navegador", continuo: recognition.continuous, micAberto: track.readyState === "live" });
      recognition.onaudiostart = () => this.trace("rec.audiostart");
      recognition.onsoundstart = () => this.trace("rec.soundstart");
      recognition.onspeechstart = () => this.trace("rec.speechstart");
      recognition.onspeechend = () => this.trace("rec.speechend");
      recognition.onaudioend = () => this.trace("rec.audioend");
      capture.readyTimer = setTimeout(() => {
        if (capture.recognition === recognition) this.recognitionFailed(capture, "tempo limite", "O reconhecimento demorou para iniciar. Clique para retomar.", true);
      }, 8_000);
      recognition.onstart = () => {
        if (capture.recognition !== recognition) return;
        clearTimeout(capture.readyTimer);
        this.trace("rec.onstart", { ms: Math.round(performance.now() - openedAt) });
        if (!capture.closing && !capture.barge && !capture.monitoring) this.set({ phase: this.awakeUntil ? "listening" : "wake" });
      };
      recognition.onresult = ({ resultIndex, results }) => {
        if (this.capture !== capture || capture.recognition !== recognition) return;
        capture.retries = 0;
        if (capture.onTrack) this.trackProven = true;
        const partial: string[] = [];
        const partialTimes: number[] = [];
        const at = performance.now();
        clock.hear(Array.from({ length: results.length }, (_, i) => wordsOf(results[i]?.[0]?.transcript ?? "").length), at);
        // Over VOID's voice, before the person's lowers it, the words are VOID's: followed, never used.
        const own = capture.monitoring && !capture.barge;
        for (let i = resultIndex; i < results.length; i++) {
          const result = results[i];
          if (!result) continue;
          received++;
          this.trace("rec.resultado", { indice: i, final: result.isFinal, confianca: result[0]?.confidence, texto: result[0]?.transcript.trim() });
          const times = clock.of(i, at);
          // The words from before the duck are at the front of the result.
          const before = times.filter((time) => time < capture.since).length;
          const fresh = (text: string) => before ? wordsOf(text).slice(before).join(" ") : text;
          if (!result.isFinal) {
            const text = fresh(result[0]?.transcript.trim() ?? "");
            if (speechText.test(text)) { partial.push(text); partialTimes.push(...times.slice(before)); }
            continue;
          }
          if (seen.has(i)) continue;
          seen.add(i);
          if (own) continue;
          const alternatives = Array.from({ length: Math.max(1, result.length ?? 1) }, (_, k) => fresh(result[k]?.transcript.trim() ?? ""))
            .filter((text) => speechText.test(text));
          if (!alternatives.length) continue;
          // Waiting for the wake word, any alternative that has it wins; awake, the recognizer's best guess is used.
          const prefix = capture.text.join(" ");
          const text = this.awakeUntil || capture.barge ? alternatives[0]! :
            alternatives.find((item) => matchWake([prefix, item].filter(Boolean).join(" "), this.listening.wakeWords, this.listening.wakeMode)) ?? alternatives[0]!;
          // A final transcript is evidence of speech even below the VAD volume threshold.
          // VAD still detects silence; it must not discard valid wake words or quiet commands.
          const now = performance.now();
          this.wordsHeard(capture, now);
          capture.text.push(text);
          capture.times.push(times.slice(before));
          capture.transcribed = true;
          capture.partial = "";
          this.set({ heard: text });
          const woke = this.awakeUntil || capture.barge ? undefined : matchWake([prefix, text].filter(Boolean).join(" "), this.listening.wakeWords, this.listening.wakeMode);
          this.debug("final:", JSON.stringify(alternatives[0]), alternatives.length > 1 ? "alternativas: " + JSON.stringify(alternatives.slice(1)) : "",
            this.awakeUntil ? "(acordado)" : woke ? "wake aceito" + (woke.position === "inside" ? " no meio da frase (envia a frase inteira)" : "")
              : "wake recusado (modo " + (this.listening.wakeMode ?? "anywhere") + ")");
          if (!this.awakeUntil && !capture.barge && !woke) this.trace("wake.recusado", { texto: [prefix, text].filter(Boolean).join(" "), modo: this.listening.wakeMode ?? "anywhere" });
        }
        let settled = resultIndex;
        while (settled < results.length && results[settled]?.isFinal) settled++;
        clock.settle(settled);
        if (own) return;
        const open = partial.join(" ");
        capture.partialTimes = partialTimes;
        if (open && open !== capture.partial) {
          this.wordsHeard(capture, performance.now());
          if (!this.awakeUntil && !capture.closing && this.state.phase === "wake" &&
            matchWake([capture.text.join(" "), open].filter(Boolean).join(" "), this.listening.wakeWords, this.listening.wakeMode)) {
            // Shown as listening right away; the final result still decides what is sent.
            this.set({ phase: "listening" });
          }
        }
        capture.partial = open;
        if (open !== this.state.partial) this.set({ partial: open });
        // Over VOID's voice, the words decide: commit or keep waiting. The wake word is not needed there.
        if (capture.barge) { this.checkBarge(capture); return; }
        this.detectWake(capture);
      };
      const ended = (reason: string) => {
        if (capture.recognition !== recognition) return;
        clearTimeout(capture.readyTimer);
        this.trace("rec.fim", { motivo: reason, ms: Math.round(performance.now() - openedAt), resultados: received, picoMic: Number(capture.peak.toFixed(3)) });
        this.detach(capture, true);
        if (capture.closing) {
          this.finish(capture);
          return;
        }
        capture.shortEnds = performance.now() - openedAt < 300 ? capture.shortEnds + 1 : 0;
        if (capture.shortEnds >= 3) {
          this.recognitionFailed(capture, reason, "O reconhecimento encerrou repetidamente. Clique para retomar.", true);
        } else {
          this.trace("rec.reinicio", { motivo: reason, emMs: 250 });
          capture.restartTimer = setTimeout(() => this.recognize(capture), 250);
        }
      };
      recognition.onerror = ({ error }) => {
        if (capture.recognition !== recognition) return;
        this.trace("rec.erro", { codigo: error, ms: Math.round(performance.now() - openedAt) });
        if (error === "no-speech" || error === "aborted") {
          ended(error);
          return;
        }
        if (error === "phrases-not-supported") {
          // Vocabulary hints are optional: without them, the post-recognition corrections still apply.
          this.phrasesUnsupported = true;
          this.debug("o reconhecedor não aceita dicas de vocabulário; seguindo sem elas");
          ended(error);
          return;
        }
        if (capture.onTrack && !this.trackProven) {
          // It may be the track and not the service: once more, the old way, before anything else.
          this.refuseTrack(error);
          ended(error);
          return;
        }
        this.recognitionFailed(capture, error, recognitionMessage(error, local),
        // The browser service drops its connection now and then: start again before giving up.
        error === "network" && !local);
        if (error === "language-not-supported" && local) void this.checkPack();
      };
      recognition.onend = () => ended("onend");
      // Older browser-service implementations only support recognition from the default microphone. Flag trilhaUnica:
      // ask the service for VOID's track too; a browser that refuses it is not asked again on this page.
      const own = this.flags.trilhaUnica && !this.trackRefused && capture.speechTrack?.readyState === "live" ? capture.speechTrack : undefined;
      capture.onTrack = false;
      if (local) recognition.start(track);
      else if (own) {
        try {
          capture.onTrack = true;
          recognition.start(own);
          this.trace("rec.trilha", { usada: true });
        } catch (error) {
          capture.onTrack = false;
          this.refuseTrack(error instanceof Error ? error.name : "erro");
          recognition.start();
        }
      } else {
        recognition.start();
        // The engine changed to the service while the microphone was open: the next recognizer gets the track.
        void this.prepareTrack(capture);
      }
    } catch (error) {
      const name = error instanceof Error ? error.name : "erro desconhecido";
      // A refused start (InvalidStateError: the previous recognizer was not done yet) is retried; a blocked one is not.
      this.recognitionFailed(capture, "start · " + name, name === "NotAllowedError"
        ? "O navegador bloqueou o reconhecimento de fala após abrir o microfone. Clique para retomar."
        : "Este navegador não conseguiu iniciar o reconhecimento. Confira as opções em Configurações.", name !== "NotAllowedError");
    }
  }

  /**
   * `recoverable`: a hiccup (a refused start, a dropped connection, quick ends, a slow start). It is retried on the same
   * engine, a little later each time, with the microphone open and the awake window intact. After that, or for any
   * other failure, the browser engine takes over when allowed; otherwise the microphone stops with the reason.
   */
  private recognitionFailed(capture: Capture, reason: string, message: string, recoverable = false) {
    const local = this.state.engine === "local";
    const code = (local ? "reconhecimento local" : "serviço do navegador") + " · " + reason;
    if (recoverable && capture.retries < maxRetries) {
      capture.retries++;
      capture.shortEnds = 0;
      clearTimeout(capture.readyTimer);
      clearTimeout(capture.restartTimer);
      this.detach(capture);
      this.debug("reconhecimento: " + code + "; tentando de novo (" + capture.retries + "/" + maxRetries + ")");
      if (capture.closing) { this.finish(capture); return; }
      capture.restartTimer = setTimeout(() => this.recognize(capture), retryDelayMs * capture.retries);
      return;
    }
    if (local && this.browserFallback && touchDevice()) {
      // The browser's recognizer wants the microphone for itself: the capture closes before the first turn.
      const { mode } = this.state;
      const awake = this.awakeUntil;
      this.halt("", code);
      if (!mode || !awake) { this.stop(message, code); return; }
      this.startTurns(mode, "automatico");
      return;
    }
    if (local && this.browserFallback) {
      clearTimeout(capture.readyTimer);
      clearTimeout(capture.endTimer);
      this.detach(capture);
      this.reset(capture);
      capture.shortEnds = capture.retries = 0;
      // Another engine, the same conversation: the awake window stays.
      this.debug("reconhecimento: " + code + "; trocando para o serviço do navegador");
      this.set({ engine: "browser", phase: "starting", code });
      this.recognize(capture);
    } else {
      this.stop(message, code);
      this.watch?.failed(reason);
    }
  }

  /** Flag trilhaUnica: the 16 kHz track for the browser's service, asked once per capture. A failure is only traced. */
  private async prepareTrack(capture: Capture) {
    // No phone's recognizer takes a track, and phones allow few audio contexts.
    if (!this.flags.trilhaUnica || this.trackRefused || capture.trackAsked || touchDevice()) return;
    capture.trackAsked = true;
    try { capture.speechTrack = await capture.mic.speechTrack(); }
    catch (error) { if (this.capture === capture) this.trace("rec.trilha", { usada: false, motivo: error instanceof Error ? error.message : "erro" }); }
  }

  /** Back to the service's own microphone for the rest of the page. */
  private refuseTrack(reason: string) {
    this.trackRefused = true;
    this.trace("rec.trilha", { usada: false, motivo: reason });
  }

  // ---------- passive calibration (voice-calibration.ts) ----------

  /** The thresholds in use: the calibrated ones, or the defaults with the flag off. */
  private get tuning() { return this.flags.calibracao ? this.calibrator.tuning : defaultTuning; }

  private calibrated(record: CalibrationRecord) {
    this.trace("calibracao", { ...record, at: undefined });
    if (this.capture?.vad) this.capture.vad.machine.options = this.tuning.vad;
    this.keepCalibration?.(record);
    this.set({ calibrations: this.calibrator.records });
    this.showCalibrating();
  }

  /** Measuring: a microphone of VOID's own is open and the room is not known. Without the VAD there is no calibration. */
  private showCalibrating() {
    const calibrating = !!this.capture && this.flags.calibracao && this.flags.vad && !this.vadFailed && this.calibrator.calibrating;
    if (calibrating !== this.state.calibrating) this.set({ calibrating });
  }

  private detectWake(capture: Capture) {
    if (this.awakeUntil) return;
    const text = capture.text.join(" ");
    const match = matchWake(text, this.listening.wakeWords, this.listening.wakeMode);
    if (!match) return;
    this.wake(performance.now() + this.settings.idleMs, "wake");
    const count = wordsOf(match.command).length;
    capture.times = count ? [capture.times.flat().slice(-count)] : [];
    capture.text = match.command ? [match.command] : [];
    this.set({ phase: capture.closing ? "transcribing" : "listening" });
  }

  private sample(capture: Capture) {
    if (capture.closing) return;
    const rms = capture.mic.level();
    const now = performance.now();
    this.micLevel = { rms, at: now };
    capture.peak = Math.max(capture.peak, rms);
    // Strict barge-in: while VOID speaks the floor stays where the room put it; its own echo must not raise it.
    const loud = capture.gate.observe(rms, now - capture.openedAt, this.flags.bargeEstrito && capture.monitoring);
    this.noteNoise(capture, rms, now);
    if (capture.held) {
      capture.heldFrames = this.voiced(capture, loud, capture.heldFrames > 0) ? capture.heldFrames + 1 : 0;
      // The same three loud frames that start an utterance: the person went on talking after the message left.
      if (capture.heldFrames === 3) this.speechAfterSend(now);
      return;
    }
    this.followOwner(capture, loud, now);
    if (capture.monitoring) {
      if (this.flags.bargeAberto && !capture.overVoice && !capture.barge && this.sounding) {
        // Its start takes 0.7 to 0.9 s: done now, the first word over VOID's voice is already heard.
        capture.overVoice = true;
        this.recognize(capture);
        if (this.capture !== capture) return;
      }
      if (capture.barge) {
        if (now >= capture.barge.until) this.restoreBarge(capture, capture.barge.reason);
        return;
      }
      if (now - capture.monitorStart < bargeGuardMs) { capture.bargeFrames = 0; return; }
      // The system voice cannot be lowered mid-sentence. Only with the recognizer already open (bargeAberto) can words
      // over it be told from its own; without it, the voice does not interrupt it.
      if (this.flags.bargeEstrito && (!this.flags.bargeAberto || !this.sounding) && this.voice.duckable && !this.voice.duckable()) { capture.bargeFrames = 0; return; }
      // Over the reply, the bar is higher than for a quiet room: echo cancellation leaves some residue. With the VAD,
      // the model must also hear speech.
      const over = rms >= Math.max(capture.gate.threshold * 2, 0.025);
      capture.bargeFrames = (capture.vad ? over && capture.vad.machine.speaking : over) ? capture.bargeFrames + 1 : 0;
      // The VAD makes the first stage fast (its start), because the second checks the speech lasted (real) and words.
      if (capture.bargeFrames * frameMs >= (capture.vad ? vadBargeMs : bargeSustainMs)) this.duck(capture);
      return;
    }
    if (capture.vad && this.flags.calibracao) {
      this.calibrator.frame(rms, capture.vad.machine.prob, capture.vad.machine.speaking, frameMs);
      this.showCalibrating();
    }
    // Someone else's voice neither starts the owner's sentence nor holds it open.
    const voiced = !capture.owner?.foreign && this.voiced(capture, loud, !!capture.startedAt);
    capture.soundFrames = voiced ? capture.soundFrames + 1 : 0;
    if (voiced && (capture.startedAt || capture.soundFrames >= 3)) {
      this.markStart(capture, now);
      capture.lastSound = now;
      capture.heardSound = true;
      if (capture.owner) capture.owner.voiced = capture.owner.samples;
      // The person went on: what the model said about the silence before no longer holds.
      const turn = capture.turn;
      if (turn && (turn.answer !== undefined || turn.running)) { turn.answer = undefined; turn.running = false; turn.stretch++; }
    }
    const words = [...capture.text, capture.partial].filter(Boolean).join(" ");
    const shape = utteranceShape(words, !capture.partial && capture.text.length > 0);
    const pause = pauseFor(shape, this.settings.pauseMs);
    // Flag fimDeTurno, while awake: the model decides, or 3 s of silence; the 45 s ceiling still holds.
    const judge = this.flags.fimDeTurno ? this.turnJudge : undefined;
    if (capture.startedAt && capture.turn && judge && this.awakeUntil && now - capture.startedAt < 45_000) {
      const step = turnStep(now - capture.lastSound, capture.turn, this.tuning.turn);
      if (step.action === "perguntar") this.askTurn(capture, judge);
      else if (step.action === "fechar" && capture.turn.running && ++this.turnStuck >= 2) {
        // Every sentence would wait for the ceiling: back to the pause rule for the rest of the page.
        this.turnJudge = undefined;
        this.turnGone = true;
        this.trace("turno.erro", { motivo: "sem resposta" });
        this.endUtterance(capture, shape, pause, step.por);
      } else if (step.action === "fechar") this.endUtterance(capture, shape, pause, step.por);
      return;
    }
    if (capture.startedAt && (now - capture.lastSound >= pause || now - capture.startedAt >= 45_000)) {
      this.endUtterance(capture, shape, pause);
    } else if (!capture.startedAt && this.awakeUntil && now >= this.awakeUntil) {
      if (this.state.mode === "hands-free") {
        this.dispatch({ type: "tick", at: now });
        if (!this.awakeUntil) { capture.text = []; capture.times = []; this.set({ phase: "wake" }); }
      } else this.stop("Nenhuma fala detectada. Clique para falar e tente novamente.");
    }
  }

  private endUtterance(capture: Capture, shape: string, pause: number, by?: "modelo" | "silencio") {
    capture.closing = true;
    const ceiling = performance.now() - capture.startedAt >= 45_000;
    const model = by ? { prob: capture.turn?.lastProb === undefined ? undefined : Number(capture.turn.lastProb.toFixed(3)), inferMs: capture.turn?.inferMs } : {};
    this.trace("turno.fim", { por: by ?? (ceiling ? "teto" : "pausa"), forma: ceiling || by ? undefined : shape, pausaMs: ceiling || by ? undefined : pause,
      falaMs: Math.round(capture.lastSound - capture.startedAt), silencioMs: Math.round(performance.now() - capture.lastSound), ...model });
    if (this.filtering(capture)) this.closePiece(capture); else this.scoreOwner(capture);
    this.scoreWake(capture);
    if (this.awakeUntil) this.set({ phase: "transcribing" });
    if (!capture.recognition) { this.finish(capture); return; }
    // A recognizer still holding a partial result gets more time to deliver its final one.
    capture.endTimer = setTimeout(() => this.finish(capture), finalWaitMs(!!capture.partial));
    try { capture.recognition.stop(); } catch { this.finish(capture); }
  }

  private finish(capture: Capture) {
    if (this.capture !== capture) return;
    clearTimeout(capture.endTimer);
    clearTimeout(capture.restartTimer);
    clearTimeout(capture.readyTimer);
    this.detach(capture);
    if (capture.partial) {
      // The final never came: the last partial is the best transcript there is, and it is not dropped.
      this.debug("final ausente; usando o parcial:", JSON.stringify(capture.partial));
      capture.text.push(capture.partial);
      capture.times.push(capture.partialTimes);
      this.set({ heard: capture.partial });
      capture.partial = "";
      this.detectWake(capture);
    }
    const judging = this.judging(capture);
    if (!judging) { this.deliver(capture); return; }
    void judging.then(() => { if (this.capture === capture) this.deliver(capture); });
  }

  /** The sentence is complete: it is sent, or not. */
  private deliver(capture: Capture) {
    const others = this.dropOthers(capture);
    const text = applyCorrections(capture.text.join(" ").trim(), this.listening.corrections).slice(0, 16_000);
    const key = normalize(text);
    const now = performance.now();
    const duplicate = this.previous?.text === key && now - this.previous.at < 2_000;
    this.noteMisses(capture, !!key || capture.transcribed);
    if (this.awakeUntil && key && !duplicate && this.flags.calibracao) this.calibrator.sent();
    if (this.awakeUntil && key && sleepRequest(text)) {
      this.previous = { text: key, at: now };
      this.sleepNow();
      if (this.capture !== capture) return;
    } else if (capture.stopped && key && onlyStops(text, this.listening.wakeWords)) {
      // The order was to stop talking, and VOID did.
      this.trace("barge.parada", { texto: text });
    } else if (this.awakeUntil && key && !duplicate) {
      this.previous = { text: key, at: now };
      this.dispatch({ type: "frase", wake: true, at: now, idleMs: this.windowMs });
      if (this.state.mode === "manual") this.stop();
      this.set({ partial: "" });
      this.sentAt = this.lastSent = now;
      this.trace("turno.enviado", { caracteres: text.length });
      this.submit(text);
      if (this.capture !== capture) return;
    } else if (this.state.mode === "manual") {
      this.stop("Nenhuma fala reconhecida. Clique para falar e tente novamente.");
      return;
    } else if (key && !this.awakeUntil && !capture.barge) {
      // Asleep and no "void": nothing is sent, and the person is told so. Never a silent drop.
      this.dispatch({ type: "frase", wake: false, at: now, idleMs: this.windowMs });
      this.set({ refusals: this.state.refusals + 1 });
    }
    if (others && !key) this.set({ notice: "Ouvi outra voz e ignorei." });
    this.reset(capture);
    if (this.state.partial) this.set({ partial: "" });
    this.recognize(capture);
  }

  /** New words: a sign of speech, unless they are someone else's. */
  private wordsHeard(capture: Capture, now: number) {
    if (capture.owner?.foreign) return;
    this.markStart(capture, now);
    if (!capture.closing) capture.lastSound = now;
  }

  /** The first sign of speech in an utterance (volume or words). Right after a message, traced with the delay. */
  private markStart(capture: Capture, now: number) {
    if (capture.startedAt) return;
    capture.startedAt = now;
    this.calibrator.begin();
    if (capture.owner) capture.owner.samples = capture.owner.voiced = 0;
    // Smart Turn leaves the memory while nobody speaks: back by the end of this sentence.
    if (this.awakeUntil && this.flags.fimDeTurno) this.turnJudge?.warm?.();
    if (capture.turn) { capture.turn.samples = 0; capture.turn.answer = capture.turn.lastProb = capture.turn.inferMs = undefined; capture.turn.running = false; capture.turn.stretch++; }
    this.speechAfterSend(now);
  }

  private speechAfterSend(now: number) {
    if (!this.lastSent) return;
    const since = now - this.lastSent;
    this.lastSent = 0;
    if (since <= afterSendMs) this.trace("fala.inicio", { desdeEnvioMs: Math.round(since) });
  }

  /** Every noiseEveryMs: the floor the gate learned, its threshold, the average and peak RMS, and whether VOID spoke. */
  private noteNoise(capture: Capture, rms: number, now: number) {
    if (!voiceTrace.enabled) return;
    const window = capture.noise;
    window.sum += rms;
    window.count++;
    window.peak = Math.max(window.peak, rms);
    if (now - window.since < noiseEveryMs || !window.count) return;
    const floor = capture.gate.noise;
    this.trace("ruido", { piso: floor === undefined ? undefined : Number(floor.toFixed(4)), limiar: Number(capture.gate.threshold.toFixed(4)),
      rms: Number((window.sum / window.count).toFixed(4)), pico: Number(window.peak.toFixed(4)),
      pcm: window.pcmCount ? Number((window.pcmSum / window.pcmCount).toFixed(4)) : undefined, falando: capture.monitoring || undefined,
      vadMs: round2(capture.vad?.takeTimes()) });
    capture.noise = { since: now, sum: 0, count: 0, peak: 0, pcmSum: 0, pcmCount: 0 };
  }

  /** Flag pcm: 16 kHz frames from this same microphone. A failure is traced and changes nothing else. */
  private attachTap(capture: Capture, context: AudioContext) {
    const started = performance.now();
    capture.mic.tap().then((tap) => {
      if (this.capture !== capture) return;
      capture.tap = tap;
      tap.onFrame(({ rms }) => { capture.noise.pcmSum += rms; capture.noise.pcmCount++; });
      this.trace("pcm.aberto", { taxa: context.sampleRate, ms: Math.round(performance.now() - started) });
      if (this.flags.vad) this.attachVad(capture, tap);
      if (this.flags.fimDeTurno) this.attachTurn(capture, tap);
      if (this.observingOwner()) this.attachOwner(capture, tap);
      if (this.flags.wakeAcustico) this.attachWake(capture, tap);
    }, (error: unknown) => {
      if (this.capture !== capture) return;
      this.vadFailed = true;
      this.showCalibrating();
      this.trace("pcm.erro", { motivo: error instanceof Error ? error.name + ": " + error.message : String(error) });
    });
  }

  /** Flag vad: Silero on this capture's frames. The first load of the page is traced with its time; a failure is traced. */
  private attachVad(capture: Capture, tap: PcmTap) {
    this.vadLoader().then(({ vad, ms }) => {
      if (this.capture !== capture || capture.vad) return;
      if (!this.vadTraced) { this.vadTraced = true; this.trace("vad.carregado", { ms }); }
      this.vadFailed = false;
      capture.vad = new VadRunner(vad, tap, (event) => this.vadEvent(capture, event), this.tuning.vad, (reason) => this.vadGone(capture, reason));
      this.showCalibrating();
    }, (error: unknown) => this.vadGone(capture, error instanceof Error ? error.name + ": " + error.message : String(error)));
  }

  /** No model, or it broke while listening: the volume alone decides, as before the plan, until the next capture. */
  private vadGone(capture: Capture, reason: string) {
    if (this.capture !== capture) return;
    capture.vad = undefined;
    this.vadFailed = true;
    this.trace("vad.erro", { motivo: reason });
    this.showCalibrating();
  }

  /** Flag fimDeTurno: keep the last 8 s of this capture's audio and load Smart Turn (once per page). */
  private attachTurn(capture: Capture, tap: PcmTap) {
    if (this.turnGone) return;
    const turn = { ring: new PreRoll(8), samples: 0, running: false, answer: undefined, stretch: 0 };
    capture.turn = turn;
    tap.onFrame(({ samples }) => {
      turn.ring.push(samples);
      if (capture.startedAt) turn.samples += samples.length;
    });
    if (this.turnJudge) return;
    this.turnLoader().then(({ judge, ms }) => {
      if (!this.turnJudge) this.trace("turno.modelo", { ms });
      this.turnJudge = judge;
    }, (error: unknown) => {
      if (this.capture === capture) this.trace("turno.erro", { motivo: error instanceof Error ? error.name + ": " + error.message : String(error) });
    });
  }

  /** Flag vozDoDono, after the consent and the enrolment: only then is the model ever loaded. */
  private observingOwner() { return this.flags.vozDoDono && !!this.ownerPrint; }

  /** Keeps the last 8 s of this capture's audio for the owner's score, and loads CAM++ (once per page). */
  private attachOwner(capture: Capture, tap: PcmTap) {
    // `voiced`: how many of the utterance's samples had come when it was last heard (the closing silence is not scored).
    const owner: NonNullable<Capture["owner"]> = { ring: new PreRoll(8), samples: 0, voiced: 0, pieces: [], pending: new Set(), foreign: false, heardAt: 0 };
    capture.owner = owner;
    tap.onFrame(({ samples }) => {
      owner.ring.push(samples);
      if (capture.startedAt) owner.samples += samples.length;
      if (owner.piece) owner.piece.samples += samples.length;
    });
    if (this.ownerJudge) return;
    this.ownerLoader().then(({ judge, ms }) => {
      if (!this.ownerJudge) this.trace("dono.modelo", { ms });
      this.ownerJudge = judge;
    }, (error: unknown) => {
      if (this.capture === capture) this.trace("dono.erro", { motivo: error instanceof Error ? error.name + ": " + error.message : String(error) });
    });
  }

  /**
   * Observing only (Phase 4): the score (cosine to the enrolled voiceprint) of the utterance that just ended, in the
   * trace. Nothing waits for it and nothing is blocked; the voiceprint of the sentence is dropped right away.
   */
  private scoreOwner(capture: Capture) {
    const owner = capture.owner;
    const judge = this.ownerJudge;
    const enrolled = this.ownerPrint;
    if (!owner || !judge || !enrolled || !this.flags.vozDoDono) return;
    const audio = owner.ring.read();
    // From a quarter of a second before the speech to a fifth after it was last heard.
    const after = Math.max(0, owner.samples - owner.voiced - pcmRate / 5);
    const end = audio.length - Math.min(after, audio.length);
    const start = Math.max(0, end - (owner.voiced + pcmRate / 5 + pcmRate / 4));
    const awake = !!this.awakeUntil;
    const speech = Math.round(((end - start) / pcmRate) * 1000);
    judge.voiceprint(audio.slice(start, end)).then(({ print, ms }) => {
      if (!print) { this.trace("dono.nota", { curta: true, audioMs: speech, acordado: awake }); return; }
      this.trace("dono.nota", { nota: Number(cosine(print, enrolled).toFixed(3)), ms, audioMs: speech, acordado: awake });
    }, (error: unknown) => {
      this.trace("dono.erro", { motivo: error instanceof Error ? error.name + ": " + error.message : String(error) });
    });
  }

  // ---------- flag filtroDono: only the owner's words (owner-filter.ts) ----------

  /** Awake, or over VOID's voice, with the model loaded. Asleep nothing changes: "void" wakes as before. */
  private filtering(capture: Capture) {
    return this.flags.filtroDono && this.flags.vozDoDono && !!this.ownerPrint && !!this.ownerJudge && !!capture.owner &&
      (!!this.awakeUntil || !!capture.barge);
  }

  /** Cuts what is being said into pieces of up to 2 s, each judged as it ends. */
  private followOwner(capture: Capture, loud: boolean, now: number) {
    const owner = capture.owner;
    if (!owner) return;
    if (!this.filtering(capture) || (capture.monitoring && !capture.barge)) { owner.piece = undefined; owner.foreign = false; return; }
    if (this.voiced(capture, loud, !!owner.piece)) {
      owner.heardAt = now;
      if (!owner.piece) this.ownerJudge?.warm?.();
      owner.piece ??= { from: now, samples: 0, voicedMs: 0, voiced: 0 };
      owner.piece.voicedMs += frameMs;
      owner.piece.voiced = owner.piece.samples;
    } else if (now - owner.heardAt >= ownerFilter.gapMs) {
      owner.foreign = false;
      this.closePiece(capture);
    }
    if (owner.piece && now - owner.piece.from >= ownerFilter.pieceMs) this.closePiece(capture);
  }

  /** Sends the piece to CAM++, from a quarter of a second before it to a fifth after its last sound. */
  private closePiece(capture: Capture) {
    const owner = capture.owner;
    const piece = owner?.piece;
    const judge = this.ownerJudge;
    const enrolled = this.ownerPrint;
    if (!owner || !piece || !judge || !enrolled) return;
    owner.piece = undefined;
    if (piece.voicedMs < ownerFilter.minVoicedMs) return;
    const audio = owner.ring.read();
    const end = audio.length - Math.max(0, piece.samples - piece.voiced - pcmRate / 5);
    const start = Math.max(0, audio.length - piece.samples - pcmRate / 4);
    const { from } = piece;
    const to = owner.heardAt;
    const judged: Promise<void> = judge.voiceprint(audio.slice(start, end)).then(({ print, ms }) => {
      if (!print) return;
      const score = cosine(print, enrolled);
      const mine = pieceVerdict(score);
      this.trace("dono.trecho", { nota: Number(score.toFixed(3)), ms, audioMs: Math.round(((end - start) / pcmRate) * 1000), meu: mine ?? "dúvida" });
      if (this.capture === capture && capture.owner === owner) this.judgedPiece(capture, { from, to, mine });
    }, (error: unknown) => {
      this.trace("dono.erro", { motivo: error instanceof Error ? error.name + ": " + error.message : String(error) });
    }).finally(() => { owner.pending.delete(judged); });
    owner.pending.add(judged);
  }

  private judgedPiece(capture: Capture, piece: Piece) {
    const owner = capture.owner!;
    owner.pieces = [...owner.pieces.filter(({ to }) => piece.to - to < 60_000), piece];
    if (capture.closing || capture.monitoring) return;
    if (piece.mine === false) {
      // Still the same stretch of sound: what goes on is theirs too, until a piece or a silence says otherwise.
      owner.foreign = performance.now() - owner.heardAt < ownerFilter.gapMs;
      if (!capture.startedAt || owner.pieces.some(({ mine, to }) => mine !== false && to > capture.startedAt)) return;
      // Nothing of the sentence is the owner's: it never started. Its words stay until the filter drops them.
      capture.startedAt = capture.soundFrames = 0;
      capture.heardSound = false;
    } else if (owner.foreign) {
      // The owner spoke over, or after, someone else: the sentence starts where that piece does.
      owner.foreign = false;
      if (!capture.startedAt) {
        this.markStart(capture, piece.from);
        if (capture.turn) capture.turn.samples = Math.round(((performance.now() - piece.from) / 1000) * pcmRate);
      }
      capture.lastSound = owner.heardAt;
      capture.heardSound = true;
    }
  }

  /** The pieces of this sentence still being judged, when the message has to wait for them (up to waitMs). */
  private judging(capture: Capture): Promise<unknown> | undefined {
    const owner = capture.owner;
    if (!owner?.pending.size || !this.filtering(capture)) return undefined;
    // Every piece so far was the owner's: the end of the sentence is too, and the message does not wait.
    const heard = owner.pieces.filter(({ to }) => to > capture.startedAt);
    if (heard.length && heard.every(({ mine }) => mine)) return undefined;
    return Promise.race([Promise.all(owner.pending), new Promise((resolve) => { setTimeout(resolve, ownerFilter.waitMs); })]);
  }

  /** Leaves only the owner's words in the sentence; true when any was dropped. */
  private dropOthers(capture: Capture) {
    if (!this.filtering(capture) || !capture.owner!.pieces.some(({ mine }) => mine === false)) return false;
    const { texts, dropped } = keepOwner(capture.text, capture.times, capture.owner!.pieces);
    if (!dropped) return false;
    this.trace("dono.descartado", { palavras: dropped, mantidas: texts.reduce((sum, text) => sum + wordsOf(text).length, 0) });
    capture.text = texts;
    capture.times = [];
    return true;
  }

  /**
   * Flag wakeAcustico, observing only (Phase 5): Hey Buddy's "void" detector (once per page) on this capture's audio.
   * It runs only during a sentence, from the 1.44 s before it, so a slow step delays the score, never the page; it
   * never wakes VOID.
   */
  private attachWake(capture: Capture, tap: PcmTap) {
    const wake: NonNullable<Capture["wake"]> = { window: new WakeWindow(), before: [], sentence: undefined };
    capture.wake = wake;
    tap.onFrame(({ samples }) => {
      const window = wake.window.push(samples);
      const judge = this.wakeJudge;
      if (!window || !judge) return;
      const speaking = !!capture.startedAt && !capture.closing;
      if (!speaking) {
        wake.before.push(window);
        if (wake.before.length > 4) wake.before.shift();
        return;
      }
      let sentence = wake.sentence;
      if (!sentence) {
        sentence = wake.sentence = { asleep: !this.awakeUntil, peak: undefined, steps: 0, calls: 0, ms: 0, chain: Promise.resolve() };
        judge.reset();
        for (const earlier of wake.before.splice(0)) this.wakeStep(sentence, judge, earlier);
      }
      this.wakeStep(sentence, judge, window);
    });
    if (this.wakeJudge || this.wakeLoading) return;
    this.wakeLoading = true;
    this.wakeLoader().then(({ judge, ms }) => {
      this.wakeLoading = false;
      if (!this.wakeJudge) this.trace("wake.modelo", { ms });
      this.wakeJudge = judge;
    }, (error: unknown) => {
      this.wakeLoading = false;
      if (this.capture === capture) this.trace("wake.erro", { motivo: error instanceof Error ? error.name + ": " + error.message : String(error) });
    });
  }

  private wakeStep(sentence: WakeSentence, judge: WakeJudge, window: Float32Array) {
    const step = judge.step(window).then(({ prob, ms }) => {
      sentence.ms += ms;
      sentence.calls++;
      if (prob === undefined) return;
      sentence.steps++;
      sentence.peak = Math.max(sentence.peak ?? 0, prob);
    }, () => {});
    sentence.chain = sentence.chain.then(() => step);
  }

  /** The sentence's peak in the trace, once its last step is in, next to whether the text wake word woke VOID. */
  private scoreWake(capture: Capture) {
    const sentence = capture.wake?.sentence;
    if (!sentence) return;
    capture.wake!.sentence = undefined;
    const { asleep } = sentence;
    sentence.chain.then(() => {
      const { steps, peak } = sentence;
      const ms = sentence.calls ? Math.round(sentence.ms / sentence.calls) : undefined;
      if (peak === undefined) { this.trace("wake.acustico", { curta: true, dormindo: asleep, ms }); return; }
      this.trace("wake.acustico", { pico: Number(peak.toFixed(3)), passos: steps, ms, dormindo: asleep, acordou: asleep && !!this.awakeUntil });
    });
  }

  /** Asks Smart Turn whether the utterance is complete: its audio since half a second before it started, up to 8 s. */
  private askTurn(capture: Capture, judge: TurnJudge) {
    const turn = capture.turn!;
    turn.running = true;
    const stretch = turn.stretch;
    const audio = turn.ring.read();
    const take = Math.min(audio.length, turn.samples + pcmRate / 2);
    const silence = Math.round(performance.now() - capture.lastSound);
    judge.judge(audio.slice(audio.length - take)).then(({ prob, ms }) => {
      if (this.capture !== capture || capture.closing || turn.stretch !== stretch) return;
      turn.running = false;
      this.turnStuck = 0;
      turn.answer = turn.lastProb = prob;
      turn.inferMs = ms;
      this.trace("turno.avaliado", { prob: Number(prob.toFixed(3)), ms, silencioMs: silence, audioMs: Math.round((take / pcmRate) * 1000) });
    }, (error: unknown) => {
      turn.running = false;
      // The model failed: back to the pause rule for the rest of the page. One that only could not be brought back into
      // memory (no network) is asked again in the next sentence.
      if (this.turnJudge === judge && !(error instanceof ModelAwayError)) { this.turnJudge = undefined; this.turnGone = true; }
      this.trace("turno.erro", { motivo: error instanceof Error ? error.name + ": " + error.message : String(error) });
    });
  }

  /** What the VAD decided about a stretch of sound. Over VOID's voice, a misfire gives the volume back at once. */
  private vadEvent(capture: Capture, event: VadEvent) {
    if (this.capture !== capture) return;
    if (event.type === "fim" || event.type === "falso") this.trace("vad.fim", { real: event.type === "fim", falaMs: event.falaMs });
    if (!capture.barge) return;
    // "Para" is that short: its word gets a moment to arrive before the volume comes back.
    if (event.type === "falso" && this.flags.bargeAberto) {
      capture.barge.until = Math.min(capture.barge.until, performance.now() + shortBargeMs);
    } else if (event.type === "falso") this.restoreBarge(capture, "vad: curta");
    else if (event.type === "real") this.checkBarge(capture);
  }

  /**
   * Speech in this frame. Without the VAD, the volume above the floor. With it, also the model's probability: the
   * positive threshold to start, the negative one to go on (hysteresis), so a quiet syllable inside a sentence counts.
   */
  private voiced(capture: Capture, loud: boolean, going: boolean) {
    const vad = capture.vad;
    if (!vad) return loud;
    const { positive, negative } = vad.machine.options;
    return loud && this.micLevel.rms >= this.tuning.energy && vad.machine.prob >= (going ? negative : positive);
  }

  /** Flag micAberto: VOID is working; the microphone stays open for the volume only. */
  private hold(capture: Capture) {
    if (capture.held) return;
    clearTimeout(capture.readyTimer);
    clearTimeout(capture.endTimer);
    clearTimeout(capture.restartTimer);
    if (capture.barge) { capture.barge = undefined; this.voice.duck(false); }
    this.detach(capture);
    this.reset(capture);
    capture.monitoring = capture.overVoice = false;
    capture.held = true;
    capture.heldFrames = 0;
  }

  /** Real sound, awake, and nothing recognized, three times in a row: the local engine is struggling. Suggest, never switch. */
  private noteMisses(capture: Capture, recognized: boolean) {
    if (recognized) { this.emptyEnds = 0; this.watch?.heard(); return; }
    // Speech twice, and never a word through VOID's track: the service takes it and hears nothing (as Chrome at 48 kHz).
    if (capture.onTrack && !this.trackProven && capture.heardSound && ++this.trackMisses >= 2) this.refuseTrack("sem texto");
    if (capture.heardSound && !capture.barge && capture.lastSound - capture.startedAt >= missMinMs) this.watch?.missed(!!this.awakeUntil);
    if (!capture.heardSound || !this.awakeUntil || this.state.engine !== "local" || !this.speech) return;
    this.emptyEnds++;
    this.debug("fala sem transcrição no motor local:", this.emptyEnds);
    if (this.emptyEnds >= 3 && !this.state.suggestBrowser) this.set({ suggestBrowser: true });
  }

  dismissSuggestion() {
    this.emptyEnds = 0;
    this.set({ suggestBrowser: false });
  }
}

export const localMissesMessage = localMisses;

export function browserVoiceInput(update: (state: InputState) => void, submit: (text: string) => void, authorizeHandsFree: () => void,
  voice?: BargeVoice) {
  return new VoiceInput(speechRecognitionOf<Speech>(window, navigator.userAgent), update, submit, authorizeHandsFree, voice);
}
