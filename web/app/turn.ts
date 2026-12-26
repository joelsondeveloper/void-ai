// Voice plan, Phase 3: the page's side of Smart Turn (turn.worker.ts). One worker per page, started when the flag
// fimDeTurno opens a capture and let go while nobody speaks (model-worker.ts); each question carries the turn's audio
// (16 kHz, at most the last 8 s) and gets the probability that the person finished. Injectable, so the tests answer
// without a model.
import { ModelWorker } from "./model-worker.ts";

export interface TurnJudge {
  /** The probability (0 to 1) that the turn is complete, and the ms the model took. */
  judge(audio: Float32Array): Promise<{ prob: number; ms: number }>;
  /** Someone started to speak: have the model in memory by the end of the sentence. */
  warm?(): void;
}
export type TurnLoader = () => Promise<{ judge: TurnJudge; ms: number }>;

let model: ModelWorker<{ type: string; prob?: number; ms?: number }> | undefined;

export async function loadSmartTurn(): Promise<{ judge: TurnJudge; ms: number }> {
  const turn = model ??= new ModelWorker(() => new Worker(new URL("./turn.worker.ts", import.meta.url), { type: "module", name: "smart-turn" }));
  const ms = await turn.load();
  return { ms, judge: {
    async judge(audio) {
      const answer = await turn.ask({ type: "julgar" }, audio);
      return { prob: answer.prob ?? 0, ms: answer.ms ?? 0 };
    },
    warm() { turn.load().catch(() => { /* The question itself tells. */ }); },
  } };
}
