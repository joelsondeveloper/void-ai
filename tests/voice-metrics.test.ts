import assert from "node:assert/strict";
import { test } from "node:test";
import { classicVoiceFlags, defaultVoiceFlags, parseVoiceFlags, storeVoiceFlags } from "../src/web/voice-flags.ts";
import { describeMetrics, emptyMetrics, foldMetric, parseMetrics, percentile, type VoiceMetrics } from "../src/web/voice-metrics.ts";
import type { TraceData, TraceType } from "../src/web/voice-trace.ts";
import { traceReport, VoiceTrace } from "../src/web/voice-trace.ts";

const fold = (events: [TraceType, TraceData?][], start: VoiceMetrics = emptyMetrics(0)) =>
  events.reduce((metrics, [type, data]) => foldMetric(metrics, type, data ?? {}), start);

test("premature cuts: speech within 2 s of a message counts, later speech only counts as speech after the message", () => {
  const metrics = fold([["turno.enviado"], ["fala.inicio", { desdeEnvioMs: 900 }], ["turno.enviado"], ["fala.inicio", { desdeEnvioMs: 4_500 }],
    ["turno.enviado"], ["turno.enviado"]]);
  assert.equal(metrics.turns, 4);
  assert.equal(metrics.afterSend, 2);
  assert.equal(metrics.premature, 1);
  assert.match(describeMetrics(metrics, 0)[1]!, /Cortes prematuros: 1 de 4 \(25%\)/);
});

test("without the held microphone there is no premature-cut number, and the panel says how to get one", () => {
  assert.match(describeMetrics(fold([["turno.enviado"]]), 0)[1]!, /sem medição/);
});

test("false barge-in: provisional ducks undone without real words, with the reasons", () => {
  const metrics = fold([["barge.provisorio"], ["barge.desfeito", { motivo: "eco" }], ["barge.provisorio"], ["barge.confirmado", { ms: 600 }],
    ["barge.provisorio"], ["barge.desfeito", { motivo: "sem palavras" }], ["barge.provisorio"], ["barge.desfeito", { motivo: "eco" }]]);
  assert.deepEqual([metrics.bargeProvisional, metrics.bargeConfirmed, metrics.bargeUndone], [4, 1, 3]);
  assert.deepEqual(metrics.undoneReasons, { eco: 2, "sem palavras": 1 });
  assert.match(describeMetrics(metrics, 0)[2]!, /3 desfeitos \(75%\) · eco 2, sem palavras 1/);
});

test("time to the first sound and the noise floor as percentiles; the floor while VOID speaks apart", () => {
  const metrics = fold([["tts.audio", { desdeEnvioMs: 800 }], ["tts.audio", { desdeEnvioMs: 1_200 }], ["tts.audio", { desdeEnvioMs: 3_000 }],
    ["tts.audio", {}], ["ruido", { piso: 0.004 }], ["ruido", { piso: 0.006 }], ["ruido", { piso: 0.02, falando: true }]]);
  assert.deepEqual(metrics.firstSound, [800, 1_200, 3_000]);
  assert.deepEqual(metrics.floor, [0.004, 0.006]);
  assert.deepEqual(metrics.floorSpeaking, [0.02]);
  const lines = describeMetrics(metrics, 0);
  assert.match(lines[3]!, /p50 1200 ms · p95 3000 ms \(3\)/);
  assert.match(lines[4]!, /p50 0\.0040 · p95 0\.0060 · com o VOID falando p50 0\.0200/);
});

test("what ended each utterance, by shape, and the PCM tap's sessions", () => {
  const metrics = fold([["turno.fim", { por: "pausa", forma: "complete", falaMs: 1_500, silencioMs: 800 }],
    ["turno.fim", { por: "pausa", forma: "complete", falaMs: 2_000, silencioMs: 820 }], ["turno.fim", { por: "teto", falaMs: 45_000, silencioMs: 0 }],
    ["pcm.aberto", { taxa: 48_000 }], ["pcm.erro", { motivo: "x" }]]);
  assert.deepEqual(metrics.endings, { "pausa·complete": 2, teto: 1 });
  assert.equal(metrics.tapOpened, 1);
  assert.equal(metrics.tapFailed, 1);
  assert.match(describeMetrics(metrics, 0)[6]!, /1 aberturas, 1 falhas · taxas 48000 Hz/);
});

