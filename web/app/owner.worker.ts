// Voice plan, Phase 4: CAM++ in a module worker, so the ~0.5 s of a voiceprint never stalls the page. Loads
// onnxruntime-web and the model from this origin, once, only after the person agreed (owner-voice.tsx) and the flag is on.
// Messages: { type: "carregar" } → { type: "pronto", ms }; { type: "impressao", id, audio } → { type: "resultado", id,
// print, ms } (print absent for audio under half a second); { type: "erro", id?, motivo } on any failure. The audio
// stays in this tab and is dropped after each voiceprint.
import { OwnerModel } from "../../src/web/voice-owner.ts";
import type { OrtLike } from "../../src/web/voice-vad.ts";

export const ownerModelUrl = "/models/campplus-zh-en-advanced.onnx";

const scope = self as unknown as { postMessage(message: unknown): void; onmessage: ((event: MessageEvent) => void) | null };
let model: Promise<OwnerModel> | undefined;

function load() {
  model ??= (async () => {
    const ort = await import("onnxruntime-web/wasm");
    ort.env.wasm.wasmPaths = new URL("/models/ort/", location.origin).href;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    const response = await fetch(ownerModelUrl);
    if (!response.ok) throw new Error("modelo " + response.status);
    return OwnerModel.load(ort as unknown as OrtLike, await response.arrayBuffer());
  })();
  model.catch(() => { model = undefined; });
  return model;
}

scope.onmessage = async ({ data }: MessageEvent<{ type: string; id?: number; audio?: Float32Array }>) => {
  const started = performance.now();
  try {
    const owner = await load();
    if (data.type === "carregar") scope.postMessage({ type: "pronto", ms: Math.round(performance.now() - started) });
    else if (data.type === "impressao" && data.audio) {
      const begun = performance.now();
      const print = await owner.voiceprint(data.audio);
      scope.postMessage({ type: "resultado", id: data.id, print, ms: Math.round(performance.now() - begun) });
    }
  } catch (error) {
    scope.postMessage({ type: "erro", id: data.id, motivo: error instanceof Error ? error.name + ": " + error.message : String(error) });
  }
};
