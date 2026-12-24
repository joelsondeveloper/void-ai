// Voice plan, Phase 5: the page's side of the acoustic wake word (wake.worker.ts). One worker per page, started only
// when the flag "wakeAcustico" opens a capture. Injectable, so the tests answer without the models.

export interface WakeJudge {
  /** One 120 ms step over the newest 1.08 s (16 kHz): the probability of "void" once 1.44 s are in, and the ms. */
  step(window: Float32Array): Promise<{ prob: number | undefined; ms: number }>;
  /** A new sentence: forget the steps before it. */
  reset(): void;
}
export type WakeLoader = () => Promise<{ judge: WakeJudge; ms: number }>;

let worker: Promise<{ judge: WakeJudge; ms: number }> | undefined;

export function loadWakeModel(): Promise<{ judge: WakeJudge; ms: number }> {
  worker ??= new Promise((resolve, reject) => {
    const thread = new Worker(new URL("./wake.worker.ts", import.meta.url), { type: "module", name: "wake-word" });
    const waiting = new Map<number, { resolve(value: { prob: number | undefined; ms: number }): void; reject(error: Error): void }>();
    let next = 0;
    const judge: WakeJudge = {
      step(window) {
        const id = ++next;
        const copy = window.slice();
        return new Promise((done, fail) => {
          waiting.set(id, { resolve: done, reject: fail });
          thread.postMessage({ type: "passo", id, audio: copy }, [copy.buffer]);
        });
      },
      reset() { thread.postMessage({ type: "zerar" }); },
    };
    thread.onmessage = ({ data }: MessageEvent<{ type: string; id?: number; prob?: number; ms?: number; motivo?: string }>) => {
      if (data.type === "pronto") resolve({ judge, ms: data.ms ?? 0 });
      else if (data.type === "resultado" && data.id) {
        waiting.get(data.id)?.resolve({ prob: data.prob, ms: data.ms ?? 0 });
        waiting.delete(data.id);
      } else if (data.type === "erro") {
        const error = new Error(data.motivo ?? "erro no modelo");
        if (data.id) { waiting.get(data.id)?.reject(error); waiting.delete(data.id); } else { thread.terminate(); reject(error); }
      }
    };
    thread.onerror = (event) => { event.preventDefault(); thread.terminate(); reject(new Error("worker: " + (event.message || "falhou"))); };
    thread.postMessage({ type: "carregar" });
  });
  worker.catch(() => { worker = undefined; });
  return worker;
}
