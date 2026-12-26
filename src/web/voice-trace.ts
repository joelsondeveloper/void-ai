/**
 * The microphone's flight recorder: what the capture and the recognizer did, in order, kept in this page's memory only.
 * It records nothing until it is turned on (?debug=voz), is never sent anywhere and is gone when the page closes.
 * Pure: no browser objects, so the counters and the A/B verdict can be tested without one.
 */

export type TraceData = Record<string, string | number | boolean | undefined>;
/** Every event there is: a new one is added here first. "teste." is the A/B test on the panel. */
export type TraceType = "toque" | "toque.interrompeu" | "sessao.inicio" | "sessao.fim" | "turno.enviado" | "turno.fim" | "tts.pedido" | "tts.audio"
  | "bipe" | "perfil" | "voz" | "dicas" | "wake.recusado" | "estado" | `mic.${"pedido" | "aberto" | "erro" | "mudo" | "voltou" | "encerrado" | "fechado"}`
  | `rec.${"inicio" | "onstart" | "audiostart" | "soundstart" | "speechstart" | "speechend" | "audioend" | "resultado" | "erro" | "fim" | "reinicio" | "abortado"}`
  | `teste.${string}`
  // Voice plan, Phase 1 (docs/research/voice-owner.md): numbers only, folded by voice-metrics.ts.
  | "fala.inicio" | "ruido" | `barge.${"provisorio" | "confirmado" | "desfeito" | "parada"}` | `pcm.${"aberto" | "erro" | "fechado"}`
  // Phase 2: the neural VAD.
  | `vad.${"carregado" | "erro" | "fim"}`
  // Phase 3: Smart Turn (load, each judgment, failure) and the recognizer on VOID's track.
  | `turno.${"modelo" | "avaliado" | "erro"}` | "rec.trilha"
  // Phase 4: the owner's voice (the model's load, each sentence's score, enrolment and erasure). Never the voiceprint.
  | `dono.${"modelo" | "nota" | "erro" | "cadastro" | "apagado" | "sync" | "trecho" | "descartado"}`
  // Phase 5: the acoustic wake word, observing (the models' load, each sentence's peak, failure).
  | `wake.${"modelo" | "acustico" | "erro"}`
  // Passive calibration: each new set of thresholds, and why.
  | "calibracao";
export type TraceEvent = { id: number; at: number; type: TraceType; data: TraceData };

/** The recognizer's life, as counters: a phone that loses the microphone shows ends without results and no error. */
export type TraceCounters = {
  getUserMedia: number; starts: number; ends: number; restarts: number; results: number; finals: number;
  noSpeech: number; errors: number;
  /** Recognizer sessions that ended without one result, and how many of them in a row until now. */
  mute: number; muteInARow: number;
};

const empty = (): TraceCounters => ({ getUserMedia: 0, starts: 0, ends: 0, restarts: 0, results: 0, finals: 0,
  noSpeech: 0, errors: 0, mute: 0, muteInARow: 0 });

export function formatData(data: TraceData): string {
  return Object.entries(data).filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => key + "=" + (typeof value === "string" && /\s/.test(value) ? JSON.stringify(value) : value)).join(" ");
}

export class VoiceTrace {
  enabled = false;
  private events: readonly TraceEvent[] = [];
  private counters = empty();
  private nextId = 1;
  private readonly listeners = new Set<() => void>();
  private readonly taps = new Set<(type: TraceType, data: TraceData) => void>();

  constructor(private readonly now: () => number = () => performance.now(), private readonly limit = 400) {}

  add(type: TraceType, data: TraceData = {}) {
    if (!this.enabled) return;
    this.count(type, data);
    const open = type === "rec.resultado" && data.final === false ? this.openPartial(data.indice) : -1;
    this.events = open < 0 ? [...this.events.slice(1 - this.limit), { id: this.nextId++, at: this.now(), type, data }]
      : this.events.map((event, at) => at !== open ? event
        : { ...event, data: { ...data, parciais: Number(event.data.parciais ?? 1) + 1, duranteMs: Math.round(this.now() - event.at) } });
    for (const tap of this.taps) tap(type, data);
    for (const listener of this.listeners) listener();
  }

  /**
   * The line of the sentence still being recognized, or -1. Its partial results share one line (the last text, how many
   * and for how long): one line each, they pushed everything else out of the record. The final keeps its own, so a
   * sentence that never got one still shows.
   */
  private openPartial(index: TraceData[string]): number {
    for (let at = this.events.length - 1; at >= 0; at--) {
      const { type, data } = this.events[at]!;
      if (type === "rec.inicio" || type === "rec.fim" || type === "turno.enviado") return -1;
      if (type === "rec.resultado" && data.indice === index) return data.final === false ? at : -1;
    }
    return -1;
  }

  /** Every event as it is added (the totals kept on this device read them here). */
  tap(listener: (type: TraceType, data: TraceData) => void) {
    this.taps.add(listener);
    return () => { this.taps.delete(listener); };
  }

