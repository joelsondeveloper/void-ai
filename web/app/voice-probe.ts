import { detectBrowser } from "../../src/web/voice-diagnostics.ts";
import type { VoiceCapabilities } from "../../src/web/voice-profile.ts";
import { appShell } from "./app-shell.ts";
import { audioContextClass } from "./audio-engine.ts";
import { policyBlocks, touchDevice, type InputState } from "./voice-input.ts";

/** Reads what this browser offers, without asking for anything: no permission prompt, no microphone, no network. */
export function probeVoice(state: Pick<InputState, "status" | "permission" | "browserSupported">,
  choices: { cloud: boolean; browserAllowed: boolean; browserPreferred: boolean }): VoiceCapabilities {
  const scope = globalThis as { AudioWorkletNode?: unknown; MediaSource?: unknown; ManagedMediaSource?: unknown };
  return {
    secure: window.isSecureContext, microphonePolicy: !policyBlocks("microphone"),
    getUserMedia: !!navigator.mediaDevices?.getUserMedia, audioContext: !!audioContextClass(),
    audioWorklet: !!scope.AudioWorkletNode, speechRecognition: state.browserSupported || !!appShell(), localPack: state.status,
    audioSession: "audioSession" in navigator, mediaSource: !!(scope.MediaSource ?? scope.ManagedMediaSource),
    touch: touchDevice(), permission: state.permission, embedded: detectBrowser(navigator.userAgent ?? "").embedded, ...choices,
    ...(appShell() ? { oneTurn: true, browserAllowed: false, browserPreferred: false } : {}),
  };
}
