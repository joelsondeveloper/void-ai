import assert from "node:assert/strict";
import { test } from "node:test";
import { numberWords, sentenceChunks, sentences, speakableText, voiceParts, voiceScript } from "../src/web/voice-text.js";

test("versions are read as versions, pt-BR thousands as numbers", () => {
  assert.equal(speakableText("Use o Node v26.13.1 hoje."), "Use o Node versão 26 ponto 13 ponto 1 hoje.");
  assert.equal(speakableText("Saiu a 26.13.1."), "Saiu a 26 ponto 13 ponto 1.");
  assert.equal(speakableText("Python 3.12 é estável."), "Python 3 ponto 12 é estável.");
  assert.equal(speakableText("São 1.000 usuários e 12.500.000 acessos."), "São 1000 usuários e 12500000 acessos.");
  assert.equal(speakableText("A V2.0 chegou."), "A versão 2 ponto 0 chegou.");
});

test("times, dates, percentages and units", () => {
  assert.equal(speakableText("Funciona 24h por dia."), "Funciona vinte e quatro horas por dia.");
  assert.equal(speakableText("A reunião é às 14h30."), "A reunião é às catorze horas e trinta minutos.");
  assert.equal(speakableText("Começa 9:05 e termina 1h."), "Começa nove horas e cinco minutos e termina uma hora.");
  assert.equal(speakableText("Prazo: 16/11/2026."), "Prazo: 16 de novembro de 2026.");
  assert.equal(speakableText("Desde 01/03/2025 e até 25/12."), "Desde primeiro de março de 2025 e até 25 de dezembro.");
  assert.equal(speakableText("Meio: 1/2."), "Meio: 1/2.", "a fraction is not a date");
  assert.equal(speakableText("Data inválida 31/13/2026."), "Data inválida 31/13/2026.");
  assert.equal(speakableText("Subiu 45% e depois 4,5%."), "Subiu 45 por cento e depois 4 vírgula 5 por cento.");
  assert.equal(speakableText("Pesa 512 kB, 1 MB ou 2,5 GB e responde em 120ms."),
    "Pesa 512 quilobytes, 1 megabyte ou 2 vírgula 5 gigabytes e responde em 120 milissegundos.");
  assert.equal(speakableText("O valor é 3,14."), "O valor é 3 vírgula 14.");
});

test("money in words, in reais, dollars and euros", () => {
  assert.equal(speakableText("Custa R$ 50."), "Custa cinquenta reais.");
  assert.equal(speakableText("Custa R$ 1,50."), "Custa um real e cinquenta centavos.");
  assert.equal(speakableText("Total R$ 1.234,56."), "Total mil duzentos e trinta e quatro reais e cinquenta e seis centavos.");
  assert.equal(speakableText("Só R$0,99."), "Só noventa e nove centavos.");
  assert.equal(speakableText("O plano custa US$ 20 ou €15."), "O plano custa vinte dólares ou quinze euros.");
  assert.equal(speakableText("R$ 2.000.000"), "2000000 reais", "very large amounts stay in digits");
});

test("number words follow pt-BR rules", () => {
  const cases: [number, string][] = [[0, "zero"], [1, "um"], [16, "dezesseis"], [21, "vinte e um"], [100, "cem"], [101, "cento e um"],
    [200, "duzentos"], [999, "novecentos e noventa e nove"], [1_000, "mil"], [1_001, "mil e um"], [1_200, "mil e duzentos"],
    [1_234, "mil duzentos e trinta e quatro"], [2_000, "dois mil"], [21_000, "vinte e um mil"], [1_000_000, "um milhão"],
    [2_500_000, "dois milhões quinhentos mil"]];
  for (const [n, words] of cases) assert.equal(numberWords(n), words, String(n));
  assert.equal(numberWords(2, true), "duas");
  assert.equal(numberWords(200, true), "duzentas");
  assert.equal(numberWords(-1), "-1");
});

