// Voice plan, Phase 4: the page's side of the owner's voice model (owner.worker.ts). One worker per page, started only
// when the flag "vozDoDono" is on and the person agreed: for enrolment, or to give each sentence a score. Injectable,
// so the tests answer without a model.

export interface OwnerJudge {
  /** The unit voiceprint (192 numbers) of 16 kHz audio, undefined under half a second, and the ms the model took. */
  voiceprint(audio: Float32Array): Promise<{ print: Float32Array | undefined; ms: number }>;
}
export type OwnerLoader = () => Promise<{ judge: OwnerJudge; ms: number }>;

let worker: Promise<{ judge: OwnerJudge; ms: number }> | undefined;

export function loadOwnerModel(): Promise<{ judge: OwnerJudge; ms: number }> {
  worker ??= new Promise((resolve, reject) => {
    const thread = new Worker(new URL("./owner.worker.ts", import.meta.url), { type: "module", name: "owner-voice" });
    const waiting = new Map<number, { resolve(value: { print: Float32Array | undefined; ms: number }): void; reject(error: Error): void }>();
    let next = 0;
    const judge: OwnerJudge = {
      voiceprint(audio) {
        const id = ++next;
        const copy = audio.slice();
        return new Promise((done, fail) => {
          waiting.set(id, { resolve: done, reject: fail });
          thread.postMessage({ type: "impressao", id, audio: copy }, [copy.buffer]);
        });
      },
    };
    thread.onmessage = ({ data }: MessageEvent<{ type: string; id?: number; print?: Float32Array; ms?: number; motivo?: string }>) => {
      if (data.type === "pronto") resolve({ judge, ms: data.ms ?? 0 });
      else if (data.type === "resultado" && data.id) {
        waiting.get(data.id)?.resolve({ print: data.print, ms: data.ms ?? 0 });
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
