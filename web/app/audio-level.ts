import { audioEngine, LevelMeter } from "./audio-engine.ts";

/**
 * The level of the reply being spoken, 0 to 1, for the particle core. No simulation:
 * - ElevenLabs (an HTMLAudioElement): the element's own stream (captureStream) through an analyser that is not
 *   connected to the speakers, so volume, ducking and playback stay exactly as they were.
 * - The system voice (speechSynthesis) exposes no audio, so each word boundary the engine reports is an impulse
 *   that decays. Without boundaries (some engines), the level stays at zero.
 */
type Capturable = HTMLAudioElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream };

let meter: LevelMeter | undefined;
let impulseAt = -Infinity;
let impulse = 0;

/** Called when an ElevenLabs reply starts playing. */
export function meterElement(audio: HTMLAudioElement): void {
  detach();
  try {
    const element = audio as Capturable;
    const stream = element.captureStream?.() ?? element.mozCaptureStream?.();
    if (stream?.getAudioTracks().length) meter = new LevelMeter(audioEngine.unlock().context, stream, 512);
  } catch { detach(); }
}

/** A word the system voice just started (SpeechSynthesisUtterance boundary). */
export function speechBoundary(): void {
  impulseAt = performance.now();
  impulse = 1;
}

/** Playback ended or stopped. */
export function detach(): void {
  meter?.close();
  meter = undefined;
  impulse = 0;
}

/** RMS of the reply's audio, scaled so speech sits around 0.3 to 1. */
export function outputLevel(): number {
  if (meter) return Math.min(1, meter.read() * 6);
  if (!impulse) return 0;
  const age = (performance.now() - impulseAt) / 1000;
  return Math.max(0, impulse * Math.exp(-age * 6));
}
