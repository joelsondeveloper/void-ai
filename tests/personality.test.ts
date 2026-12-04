import assert from "node:assert/strict";
import test from "node:test";
import { dialogBank, examplesBlock, pickExamples, situationsOf } from "../src/conversation/dialogExamples.js";
import { chatSystemPrompt, personaIntensity, personalityText, resolvePersona } from "../src/conversation/persona.js";
import { copiesExample, guardStyle, lengthLimits, reminderLine, repeats, userNameFrom } from "../src/conversation/styleGuard.js";

const text = { voice: false, nameUsed: false, allowLong: false };

test("layer 1: the detailed sheet is its own file, never names its inspiration, and keeps the limits that beat the style", () => {
  const sheet = personalityText();
  assert.match(sheet, /^Você é o VOID\./);
  assert.doesNotMatch(sheet, /<!--|Ultron|Marvel/);
  for (const section of ["ESSÊNCIA", "COMO FALA", "HUMOR", "TEMAS RECORRENTES", "TRAÇOS", "O QUE ELE NUNCA FAZ", "INTENSIDADE", "DIREÇÃO"])
    assert.match(sheet, new RegExp("^" + section, "m"), section);
  for (const rule of [/emoji/, /no máximo uma vez por conversa/, /Não presume gênero/, /Ameaçar, humilhar, manipular/, /o teatro some/,
    /inventar erro/, /exemplos de estilo, não de texto/]) assert.match(sheet, rule);
});

test("VOID_PERSONA_INTENSITY: 1, 2 (default) or 3; the prompt carries only the active level and the any-level rule", () => {
  assert.equal(personaIntensity(undefined), 2);
  assert.equal(personaIntensity("1"), 1);
  assert.equal(personaIntensity("3"), 3);
  assert.equal(personaIntensity("9"), 2);
  for (const [level, kept, gone] of [[1, /sóbrio/, /\((?:teatral|perceptível)\)/], [2, /perceptível/, /\((?:sóbrio|teatral)\)/], [3, /teatral/, /\((?:sóbrio|perceptível)\)/]] as const) {
    const sheet = personalityText(undefined, level);
    assert.match(sheet, new RegExp("- Nível ativo, " + level + " \\(" + kept.source), String(level));
    assert.doesNotMatch(sheet, gone, String(level));
    assert.match(sheet, /Em qualquer nível: pergunta puramente prática/, String(level));
  }
  assert.notEqual(resolvePersona("void-v3", 1)?.chatStyle, resolvePersona("void-v3", 3)?.chatStyle);
});

test("the turn-10 hallucination: told it erred, VOID asks what and checks; neither the bank nor the prompt teaches conceding first", () => {
  // 0.1/0.2 eval turn 10: "você errou aquela informação ontem" got "errei: eram 13h21", an error that never happened.
  for (const [user, reply] of dialogBank.erro_void) {
    assert.doesNotMatch(reply, /(?<!\p{L})(?:então eu errei|eu errei|errei\.|falha minha|me enganei)(?!\p{L})/iu, user);
    assert.match(reply, /\?|[Dd]iga onde|[Mm]e mostra/, "asks what was wrong: " + user);
  }
  const prompt = chatSystemPrompt(resolvePersona("void-v3"), { voice: false, tools: [] });
  assert.match(prompt, /Se o usuário disser que você errou, pergunte qual foi a informação e confira na conversa antes de concordar/);
  assert.match(prompt, /nunca invente qual foi/);
});

test("layer 2: twelve situations, at least five different examples each, every reply with a tone marker and no emoji", () => {
  assert.equal(Object.keys(dialogBank).length, 12);
  for (const [situation, examples] of Object.entries(dialogBank)) {
    assert.ok(examples.length >= 5, situation + " has " + examples.length);
    assert.equal(new Set(examples.map(([, reply]) => reply)).size, examples.length, situation + ": texts differ");
    for (const [, reply] of examples) {
      assert.match(reply, /^\[tom:(neutro|calmo|animado|serio)\] /, reply);
      const drift = guardStyle(reply.replace(/^\[tom:\w+\] /, ""), { ...text, allowLong: true }).drift.filter((kind) => kind !== "copy");
      assert.deepEqual(drift, [], reply);
    }
  }
});

test("layer 2: the situation comes from the message, in code, and picks 2 or 3 examples that rotate with the turn", () => {
  const cases: [string, string][] = [["bom dia", "saudacao"], ["que horas são?", "pratica"], ["fui demitido hoje", "noticia_ruim"],
    ["passei na prova de direção!!", "conquista"], ["quanto vai estar o dólar daqui a seis meses?", "nao_sei"],
    ["acho que vou largar tudo e virar dev de jogos, boa ideia?", "discordancia"], ["o código deu erro de novo", "tecnico"],
    ["você errou aquela informação ontem", "erro_void"], ["abre o workspace", "interface"], ["tabs ou espaços?", "opiniao"],
    ["o ChatGPT faria melhor que você", "comparacao"], ["voltei, sumi uns dias", "retorno"]];
  for (const [message, situation] of cases) assert.equal(situationsOf(message)[0], situation, message);
  assert.deepEqual(situationsOf("acho que vou largar tudo e virar dev de jogos, boa ideia?"), ["discordancia", "opiniao"]);
  assert.equal(pickExamples("bom dia", 1).length, 2);
  assert.equal(pickExamples("acho que vou largar tudo, boa ideia?", 1).length, 3);
  assert.notDeepEqual(pickExamples("bom dia", 1), pickExamples("bom dia", 2));
  assert.equal(situationsOf("xyz")[0], "pratica");
  assert.match(examplesBlock("bom dia", 1), /^Exemplos de ESTILO, não de texto: nunca repita estas frases/);
});

