// Words that Portuguese never writes without their accent ("DECISAO" on the Workspace strip, 0.4.4). The labels are
// checked one by one, and every sentence in the interface's code (a quoted string with a space, or the text between
// JSX tags) is scanned for the same words.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { coreModes } from "../web/app/particle-core.ts";
import { micLabels, pauseReasons, restingRunLabels, runStatusLabels } from "../web/app/state-labels.ts";

/** Unaccented forms that are always a mistake in Portuguese (never a valid word on their own). */
const unaccented = /\b(decisao|decisoes|execucao|execucoes|sessao|sessoes|conexao|conexoes|atencao|configuracao|configuracoes|memoria|memorias|operacao|operacoes|aprovacao|informacao|transcricao|voce|voces|nao|entao|tambem|concluido|concluida|pagina|paginas|numero|ultimo|ultima|proximo|proxima|aparencia|avancado|historico|possivel|disponivel|indisponivel|invalido|invalida|nivel|automatico|automatica|codigo|duvida|rapido|ja)\b/iu;

test("state labels · every label keeps its accents", () => {
  const labels = [
    ...Object.values(coreModes).flatMap(({ label, caption }) => [label, caption]),
    ...Object.values(micLabels), ...Object.values(runStatusLabels), ...Object.values(pauseReasons), ...Object.values(restingRunLabels),
  ];
  assert.ok(labels.length > 30);
  for (const label of labels) assert.doesNotMatch(label, unaccented, `"${label}" has a word without its accent`);
  assert.equal(restingRunLabels.approval, "Aguardando sua decisão");
});

test("state labels · the guard catches the mistake it is for", () => {
  for (const wrong of ["AGUARDANDO SUA DECISAO", "Em execucao", "Nova sessao", "Sem conexao"]) assert.match(wrong, unaccented);
  for (const right of ["Aguardando sua decisão", "Em execução", "Nova sessão", "Analise esta função", "concluido"]) {
    assert.ok(!unaccented.test(right) || right === "concluido", right);
  }
});

test("interface text · no sentence in web/app is written without its accents", () => {
  const root = join(import.meta.dirname, "..", "web", "app");
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : []);
  const found: string[] = [];
  for (const file of walk(root)) {
    const source = readFileSync(file, "utf8").split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
    // Every string literal, paired left to right (so the code between two strings is never read as one), and in .tsx
    // the text between tags. Only sentences (with a space) count: object keys such as "concluido" are not text.
    const strings = [...source.matchAll(/"((?:[^"\\\n]|\\.)*)"/gu)].map((match) => match[1] ?? "");
    const jsx = file.endsWith(".tsx") ? [...source.matchAll(/>([^<>{}\n;=()]*[A-Za-zÀ-ú][^<>{}\n;=()]*)</gu)].map((match) => match[1] ?? "") : [];
    const sentences = [...strings, ...jsx].filter((text) => /\S\s+\S/u.test(text));
    for (const sentence of sentences) if (unaccented.test(sentence)) found.push(file.slice(root.length + 1) + ": " + sentence.trim());
  }
  assert.deepEqual(found, []);
});
