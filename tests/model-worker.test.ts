import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { ModelAwayError, ModelWorker } from "../web/app/model-worker.js";

/** A worker that answers like turn.worker.ts, and says when it was ended. */
class Fake {
  static made: Fake[] = [];
  static broken = false;
  static slow = false;
  ended = false;
  onmessage: ((event: { data: Record<string, unknown> }) => void) | null = null;
  onerror: unknown = null;
  constructor() { Fake.made.push(this); }
  postMessage(message: { type: string; id?: number }) {
    queueMicrotask(() => {
      if (this.ended) return;
      if (Fake.broken) this.onmessage?.({ data: { type: "erro", id: message.id, motivo: "modelo 503" } });
      else if (message.type === "carregar") this.onmessage?.({ data: { type: "pronto", ms: 400 } });
      else if (!Fake.slow) this.onmessage?.({ data: { type: "resultado", id: message.id, prob: 0.9, ms: 300 } });
    });
  }
  terminate() { this.ended = true; }
}
const model = () => {
  Fake.made = []; Fake.broken = Fake.slow = false;
  return new ModelWorker<{ type: string; prob?: number; ms?: number }>(() => new Fake() as unknown as Worker, 1_000);
};
const audio = () => new Float32Array(4);

test("a voice model leaves the memory when nobody speaks, and the next question brings it back", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const turn = model();
  assert.equal(await turn.load(), 400);
  t.mock.timers.tick(900);
  assert.equal((await turn.ask({ type: "julgar" }, audio())).prob, 0.9);
  t.mock.timers.tick(900);
  assert.equal(turn.loaded, true, "each question starts the countdown again");
  t.mock.timers.tick(200);
  assert.equal(turn.loaded, false);
  assert.equal(Fake.made[0]!.ended, true);
  const answers = await Promise.all([turn.ask({ type: "julgar" }, audio()), turn.ask({ type: "julgar" }, audio())]);
  assert.deepEqual(answers.map(({ prob }) => prob), [0.9, 0.9]);
  assert.equal(Fake.made.length, 2, "one worker for both");
});

test("a question on its way keeps the model in memory", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const turn = model();
  await turn.load();
  Fake.slow = true;
  const question = turn.ask({ type: "julgar" }, audio());
  await setImmediate();
  t.mock.timers.tick(1_500);
  assert.equal(turn.loaded, true);
  Fake.made[0]!.onmessage?.({ data: { type: "resultado", id: 1, prob: 0.2 } });
  assert.equal((await question).prob, 0.2);
});

test("a model that never loaded fails as before; one that only could not come back is worth trying again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const turn = model();
  Fake.broken = true;
  await assert.rejects(turn.load(), (error: Error) => !(error instanceof ModelAwayError) && error.message === "modelo 503");
  Fake.broken = false;
  await turn.load();
  t.mock.timers.tick(1_000);
  Fake.broken = true;
  await assert.rejects(turn.ask({ type: "julgar" }, audio()), ModelAwayError);
  Fake.broken = false;
  assert.equal((await turn.ask({ type: "julgar" }, audio())).prob, 0.9);
});
