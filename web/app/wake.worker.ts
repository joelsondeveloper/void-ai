// Voice plan, Phase 5: the acoustic wake word in a module worker (Hey Buddy's three models, ~3.5 MB with the "void"
// head), so its ~50–150 ms per 120 ms step never stalls the page. Steps run one at a time, in the order they came, so
// the 1.44 s the head hears are contiguous. Messages:
// { type: "carregar" } → { type: "pronto", ms } ; { type: "passo", id, audio } → { type: "resultado", id, prob?, ms } ;
// { type: "zerar" } (a new sentence) ; { type: "erro", id?, motivo } on any failure. Nothing leaves the device.
import { type OrtLike } from "../../src/web/voice-vad.ts";
import { WakeWord } from "../../src/web/voice-wake.ts";

export const wakeModelUrls = {
  mel: "/models/wake-mel-spectrogram.onnx",
  embedding: "/models/wake-speech-embedding.onnx",
  head: "/models/void-wakeword.onnx",
};

const scope = self as unknown as { postMessage(message: unknown): void; onmessage: ((event: MessageEvent) => void) | null };
let model: Promise<WakeWord> | undefined;
let queue: Promise<unknown> = Promise.resolve();

async function fetchModel(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(url.endsWith("void-wakeword.onnx") && response.status === 404
    ? "o modelo “void” ainda não foi treinado (scripts/wakeword/)" : "modelo " + response.status + " em " + url);
  return response.arrayBuffer();
}

function load() {
  model ??= (async () => {
    const ort = await import("onnxruntime-web/wasm");
    ort.env.wasm.wasmPaths = new URL("/models/ort/", location.origin).href;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    const [mel, embedding, head] = await Promise.all([wakeModelUrls.mel, wakeModelUrls.embedding, wakeModelUrls.head].map(fetchModel));
    return WakeWord.load(ort as unknown as OrtLike, { mel: mel!, embedding: embedding!, head: head! });
  })();
  model.catch(() => { model = undefined; });
  return model;
}

scope.onmessage = ({ data }: MessageEvent<{ type: string; id?: number; audio?: Float32Array }>) => {
  queue = queue.then(async () => {
    const started = performance.now();
    try {
      const wake = await load();
      if (data.type === "carregar") scope.postMessage({ type: "pronto", ms: Math.round(performance.now() - started) });
      else if (data.type === "zerar") wake.reset();
      else if (data.type === "passo" && data.audio) {
        const begun = performance.now();
        const prob = await wake.step(data.audio);
        scope.postMessage({ type: "resultado", id: data.id, prob, ms: Math.round(performance.now() - begun) });
      }
    } catch (error) {
      scope.postMessage({ type: "erro", id: data.id, motivo: error instanceof Error ? error.name + ": " + error.message : String(error) });
    }
  });
};
