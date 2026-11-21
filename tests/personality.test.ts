import assert from "node:assert/strict";
import test from "node:test";
import { dialogBank, examplesBlock, pickExamples, situationsOf } from "../src/conversation/dialogExamples.js";
import { personalityText } from "../src/conversation/persona.js";
import { guardStyle, lengthLimits, reminderLine, userNameFrom } from "../src/conversation/styleGuard.js";

const text = { voice: false, nameUsed: false, allowLong: false };

test("layer 1: the character sheet is its own file, without its comments, and names the limits that beat the style", () => {
  const sheet = personalityText();
  assert.match(sheet, /^Você é o VOID\./);
  assert.doesNotMatch(sheet, /<!--|Ultron/);
  for (const rule of [/Nenhum emoji/, /no máximo uma vez por conversa/, /Não presuma gênero/, /Ameaçar, humilhar, manipular/, /o teatro some/])
    assert.match(sheet, rule);
});

test("layer 2: ten situations with three examples each, every reply carrying a tone marker and no emoji", () => {
  assert.equal(Object.keys(dialogBank).length, 10);
  for (const [situation, examples] of Object.entries(dialogBank)) {
    assert.equal(examples.length, 3, situation);
    for (const [, reply] of examples) {
      assert.match(reply, /^\[tom:(neutro|calmo|animado|serio)\] /, reply);
      assert.equal(guardStyle(reply.replace(/^\[tom:\w+\] /, ""), { ...text, allowLong: true }).drift.length, 0, reply);
    }
  }
});

test("layer 2: the situation comes from the message, in code, and picks 2 or 3 examples that rotate with the turn", () => {
  const cases: [string, string][] = [["bom dia", "saudacao"], ["que horas são?", "pratica"], ["fui demitido hoje", "noticia_ruim"],
    ["passei na prova de direção!!", "conquista"], ["quanto vai estar o dólar daqui a seis meses?", "nao_sei"],
    ["acho que vou largar tudo e virar dev de jogos, boa ideia?", "discordancia"], ["o código deu erro de novo", "tecnico"],
    ["você errou aquela informação ontem", "erro_void"], ["abre o workspace", "interface"], ["tabs ou espaços?", "opiniao"]];
  for (const [message, situation] of cases) assert.equal(situationsOf(message)[0], situation, message);
  assert.deepEqual(situationsOf("acho que vou largar tudo e virar dev de jogos, boa ideia?"), ["discordancia", "opiniao"]);
  assert.equal(pickExamples("bom dia", 1).length, 2);
  assert.equal(pickExamples("acho que vou largar tudo, boa ideia?", 1).length, 3);
  assert.notDeepEqual(pickExamples("bom dia", 1), pickExamples("bom dia", 2));
  assert.equal(situationsOf("xyz")[0], "pratica");
});

test("layer 2: the few-shot block stays small: under ~600 tokens for any message", () => {
  for (const message of ["bom dia", "acho que vou largar tudo, boa ideia?", "fui demitido e o código deu erro"]) {
    const block = examplesBlock(message, 7) + "\n\n" + reminderLine(7, ["long", "emoji", "name", "exclamations"]);
    // A Portuguese token is about 3.5 characters on the models measured; 600 tokens ≈ 2100 characters.
    assert.ok(block.length < 1_400, message + ": " + block.length + " characters");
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

test("layer 3: a specific reminder, adjusted to the drift or to a long conversation", () => {
  assert.match(reminderLine(1, []), /^Lembrete: frases curtas/);
  assert.match(reminderLine(6, []), /conversa longa/);
  assert.equal(reminderLine(2, ["long", "name"]), "Lembrete: respostas longas demais; volte a frases curtas e frias; o nome do usuário já foi usado nesta conversa; não repita.");
});

test("the user's name comes from the memory profile", () => {
  assert.equal(userNameFrom([{ text: "Trabalha na Florarte" }, { text: "Se chama Ana" }]), "Ana");
  assert.equal(userNameFrom([{ text: "Meu nome é Rui" }]), "Rui");
  assert.equal(userNameFrom([{ text: "Prefere TypeScript" }]), undefined);
});
