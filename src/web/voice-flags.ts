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
  /** Phase 3: while awake, the end of a sentence is decided by Smart Turn (on the device, from the sound of the speech):
   * it closes when the model hears that the person finished, or after 3 s of silence; a pause to think does not. */
  fimDeTurno: boolean;
  /** Phase 3: the browser's recognition service also listens to VOID's own microphone track (start(track)), when the
   * browser accepts it: one microphone, with the echo cancellation VOID asked for. */
  trilhaUnica: boolean;
  /** Phase 4, observing only: after the consent and the enrolment (Settings › Voz), each sentence gets a score of how
   * much it sounds like the owner (on the device, with CAM++). Nothing is blocked yet: the scores choose the threshold. */
  vozDoDono: boolean;
  /** Phase 5, observing only: an acoustic "void" detector (Hey Buddy, on the device) scores each sentence. It never
   * wakes VOID: the text wake word still decides. Needs the model trained by scripts/wakeword/ (void-wakeword.onnx). */
  wakeAcustico: boolean;
};

export const voiceFlagNames: Record<keyof VoiceFlags, string> = {
  pcm: "Captura PCM 16 kHz (AudioWorklet)",
  micAberto: "Microfone aberto entre turnos",
  metricas: "Guardar as métricas neste aparelho",
  vad: "VAD neural Silero (Fase 2)",
  bargeEstrito: "Barge-in estrito: duas palavras, piso congelado (Fase 2)",
  ecoTotal: "Cancelar eco de todo o áudio do sistema (Fase 2)",
  fimDeTurno: "Fim de frase pelo modelo Smart Turn (Fase 3)",
  trilhaUnica: "Reconhecimento do navegador na trilha do VOID (Fase 3)",
  vozDoDono: "Voz do dono: cadastro e nota de cada frase, sem bloquear (Fase 4)",
  wakeAcustico: "Wake word acústica “void”, só observando (Fase 5)",
};

export const defaultVoiceFlags: VoiceFlags = { pcm: false, micAberto: false, metricas: false, vad: false, bargeEstrito: false,
  ecoTotal: false, fimDeTurno: false, trilhaUnica: false, vozDoDono: false, wakeAcustico: false };

export function parseVoiceFlags(stored: string | null | undefined): VoiceFlags {
  try {
    const value = JSON.parse(stored ?? "{}") as Record<string, unknown>;
    const flags = { ...defaultVoiceFlags };
    for (const key of Object.keys(flags) as (keyof VoiceFlags)[]) if (typeof value[key] === "boolean") flags[key] = value[key];
    return flags;
  } catch { return { ...defaultVoiceFlags }; }
}
