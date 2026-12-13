import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyCorrections, bargeVerdict, defaultWakeWords, finalWaitMs, listeningConfiguration, matchWake, NoiseGate, parseCorrections,
  parseWakeMode, parseWakeWords, pauseFor, utteranceShape, vocabulary, biasPhrases, vocabularyBoost, wakeBoost,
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

test("the wake word is refused inside other words, and weak forms are refused in the middle, in both modes", () => {
  const refused = [
    "avoid", "avoid isso", "a gente quer avoid isso", "devoide", "voidance", "fala sério", "ei você", "oi tudo bem",
    "boiada no pasto", "ok vamos", "", "   ", "e aí", "voiture", "o boi do pasto", "eu vi um boi", "vamos de voy",
    "o boid voou", "esse voi aí", "isso é voyd",
  ];
  for (const mode of ["anywhere", "start"] as const) {
    for (const text of refused) assert.equal(matchWake(text, undefined, mode), null, mode + " refused: " + text);
  }
});

test("anywhere (the default): a strong form in the middle of a sentence wakes and the whole sentence is sent", () => {
  const inside = [
    "você poderia me ajudar num projeto void", "projeto void", "me ajuda void", "o void do TypeScript é estranho",
    "eu falei void ontem", "retorna void", "a função void",
  ];
  for (const text of inside) {
    const match = matchWake(text);
    assert.ok(match, "anywhere accepted: " + text);
    assert.equal(match.position, "inside");
    assert.equal(match.command, text.trim(), "the whole sentence, wake word included: " + text);
  }
  // At the start the wake word is still dropped, in both modes.
  for (const mode of ["anywhere", "start"] as const) {
    assert.deepEqual(matchWake("void", undefined, mode), { command: "", wake: "void", greeting: null, position: "start" });
    assert.equal(matchWake("ei void, conta uma piada", undefined, mode)?.command, "conta uma piada");
    assert.equal(matchWake("boi, que horas são", undefined, mode)?.command, "que horas são", "a weak form at the start still wakes");
  }
  assert.equal(matchWake("ei void me ajuda num projeto void")?.command, "me ajuda num projeto void", "the start rule wins");
});

test("start: a wake word in the middle of a sentence never wakes", () => {
  for (const text of ["você poderia me ajudar num projeto void", "projeto void", "me ajuda void", "o void do TypeScript é estranho"]) {
    assert.equal(matchWake(text, undefined, "start"), null, "start refused: " + text);
  }
});

test("VOID_WAKE_MODE: anywhere by default, start only when asked; custom strong words wake anywhere", () => {
  assert.equal(parseWakeMode(undefined), "anywhere");
  assert.equal(parseWakeMode(""), "anywhere");
  assert.equal(parseWakeMode("START"), "start");
  assert.equal(parseWakeMode("qualquer"), "anywhere");
  assert.equal(listeningConfiguration({}).wakeMode, "anywhere");
  assert.equal(listeningConfiguration({ VOID_WAKE_MODE: "start" }).wakeMode, "start");
  assert.equal(matchWake("me chama o jarvis", parseWakeWords("jarvis"))?.command, "me chama o jarvis");
  assert.equal(matchWake("o boi do pasto", parseWakeWords("void,boi")), null, "boi stays weak in a custom list");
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

// Barge-in commits only on what would be sent as a message, and never on VOID's own voice coming back.
test("barge-in: words commit; noise, nothing, the wake word alone and VOID's own echo do not", () => {
  const speaking = ["Era uma vez um castelo muito antigo no alto da montanha.", "Vou te contar uma história para dormir."];
  const commit = ["para, já entendi", "espera", "Void, para com isso", "muda de assunto", "chega"];
  for (const text of commit) assert.deepEqual(bargeVerdict(text, speaking), { commit: true }, text);
  const refused: [string, string][] = [
    ["", "sem palavras"], ["   ", "sem palavras"], ["...", "sem palavras"],
    ["hum", "ruído"], ["é... ahn... hmm", "ruído"], ["a", "ruído"],
    ["void", "wake"], ["ei vóide", "wake"],
    // The echo: what VOID says now or said just before, heard back, accents and case aside.
    ["era uma vez um CASTELO", "eco"], ["castelo muito antigo", "eco"], ["história pra dormir", "eco"],
    ["vou te contar uma historia", "eco"], ["no alto da montanha", "eco"],
  ];
  for (const [text, reason] of refused) assert.deepEqual(bargeVerdict(text, speaking), { commit: false, reason }, text);
  // A few of VOID's words inside a real request are not an echo.
  assert.deepEqual(bargeVerdict("para, me conta outra coisa", speaking), { commit: true });
  assert.deepEqual(bargeVerdict("castelo", []), { commit: true }, "nothing being spoken: no echo to compare with");
  // The configured wake words count, and only as the whole utterance.
  assert.deepEqual(bargeVerdict("jarvis", [], parseWakeWords("jarvis")), { commit: false, reason: "wake" });
  assert.deepEqual(bargeVerdict("void", [], parseWakeWords("jarvis")), { commit: true });
});

test("VOID_BARGE_CONFIRM_MS: how long a duck waits for words, 1.5 s by default, bounded", () => {
  assert.equal(listeningConfiguration({}).bargeConfirmMs, 1_500);
  assert.equal(listeningConfiguration({ VOID_BARGE_CONFIRM_MS: "2500" }).bargeConfirmMs, 2_500);
  for (const raw of ["0", "100", "99999", "abc", "1.5"]) assert.equal(listeningConfiguration({ VOID_BARGE_CONFIRM_MS: raw }).bargeConfirmMs, 1_500, raw);
});

test("the spelled-out forms of void wake only at the start; everyday words never wake", () => {
  for (const [text, command] of [["vóide, abre o uso", "abre o uso"], ["voide que horas são", "que horas são"], ["vói, tudo bem?", "tudo bem?"], ["ei vóide", ""]] as const) {
    assert.equal(matchWake(text)?.command, command, text);
  }
  for (const text of ["vou lá", "o lava", "vou lavar a louça", "voltei", "vou", "vô", "vô, tudo bem?", "a voz",
    "me explica o vóide", "isso é do voide", "e vói"]) {
    assert.equal(matchWake(text), null, text);
    assert.equal(matchWake(text, defaultWakeWords, "start"), null, text);
  }
});

test("the phrase hints give the wake word a stronger boost, within the spec's range", () => {
  const hints = biasPhrases();
  assert.deepEqual(hints.find(({ phrase }) => phrase === "Void"), { phrase: "Void", boost: wakeBoost });
  assert.ok(wakeBoost > vocabularyBoost && wakeBoost <= 10);
  assert.ok(hints.filter(({ phrase }) => phrase !== "Void").every(({ boost }) => boost === vocabularyBoost));
});
