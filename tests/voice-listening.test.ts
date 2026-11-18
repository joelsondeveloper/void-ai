import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyCorrections, defaultWakeWords, finalWaitMs, listeningConfiguration, matchWake, NoiseGate, parseCorrections,
  parseWakeWords, pauseFor, utteranceShape, vocabulary,
} from "../src/web/voice-listening.js";

test("the wake word is accepted in its pt-BR variants, alone, with greetings, and the rest stays the command", () => {
  const accepted: [string, string][] = [
    ["void", ""], ["Void, abra configurações", "abra configurações"], ["VOID abre o uso", "abre o uso"],
    ["voide qual é a boa", "qual é a boa"], ["vóide, tudo bem?", "tudo bem?"], ["voy mostra a memória", "mostra a memória"],
    ["voyd pesquisa o clima", "pesquisa o clima"], ["boid abre o workspace", "abre o workspace"], ["boide oi", "oi"],
    ["boi, que horas são", "que horas são"], ["voi fecha isso", "fecha isso"],
    ["ei void, conta uma novidade", "conta uma novidade"], ["oi void", ""], ["Fala, Void! Beleza?", "Beleza?"],
    ["e aí void tudo certo", "tudo certo"], ["E aí, vóide", ""], ["ok void abre as pesquisas", "abre as pesquisas"],
    ["  ...void: diga olá", "diga olá"], ["olá voide", ""],
  ];
  for (const [text, command] of accepted) {
    const match = matchWake(text);
    assert.ok(match, "accepted: " + text);
    assert.equal(match.command, command, text);
  }
  assert.equal(matchWake("ei void, oi")?.greeting, "ei");
  assert.equal(matchWake("Vóide abre")?.wake, "Vóide");
});

test("the wake word is refused inside other words and in the middle of ordinary sentences", () => {
  const refused = [
    "avoid", "a gente quer avoid isso", "devoide", "voidance", "o void do TypeScript é estranho",
    "eu falei void ontem", "retorna void", "fala sério", "ei você", "oi tudo bem", "boiada no pasto", "ok vamos",
    "a função void", "", "   ", "e aí", "voiture",
  ];
  for (const text of refused) assert.equal(matchWake(text), null, "refused: " + text);
});

test("VOID_WAKE_WORDS replaces the list; empty or malformed keeps the defaults", () => {
  assert.deepEqual(parseWakeWords("void, jarvis ,  ,hey void"), ["void", "jarvis", "hey void"]);
  assert.deepEqual(parseWakeWords(""), [...defaultWakeWords]);
  assert.deepEqual(parseWakeWords(" , ,"), [...defaultWakeWords]);
  assert.deepEqual(parseWakeWords(undefined), [...defaultWakeWords]);
  const custom = parseWakeWords("jarvis");
  assert.equal(matchWake("jarvis abre", custom)?.command, "abre");
  assert.equal(matchWake("void abre", custom), null, "the configured list replaces the defaults");
  assert.equal(matchWake("hey void abre", parseWakeWords("hey void"))?.command, "abre");
  assert.equal(parseWakeWords(Array.from({ length: 40 }, (_, i) => "w" + i).join(",")).length, 32);
});

test("post-recognition corrections fix configured names only, never common words", () => {
  assert.equal(applyCorrections("abre o uor space agora"), "abre o workspace agora");
  assert.equal(applyCorrections("Projeto em Next JS com Type Script"), "Projeto em Next.js com TypeScript");
  assert.equal(applyCorrections("usa a eleven labs e o open router"), "usa a ElevenLabs e o OpenRouter");
  assert.equal(applyCorrections("pesquisa no tavili"), "pesquisa no Tavily");
  for (const text of ["o trabalho de casa", "space", "uor", "o espaço de trabalho", "eu quero um remix", "next", "flor", "arte"]) {
    assert.equal(applyCorrections(text), text, "unchanged: " + text);
  }
  assert.equal(applyCorrections("next, js"), "next, js", "a sequence split by punctuation is not one name");
  const custom = parseCorrections("mei va=Meiva Co;malformado;a=b=c;vois=Void");
  assert.equal(applyCorrections("a mei va e o vois", custom), "a Meiva Co e o Void");
  assert.equal(applyCorrections("uor space", custom), "workspace", "defaults stay");
});