test("acronyms and technical terms use the pronunciation dictionary, as whole words only", () => {
  assert.equal(speakableText("A API e a URL do SQL."), "A a pê í e a u erre éle do ésse quê éle.");
  assert.equal(speakableText("Versão LTS na CPU."), "Versão éle tê ésse na cê pê u.");
  assert.equal(speakableText("Abra o workspace do Void com Next.js e TypeScript."),
    "Abra o uórk spêis do Vóid com Nékst djêi ésse e Táip script.");
  assert.equal(speakableText("a api minúscula fica"), "a api minúscula fica", "acronyms only in upper case");
  assert.equal(speakableText("RAPIDO e APIario"), "RAPIDO e APIario", "never inside a word");
  assert.equal(speakableText("O avoid e o voidzinho ficam."), "O avoid e o voidzinho ficam.");
});

test("emoji and symbols are dropped, ellipses and dashes become pauses", () => {
  assert.equal(speakableText("Pronto! 🎉✅ Tudo certo 👍🏽."), "Pronto! Tudo certo.");
  assert.equal(speakableText("Então… vamos lá."), "Então, vamos lá.");
  assert.equal(speakableText("Espera... deu certo"), "Espera, deu certo");
  assert.equal(speakableText("Fim..."), "Fim.");
  assert.equal(speakableText("O Void — seu assistente — responde."), "O Vóid, seu assistente, responde.");
  assert.equal(speakableText("Entrada → saída e A & B."), "Entrada, saída e A e B.");
  assert.equal(speakableText("Use e/ou combine (opcional) agora."), "Use e ou combine, opcional, agora.");
  assert.equal(speakableText("• item | outro"), "item outro");
});

test("the screen text is untouched and Markdown cleanup still holds", () => {
  const source = "## Versão v1.2.3\n\n- Custa **R$ 10**";
  assert.equal(speakableText(source), "Versão versão 1 ponto 2 ponto 3\nCusta dez reais");
  assert.equal(source, "## Versão v1.2.3\n\n- Custa **R$ 10**");
  assert.equal(speakableText("Fontes: 3 · pesquisa de 16/11/2026."), "");
});

test("sentences keep abbreviations whole; local chunks and ElevenLabs parts", () => {
  assert.deepEqual(sentences("O Sr. Silva chegou. Ele saiu! E voltou?\nNova linha"), ["O Sr. Silva chegou.", "Ele saiu!", "E voltou?", "Nova linha"]);
  const long = "palavra ".repeat(80).trim() + ".";
  assert.ok(sentenceChunks(long).every((chunk) => chunk.length <= 280), "long sentences are split");
  assert.deepEqual(sentenceChunks("Um. Dois."), ["Um.", "Dois."]);
  const text = "Primeira frase curta. " + "Outra frase com algumas palavras. ".repeat(60);
  const parts = voiceParts(text.trim());
  assert.equal(parts[0], "Primeira frase curta.", "the first sentence alone, to start quickly");
  assert.ok(parts.slice(1).every((part) => part.length <= 1_000));
  assert.equal(parts.join(" "), text.trim(), "nothing lost or reordered");
  assert.deepEqual(voiceParts(""), []);
  assert.deepEqual(voiceParts("Só uma."), ["Só uma."]);
});

test("a reply over the per-response limit is spoken as a short summary, never failed", () => {
  const long = "Primeiro ponto importante. Segundo ponto. " + "Detalhe longo. ".repeat(300);
  const script = voiceScript(long, 2_000);
  assert.ok(script.length <= 2_000 && script.length < 700, "short: " + script.length);
  assert.match(script, /^Primeiro ponto importante\. Segundo ponto\./);
  assert.match(script, /A resposta completa está na tela\.$/);
  assert.match(voiceScript(long, 2_000, "RESUMO do pesquisador em uma frase."), /^RESUMO do pesquisador em uma frase\. A resposta completa/);
  assert.equal(voiceScript("Curta.", 2_000), "Curta.");
  assert.ok(voiceScript(long, 100).length <= 100);
});
