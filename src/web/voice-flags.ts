/**
 * The voice plan's flags (docs/research/voice-owner.md). The approved pieces are on by default; what still only observes
 * is off. Kept per device (localStorage), switched in the ?debug=voz panel and in Settings › Voz. A piece whose model
 * fails goes back to the old behaviour by itself. Pure parsing here; the browser side reads and writes the string.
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
  /** The recognizer already runs while VOID speaks (over a voice that can be lowered), instead of starting at the duck:
   * its 0.7 to 0.9 s start ate the interruption. Stop words ("para", "espera", "void") alone interrupt at once. */
  bargeAberto: boolean;
  /** Phase 2: asks the browser to cancel all the audio the system plays (echoCancellation "all", Chrome 141+), not only
   * calls. */
  ecoTotal: boolean;
  /** Phase 3: while awake, the end of a sentence is decided by Smart Turn (on the device, from the sound of the speech):
   * it closes when the model hears that the person finished, or after 3 s of silence; a pause to think does not. */
  fimDeTurno: boolean;
  /** Phase 3: the browser's recognition service also listens to VOID's own microphone (start(track), at 16 kHz), when
   * the browser accepts it: one microphone, with the echo cancellation VOID asked for. */
  trilhaUnica: boolean;
  /** Passive calibration (voice-calibration.ts): fits the VAD's and Smart Turn's thresholds to this room and voice. */
  calibracao: boolean;
  /** Phase 4, observing only: after the consent and the enrolment (Settings › Voz), each sentence gets a score of how
   * much it sounds like the owner (on the device, with CAM++). Nothing is blocked yet: the scores choose the threshold. */
  vozDoDono: boolean;
  /** Phase 4, the second switch: awake, what someone else says is dropped, piece by piece (owner-filter.ts), and does
   * not hold the sentence open. Needs vozDoDono and an enrolled voice. */
  filtroDono: boolean;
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
  bargeAberto: "Barge-in com o reconhecedor já ligado e palavras de parada",
  ecoTotal: "Cancelar eco de todo o áudio do sistema (Fase 2)",
  fimDeTurno: "Fim de frase pelo modelo Smart Turn (Fase 3)",
  trilhaUnica: "Reconhecimento do navegador na trilha do VOID (Fase 3)",
  calibracao: "Calibração passiva do ambiente e da voz",
  vozDoDono: "Voz do dono: cadastro e nota de cada frase, sem bloquear (Fase 4)",
  filtroDono: "Voz do dono: ignorar as outras vozes enquanto acordado (precisa do cadastro)",
  wakeAcustico: "Wake word acústica “void”, só observando (Fase 5)",
};

/** Everything off: the listening as it was before the voice plan, and what each failed piece falls back to. */
export const classicVoiceFlags: VoiceFlags = { pcm: false, micAberto: false, metricas: false, vad: false, bargeEstrito: false, bargeAberto: false,
  ecoTotal: false, fimDeTurno: false, trilhaUnica: false, calibracao: false, vozDoDono: false, filtroDono: false, wakeAcustico: false };

/** What Settings › Voz shows, in plain words. All on by default. */
export const listeningSwitches = {
  vad: ["Separar fala de ruído", "Um modelo neste aparelho decide o que é fala."],
  ecoTotal: ["Cancelar o som do computador", "Tira do microfone o que toca nas caixas de som, quando o navegador permite."],
  bargeEstrito: ["Exigir duas palavras para interromper", "“Tá” ou “ok” não param o VOID. Com a voz do sistema, só um toque interrompe."],
  bargeAberto: ["Ouvir você enquanto o VOID fala", "“Para”, “espera”, “chega”, “silêncio” ou “void” param a fala na hora."],
  fimDeTurno: ["Esperar você terminar de pensar", "Um modelo neste aparelho ouve se a frase acabou, em vez de contar só o silêncio."],
  trilhaUnica: ["Um microfone só", "O serviço do navegador ouve o mesmo som que o VOID, já sem eco."],
  calibracao: ["Ajustar ao ambiente sozinho", "Mede o ruído e a sua voz e ajusta a escuta. Guarda só números neste aparelho."],
} as const satisfies Partial<Record<keyof VoiceFlags, readonly [string, string]>>;

export const defaultVoiceFlags: VoiceFlags = { ...classicVoiceFlags, vad: true, bargeEstrito: true, bargeAberto: true, ecoTotal: true, fimDeTurno: true,
  trilhaUnica: true, calibracao: true };

export function parseVoiceFlags(stored: string | null | undefined): VoiceFlags {
  try {
    const value = JSON.parse(stored ?? "{}") as Record<string, unknown>;
    const flags = { ...defaultVoiceFlags };
    // Before version 2 these were off by default and every key was written: a stored "off" was not anyone's choice.
    const chosen = value.v === 2;
    for (const key of Object.keys(flags) as (keyof VoiceFlags)[]) {
      if (typeof value[key] === "boolean" && (chosen || value[key])) flags[key] = value[key];
    }
    return flags;
  } catch { return { ...defaultVoiceFlags }; }
}

export const storeVoiceFlags = (flags: VoiceFlags) => JSON.stringify({ v: 2, ...flags });
