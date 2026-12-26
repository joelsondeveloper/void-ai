// Voice plan, Phase 4: the page's side of the owner's voice model (owner.worker.ts). One worker per page, started only
// when the flag "vozDoDono" is on and the person agreed: for enrolment, or to give each sentence a score. Let go while
// nobody speaks (model-worker.ts). Injectable, so the tests answer without a model.
import { ModelWorker } from "./model-worker.ts";

export interface OwnerJudge {
  /** The unit voiceprint (192 numbers) of 16 kHz audio, undefined under half a second, and the ms the model took. */
  voiceprint(audio: Float32Array): Promise<{ print: Float32Array | undefined; ms: number }>;
  /** Brings the model back into memory, when it was let go: called as someone starts to speak. */
  warm?(): void;
}
export type OwnerLoader = () => Promise<{ judge: OwnerJudge; ms: number }>;

let model: ModelWorker<{ type: string; print?: Float32Array; ms?: number }> | undefined;

export async function loadOwnerModel(): Promise<{ judge: OwnerJudge; ms: number }> {
  const owner = model ??= new ModelWorker(() => new Worker(new URL("./owner.worker.ts", import.meta.url), { type: "module", name: "owner-voice" }));
  const ms = await owner.load();
  return { ms, judge: {
    warm: () => { owner.load().catch(() => {}); },
    async voiceprint(audio) {
      const answer = await owner.ask({ type: "impressao" }, audio.slice());
      return { print: answer.print, ms: answer.ms ?? 0 };
    },
  } };
}
