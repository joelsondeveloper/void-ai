import { VoiceTrace } from "../../src/web/voice-trace.ts";

/** One per page: the microphone writes, the ?debug=voz panel reads. Off, it keeps nothing. */
export const voiceTrace = new VoiceTrace();
