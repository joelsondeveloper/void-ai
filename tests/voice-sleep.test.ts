import assert from "node:assert/strict";
import { test } from "node:test";
import { sleepRequest } from "../src/web/voice-sleep.js";

test("a phrase that only asks VOID to sleep is answered by the page", () => {
  for (const text of ["dorme", "Dorme.", "void, dorme", "Vóide, pode dormir", "pode dormir agora", "vai dormir", "volta a dormir", "pode voltar a dormir",
    "agora durma, por favor", "tá bom, pode descansar", "valeu void, pode dormir", "modo dormir", "entra em modo de descanso", "você pode dormir"]) {
    assert.equal(sleepRequest(text), true, text);
  }
});

test("anything else stays with the model: the person's sleep, the PC's, a denial or a longer request", () => {
  for (const text of ["", "eu vou dormir", "não dorme", "não vai dormir", "quantas horas devo dormir", "põe o pc para dormir", "dorme o pc", "suspende o pc",
    "toca uma música para dormir", "me acorda às sete e pode dormir", "o que é dormir", "você dorme?".replace("?", " bem"), "boa noite", "a pode"]) {
    assert.equal(sleepRequest(text), false, text);
  }
});
