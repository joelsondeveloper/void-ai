/**
 * The listening numbers of the voice plan's Phase 1, folded from the trace events: premature cuts, false barge-ins,
 * the time to the first sound of a reply and the room's noise floor. Only counts and milliseconds: no text, no audio.
 * Pure, so the same reducer serves the ?debug=voz panel (this page) and the totals kept on this device.
 */
import type { TraceData, TraceType } from "./voice-trace.ts";

/** A new utterance this soon after a message was sent means the message was cut before the person finished. */
export const prematureMs = 2_000;
/** Samples kept per distribution: enough for a week of use, small enough for localStorage. */
const keep = 300;

export type VoiceMetrics = {
  version: 1;
  /** Messages sent by voice. */
  turns: number;
  /** Speech heard after a message was sent (only measured with the microphone held between turns), and how many of
   * those started within prematureMs: the message was cut too early. */
  afterSend: number; premature: number;
  /** Barge-in: provisional (the voice ducked), confirmed (it stopped for real words), undone (nothing real came). */
  bargeProvisional: number; bargeConfirmed: number; bargeUndone: number;
  /** Why provisional barge-ins were undone (noise, echo, wake, no words…). */
  undoneReasons: Record<string, number>;
  /** Milliseconds from the message to the first sound of the reply. */
  firstSound: number[];
  /** The noise floor (RMS), sampled while the microphone is open; separately while VOID was speaking. */
  floor: number[]; floorSpeaking: number[];
  /** What ended each utterance: the adaptive pause by shape, or the 45 s ceiling. */
  endings: Record<string, number>;
  /** Milliseconds of speech and of the closing silence of each utterance. */
  speechMs: number[]; silenceMs: number[];
  /** The PCM tap: sessions it opened in, failures, and the native rates seen. */
  tapOpened: number; tapFailed: number; tapRates: Record<string, number>;
  /** Phase 2, the neural VAD: loads and failures, load time, ms per 32 ms frame (each noise window's median), and the
   * speech segments it closed as real or as misfires. */
  vadLoaded: number; vadFailed: number; vadLoadMs: number[]; vadFrameMs: number[]; vadReal: number; vadFalse: number;
  /** Phase 3, Smart Turn: loads and failures, each judgment's probability and ms, and the browser service on VOID's
   * track (accepted or refused). */
  turnLoaded: number; turnFailed: number; turnProbs: number[]; turnInferMs: number[]; trackUsed: number; trackRefused: number;
  /** Phase 4, the owner's voice: loads, failures, each sentence's score and ms, enrolments. */
  ownerLoaded: number; ownerFailed: number; ownerScores: number[]; ownerMs: number[]; ownerEnrolled: number;
  /** Phase 5, the acoustic wake word: loads, failures, each sentence's peak while VOID slept, how the detector and the
   * text wake word agreed (fired: peak ≥ 0.5), and the ms per 120 ms step. */
  wakeLoaded: number; wakeFailed: number; wakePeaks: number[]; wakeBoth: number; wakeAcousticOnly: number; wakeTextOnly: number;
  wakeStepMs: number[];
  since: number;
};

export function emptyMetrics(now = Date.now()): VoiceMetrics {
  return { version: 1, turns: 0, afterSend: 0, premature: 0, bargeProvisional: 0, bargeConfirmed: 0, bargeUndone: 0,
    undoneReasons: {}, firstSound: [], floor: [], floorSpeaking: [], endings: {}, speechMs: [], silenceMs: [],
    tapOpened: 0, tapFailed: 0, tapRates: {}, vadLoaded: 0, vadFailed: 0, vadLoadMs: [], vadFrameMs: [], vadReal: 0, vadFalse: 0,
    turnLoaded: 0, turnFailed: 0, turnProbs: [], turnInferMs: [], trackUsed: 0, trackRefused: 0,
    ownerLoaded: 0, ownerFailed: 0, ownerScores: [], ownerMs: [], ownerEnrolled: 0,
    wakeLoaded: 0, wakeFailed: 0, wakePeaks: [], wakeBoth: 0, wakeAcousticOnly: 0, wakeTextOnly: 0, wakeStepMs: [], since: now };
}

/** Observing only: the level at which the acoustic detector would have woken VOID (Hey Buddy's default). */
export const wakeFireLevel = 0.5;

const push = (list: number[], value: unknown) => {
  if (typeof value !== "number" || !Number.isFinite(value)) return list;
  return [...list.slice(1 - keep), value];
};
const bump = (counts: Record<string, number>, key: string) => ({ ...counts, [key]: (counts[key] ?? 0) + 1 });