  private count(type: string, data: TraceData) {
    const next = { ...this.counters };
    if (type === "mic.pedido") next.getUserMedia++;
    else if (type === "rec.inicio") next.starts++;
    else if (type === "rec.reinicio") next.restarts++;
    else if (type === "rec.resultado") { next.results++; if (data.final) next.finals++; }
    else if (type === "rec.erro") { if (data.codigo === "no-speech") next.noSpeech++; else next.errors++; }
    else if (type === "rec.fim") {
      next.ends++;
      if (data.resultados === 0) { next.mute++; next.muteInARow++; } else next.muteInARow = 0;
    }
    this.counters = next;
  }

  clear() {
    this.events = [];
    this.counters = empty();
    for (const listener of this.listeners) listener();
  }

  /** The same array until something changes, as useSyncExternalStore needs. */
  list = () => this.events;
  totals = () => this.counters;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
}

/** A: the recognizer alone. B: with getUserMedia open, as VOID does. C: alone, one sentence per session. */
export type VoiceTestKind = "A" | "B" | "C";
export type VoiceTestResult = {
  kind: VoiceTestKind;
  started: boolean; results: number; finals: number; zeroConfidenceFinals: number; text: string;
  /** The recognizer's error, or the name of what getUserMedia or start() threw. */
  error: string;
  /** The recognizer detected sound / speech (its own events), where the browser reports them. */
  sound: boolean; speech: boolean;
  /** Milliseconds until it ended by itself; 0 when the test stopped it. */
  endedAfterMs: number;
  /** B only: the loudest moment of the parallel capture (RMS, 0 to 1). */
  peak?: number;
};

export const voiceTests: Record<VoiceTestKind, string> = {
  A: "só o reconhecimento", B: "com o microfone do VOID aberto junto", C: "só o reconhecimento, uma frase por vez",
};

export function describeTest(result: VoiceTestResult): string {
  return [
    "Teste " + result.kind + " (" + voiceTests[result.kind] + "): " + (result.results ? result.results + " resultados, " + result.finals + " finais" : "nenhum resultado"),
    result.text && "“" + result.text + "”",
    result.zeroConfidenceFinals && result.zeroConfidenceFinals + " finais com confiança 0",
    result.error && "erro " + result.error,
    !result.started && "não iniciou",
    "som " + (result.sound ? "sim" : "não") + ", fala " + (result.speech ? "sim" : "não"),
    result.endedAfterMs && "encerrou sozinho em " + (result.endedAfterMs / 1000).toFixed(1) + " s",
    result.peak !== undefined && "pico do microfone paralelo " + result.peak.toFixed(3),
  ].filter(Boolean).join(" · ");
}

/** What tests A and B say together about two owners fighting for the same microphone. */
export function testVerdict(results: Partial<Record<VoiceTestKind, VoiceTestResult>>): string {
  const { A: alone, B: shared } = results;
  if (!alone || !shared) return "Faça os testes A e B para ter um veredito.";
  if (!alone.results && !shared.results) {
    return alone.error
      ? "O reconhecimento falha mesmo sozinho (" + alone.error + "): o problema é o serviço de fala do aparelho, não a disputa pelo microfone."
      : "Nenhum dos dois ouviu nada. Repita falando mais perto; se continuar, o serviço de fala do aparelho não está respondendo.";
  }
  if (!alone.results) return "Só o teste B ouviu: resultado inesperado. Repita o teste A.";
  if (!shared.results && shared.error) return "Com o microfone do VOID aberto junto, o teste B falhou com erro: " + shared.error + ".";
  // Silence on both sides proves nothing: perhaps nobody spoke.
  if (!shared.results && (shared.peak ?? 0) < 0.01) return "No teste B nem o microfone do VOID ouviu som. Repita o B falando logo depois do toque.";
  if (!shared.results) return "Causa confirmada: o reconhecimento funciona sozinho e fica mudo com o microfone do VOID aberto junto.";
  return "Os dois ouviram: a disputa pelo microfone não aconteceu neste teste.";
}

/** Everything the panel shows as plain text, to be copied and pasted by the person. */
export function traceReport(input: { browser: string; counters: TraceCounters; events: readonly TraceEvent[];
  tests: Partial<Record<VoiceTestKind, VoiceTestResult>>;
  /** describeProfile(), when the microphone is known. */
  profile?: string;
  /** describeMetrics() lines (Phase 1 telemetry). */
  metrics?: readonly string[] }): string {
  const start = input.events[0]?.at ?? 0;
  const tests = (["A", "B", "C"] as const).flatMap((kind) => input.tests[kind] ? [describeTest(input.tests[kind])] : []);
  return ["VOID · diagnóstico de voz", input.browser, ...(input.profile ? [input.profile] : []), formatData(input.counters), "",
    ...(input.metrics?.length ? [...input.metrics, ""] : []),
    ...tests, testVerdict(input.tests), "",
    ...input.events.map((event) => ((event.at - start) / 1000).toFixed(2) + "s " + event.type + " " + formatData(event.data))].join("\n").trim();
}
