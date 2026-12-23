// The owner's voice, enrolment (voice plan, Phase 4; text approved in docs/voice-owner-consent.md): the eight sentences
// read aloud, the check of each recording, and the check that the eight sound like one person. Plain arrays, no I/O.
import { centroid, cosine } from "./voice-owner.ts";
import { pcmRate } from "./voice-pcm.ts";

export interface EnrolmentPhrase {
  text: string;
  /** Said before the sentence, when the way of saying it changes. */
  instruction?: string;
  /** Spoken softly: a lower level is fine. */
  soft?: boolean;
  /** From where the person usually talks to VOID (about 2 m). */
  far?: boolean;
}

export const enrolmentPhrases: readonly EnrolmentPhrase[] = [
  { text: "Void, abre o YouTube no celular.", instruction: "Perto do microfone, no tom de sempre:" },
  { text: "Toca Djavan no Spotify." },
  { text: "Abre o calendário e me mostra o que eu tenho na semana que vem." },
  { text: "É… tipo… me lembra de comprar pão e leite quando eu sair." },
  { text: "Void, como vai ficar o tempo amanhã de manhã?" },
  { text: "Void, quero ver o uso de hoje.", instruction: "Agora mais baixinho, como se fosse tarde da noite:", soft: true },
  { text: "Void, que horas são?", instruction: "Agora de onde você costuma falar com o VOID (uns 2 m):", far: true },
  { text: "Fecha tudo e volta para a tela inicial.", far: true },
];

/** The PCM tap's frames: 512 samples, 32 ms at 16 kHz. */
const frameSamples = 512;
const frameMs = (frameSamples / pcmRate) * 1000;

export interface TakeOptions { minSpeechMs: number; maxSpeechMs: number; level: number; softLevel: number }
export const takeDefaults: TakeOptions = { minSpeechMs: 900, maxSpeechMs: 9_000, level: 0.008, softLevel: 0.003 };

export type TakeCheck =
  | { ok: true; speechMs: number; level: number; audio: Float32Array }
  | { ok: false; reason: string };

/** Frames louder than the room: twice and a half the quietest fifth, and at least a minimum. */
function speechFrames(rms: number[], soft: boolean, options: TakeOptions) {
  const sorted = [...rms].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.2)] ?? 0;
  const threshold = Math.max(floor * 2.5, (soft ? options.softLevel : options.level) * 0.6);
  return rms.map((value) => value >= threshold);
}

/**
 * Whether a recording can enrol: enough speech, loud enough, not clipped. On success, the audio from a little before
 * the first loud frame to a little after the last one (the silence around says nothing of the voice).
 */
export function checkTake(audio: Float32Array, phrase: EnrolmentPhrase, options = takeDefaults): TakeCheck {
  const frames = Math.floor(audio.length / frameSamples);
  const rms = Array.from({ length: frames }, (_, f) => {
    let sum = 0;
    for (let i = f * frameSamples; i < (f + 1) * frameSamples; i++) sum += audio[i]! * audio[i]!;
    return Math.sqrt(sum / frameSamples);
  });
  const loud = speechFrames(rms, !!phrase.soft, options);
  const speech = loud.filter(Boolean).length;
  const speechMs = speech * frameMs;
  if (speechMs < options.minSpeechMs) return { ok: false, reason: "Quase não ouvi sua voz. Grave de novo, falando a frase inteira." };
  if (speechMs > options.maxSpeechMs) return { ok: false, reason: "Ouvi som demais para uma frase. Grave de novo num lugar mais quieto." };
  const levels = rms.filter((_, f) => loud[f]).sort((a, b) => a - b);
  const level = levels[levels.length >> 1]!;
  if (level < (phrase.soft ? options.softLevel : options.level)) return { ok: false, reason: "Sua voz chegou muito baixa. Chegue um pouco mais perto e grave de novo." };
  let clipped = 0;
  for (const value of audio) if (Math.abs(value) >= 0.99) clipped++;
  if (clipped > audio.length * 0.001) return { ok: false, reason: "O som estourou. Fale um pouco mais longe do microfone e grave de novo." };
  const first = loud.indexOf(true);
  const last = loud.lastIndexOf(true);
  const margin = Math.round(0.2 * pcmRate);
  const start = Math.max(0, first * frameSamples - margin);
  const end = Math.min(audio.length, (last + 1) * frameSamples + margin);
  return { ok: true, speechMs: Math.round(speechMs), level: Number(level.toFixed(4)), audio: audio.slice(start, end) };
}

/** A sentence whose voiceprint is this far from the others' is redone: another person, or too much noise. */
export const consistencyFloor = 0.35;

/**
 * How each voiceprint compares to the centroid of the others (leave one out), and which ones fall under the floor:
 * those sentences are recorded again.
 */
export function checkConsistency(prints: readonly Float32Array[], floor = consistencyFloor) {
  const scores = prints.map((print, i) => cosine(print, centroid(prints.filter((_, j) => j !== i))));
  return { scores: scores.map((score) => Number(score.toFixed(3))), redo: scores.flatMap((score, i) => score < floor ? [i] : []) };
}
