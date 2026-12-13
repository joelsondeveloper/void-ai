import { LevelMeter } from "./audio-engine.ts";

/** Asks for the microphone. On a phone, never while the browser's recognizer is listening (recognizer-turn.ts). */
export const requestMicrophone = () =>
  navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });

/** One open microphone: its track, its level, and what happens to it while it is open. */
export class MicSession {
  private readonly meter: LevelMeter;

  constructor(private readonly stream: MediaStream, context: AudioContext,
    events: { muted(): void; unmuted(): void; /** The device went away, or another app took it. */ ended(): void }) {
    this.meter = new LevelMeter(context, stream);
    for (const track of stream.getTracks()) {
      track.addEventListener("mute", events.muted);
      track.addEventListener("unmute", events.unmuted);
      track.addEventListener("ended", events.ended);
    }
  }

  get track(): MediaStreamTrack | undefined { return this.stream.getAudioTracks()[0]; }

  /** The loudness right now, 0 to 1. */
  level() { return this.meter.read(); }

  close() {
    this.stream.getTracks().forEach((track) => track.stop());
    this.meter.close();
  }
}
