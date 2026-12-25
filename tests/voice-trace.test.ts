import assert from "node:assert/strict";
import { test } from "node:test";
import { describeTest, testVerdict, traceReport, VoiceTrace, type VoiceTestKind, type VoiceTestResult } from "../src/web/voice-trace.js";
import { runVoiceTest } from "../web/app/voice-ab.js";
import { voiceTrace } from "../web/app/voice-recorder.js";
import { RecognitionMock, until, voiceInputHarness } from "./support/voiceInputHarness.js";

const result = (kind: VoiceTestKind, change: Partial<VoiceTestResult> = {}): VoiceTestResult => ({ kind, started: true, results: 0, finals: 0,
  zeroConfidenceFinals: 0, text: "", error: "", sound: false, speech: false, endedAfterMs: 0, ...change });

test("the trace keeps nothing while off, and only the last events while on", () => {
  let now = 0;
  const trace = new VoiceTrace(() => now++, 3);
  trace.add("rec.inicio");
  assert.equal(trace.list().length, 0);
  assert.equal(trace.totals().starts, 0);
  trace.enabled = true;
  for (let i = 0; i < 5; i++) trace.add("rec.inicio", { n: i });
  assert.deepEqual(trace.list().map((event) => event.data.n), [2, 3, 4]);
  assert.equal(trace.totals().starts, 5, "the counters outlive the buffer");
  trace.clear();
  assert.equal(trace.list().length, 0);
});

test("recognizer sessions that end without a result are counted, and a result breaks the row", () => {
  const trace = new VoiceTrace(() => 0);
  trace.enabled = true;
  trace.add("rec.erro", { codigo: "no-speech" });
  trace.add("rec.fim", { resultados: 0 });
  trace.add("rec.fim", { resultados: 0 });
  assert.deepEqual([trace.totals().mute, trace.totals().muteInARow, trace.totals().noSpeech, trace.totals().errors], [2, 2, 1, 0]);
  trace.add("rec.fim", { resultados: 3 });
  assert.deepEqual([trace.totals().mute, trace.totals().muteInARow], [2, 0]);
});

test("the A/B verdict names the cause only when the two tests show it", () => {
  const heard = { results: 2, finals: 1 };
  assert.match(testVerdict({ A: result("A", heard) }), /Faça os testes A e B/);
  assert.match(testVerdict({ A: result("A", heard), B: result("B", { peak: 0.1 }) }), /Causa confirmada/);
  assert.match(testVerdict({ A: result("A", heard), B: result("B", { peak: 0 }) }), /Repita o B/);
  assert.match(testVerdict({ A: result("A", heard), B: result("B", { error: "audio-capture" }) }), /falhou com erro: audio-capture/);
  assert.match(testVerdict({ A: result("A", heard), B: result("B", heard) }), /não aconteceu/);
  assert.match(testVerdict({ A: result("A", { error: "network" }), B: result("B") }), /serviço de fala do aparelho/);
  assert.match(testVerdict({ A: result("A"), B: result("B") }), /Nenhum dos dois/);
  assert.match(describeTest(result("B", { peak: 0.1234 })), /nenhum resultado.*pico do microfone paralelo 0\.123/);
});

test("the report is plain text with the counters, the tests and the events", () => {
  const trace = new VoiceTrace(() => 1_000);
  trace.enabled = true;
  trace.add("rec.resultado", { final: true, texto: "void abre o uso" });
  const report = traceReport({ browser: "Chrome em Android", counters: trace.totals(), events: trace.list(), tests: { A: result("A", { results: 1 }) } });
  assert.match(report, /Chrome em Android/);
  assert.match(report, /0\.00s rec\.resultado final=true texto="void abre o uso"/);
});

test("VoiceInput writes the silent loop of Android to the trace: ends, restarts and no result", async (t) => {
  const h = voiceInputHarness(t);
  voiceTrace.enabled = true;
  voiceTrace.clear();
  t.after(() => { voiceTrace.clear(); voiceTrace.enabled = false; });
  await until(() => h.state().status === "available", "the pack");
  h.input.start("hands-free");
  await until(() => RecognitionMock.starts === 1, "the first session");
  RecognitionMock.current!.onerror?.({ error: "no-speech" });
  await until(() => RecognitionMock.starts === 2, "the restart");
  const types = voiceTrace.list().map((event) => event.type);
  for (const type of ["sessao.inicio", "mic.pedido", "mic.aberto", "rec.inicio", "rec.onstart", "rec.erro", "rec.fim", "rec.reinicio"] as const) {
    assert.ok(types.includes(type), type);
  }
  const totals = voiceTrace.totals();
  assert.deepEqual([totals.getUserMedia, totals.starts, totals.noSpeech, totals.mute, totals.restarts], [1, 2, 1, 1, 1]);
});

