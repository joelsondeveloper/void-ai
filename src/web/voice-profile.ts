/**
 * What this device can do for voice, and the ladder of ways to recognize speech that follows from it. It decides by
 * capability, not by the browser's name; the name is used only for in-app browsers. Pure, and for diagnosis only: the
 * microphone does not read it yet (docs/voice.md).
 */
import { formatData, type TraceData } from "./voice-trace.ts";

export type VoiceCapabilities = {
  secure: boolean;
  /** The page's Permissions-Policy lets it use the microphone. */
  microphonePolicy: boolean;
  getUserMedia: boolean; audioContext: boolean; audioWorklet: boolean;
  speechRecognition: boolean;
  /** The local pt-BR pack, as SpeechRecognition.available() answered. */
  localPack: "available" | "downloadable" | "downloading" | "unavailable" | "checking";
  /** navigator.audioSession: today only Apple's browsers have it. */
  audioSession: boolean;
  mediaSource: boolean;
  /** The VOID's Android app: the local recognizer is the phone's and hears one sentence per session. */
  oneTurn?: boolean;
  /** The main pointer is a finger. */
  touch: boolean;
  permission: "granted" | "denied" | "prompt" | "unknown";
  /** The app whose built-in browser opened the page, or empty. */
  embedded: string;
  /** The server offers speech recognition in the cloud. */
  cloud: boolean;
  /** The person's choices: whether the browser's service may be used, and whether it comes first. */
  browserAllowed: boolean; browserPreferred: boolean;
};

export type StepKind = "local" | "cloud" | "browser" | "push-to-talk" | "keyboard";
/** `skipped`: why this step is not used here, or empty when it can be. */
export type VoiceStep = { kind: StepKind; label: string; skipped: string };
export type VoiceProfile = {
  name: string;
  /** In order of preference. The keyboard is always the last and always there. */
  steps: VoiceStep[];
  /** The first step that can be used. */
  active: VoiceStep;
  interaction: string;
  bargeIn: string;
};

export const stepLabels: Record<StepKind, string> = {
  local: "reconhecimento local", cloud: "reconhecimento na nuvem", browser: "serviço do navegador",
  "push-to-talk": "segurar para falar", keyboard: "teclado",
};

/** What keeps the microphone closed whatever recognizes the speech, or empty. */
function microphoneIssue(able: VoiceCapabilities) {
  return !able.secure ? "a página não está em HTTPS nem em localhost"
    : !able.microphonePolicy ? "a política da página bloqueia o microfone"
      : !able.getUserMedia || !able.audioContext ? "o navegador não oferece captura de áudio"
        : able.permission === "denied" ? "a permissão do microfone foi recusada" : "";
}

function skipReason(kind: StepKind, able: VoiceCapabilities): string {
  if (kind === "keyboard") return "";
  const microphone = microphoneIssue(able);
  if (microphone) return microphone;
  if (kind === "local") {
    return !able.speechRecognition ? "o navegador não tem reconhecimento de fala"
      : able.localPack === "available" ? "" : able.localPack === "downloadable" ? "o pacote pt-BR ainda não foi instalado"
        : able.localPack === "downloading" ? "o pacote pt-BR está sendo baixado"
          : able.localPack === "checking" ? "o pacote pt-BR está sendo verificado" : "não há pacote pt-BR neste navegador";
  }
  if (kind === "browser") return !able.speechRecognition ? "o navegador não tem reconhecimento de fala" : able.browserAllowed ? "" : "desligado nas Configurações";
  if (kind === "cloud") return able.cloud ? "" : "ainda não disponível no VOID";
  return "ainda não disponível no VOID";
}

export function voiceProfile(able: VoiceCapabilities): VoiceProfile {
  // The same order the microphone uses today; the cloud has its place but no provider yet.
  const order: StepKind[] = able.browserPreferred ? ["browser", "local", "cloud", "push-to-talk", "keyboard"]
    : ["local", "cloud", "browser", "push-to-talk", "keyboard"];
  // Choosing the browser's service in Settings is also allowing it.
  const asked = able.browserPreferred ? { ...able, browserAllowed: true } : able;
  const steps = order.map((kind) => ({ kind, label: stepLabels[kind], skipped: skipReason(kind, asked) }));
  const active = steps.find(({ skipped }) => !skipped)!;
  // One recognizer session per turn: the phone's recognizer does not share the microphone.
  const turns = able.touch && (active.kind === "browser" || (!!able.oneTurn && active.kind === "local"));
  const name = (able.embedded ? "Navegador embutido (" + able.embedded + ")"
    : able.touch ? (able.audioSession ? "Celular ou tablet da Apple" : "Celular ou tablet")
      : "Computador") + (active.kind === "local" ? " com pacote local" : "");
  return {
    name, steps, active,
    interaction: active.kind === "keyboard" ? "só texto" : turns ? "o toque abre a conversa, um turno por vez" : "mãos livres com a palavra “void”",
    bargeIn: active.kind === "keyboard" ? "não se aplica" : turns ? "toque na tela" : "por voz",
  };
}

const yes = (value: boolean) => value ? "sim" : "não";
export function capabilityData(able: VoiceCapabilities): TraceData {
  return { seguro: yes(able.secure), politicaMic: yes(able.microphonePolicy), getUserMedia: yes(able.getUserMedia), audioContext: yes(able.audioContext),
    audioWorklet: yes(able.audioWorklet), reconhecimento: yes(able.speechRecognition), pacote: able.localPack, audioSession: yes(able.audioSession),
    mediaSource: yes(able.mediaSource), toque: yes(able.touch), permissao: able.permission, embutido: able.embedded, nuvem: yes(able.cloud) };
}

export const describeStep = (step: VoiceStep, active: VoiceStep) =>
  step.label + (step.skipped ? " · pulado: " + step.skipped : step.kind === active.kind ? " · escolhido" : " · reserva");

export function describeProfile(able: VoiceCapabilities): string {
  const profile = voiceProfile(able);
  return ["Perfil: " + profile.name + " · " + profile.interaction + " · interromper: " + profile.bargeIn,
    ...profile.steps.map((step, index) => (index + 1) + ". " + describeStep(step, profile.active)),
    "Recursos: " + formatData(capabilityData(able))].join("\n");
}
