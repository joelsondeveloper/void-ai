// Voice plan, Phase 3: the page's side of Smart Turn (turn.worker.ts). One worker per page, started when the flag
// fimDeTurno opens a capture; each question carries the turn's audio (16 kHz, at most the last 8 s) and gets the
// probability that the person finished. Injectable, so the tests answer without a model.

export interface TurnJudge {
  /** The probability (0 to 1) that the turn is complete, and the ms the model took. */
  judge(audio: Float32Array): Promise<{ prob: number; ms: number }>;
}
export type TurnLoader = () => Promise<{ judge: TurnJudge; ms: number }>;

let worker: Promise<{ judge: TurnJudge; ms: number }> | undefined;

export function loadSmartTurn(): Promise<{ judge: TurnJudge; ms: number }> {
  worker ??= new Promise((resolve, reject) => {
    const thread = new Worker(new URL("./turn.worker.ts", import.meta.url), { type: "module", name: "smart-turn" });
    const waiting = new Map<number, { resolve(value: { prob: number; ms: number }): void; reject(error: Error): void }>();
    let next = 0;
    const judge: TurnJudge = {
      judge(audio) {
        const id = ++next;
        return new Promise((done, fail) => {
          waiting.set(id, { resolve: done, reject: fail });
          thread.postMessage({ type: "julgar", id, audio }, [audio.buffer]);
        });
      },
    };
    thread.onmessage = ({ data }: MessageEvent<{ type: string; id?: number; prob?: number; ms?: number; motivo?: string }>) => {
      if (data.type === "pronto") resolve({ judge, ms: data.ms ?? 0 });
      else if (data.type === "resultado" && data.id) {
        waiting.get(data.id)?.resolve({ prob: data.prob ?? 0, ms: data.ms ?? 0 });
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
