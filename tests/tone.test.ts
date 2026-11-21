import assert from "node:assert/strict";
import test from "node:test";
import { draftWithoutTone, extractTone } from "../src/conversation/tone.js";

test("extractTone reads the first marker, removes every marker and keeps the text", () => {
  assert.deepEqual(extractTone("[tom:animado] Aí sim!"), { text: "Aí sim!", tone: "animado" });
  assert.deepEqual(extractTone("[Tom: Sério]\nQue pena."), { text: "Que pena.", tone: "serio" });
  assert.deepEqual(extractTone("[tom=calmo] Respira. [tom:neutro]"), { text: "Respira.", tone: "calmo" });
  assert.deepEqual(extractTone("Sem marcador."), { text: "Sem marcador." });
  assert.deepEqual(extractTone("[tom:bravo] Oi."), { text: "[tom:bravo] Oi." }, "an unknown tone stays text: nothing is guessed");
  assert.deepEqual(extractTone("Veja [1] e [2]."), { text: "Veja [1] e [2]." }, "citations are not markers");
});

test("draftWithoutTone hides a marker that is still arriving", () => {
  for (const partial of ["[", " [t", "[to", "[tom", "[tom:", "[tom:ani", "[tom: se"]) assert.equal(draftWithoutTone(partial), "", partial);
  assert.equal(draftWithoutTone("[tom:animado] Aí"), "Aí");
  assert.equal(draftWithoutTone("[1] Fonte"), "[1] Fonte");
  assert.equal(draftWithoutTone("Oi"), "Oi");
});