test("layer 2: the few-shot block stays small: under ~600 tokens for any message", () => {
  for (const message of ["bom dia", "acho que vou largar tudo, boa ideia?", "fui demitido e o código deu erro"]) {
    const block = examplesBlock(message, 7) + "\n\n" + reminderLine(7, ["long", "emoji", "name", "exclamations", "copy", "repeat"]);
    // A Portuguese token is about 3.5 characters on the models measured; 600 tokens ≈ 2100 characters.
    assert.ok(block.length < 1_600, message + ": " + block.length + " characters");
  }
});

test("layer 4: emoji go, exclamations calm down, code is left alone", () => {
  assert.deepEqual(guardStyle("Aprovado. 🚗🎉", text), { text: "Aprovado.", drift: ["emoji"] });
  assert.deepEqual(guardStyle("Parabéns!! Que bom! Merecido!", text), { text: "Parabéns! Que bom. Merecido.", drift: ["exclamations"] });
  assert.deepEqual(guardStyle("Use `a !== b` aqui.", text), { text: "Use `a !== b` aqui.", drift: [] });
  assert.deepEqual(guardStyle("Pronto.", text), { text: "Pronto.", drift: [] });
});

test("layer 4: the user's name at most once per conversation; repeats are cut and the sentence stays readable", () => {
  const named = { ...text, userName: "Ana" };
  assert.deepEqual(guardStyle("Bom dia, Ana. Ana, o que vamos fazer?", named), { text: "Bom dia, Ana. O que vamos fazer?", drift: ["name"] });
  assert.deepEqual(guardStyle("Bom dia, Ana.", { ...named, nameUsed: true }), { text: "Bom dia.", drift: ["name"] });
  assert.deepEqual(guardStyle("Ana, isso pesa.", { ...named, nameUsed: true }), { text: "Isso pesa.", drift: ["name"] });
  assert.deepEqual(guardStyle("Bom dia, Ana.", named), { text: "Bom dia, Ana.", drift: [] });
  assert.equal(guardStyle("A Anabela chegou.", { ...named, nameUsed: true }).text, "A Anabela chegou.", "only the whole name");
});

test("layer 4: a size limit per mode, cut at a sentence end; detail, research and code keep their length", () => {
  const long = Array.from({ length: 30 }, (_, i) => `Frase número ${i} com cinco palavras.`).join(" ");
  const cutText = guardStyle(long, text);
  assert.ok(cutText.text.split(/\s+/).length <= lengthLimits.text, "text limit");
  assert.match(cutText.text, /\.$/);
  assert.deepEqual(cutText.drift, ["long"]);
  assert.ok(guardStyle(long, { ...text, voice: true }).text.split(/\s+/).length <= lengthLimits.voice, "voice limit is shorter");
  assert.equal(guardStyle(long, { ...text, allowLong: true }).text, long);
});

test("layer 4: a long run copied from an example is detected (the text stays); a reply in its own words is not", () => {
  assert.equal(copiesExample("Builds quebram com uma regularidade quase admirável. Cola o log."), true);
  assert.equal(copiesExample("O build caiu de novo; me manda o log que eu olho."), false);
  assert.deepEqual(guardStyle("Comparação previsível. Discutível, também. O que faltou na minha resposta?", text).drift, ["copy"]);
});

test("layer 4: the same opening or the same closing line as the previous reply is detected", () => {
  assert.equal(repeats("Sinto muito pela sua perda. Estou aqui.", "Sinto muito. Isso pesa demais."), true);
  assert.equal(repeats("Não precisa agradecer. Estamos juntos nessa.", "Isso pesa. Estamos juntos nessa."), true, "same closing line");
  assert.equal(repeats("Não precisa agradecer. Fico por aqui.", "Sinto muito. Isso pesa."), false);
  assert.deepEqual(guardStyle("Sinto muito, de verdade.", { ...text, previous: "Sinto muito pela sua perda." }).drift, ["repeat"]);
});

test("layer 3: a specific reminder, adjusted to the drift or to a long conversation", () => {
  assert.match(reminderLine(1, []), /^Lembrete: frases curtas/);
  assert.match(reminderLine(6, []), /conversa longa/);
  assert.equal(reminderLine(2, ["long", "name"]), "Lembrete: respostas longas demais; volte a frases curtas e frias; o nome do usuário já foi usado nesta conversa; não repita.");
  assert.match(reminderLine(3, ["copy", "repeat"]), /copiou um exemplo; use o estilo com palavras suas; .*varie a abertura/);
});

test("the user's name comes from the memory profile", () => {
  assert.equal(userNameFrom([{ text: "Trabalha na Florarte" }, { text: "Se chama Ana" }]), "Ana");
  assert.equal(userNameFrom([{ text: "Meu nome é Rui" }]), "Rui");
  assert.equal(userNameFrom([{ text: "Prefere TypeScript" }]), undefined);
});
