import { pcmRate } from "../../src/web/voice-pcm.ts";

/**
 * The page's one AudioContext. The microphone, the level of the reply and the core's chimes share it: phones allow few
 * contexts, and each one has to be unlocked by a touch. It stays open between conversations, silent when nobody uses it.
 */
type AudioContextConstructor = new () => AudioContext;

export function audioContextClass(): AudioContextConstructor | undefined {
  const scope = globalThis as { AudioContext?: AudioContextConstructor; webkitAudioContext?: AudioContextConstructor };
  return scope.AudioContext ?? scope.webkitAudioContext;
}

export class AudioEngine {
  private shared: AudioContext | undefined;
  private speech: AudioContext | undefined;

  /** The context if it can make or read sound right now. */
  get running(): AudioContext | undefined {
    return this.shared?.state === "running" ? this.shared : undefined;
  }

  /**
   * The context, created if needed, and whether it is running. Call it inside the touch or the click: the browser only
   * lets audio start there. Throws when the browser has no Web Audio.
   */
  unlock(): { context: AudioContext; ready: Promise<boolean> } {
    const Context = audioContextClass();
    if (!Context) throw new Error("Web Audio");
    // A context the system closed, or one of another environment (tests replace the class), is no use any more.
    if (!this.shared || this.shared.state === "closed" || !(this.shared instanceof Context)) this.shared = new Context();
    const context = this.shared;
    return { context, ready: context.resume().then(() => context.state === "running", () => false) };
  }

  /**
   * The page's one 16 kHz context, only for the track the browser's recognition service gets (MicSession.speechTrack);
   * the shared one runs at the speakers' rate. Not the webkit-prefixed class: it takes no sample rate, and those
   * browsers take no track either.
   */
  speechContext(): AudioContext {
    const Context = (globalThis as { AudioContext?: new (options: { sampleRate: number }) => AudioContext }).AudioContext;
    if (!Context) throw new Error("Web Audio");
    if (!this.speech || this.speech.state === "closed" || !(this.speech instanceof Context)) this.speech = new Context({ sampleRate: pcmRate });
    if (this.speech.sampleRate !== pcmRate) throw new Error("taxa " + this.speech.sampleRate);
    return this.speech;
  }

  /** Gives up on a context that would not start, so the next touch gets a new one. */
  discard(context: AudioContext) {
    if (this.shared === context) this.shared = undefined;
    void context.close().catch(() => {});
  }
}

export const audioEngine = new AudioEngine();

/** The loudness (RMS, 0 to 1) of a source, read on demand. It is never connected to the speakers. */
export class LevelMeter {
  /** The microphone or reply as a node: the PCM tap listens to the same one. */
  readonly source: MediaStreamAudioSourceNode;
  private readonly analyser: AnalyserNode;
  private readonly samples: Float32Array<ArrayBuffer>;

  constructor(context: AudioContext, stream: MediaStream, size = 1024) {
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = size;
    this.samples = new Float32Array(size);
    this.source = context.createMediaStreamSource(stream);
    this.source.connect(this.analyser);
  }

  read(): number {
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const value of this.samples) sum += value * value;
    return Math.sqrt(sum / this.samples.length);
  }

  close() {
    try { this.source.disconnect(); } catch { /* Already gone. */ }
  }
}
