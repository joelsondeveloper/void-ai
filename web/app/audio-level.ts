/**
 * The level of the reply being spoken, 0 to 1, for the particle core. No simulation:
 * - ElevenLabs (an HTMLAudioElement): the element's own stream (captureStream) through an analyser that is not
 *   connected to the speakers, so volume, ducking and playback stay exactly as they were.
 * - The system voice (speechSynthesis) exposes no audio, so each word boundary the engine reports is an impulse
 *   that decays. Without boundaries (some engines), the level stays at zero.
 */
type Capturable = HTMLAudioElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream };

let context: AudioContext | undefined;
let analyser: AnalyserNode | undefined;
let source: MediaStreamAudioSourceNode | undefined;
let samples: Float32Array<ArrayBuffer> | undefined;
let impulseAt = -Infinity;
let impulse = 0;

function audioContext(): AudioContext | undefined {
  const Context = typeof window === "undefined" ? undefined : window.AudioContext;
  if (!Context) return undefined;
  context ??= new Context();
  if (context.state === "suspended") void context.resume().catch(() => {});
  return context;
}

/** Called when an ElevenLabs reply starts playing. */
export function meterElement(audio: HTMLAudioElement): void {
  detach();
  try {
    const element = audio as Capturable;
    const stream = element.captureStream?.() ?? element.mozCaptureStream?.();
    const ctx = stream && stream.getAudioTracks().length ? audioContext() : undefined;
    if (!stream || !ctx) return;
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    samples = new Float32Array(analyser.fftSize);
    source.connect(analyser);
  } catch { detach(); }
}

/** A word the system voice just started (SpeechSynthesisUtterance boundary). */
export function speechBoundary(): void {
  impulseAt = performance.now();
  impulse = 1;
}

/** Playback ended or stopped. */
export function detach(): void {
  try { source?.disconnect(); } catch { /* Already gone. */ }
  source = undefined;
  analyser = undefined;
  impulse = 0;
}

/** RMS of the reply's audio, scaled so speech sits around 0.3 to 1. */
export function outputLevel(): number {
  if (analyser && samples) {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const value of samples) sum += value * value;
    return Math.min(1, Math.sqrt(sum / samples.length) * 6);
  }
  if (!impulse) return 0;
  const age = (performance.now() - impulseAt) / 1000;
  return Math.max(0, impulse * Math.exp(-age * 6));
}