/** Folds one trace event into the totals. Events that carry no number of interest leave them as they were. */
export function foldMetric(metrics: VoiceMetrics, type: TraceType, data: TraceData): VoiceMetrics {
  switch (type) {
    case "turno.enviado": return { ...metrics, turns: metrics.turns + 1 };
    case "fala.inicio": {
      if (typeof data.desdeEnvioMs !== "number") return metrics;
      return { ...metrics, afterSend: metrics.afterSend + 1, premature: metrics.premature + (data.desdeEnvioMs <= prematureMs ? 1 : 0) };
    }
    case "barge.provisorio": return { ...metrics, bargeProvisional: metrics.bargeProvisional + 1 };
    case "barge.confirmado": return { ...metrics, bargeConfirmed: metrics.bargeConfirmed + 1 };
    case "barge.desfeito": return { ...metrics, bargeUndone: metrics.bargeUndone + 1,
      undoneReasons: bump(metrics.undoneReasons, String(data.motivo ?? "?")) };
    case "tts.audio": return { ...metrics, firstSound: push(metrics.firstSound, data.desdeEnvioMs) };
    case "ruido": {
      const next = { ...metrics, vadFrameMs: push(metrics.vadFrameMs, data.vadMs) };
      return data.falando ? { ...next, floorSpeaking: push(metrics.floorSpeaking, data.piso) } : { ...next, floor: push(metrics.floor, data.piso) };
    }
    case "turno.fim": return { ...metrics, endings: bump(metrics.endings, String(data.por ?? "?") + (data.forma ? "·" + data.forma : "")),
      speechMs: push(metrics.speechMs, data.falaMs), silenceMs: push(metrics.silenceMs, data.silencioMs) };
    case "pcm.aberto": return { ...metrics, tapOpened: metrics.tapOpened + 1, tapRates: bump(metrics.tapRates, String(data.taxa ?? "?")) };
    case "pcm.erro": return { ...metrics, tapFailed: metrics.tapFailed + 1 };
    case "vad.carregado": return { ...metrics, vadLoaded: metrics.vadLoaded + 1, vadLoadMs: push(metrics.vadLoadMs, data.ms) };
    case "vad.erro": return { ...metrics, vadFailed: metrics.vadFailed + 1 };
    case "vad.fim": return data.real ? { ...metrics, vadReal: metrics.vadReal + 1 } : { ...metrics, vadFalse: metrics.vadFalse + 1 };
    case "turno.modelo": return { ...metrics, turnLoaded: metrics.turnLoaded + 1 };
    case "dono.modelo": return { ...metrics, ownerLoaded: metrics.ownerLoaded + 1 };
    case "dono.erro": return { ...metrics, ownerFailed: metrics.ownerFailed + 1 };
    case "dono.nota": return { ...metrics, ownerScores: push(metrics.ownerScores, data.nota), ownerMs: push(metrics.ownerMs, data.ms) };
    case "dono.trecho": return { ...metrics, ownerScores: push(metrics.ownerScores, data.nota), ownerMs: push(metrics.ownerMs, data.ms) };
    case "dono.cadastro": return { ...metrics, ownerEnrolled: metrics.ownerEnrolled + 1 };
    case "wake.modelo": return { ...metrics, wakeLoaded: metrics.wakeLoaded + 1 };
    case "wake.erro": return { ...metrics, wakeFailed: metrics.wakeFailed + 1 };
    case "wake.acustico": {
      const next = { ...metrics, wakeStepMs: push(metrics.wakeStepMs, data.ms) };
      if (!data.dormindo || typeof data.pico !== "number") return next;
      const fired = data.pico >= wakeFireLevel;
      return { ...next, wakePeaks: push(metrics.wakePeaks, data.pico),
        wakeBoth: next.wakeBoth + (fired && data.acordou ? 1 : 0), wakeAcousticOnly: next.wakeAcousticOnly + (fired && !data.acordou ? 1 : 0),
        wakeTextOnly: next.wakeTextOnly + (!fired && data.acordou ? 1 : 0) };
    }
    case "turno.erro": return { ...metrics, turnFailed: metrics.turnFailed + 1 };
    case "turno.avaliado": return { ...metrics, turnProbs: push(metrics.turnProbs, data.prob), turnInferMs: push(metrics.turnInferMs, data.ms) };
    case "rec.trilha": return data.usada ? { ...metrics, trackUsed: metrics.trackUsed + 1 } : { ...metrics, trackRefused: metrics.trackRefused + 1 };
    default: return metrics;
  }
}

/** The value at `rank` (0 to 1) of a list, or undefined when empty. */
export function percentile(values: readonly number[], rank: number): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(rank * sorted.length) - 1))];
}

const share = (part: number, whole: number) => whole ? " (" + Math.round(part / whole * 100) + "%)" : "";
const ms = (value: number | undefined) => value === undefined ? "—" : Math.round(value) + " ms";
const level = (value: number | undefined) => value === undefined ? "—" : value.toFixed(4);