/** A phone with one microphone: the recognizer hears only when no capture is open, and never reports an error. */
function phone(t: { after(fn: () => void): void }) {
  const open = new Set<object>();
  let continuous: boolean | undefined;
  class Speech {
    lang = ""; continuous = false; interimResults = false;
    onstart: (() => void) | null = null; onend: (() => void) | null = null; onerror: null = null;
    onresult: ((event: object) => void) | null = null;
    start() {
      continuous = this.continuous;
      this.onstart?.();
      if (open.size) return;
      this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "void que horas são", confidence: 0 } }] });
      if (!this.continuous) this.onend?.();
    }
    abort() {}
  }
  class Audio {
    async resume() {} async close() {}
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0.2) }; }
  }
  const values = { window: { webkitSpeechRecognition: Speech, AudioContext: Audio }, navigator: { mediaDevices: { getUserMedia: async () => {
    const track = Object.assign(new EventTarget(), { stop() { open.delete(track); } });
    open.add(track);
    return { getAudioTracks: () => [track], getTracks: () => [track] };
  } } } };
  for (const [key, value] of Object.entries(values)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key); });
  }
  return { open, continuous: () => continuous };
}

test("the page's own A/B test finds the fight for the microphone and closes what it opened", async (t) => {
  const device = phone(t);
  const trace = new VoiceTrace(() => 0);
  trace.enabled = true;
  const A = await runVoiceTest("A", trace, 120);
  assert.deepEqual([A.results, A.zeroConfidenceFinals, A.text, device.continuous()], [1, 1, "void que horas são", true]);
  const B = await runVoiceTest("B", trace, 120);
  assert.deepEqual([B.results, B.error, B.started], [0, "", true]);
  assert.ok((B.peak ?? 0) > 0.1, "the parallel capture did hear the person");
  assert.equal(device.open.size, 0, "the capture is closed");
  assert.match(testVerdict({ A, B }), /Causa confirmada/);
  const C = await runVoiceTest("C", trace, 120);
  assert.deepEqual([C.results, device.continuous()], [1, false]);
});

test("a browser without Web Speech says so", async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  t.after(() => { if (original) Object.defineProperty(globalThis, "window", original); else Reflect.deleteProperty(globalThis, "window"); });
  assert.equal((await runVoiceTest("A", new VoiceTrace(() => 0))).error, "sem-web-speech");
});

test("the partial results of a sentence share one line, and nothing else is pushed out by them", () => {
  let now = 0;
  const trace = new VoiceTrace(() => now, 10);
  const heard: string[] = [];
  trace.tap((_, data) => { if (typeof data.texto === "string") heard.push(data.texto); });
  const partial = (texto: string, indice = 0) => { now += 100; trace.add("rec.resultado", { indice, final: false, confianca: 0, texto }); };
  const lines = () => trace.list().filter(({ type }) => type === "rec.resultado").map(({ data }) => [data.texto, data.final, data.parciais, data.duranteMs]);
  trace.enabled = true;
  trace.add("rec.inicio");
  partial("void");
  const before = trace.list();
  trace.add("vad.fim");
  for (let i = 0; i < 50; i++) partial("void que horas " + i);
  assert.notEqual(trace.list(), before, "a new array, as the panel needs");
  assert.deepEqual(trace.list().map(({ type }) => type), ["rec.inicio", "rec.resultado", "vad.fim"]);
  assert.deepEqual(lines(), [["void que horas 49", false, 51, 5000]]);
  trace.add("rec.resultado", { indice: 0, final: true, texto: "void que horas são" });
  // The next sentence of the same session, two results open at once, and one that never gets its final.
  partial("toca", 1); partial("djavan", 2); partial("toca o", 1);
  trace.add("turno.enviado");
  partial("outra", 1);
  trace.add("rec.fim", { resultados: 1 });
  trace.add("rec.inicio");
  partial("nova", 1);
  assert.deepEqual(lines().map(([texto, final, parciais]) => [texto, final, parciais ?? 1]), [["void que horas 49", false, 51], ["void que horas são", true, 1], ["toca o", false, 2], ["djavan", false, 1], ["outra", false, 1], ["nova", false, 1]]);
  assert.equal(trace.totals().results, 57, "every result still counts");
  assert.equal(trace.totals().finals, 1);
  assert.equal(heard.length, 57, "and reaches the metrics");
});
