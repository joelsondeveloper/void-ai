import { soundGap } from "./swarm.ts";

/**
 * Interface sounds (phase 5, docs/research/stark-ui.md "Som"): the same synthesized family as the wake and sleep
 * chimes (Web Audio, no files), three sounds only, off by default under "Sons de interface". One sound per change of
 * state, never on hover and never two in a row (soundGap).
 */
export type UiSound = "open" | "decision" | "error";

const notes: Record<UiSound, { freqs: number[]; type: OscillatorType; step: number; length: number; peak: number }> = {
  // Opening a panel: one short, high, soft tick.
  open: { freqs: [1046.5], type: "sine", step: 0, length: 0.16, peak: 0.12 },
  // A decision is needed: the same note twice, a knock.
  decision: { freqs: [659.25, 659.25], type: "sine", step: 0.14, length: 0.22, peak: 0.16 },
  // A failure (the Ultron moment): a falling semitone, triangle, in steps.
  error: { freqs: [329.63, 311.13], type: "triangle", step: 0.12, length: 0.3, peak: 0.18 },
};

let lastAt = -Infinity;

/** Plays one sound, unless another played less than soundGap ms ago. Returns whether it played. */
export function uiSound(context: AudioContext | undefined, kind: UiSound, now = performance.now()): boolean {
  if (!context || typeof context.createGain !== "function" || typeof context.createOscillator !== "function") return false;
  if (now - lastAt < soundGap) return false;
  lastAt = now;
  const { freqs, type, step, length, peak } = notes[kind];
  const t0 = context.currentTime + 0.01;
  const master = context.createGain();
  master.gain.value = 0.3;
  master.connect(context.destination);
  freqs.forEach((frequency, index) => {
    const start = t0 + index * step;
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    osc.connect(gain);
    gain.connect(master);
    osc.start(start);
    osc.stop(start + length + 0.05);
  });
  return true;
}

/** For the unit tests: forget the last sound. */
export function resetUiSounds(): void {
  lastAt = -Infinity;
}