/** The totals as lines a person can read and paste. */
export function describeMetrics(metrics: VoiceMetrics, now = Date.now()): string[] {
  const days = Math.max(0, (now - metrics.since) / 86_400_000);
  const reasons = Object.entries(metrics.undoneReasons).sort((a, b) => b[1] - a[1]).map(([key, value]) => key + " " + value).join(", ");
  const endings = Object.entries(metrics.endings).sort((a, b) => b[1] - a[1]).map(([key, value]) => key + " " + value).join(", ");
  return [
    "Desde " + new Date(metrics.since).toLocaleDateString("pt-BR") + " (" + days.toFixed(1) + " dias) · " + metrics.turns + " mensagens por voz",
    "Cortes prematuros: " + (metrics.afterSend ? metrics.premature + " de " + metrics.turns + share(metrics.premature, metrics.turns)
      + " · fala logo depois do envio " + metrics.afterSend : "sem medição (ligue “Microfone aberto entre turnos”)"),
    "Barge-in: " + metrics.bargeProvisional + " provisórios, " + metrics.bargeConfirmed + " confirmados, " + metrics.bargeUndone
      + " desfeitos" + share(metrics.bargeUndone, metrics.bargeProvisional) + (reasons ? " · " + reasons : ""),
    "Primeiro som da resposta: p50 " + ms(percentile(metrics.firstSound, 0.5)) + " · p95 " + ms(percentile(metrics.firstSound, 0.95))
      + " (" + metrics.firstSound.length + ")",
    "Piso de ruído: p50 " + level(percentile(metrics.floor, 0.5)) + " · p95 " + level(percentile(metrics.floor, 0.95))
      + " · com o VOID falando p50 " + level(percentile(metrics.floorSpeaking, 0.5)),
    "Fim da frase: " + (endings || "—") + " · fala p50 " + ms(percentile(metrics.speechMs, 0.5)) + " · silêncio final p50 " + ms(percentile(metrics.silenceMs, 0.5)),
    "Captura PCM: " + metrics.tapOpened + " aberturas, " + metrics.tapFailed + " falhas"
      + (Object.keys(metrics.tapRates).length ? " · taxas " + Object.keys(metrics.tapRates).join(", ") + " Hz" : ""),
    "VAD neural: " + metrics.vadLoaded + " cargas (p50 " + ms(percentile(metrics.vadLoadMs, 0.5)) + "), " + metrics.vadFailed + " falhas · "
      + (percentile(metrics.vadFrameMs, 0.5)?.toFixed(2) ?? "—") + " ms por quadro (p95 " + (percentile(metrics.vadFrameMs, 0.95)?.toFixed(2) ?? "—")
      + ") · falas " + metrics.vadReal + " reais, " + metrics.vadFalse + " curtas demais" + share(metrics.vadFalse, metrics.vadReal + metrics.vadFalse),
    "Smart Turn: " + metrics.turnLoaded + " cargas, " + metrics.turnFailed + " falhas · " + metrics.turnProbs.length + " avaliações, "
      + metrics.turnProbs.filter((prob) => prob >= 0.5).length + " “terminou” · " + ms(percentile(metrics.turnInferMs, 0.5)) + " por avaliação (p95 "
      + ms(percentile(metrics.turnInferMs, 0.95)) + ") · trilha do VOID: " + metrics.trackUsed + " aceita, " + metrics.trackRefused + " recusada",
    "Voz do dono: " + metrics.ownerEnrolled + " cadastros, " + metrics.ownerLoaded + " cargas, " + metrics.ownerFailed + " falhas · "
      + metrics.ownerScores.length + " notas (p10 " + (percentile(metrics.ownerScores, 0.1)?.toFixed(2) ?? "—") + ", p50 "
      + (percentile(metrics.ownerScores, 0.5)?.toFixed(2) ?? "—") + ", p90 " + (percentile(metrics.ownerScores, 0.9)?.toFixed(2) ?? "—") + ") · "
      + ms(percentile(metrics.ownerMs, 0.5)) + " por nota (p95 " + ms(percentile(metrics.ownerMs, 0.95)) + ")",
    "Wake acústica: " + metrics.wakeLoaded + " cargas, " + metrics.wakeFailed + " falhas · " + metrics.wakePeaks.length + " frases dormindo (pico p50 "
      + (percentile(metrics.wakePeaks, 0.5)?.toFixed(2) ?? "—") + ", p90 " + (percentile(metrics.wakePeaks, 0.9)?.toFixed(2) ?? "—") + ") · com o texto: "
      + metrics.wakeBoth + " os dois acordariam, " + metrics.wakeAcousticOnly + " só o som, " + metrics.wakeTextOnly + " só o texto · "
      + ms(percentile(metrics.wakeStepMs, 0.5)) + " por passo (p95 " + ms(percentile(metrics.wakeStepMs, 0.95)) + ")",
  ];
}

/** Totals read back from storage; anything unreadable starts over. */
export function parseMetrics(stored: string | null | undefined, now = Date.now()): VoiceMetrics {
  try {
    const value = JSON.parse(stored ?? "") as Partial<VoiceMetrics>;
    if (value?.version !== 1) return emptyMetrics(now);
    return { ...emptyMetrics(now), ...value };
  } catch { return emptyMetrics(now); }
}
