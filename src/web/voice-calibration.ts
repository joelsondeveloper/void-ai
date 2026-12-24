// Passive calibration of the listening: nobody is asked for anything. While nobody speaks (by the VAD), it measures the
// room; in the first sentences the person sends, it measures their voice against that room; and it fits the VAD's and
// Smart Turn's thresholds to the moment. When the room changes for good (a fan turned on), it measures again.
//
// Safety: every threshold only ever goes UP from the approved defaults, within a cap. A calibration can make VOID
// stricter, never let a fan or a TV through that the defaults would refuse. The voiceprint is not touched from here:
// this file has no access to it. Pure: numbers in, numbers out, so the tests run it on the WAV fixtures.
import { type TurnOptions, turnDefaults } from "./turn-decision.ts";
import { type VadOptions, vadDefaults } from "./voice-vad.ts";

export const calibrationLimits = {
  /** The VAD's positive threshold: from the default to here. The negative one stays 0.15 below it. */
  maxPositive: 0.7,
  /** The energy bar: 9 dB below the person's quiet syllables, so a TV far below them is refused, and never above this
   * RMS, so a person who spoke close to the microphone is still heard from across the room. */
  voiceShare: 0.35, maxEnergy: 0.02,
  /** Smart Turn in a noisy room: a little surer, a little later. The 3 s ceiling never moves. */
  maxTurn: 0.65, maxAskMs: 400,
} as const;

/** What the listening uses now. `energy`: the lowest RMS that may be speech, on top of the noise gate (0: no bar). */
export type Tuning = { vad: VadOptions; turn: TurnOptions; energy: number };
export const defaultTuning: Tuning = Object.freeze({ vad: vadDefaults, turn: turnDefaults, energy: 0 });

export type CalibrationReason = "ambiente" | "voz" | "ruído mudou";
/** One calibration, as shown in ?debug=voz. Numbers only. `at`: Date.now(). */
export type CalibrationRecord = {
  at: number; motivo: CalibrationReason;
  /** The room: the usual RMS without speech, and the highest speech probability the VAD gave to it (p90). */
  ruido: number; ruidoProb: number;
  /** The person: the RMS of the quiet syllables (p20) of the sentences heard, and how far above the room, in dB. */
  voz?: number; snrDb?: number;
  positivo: number; negativo: number; energia: number; turno: number; perguntarMs: number;
};

/** The room is known after this much audio without speech. */
const roomMs = 2_000;
const patienceMs = 20_000;
/** The person is measured in this many sentences, each with at least this much speech. */
const sentences = 3;
const minSpeechMs = 400;
/** The room changed: its level left the measured one by this ratio and by this RMS, for this long. */
const changeRatio = 1.8;
const changeRms = 0.003;
const changeMs = 3_000;
const history = 20;

const round = (value: number, digits: number) => Number(value.toFixed(digits));
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
function rank(values: readonly number[], share: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]!;
}

/** The thresholds for a room and, once known, a voice. Every one is at or above its default (calibrationLimits). */
export function tune(room: { rms: number; prob: number }, voice?: number): Tuning {
  // A noise the model finds a little speech-like needs a surer answer.
  const positive = round(clamp(room.prob + 0.2, vadDefaults.positive, calibrationLimits.maxPositive), 3);
  const vad = { ...vadDefaults, positive, negative: round(vadDefaults.negative + positive - vadDefaults.positive, 3) };
  if (!voice) return { vad, turn: turnDefaults, energy: 0 };
  // The room itself is the noise gate's job: this bar only looks at the voice.
  const energy = round(Math.min(voice * calibrationLimits.voiceShare, calibrationLimits.maxEnergy), 5);
  // From 15 dB (a quiet room) down to 5 dB (the voice barely above the fan), the end of a sentence is harder to hear.
  const noisy = clamp((15 - snr(room.rms, voice)) / 10, 0, 1);
  return { vad, energy, turn: { ...turnDefaults,
    threshold: round(turnDefaults.threshold + noisy * (calibrationLimits.maxTurn - turnDefaults.threshold), 3),
    askAfterMs: Math.round(turnDefaults.askAfterMs + noisy * (calibrationLimits.maxAskMs - turnDefaults.askAfterMs)) } };
}
const snr = (room: number, voice: number) => 20 * Math.log10(voice / Math.max(room, 1e-5));

type Frame = { rms: number; prob: number };

export class Calibrator {
  tuning: Tuning = defaultTuning;
  records: readonly CalibrationRecord[] = [];
  /** Frames without speech, since the room was last looked at. */
  private quiet: Frame[] = [];
  private quietMs = 0;
  private heardMs = 0;
  private room: { rms: number; prob: number } | undefined;
  /** The speech of the sentence being said, and the voice level of each of the last sentences sent. */
  private speech: { rms: number; ms: number }[] = [];
  private voices: number[] = [];

  /** `voice`: the level kept from the last time on this device; the first sentences replace it. */
  constructor(private readonly changed: (record: CalibrationRecord) => void = () => {}, private readonly now: () => number = Date.now,
    private keptVoice?: number) {}

