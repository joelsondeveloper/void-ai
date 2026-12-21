import { LevelMeter } from "./audio-engine.ts";
import { PcmTap } from "./pcm-tap.ts";

/**
 * Asks for the microphone. On a phone, never while the browser's recognizer is listening (recognizer-turn.ts).
 * `echoAll` (voice plan, Phase 2): echoCancellation "all" removes everything the system plays, not only calls (Chrome
 * 141+). As an ideal it never fails: an older browser reads it as true.
 */
export const requestMicrophone = (echoAll = false) =>
  navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: echoAll ? { ideal: "all" } as unknown as boolean : true,
    noiseSuppression: true, autoGainControl: true } });

/** One open microphone: its track, its level, and what happens to it while it is open. */
export class MicSession {
  private readonly meter: LevelMeter;
  private pcm: Promise<PcmTap> | undefined;
  private closed = false;

  constructor(private readonly stream: MediaStream, private readonly context: AudioContext,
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

  /**
   * 16 kHz PCM from this same microphone (voice plan, Phase 1): an AudioWorklet on the meter's source node, never a
   * second capture. Asked once; closed with the session.
   */
  tap(): Promise<PcmTap> {
    this.pcm ??= PcmTap.attach(this.context, this.meter.source).then((tap) => {
      if (this.closed) tap.close();
      return tap;
    });
    return this.pcm;
  }

  close() {
    this.closed = true;
    void this.pcm?.then((tap) => tap.close(), () => {});
    this.stream.getTracks().forEach((track) => track.stop());
    this.meter.close();
  }
}
