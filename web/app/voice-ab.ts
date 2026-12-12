import type { VoiceTestKind, VoiceTestResult, VoiceTrace } from "../../src/web/voice-trace.ts";

type TestResult = { isFinal: boolean; 0?: { transcript: string; confidence?: number } };
type TestRecognition = {
  lang: string; continuous: boolean; interimResults: boolean;
  onstart: (() => void) | null; onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<TestResult> }) => void) | null;
  onaudiostart?: (() => void) | null; onsoundstart?: (() => void) | null; onspeechstart?: (() => void) | null;
  onspeechend?: (() => void) | null; onaudioend?: (() => void) | null;
  start(): void; abort(): void;
};
type TestSpeech = new () => TestRecognition;

/** Long enough to say "void, que horas são" and for the phone to answer. */
export const voiceTestMs = 9_000;

/**
 * The A/B test of docs/research/voice-any-device.md, run by the page itself so no cable is needed. The browser's
 * recognizer, alone or with a second capture open as VOID opens it. Nothing is sent to VOID and nothing is stored.
 * The caller turns VOID's own microphone off first. Must be called inside the tap.
 */
export async function runVoiceTest(kind: VoiceTestKind, trace: VoiceTrace, durationMs = voiceTestMs): Promise<VoiceTestResult> {
  const result: VoiceTestResult = { kind, started: false, results: 0, finals: 0, zeroConfidenceFinals: 0, text: "",
    error: "", sound: false, speech: false, endedAfterMs: 0 };
  const scope = window as Window & { SpeechRecognition?: TestSpeech; webkitSpeechRecognition?: TestSpeech };
  const Speech = scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
  const note = (type: string, data = {}) => trace.add("teste." + type, { teste: kind, ...data });
  if (!Speech) { note("erro", { codigo: "sem-web-speech" }); return { ...result, error: "sem-web-speech" }; }

  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let meter: ReturnType<typeof setInterval> | undefined;
  try {
    if (kind === "B") {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      note("mic.aberto");
      const track = stream.getAudioTracks()[0];
      track?.addEventListener("mute", () => note("mic.mudo"));
      track?.addEventListener("ended", () => note("mic.encerrado"));
      const Context = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      context = new Context();
      void context.resume().catch(() => {});
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      result.peak = 0;
      meter = setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const value of samples) sum += value * value;
        result.peak = Math.max(result.peak ?? 0, Math.sqrt(sum / samples.length));
      }, 40);
    }
    await new Promise<void>((resolve) => {
      const recognition = new Speech();
      const from = performance.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(timer);
        recognition.onstart = recognition.onend = recognition.onerror = recognition.onresult = null;
        recognition.onaudiostart = recognition.onsoundstart = recognition.onspeechstart = recognition.onspeechend = recognition.onaudioend = null;
        try { recognition.abort(); } catch { /* Already ended. */ }
        resolve();
      };
      recognition.lang = "pt-BR";
      recognition.continuous = kind !== "C";
      recognition.interimResults = true;
      recognition.onstart = () => { result.started = true; note("start"); };
      recognition.onaudiostart = () => note("audiostart");
      recognition.onsoundstart = () => { result.sound = true; note("soundstart"); };
      recognition.onspeechstart = () => { result.speech = true; note("speechstart"); };
      recognition.onspeechend = () => note("speechend");
      recognition.onaudioend = () => note("audioend");
      recognition.onresult = ({ resultIndex, results }) => {
        for (let i = resultIndex; i < results.length; i++) {
          const item = results[i];
          const text = item?.[0]?.transcript.trim() ?? "";
          if (!item || !text) continue;
          const confidence = item[0]?.confidence;
          result.results++;
          result.text = text;
          if (item.isFinal) { result.finals++; if (confidence === 0) result.zeroConfidenceFinals++; }
          note("result", { indice: i, final: item.isFinal, confianca: confidence, texto: text });
        }
      };
      recognition.onerror = ({ error }) => { result.error = error; note("erro", { codigo: error }); };
      recognition.onend = () => {
        result.endedAfterMs = Math.round(performance.now() - from);
        note("end", { ms: result.endedAfterMs });
        done();
      };
      timer = setTimeout(() => { note("tempo"); done(); }, durationMs);
      try { recognition.start(); }
      catch (error) { result.error = error instanceof Error ? error.name : "start"; note("erro", { codigo: result.error }); done(); }
    });
  } catch (error) {
    result.error = "mic " + (error instanceof Error ? error.name : "desconhecido");
    note("erro", { codigo: result.error });
  } finally {
    clearInterval(meter);
    stream?.getTracks().forEach((track) => track.stop());
    void context?.close().catch(() => {});
  }
  return result;
}
