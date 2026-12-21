/**
 * The voice plan's flags (docs/research/voice-owner.md): each new piece is off until its phase is approved, and the
 * current behaviour is the default. Kept per device (localStorage), switched in the ?debug=voz panel. Pure parsing
 * here; the browser side reads and writes the stored string.
 */
export const voiceFlagsKey = "void:voz-flags";

export type VoiceFlags = {
  /** Phase 1: 16 kHz PCM frames from the open microphone through an AudioWorklet (PcmTap). */
  pcm: boolean;
  /** Phase 1: the microphone stays open (volume only, no recognition) while VOID works, so speech right after a
   * message is seen: the premature cut metric needs it. */
  micAberto: boolean;
  /** Phase 1: the listening totals are kept on this device even with the panel closed. Numbers only. */
  metricas: boolean;
  /** Phase 2: Silero VAD on the PCM frames. Speech needs the model's probability and energy above the floor; a short
   * sound over VOID's voice that the model calls a misfire gives the volume back at once. */
  vad: boolean;
  /** Phase 2: stricter barge-in. Two words that are not a backchannel ("tá", "ok", "uhum") to interrupt, the noise floor
   * frozen while VOID speaks, and no voice barge-in over the system voice (speechSynthesis cannot be lowered). */
  bargeEstrito: boolean;
  /** Phase 2: asks the browser to cancel all the audio the system plays (echoCancellation "all", Chrome 141+), not only
   * calls. */
  ecoTotal: boolean;
};

export const voiceFlagNames: Record<keyof VoiceFlags, string> = {
  pcm: "Captura PCM 16 kHz (AudioWorklet)",
  micAberto: "Microfone aberto entre turnos",
  metricas: "Guardar as métricas neste aparelho",
  vad: "VAD neural Silero (Fase 2)",
  bargeEstrito: "Barge-in estrito: duas palavras, piso congelado (Fase 2)",
  ecoTotal: "Cancelar eco de todo o áudio do sistema (Fase 2)",
};

export const defaultVoiceFlags: VoiceFlags = { pcm: false, micAberto: false, metricas: false, vad: false, bargeEstrito: false,
  ecoTotal: false };

export function parseVoiceFlags(stored: string | null | undefined): VoiceFlags {
  try {
    const value = JSON.parse(stored ?? "{}") as Record<string, unknown>;
    const flags = { ...defaultVoiceFlags };
    for (const key of Object.keys(flags) as (keyof VoiceFlags)[]) if (typeof value[key] === "boolean") flags[key] = value[key];
    return flags;
  } catch { return { ...defaultVoiceFlags }; }
}