  /** The room's usual level without speech, once known: a new capture's noise gate starts from it. */
  get noise() { return this.room?.rms; }

  /** The room is not known yet: the page just opened. After 20 s without a quiet stretch (a TV always on) it stops
   * saying so: the defaults hold, and the room is still measured when there is one. */
  get calibrating() { return !this.room && this.heardMs < patienceMs; }

  /**
   * One frame of the open microphone while VOID is silent. `prob`: the VAD's; `speaking`: the VAD is inside a stretch of
   * speech (its pauses included), which says nothing about the room.
   */
  frame(rms: number, prob: number, speaking: boolean, ms: number) {
    this.heardMs += ms;
    if (speaking || prob >= this.tuning.vad.positive) {
      if (prob >= vadDefaults.positive) this.speech.push({ rms, ms });
      // 45 s is the longest sentence; the oldest frames go first.
      if (this.speech.length > 1_500) this.speech.shift();
      return;
    }
    this.quiet.push({ rms, prob });
    this.quietMs += ms;
    if (this.quietMs < (this.room ? changeMs : roomMs)) return;
    const levels = this.quiet.map((item) => item.rms);
    const measured = { rms: rank(levels, 0.5), prob: rank(this.quiet.map((item) => item.prob), 0.9) };
    // Most of the window has to be at the new level: a door or a chair does not count as another room.
    const steady = this.room && (measured.rms > this.room.rms ? rank(levels, 0.25) : rank(levels, 0.75));
    this.quiet = [];
    this.quietMs = 0;
    if (!this.room) { this.room = measured; this.apply("ambiente"); return; }
    if (!this.differs(steady!)) return;
    this.room = measured;
    this.apply("ruído mudou");
  }

  private differs(rms: number) {
    const before = Math.max(this.room!.rms, 1e-5);
    const now = Math.max(rms, 1e-5);
    return Math.max(now / before, before / now) >= changeRatio && Math.abs(now - before) >= changeRms;
  }

  /** A sentence starts: speech heard before it (the TV, someone else) is not the person's. */
  begin() { this.speech = []; }

  /** The sentence was sent to VOID: only then is its speech taken as the person's. Otherwise it is dropped (`begin`). */
  sent() {
    const spoken = this.speech;
    this.speech = [];
    if (spoken.reduce((sum, item) => sum + item.ms, 0) < minSpeechMs || this.voices.length >= sentences) return;
    this.voices.push(rank(spoken.map((item) => item.rms), 0.2));
    if (this.room) this.apply("voz");
  }

  /** The person's level: the middle of the sentences heard here, or the one kept from the last time. */
  get voice(): number | undefined { return this.voices.length ? rank(this.voices, 0.5) : this.keptVoice; }

  private apply(motivo: CalibrationReason) {
    const room = this.room!;
    // Another room, perhaps another distance: the next sentences are measured again, and until then the last level holds.
    if (motivo === "ruído mudou") { this.keptVoice = this.voice; this.voices = []; }
    // A voice no louder than the room is a bad measure (or a very loud room): the defaults decide.
    const voice = this.voice !== undefined && this.voice > room.rms * 1.2 ? this.voice : undefined;
    this.tuning = tune(room, voice);
    const { vad, turn, energy } = this.tuning;
    const record: CalibrationRecord = { at: this.now(), motivo, ruido: round(room.rms, 5), ruidoProb: round(room.prob, 3),
      ...(voice ? { voz: round(voice, 5), snrDb: round(snr(room.rms, voice), 1) } : {}),
      positivo: vad.positive, negativo: vad.negative, energia: energy, turno: turn.threshold, perguntarMs: turn.askAfterMs };
    this.records = [...this.records.slice(1 - history), record];
    this.changed(record);
  }
}

// ---------- what is kept on this device ----------

export const calibrationKey = "void:voz-calibracao";

/** The last calibration, numbers only. Anything unreadable or out of range is as if there were none. */
export function parseCalibration(stored: string | null | undefined): CalibrationRecord | undefined {
  try {
    const value = JSON.parse(stored ?? "") as { v?: number; ultima?: CalibrationRecord };
    const last = value?.ultima;
    if (value?.v !== 1 || !last || !Number.isFinite(last.at) || !Number.isFinite(last.ruido)) return undefined;
    if (last.voz !== undefined && !(last.voz > 0 && last.voz < 1)) return undefined;
    return last;
  } catch { return undefined; }
}
export const storeCalibration = (record: CalibrationRecord) => JSON.stringify({ v: 1, ultima: record });

/** One calibration as a line a person can read and paste. */
export function describeCalibration(record: CalibrationRecord): string {
  const time = new Date(record.at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return time + " · " + record.motivo + " · ruído " + record.ruido.toFixed(4) + " (VAD " + record.ruidoProb.toFixed(2) + ")"
    + (record.voz ? " · voz " + record.voz.toFixed(4) + ", " + record.snrDb + " dB acima" : " · voz ainda não medida")
    + " · VAD " + record.positivo + "/" + record.negativo + " · energia mínima " + (record.energia ? record.energia.toFixed(4) : "padrão")
    + " · Smart Turn " + record.turno + " após " + record.perguntarMs + " ms";
}
