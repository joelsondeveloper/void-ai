import { PreRoll } from "../../src/web/voice-pcm.ts";

/** Where the worklet is served from (web/public): same origin, so the page's CSP keeps it under 'self'. */
export const pcmTapUrl = "/worklets/pcm-tap.js";

export type PcmFrame = { samples: Float32Array; rms: number; time: number };

/** Contexts that already loaded the module: addModule runs once per context. */
const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

/**
 * 16 kHz PCM frames from the one open microphone (voice plan, Phase 1): an AudioWorklet on the same source node the
 * level meter reads, never a second getUserMedia. It keeps the last 2 s (pre-roll) for what comes later (VAD,
 * end of turn, owner voice). Nothing is stored or sent.
 */
export class PcmTap {
  readonly preRoll = new PreRoll(2);
  /** Frames received, and the context's native rate the worklet resamples from. */
  frames = 0;
  nativeRate = 0;
  private readonly listeners = new Set<(frame: PcmFrame) => void>();
  private closed = false;

  private constructor(private readonly node: AudioWorkletNode, private readonly source: AudioNode) {
    node.port.onmessage = ({ data }: MessageEvent<{ type: string; rate?: number } & Partial<PcmFrame>>) => {
      if (this.closed) return;
      if (data.type === "ready") { this.nativeRate = data.rate ?? 0; return; }
      if (data.type !== "frame" || !data.samples) return;
      this.frames++;
      this.preRoll.push(data.samples);
      const frame = { samples: data.samples, rms: data.rms ?? 0, time: data.time ?? 0 };
      for (const listener of this.listeners) listener(frame);
    };
  }

  /** Loads the worklet (once per context) and connects it to `source`. Rejects where AudioWorklet is missing or refused. */
  static async attach(context: AudioContext, source: AudioNode): Promise<PcmTap> {
    if (!context.audioWorklet || typeof AudioWorkletNode === "undefined") throw new Error("AudioWorklet indisponível");
    let loading = loaded.get(context);
    if (!loading) {
      loading = context.audioWorklet.addModule(pcmTapUrl);
      loaded.set(context, loading);
      loading.catch(() => loaded.delete(context));
    }
    await loading;
    // No outputs: the node is pulled by the graph without being connected to the speakers.
    const node = new AudioWorkletNode(context, "void-pcm-tap", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
    source.connect(node);
    return new PcmTap(node, source);
  }

  onFrame(listener: (frame: PcmFrame) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
    try { this.node.port.postMessage("close"); } catch { /* Gone. */ }
    try { this.source.disconnect(this.node); } catch { /* Already disconnected. */ }
    this.node.port.onmessage = null;
  }
}
