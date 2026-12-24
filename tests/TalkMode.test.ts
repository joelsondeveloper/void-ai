import assert from "node:assert/strict";
import test from "node:test";
import { pickExamples } from "../src/conversation/dialogExamples.js";
import { chatSystemPrompt, resolvePersona } from "../src/conversation/persona.js";
import { guardStyle, lengthLimits, reminderLine } from "../src/conversation/styleGuard.js";
import { turnKind } from "../src/conversation/turnKind.js";
import type { Notice, Snapshot, Turn } from "../src/web/contracts.js";
import { spokenReply, spokenScript } from "../src/web/voice-text.js";

test("a request is a task; talk, opinions, technical subjects and bad news are conversation", () => {
  for (const message of ["abre o bloco de notas", "void, toca Legião Urbana", "por favor, pausa a música", "pode abrir as configurações?", "que horas são?",
    "quanto é 15% de 80?", "qual a capital da Austrália?", "lembra que eu prefiro café sem açúcar", "pesquisa o preço do RTX 5090", "cria um alarme para as 7",
    "coloca um timer de 10 minutos", "liga a lanterna", "me mostra as sessões", "Traduz isso para o inglês: bom dia", "revisa:\n```js\na()\n```"]) {
    assert.equal(turnKind(message), "task", message);
  }
  for (const message of ["bom dia", "oi, tudo bem?", "acho que vou largar tudo e virar dev de jogos, boa ideia?", "você prefere manhã ou noite?",
    "me explica por que o céu é azul", "microserviços ou monólito para um projeto pequeno?", "tô cansado hoje, coloca uma música calma", "fui demitido hoje",
    "abre um buraco no peito, minha avó faleceu", "assisti um filme ontem que não saiu da cabeça", "ligação com meu pai foi estranha", "e você?"]) {
    assert.equal(turnKind(message), "talk", message);
  }
});

test("conversation has room to develop an idea, spoken too; a request keeps the short limits", () => {
  const sentence = "Uma frase com exatamente oito palavras bem contadas. ";
  const long = sentence.repeat(40).trim();
  const words = (talk: boolean, voice: boolean) => guardStyle(long, { voice, talk, nameUsed: false, allowLong: false }).text.split(/\s+/).length;
  assert.ok(words(false, false) <= lengthLimits.text && words(true, false) > lengthLimits.text && words(true, false) <= lengthLimits.talkText);
  assert.ok(words(false, true) <= lengthLimits.voice && words(true, true) > lengthLimits.voice && words(true, true) <= lengthLimits.talkVoice);
  assert.doesNotMatch(reminderLine(8, [], true), /frases curtas/);
  assert.doesNotMatch(reminderLine(8, ["long"], true), /frases curtas/);
  assert.match(reminderLine(8, []), /frases curtas/);
  const persona = resolvePersona("void-v3", 2);
  const prompt = (talk: boolean) => chatSystemPrompt(persona, { voice: true, tools: [], talk });
  assert.match(prompt(false), /uma ou duas frases, a menos que peçam/);
  assert.doesNotMatch(prompt(true), /uma ou duas frases, a menos que peçam/);
  assert.ok(prompt(true).startsWith(persona!.chatStyle), "the persona opens the prompt: it is the part the cache keeps");
});

test("in conversation the examples have its length; a greeting and bad news keep their own", () => {
  const longest = (message: string) => Math.max(...pickExamples(message, 1, true).map(([, reply]) => reply.length));
  assert.ok(longest("assisti um filme estranho ontem") > 200);
  assert.ok(longest("bom dia") < 120 && longest("fui demitido hoje") < 160);
  assert.equal(pickExamples("assisti um filme estranho ontem", 1)[0]?.[1].length! < 60, true, "without the mode, as before");
});

const turn = { id: "t", request: "oi", response: "Olá. Tudo em ordem.", failure: null, ui: false, executionId: null, model: null } as unknown as Turn;
const notice = (text: string, turnId = "t"): Notice => ({ id: text, turnId, at: "", type: "quota", text });
const snapshot = (...notices: Notice[]): Snapshot => ({ sessionId: "s", turns: [turn], executions: [], notices, active: null });

test("the quota notice is heard after the reply, and never cut from a long one", () => {
  assert.equal(spokenReply(snapshot(), turn), "Olá. Tudo em ordem.");
  assert.equal(spokenReply(snapshot(notice("Outro.", "other")), turn), "Olá. Tudo em ordem.");
  const economy = "Modo econômico até 14:30: a cota paga das 5 horas acabou, sigo nos modelos grátis.";
  assert.match(spokenScript(snapshot(notice(economy)), turn, 2_000), /^Olá\. Tudo em ordem\..*Modo econômico até 14:30/s);
  const long = { ...turn, response: "Uma frase bem comprida para estourar o limite. ".repeat(30) } as Turn;
  const script = spokenScript(snapshot(notice(economy)), long, 400);
  assert.ok(script.length <= 400, String(script.length));
  assert.match(script, /na tela\. Modo econômico até 14:30.*grátis\.$/);
});
