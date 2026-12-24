import { pcmRate } from "../../src/web/voice-pcm.ts";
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
  private speech: { context: AudioContext; track: MediaStreamTrack } | undefined;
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

  /**
   * This same microphone as a 16 kHz track, for the browser's recognition service: given a 48 kHz one, Chrome and Edge
   * accept it and return nothing (measured: docs/voice.md). Rejects where the browser cannot make it or does not start
   * its audio in time.
   */
  async speechTrack(waitMs = 1_000): Promise<MediaStreamTrack> {
    if (this.speech) return this.speech.track;
    // Not the webkit-prefixed one: it takes no sample rate, and those browsers take no track either.
    const Context = (globalThis as { AudioContext?: new (options: { sampleRate: number }) => AudioContext }).AudioContext;
    if (!Context) throw new Error("Web Audio");
    const context = new Context({ sampleRate: pcmRate });
    try {
      if (context.sampleRate !== pcmRate) throw new Error("taxa " + context.sampleRate);
      const out = context.createMediaStreamDestination();
      out.channelCount = 1;
      context.createMediaStreamSource(this.stream).connect(out);
      if (context.state !== "running") await Promise.race([context.resume(), new Promise((done) => setTimeout(done, waitMs))]);
      const track = out.stream.getAudioTracks()[0];
      // Read again: resume() may have changed it.
      if ((context.state as string) !== "running" || !track || this.closed) throw new Error("áudio suspenso");
      this.speech = { context, track };
      return track;
    } catch (error) {
      void context.close().catch(() => {});
      throw error;
    }
  }

  close() {
    this.closed = true;
    if (this.speech) { this.speech.track.stop(); void this.speech.context.close().catch(() => {}); }
    void this.pcm?.then((tap) => tap.close(), () => {});
    this.stream.getTracks().forEach((track) => track.stop());
    this.meter.close();
  }
}