test("vocabulary hints include the product names and the panels", () => {
  for (const name of ["Void", "workspace", "Meiva", "Florarte", "Remix", "Next.js", "Tavily", "ElevenLabs", "OpenRouter", "Configurações", "Pesquisas"]) {
    assert.ok(vocabulary.includes(name), name);
  }
});

test("the noise gate learns the room: a fan above the old fixed 0.015 is background, speech above it is not", () => {
  const gate = new NoiseGate();
  let t = 0;
  const frame = (rms: number) => { const loud = gate.observe(rms, t); t += 40; return loud; };
  assert.equal(frame(0.1), true, "speech right after the click counts, before the room is known");
  while (t < 400) frame(0.02);
  assert.ok(gate.threshold <= 0.015, "while measuring, never stricter than the old fixed threshold");
  while (t < 1_600) frame(0.02);
  assert.ok(gate.threshold > 0.03, "threshold above the fan: " + gate.threshold);
  assert.equal(frame(0.021), false, "the fan is background");
  assert.equal(frame(0.08), true, "speech over the fan is speech");
  assert.equal(frame(0.02), false);
});

test("the noise gate keeps a floor in a quiet room and learns a noise that starts later", () => {
  const gate = new NoiseGate();
  let t = 0;
  const frame = (rms: number) => { const loud = gate.observe(rms, t); t += 40; return loud; };
  while (t < 1_600) frame(0);
  assert.equal(gate.threshold, 0.006, "minimum threshold in silence");
  assert.equal(frame(0.01), true, "quiet speech in a silent room counts");
  // A fan switched on: loud at first, then learned within about 20 seconds.
  let loud = 0;
  for (let i = 0; i < 500; i++) loud += Number(frame(0.03));
  assert.equal(frame(0.03), false, "the new background is learned");
  assert.ok(loud < 500, "not loud forever");
});

test("the pause adapts to how finished the sentence sounds and never exceeds the ceiling", () => {
  for (const text of ["quero saber o clima e", "abre isso mas", "faz então", "eu acho que", "tipo", "vou pra", "a lista de"]) {
    assert.equal(utteranceShape(text, true), "incomplete", text);
    assert.equal(pauseFor(utteranceShape(text, true), 2_000), 2_000);
  }
  assert.equal(utteranceShape("abre as configurações", false), "complete");
  assert.equal(utteranceShape("conta uma piada", true), "complete");
  assert.equal(utteranceShape("conta uma piada", false), "neutral");
  assert.equal(utteranceShape("", false), "neutral");
  assert.equal(pauseFor("complete", 2_000), 800);
  assert.equal(pauseFor("neutral", 2_000), 1_300);
  assert.equal(pauseFor("complete", 500), 450);
  assert.equal(pauseFor("neutral", 500), 500, "capped by the ceiling");
  assert.ok(pauseFor("complete", 4_000) < pauseFor("neutral", 4_000) && pauseFor("neutral", 4_000) < pauseFor("incomplete", 4_000));
  assert.ok(finalWaitMs(true) > finalWaitMs(false));
});

test("listening configuration from the environment: barge-in on by default, debug only with 1", () => {
  const defaults = listeningConfiguration({});
  assert.equal(defaults.bargeIn, true);
  assert.equal(defaults.debug, false);
  assert.deepEqual(defaults.wakeWords, [...defaultWakeWords]);
  const custom = listeningConfiguration({ VOID_BARGE_IN: "off", VOID_DEBUG_VOICE: "1", VOID_WAKE_WORDS: "void,jarvis", VOID_VOICE_CORRECTIONS: "x y=Z" });
  assert.equal(custom.bargeIn, false);
  assert.equal(custom.debug, true);
  assert.deepEqual(custom.wakeWords, ["void", "jarvis"]);
  assert.ok(custom.corrections.some(([from, to]) => from === "x y" && to === "Z"));
  assert.equal(listeningConfiguration({ VOID_BARGE_IN: "on" }).bargeIn, true);
  assert.equal(listeningConfiguration({ VOID_DEBUG_VOICE: "true" }).debug, false);
});