test("events without numbers leave the totals untouched (same object), so nothing is saved for them", () => {
  const start = emptyMetrics(0);
  assert.equal(foldMetric(start, "rec.inicio", {}), start);
  assert.equal(foldMetric(start, "fala.inicio", {}), start);
});

test("the distributions keep the last 300 samples", () => {
  const metrics = fold(Array.from({ length: 350 }, (_, i) => ["tts.audio", { desdeEnvioMs: i }] as [TraceType, TraceData]));
  assert.equal(metrics.firstSound.length, 300);
  assert.equal(metrics.firstSound[0], 50);
});

test("percentiles", () => {
  assert.equal(percentile([], 0.5), undefined);
  assert.equal(percentile([5, 1, 3], 0.5), 3);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95), 10);
});

test("stored totals: what was saved comes back; anything else starts over", () => {
  const metrics = fold([["turno.enviado"]]);
  assert.deepEqual(parseMetrics(JSON.stringify(metrics), 5), metrics);
  assert.deepEqual(parseMetrics("{", 5), emptyMetrics(5));
  assert.deepEqual(parseMetrics(JSON.stringify({ version: 2 }), 5), emptyMetrics(5));
  assert.deepEqual(parseMetrics(null, 5), emptyMetrics(5));
});

test("the voice plan's flags: the approved pieces are on by default, what only observes is off, and only booleans are read", () => {
  assert.deepEqual(parseVoiceFlags(null), defaultVoiceFlags);
  assert.deepEqual(defaultVoiceFlags, { pcm: false, micAberto: false, metricas: false, vad: true, bargeEstrito: true, bargeAberto: true, ecoTotal: true,
    fimDeTurno: true, trilhaUnica: true, calibracao: true, vozDoDono: false, filtroDono: false, wakeAcustico: false });
  assert.deepEqual(parseVoiceFlags(JSON.stringify({ pcm: true, micAberto: "yes", vad: 1, other: true })),
    { ...defaultVoiceFlags, pcm: true });
  assert.deepEqual(parseVoiceFlags("{"), defaultVoiceFlags);
  // What an older version stored had every key, off by default: only what was turned on is a choice.
  assert.deepEqual(parseVoiceFlags(JSON.stringify({ ...classicVoiceFlags, vozDoDono: true })), { ...defaultVoiceFlags, vozDoDono: true });
  // Turned off by the person from now on: it stays off.
  assert.deepEqual(parseVoiceFlags(storeVoiceFlags({ ...defaultVoiceFlags, vad: false })), { ...defaultVoiceFlags, vad: false });
  assert.deepEqual(parseVoiceFlags(storeVoiceFlags(classicVoiceFlags)), classicVoiceFlags);
});

test("the trace hands every event to its taps, only while it is on", () => {
  const trace = new VoiceTrace(() => 0);
  const seen: string[] = [];
  const untap = trace.tap((type) => seen.push(type));
  trace.add("turno.enviado");
  trace.enabled = true;
  trace.add("turno.enviado");
  trace.add("barge.provisorio");
  untap();
  trace.add("ruido");
  assert.deepEqual(seen, ["turno.enviado", "barge.provisorio"]);
});

test("the copied report carries the metric lines after the counters", () => {
  const trace = new VoiceTrace(() => 0);
  const report = traceReport({ browser: "Chrome", counters: trace.totals(), events: [], tests: {}, metrics: ["Cortes prematuros: 0 de 1 (0%)"] });
  assert.match(report, /mute=0 muteInARow=0\n\nCortes prematuros: 0 de 1 \(0%\)\n/);
});
