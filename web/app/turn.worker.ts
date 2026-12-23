// Voice plan, Phase 3: Smart Turn in a module worker, so the ~0.3 s of the model never stalls the page (the particle
// core, the recognizer's events). Loads onnxruntime-web and the model from this origin, once. Messages:
// { type: "carregar" } → { type: "pronto", ms } ; { type: "julgar", id, audio } → { type: "resultado", id, prob, ms }
// and { type: "erro", id?, motivo } on any failure. Nothing leaves the device.
import { type OrtLike } from "../../src/web/voice-vad.ts";
import { SmartTurn } from "../../src/web/voice-turn.ts";

export const smartTurnUrl = "/models/smart-turn-v3.2-cpu.onnx";

const scope = self as unknown as { postMessage(message: unknown): void; onmessage: ((event: MessageEvent) => void) | null };
let model: Promise<SmartTurn> | undefined;

function load() {
  model ??= (async () => {
    const ort = await import("onnxruntime-web/wasm");
    ort.env.wasm.wasmPaths = new URL("/models/ort/", location.origin).href;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    const response = await fetch(smartTurnUrl);
    if (!response.ok) throw new Error("modelo " + response.status);
    return SmartTurn.load(ort as unknown as OrtLike, await response.arrayBuffer());
  })();
  model.catch(() => { model = undefined; });
  return model;
}

scope.onmessage = async ({ data }: MessageEvent<{ type: string; id?: number; audio?: Float32Array }>) => {
  const started = performance.now();
  try {
    const turn = await load();
    if (data.type === "carregar") scope.postMessage({ type: "pronto", ms: Math.round(performance.now() - started) });
    else if (data.type === "julgar" && data.audio) {
      const begun = performance.now();
      const prob = await turn.complete(data.audio);
      scope.postMessage({ type: "resultado", id: data.id, prob, ms: Math.round(performance.now() - begun) });
    }
  } catch (error) {
    scope.postMessage({ type: "erro", id: data.id, motivo: error instanceof Error ? error.name + ": " + error.message : String(error) });
  }
};
