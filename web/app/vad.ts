// Phase 2 of the voice plan: the neural VAD in the browser. onnxruntime-web (WebAssembly, one thread, no worker) runs
// Silero VAD on the PcmTap's frames. Everything is self-hosted under /models (CSP 'self'); nothing leaves the device.
// Loaded only when the "vad" flag is on (the default) and VOID opens a microphone of its own, once per page.
import { pcmFrame } from "../../src/web/voice-pcm.ts";
import { SileroVad, VadMachine, type OrtLike, type VadEvent, type VadOptions, vadDefaults } from "../../src/web/voice-vad.ts";
import type { PcmTap } from "./pcm-tap.ts";

/** What the runner needs from a model: one probability per frame, in order. SileroVad; a fake in the tests. */
export interface FrameScorer {
  probability(frame: Float32Array): Promise<number>;
  reset(): void;
}
export type VadLoader = () => Promise<{ vad: FrameScorer; ms: number }>;

export const sileroUrl = "/models/silero_vad_16k_op15.onnx";
/** onnxruntime-web's WebAssembly files, copied from node_modules by scripts/vendor-ort.mjs at build time. */
export const ortPath = "/models/ort/";

let model: Promise<{ vad: SileroVad; ms: number }> | undefined;

/** The model, loaded once. A failure is not kept: the next capture tries again. */
export function loadSilero(): Promise<{ vad: SileroVad; ms: number }> {
  model ??= (async () => {
    const started = performance.now();
    const ort = await import("onnxruntime-web/wasm");
    ort.env.wasm.wasmPaths = ortPath;
    // Threads need cross-origin isolation (SharedArrayBuffer), which the app does not have; the proxy would need a worker.
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    const response = await fetch(sileroUrl);
    if (!response.ok) throw new Error("modelo " + response.status);
    const vad = await SileroVad.load(ort as unknown as OrtLike, await response.arrayBuffer());
    return { vad, ms: Math.round(performance.now() - started) };
  })();
  model.catch(() => { model = undefined; });
  return model;
}

/** More frames than this waiting (about 0.3 s) and the oldest are dropped: the VAD never lags behind the room. */
const backlog = 10;
/** A frame without an answer for this long: the model is stuck, and a VAD that says nothing would leave VOID deaf. */
const stuckMs = 2_000;

/**
 * The VAD on one capture: each frame of the tap goes through the model in order, and the machine turns the
 * probabilities into events. Times are the page clock (performance.now) at which each frame arrived.
 */
export class VadRunner {
  readonly machine: VadMachine;
  private readonly queue: { samples: Float32Array; at: number }[] = [];
  private busy = false;
  private closed = false;
  private askedAt = 0;
  private readonly unsubscribe: () => void;
  /** Milliseconds each frame took in the model, since the last `takeTimes`. */
  private times: number[] = [];
  dropped = 0;

  constructor(private readonly vad: FrameScorer, tap: PcmTap, private readonly onEvent: (event: VadEvent) => void,
    options: VadOptions = vadDefaults,
    /** The model broke or stopped answering: the caller goes back to the volume alone. Called once. */
    private readonly onFail: (reason: string) => void = () => {}) {
    this.machine = new VadMachine(options);
    vad.reset();
    this.unsubscribe = tap.onFrame(({ samples }) => {
      if (samples.length !== pcmFrame) return;
      if (this.busy && performance.now() - this.askedAt > stuckMs) { this.fail("sem resposta"); return; }
      this.queue.push({ samples, at: performance.now() });
      if (this.queue.length > backlog) { this.queue.shift(); this.dropped++; }
      void this.drain();
    });
  }

  private async drain() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (!this.closed && this.queue.length) {
        const frame = this.queue.shift()!;
        const started = this.askedAt = performance.now();
        const prob = await this.vad.probability(frame.samples);
        if (this.closed) return;
        this.times.push(performance.now() - started);
        for (const event of this.machine.push(prob, frame.at)) this.onEvent(event);
      }
    } catch (error) {
      this.fail(error instanceof Error ? error.name + ": " + error.message : String(error));
    } finally { this.busy = false; }
  }

  private fail(reason: string) {
    if (this.closed) return;
    this.close();
    this.onFail(reason);
  }

  /** The median ms per frame since the last call, for the noise trace. */
  takeTimes(): number | undefined {
    if (!this.times.length) return undefined;
    const sorted = this.times.sort((a, b) => a - b);
    this.times = [];
    return sorted[sorted.length >> 1];
  }

  close() {
    this.closed = true;
    this.unsubscribe();
    this.queue.length = 0;
  }
}
