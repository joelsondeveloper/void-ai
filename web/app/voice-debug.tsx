"use client";

import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { detectBrowser } from "../../src/web/voice-diagnostics.ts";
import { describeProfile, type VoiceCapabilities } from "../../src/web/voice-profile.ts";
import { describeTest, formatData, testVerdict, traceReport, voiceTests, type VoiceTestKind, type VoiceTestResult } from "../../src/web/voice-trace.ts";
import { describeMetrics } from "../../src/web/voice-metrics.ts";
import { type CalibrationRecord, describeCalibration } from "../../src/web/voice-calibration.ts";
import { voiceFlagNames, type VoiceFlags } from "../../src/web/voice-flags.ts";
import { runVoiceTest } from "./voice-ab";
import { voiceTrace } from "./voice-recorder";
import { loadCalibration, loadVoiceFlags, voiceTelemetry } from "./voice-telemetry";

export const voiceDebugRequested = () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("debug") === "voz";

const kinds: VoiceTestKind[] = ["A", "B", "C"];

/** The last voice events and the A/B test, on the page itself: a phone needs no cable to show them. */
/** Sent when a flag changes outside this panel ("Apagar minha voz" turns vozDoDono off). */
export const voiceFlagsEvent = "void:voz-flags";

export function VoiceDebug({ onClose, onTest, onFlags, idle, able, state, owner, calibrations, calibrating }: {
  onClose: () => void; onTest: (running: boolean) => void; idle: boolean; able: VoiceCapabilities | undefined;
  /** A flag of the voice plan was switched (saved by the caller). */
  onFlags: (flags: VoiceFlags) => void;
  /** The voice state machine's current state (src/web/voice-state.ts). */
  state: string;
  /** The owner's voice panel (consent, enrolment, erasure), the same as in Settings › Voz. */
  owner?: ReactNode;
  /** The passive calibrations of this page, newest last, and whether the room is still being measured. */
  calibrations: readonly CalibrationRecord[]; calibrating: boolean;
}) {
  const profile = able && describeProfile(able);
  useEffect(() => { if (profile) voiceTrace.add("perfil", { texto: profile.split("\n")[0] }); }, [profile]);
  const events = useSyncExternalStore(voiceTrace.subscribe, voiceTrace.list, voiceTrace.list);
  const counters = useSyncExternalStore(voiceTrace.subscribe, voiceTrace.totals, voiceTrace.totals);
  const [open, setOpen] = useState(true);
  const [running, setRunning] = useState<VoiceTestKind | null>(null);
  const [tests, setTests] = useState<Partial<Record<VoiceTestKind, VoiceTestResult>>>({});
  const [copied, setCopied] = useState("");
  const [manual, setManual] = useState("");
  const [flags, setFlags] = useState(loadVoiceFlags);
  useEffect(() => {
    const reload = () => setFlags(loadVoiceFlags());
    window.addEventListener(voiceFlagsEvent, reload);
    return () => window.removeEventListener(voiceFlagsEvent, reload);
  }, []);
  const totals = useSyncExternalStore(voiceTelemetry.subscribe, voiceTelemetry.read, voiceTelemetry.read);
  const metrics = describeMetrics(flags.metricas ? totals.device : totals.page);
  // This page's calibrations, or the last one kept on this device (its room may be another by now).
  const [kept] = useState(loadCalibration);
  const calibrated = !flags.calibracao || !flags.vad ? ["desligada"] : [...(calibrating ? ["calibrando agora"] : []),
    ...(calibrations.length ? [...calibrations].reverse().map(describeCalibration) : kept ? ["da última vez: " + describeCalibration(kept)] : calibrating ? [] : ["ainda não calibrou"])];
  const start = events[0]?.at ?? 0;
  const hints = events.filter(({ type }) => type === "dicas").at(-1);
  const refusals = events.filter(({ type }) => type === "wake.recusado").slice(-5).reverse();
  const transitions = events.filter(({ type }) => type === "estado").slice(-8).reverse();

  async function test(kind: VoiceTestKind) {
    setRunning(kind);
    onTest(true);
    try {
      const result = await runVoiceTest(kind, voiceTrace);
      setTests((previous) => ({ ...previous, [kind]: result }));
    } finally {
      setRunning(null);
      onTest(false);
    }
  }

  async function copy() {
    const browser = detectBrowser(navigator.userAgent);
    const report = traceReport({ browser: browser.name + " em " + browser.platform + " · " + navigator.userAgent, counters, events, tests,
      ...(profile ? { profile } : {}), metrics: [(flags.metricas ? "Métricas deste aparelho" : "Métricas desta página") + " · flags " + JSON.stringify(flags), ...metrics, ...calibrated.map((line) => "Calibração: " + line)] });
    try { await navigator.clipboard.writeText(report); setCopied("Copiado."); setManual(""); }
    catch { setCopied("Selecione e copie o texto abaixo."); setManual(report); }
  }

  return <section className="voice-debug" aria-label="Depuração de voz">
    <header>
      <b>Depuração de voz</b>
      <button type="button" className="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? "Recolher" : "Abrir"}</button>
      <button type="button" className="button" disabled={!!running} onClick={onClose}>Fechar</button>
    </header>
    {open && <>
      <p>Toque em um teste e diga <b>“void, que horas são”</b>. Cada um dura até 9 segundos; a escuta do VOID fica desligada enquanto ele roda.</p>
      <div className="voice-debug-actions">
        {kinds.map((kind) => <button type="button" className="button" key={kind} disabled={!!running || !idle} title={voiceTests[kind]}
          onClick={() => void test(kind)}>{running === kind ? "Fale agora…" : "Teste " + kind}</button>)}
        <button type="button" className="button" onClick={() => void copy()}>Copiar tudo</button>
        <button type="button" className="button" onClick={() => { voiceTrace.clear(); setTests({}); setCopied(""); setManual(""); }}>Limpar</button>
      </div>
      <div className="voice-debug-actions">
        <span>Tocou um bipe quando o microfone abriu?</span>
        {(["sim", "não"] as const).map((answer) => <button type="button" className="button" key={answer}
          onClick={() => { voiceTrace.add("bipe", { ouvido: answer }); setCopied("Anotado: bipe " + answer + "."); }}>{answer === "sim" ? "Sim" : "Não"}</button>)}
      </div>
      <p role="status">{copied}</p>
      {profile && <p className="voice-debug-profile">{profile}</p>}
      {manual && <textarea readOnly rows={4} value={manual} aria-label="Diagnóstico para copiar" onFocus={(event) => event.currentTarget.select()}/>}
      {kinds.map((kind) => tests[kind] && <p key={kind}>{describeTest(tests[kind])}</p>)}
      <p className="voice-debug-verdict">{testVerdict(tests)}</p>
      <p className="voice-debug-state">Estado da voz · <b>{state.toUpperCase()}</b></p>
      <div className="voice-debug-flags" role="group" aria-label="Flags da voz">
        {(Object.keys(voiceFlagNames) as (keyof VoiceFlags)[]).map((key) => <label key={key}>
          <input type="checkbox" checked={flags[key]} onChange={(event) => {
            const next = { ...flags, [key]: event.currentTarget.checked };
            setFlags(next);
            onFlags(next);
          }}/> {voiceFlagNames[key]}</label>)}
      </div>
      {owner}
      <div className="voice-debug-metrics" aria-label="Métricas da escuta">
        <p><b>{flags.metricas ? "Métricas deste aparelho" : "Métricas desta página"}</b>{" "}
          <button type="button" className="button" onClick={() => voiceTelemetry.clear()}>Zerar</button></p>
        <ul>{metrics.map((line) => <li key={line}>{line}</li>)}</ul>
      </div>
      <div className="voice-debug-metrics" role="group" aria-label="Calibração da escuta">
        <p><b>Calibração</b></p>
        <ul>{calibrated.map((line) => <li key={line}>{line}</li>)}</ul>
      </div>
      {transitions.length > 0 && <div><p>Transições:</p><ol className="voice-debug-transitions">{transitions.map((event) =>
        <li key={event.id}>{((event.at - start) / 1000).toFixed(2)}s {String(event.data.de)} → {String(event.data.para)} · {String(event.data.motivo)}</li>)}</ol></div>}
      <p>Dica de frases (“void” com reforço) · {hints ? String(hints.data.estado) + (hints.data.void ? ", reforço " + hints.data.void : "") : "ainda não iniciou"}</p>
      {refusals.length > 0 && <div><p>Ouvido sem “void” (recusado):</p><ul>{refusals.map((event) => <li key={event.id}>“{String(event.data.texto)}”</li>)}</ul></div>}
      <p className="voice-debug-counters">{formatData(counters)}</p>
      <ol>{events.slice(-80).reverse().map((event) => <li key={event.id}>{((event.at - start) / 1000).toFixed(2)}s <b>{event.type}</b> {formatData(event.data)}</li>)}</ol>
      <p className="muted">Fica só na memória desta página e some ao fechar. Com “Guardar as métricas neste aparelho”, só os números (contagens e milissegundos) ficam guardados aqui. Nada é enviado.</p>
    </>}
  </section>;
}
