import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { SQLiteMemoryStore } from "../src/conversation/MemoryStore.js";
import { memoryBlockFor } from "../src/conversation/persona.js";
import { freshnessOf, normalizeQuery, researchRequest, reuseWindows, vaultCommand } from "../src/research/researchIntent.js";
import { SQLiteResearchVault, vaultLimits, vaultOptions, type NoteInput } from "../src/research/ResearchVault.js";

const day = 86_400_000;

function open(t: TestContext, options: ConstructorParameters<typeof SQLiteResearchVault>[1] = {}) {
  const directory = mkdtempSync(join(tmpdir(), "void-vault-"));
  const filename = join(directory, "vault.sqlite");
  const clock = { at: Date.UTC(2026, 10, 15, 12) };
  const vault = new SQLiteResearchVault(filename, { now: () => clock.at, ...options });
  let closed = false;
  const close = () => { if (!closed) { closed = true; vault.close(); } };
  // Windows cannot delete an open SQLite file: everything opened on it closes before the directory goes.
  const others: { close(): void }[] = [];
  t.after(() => { close(); for (const other of others) other.close(); rmSync(directory, { recursive: true, force: true }); });
  return { vault, filename, clock, close, track: <T extends { close(): void }>(other: T) => { others.push(other); return other; } };
}

const note = (query: string, extra: Partial<NoteInput> = {}): NoteInput => ({
  query, sessionId: "s1", summary: "Resumo de " + query, details: "Detalhes de " + query + " [1].",
  sources: [{ n: 1, title: "Fonte", url: "https://example.com/a", accessed: "2026-11-15", read: true }],
  events: { provider: "tavily", searchAvailable: true, queries: [query], opened: [{ url: "https://example.com/a", status: 200 }], refused: [] },
  pages: [{ url: "https://example.com/a", title: "Fonte", text: "Texto da página.", fetchedAt: "2026-11-15T12:00:00.000Z" }],
  ...extra,
});

// ---------- the store ----------

test("a note is stored with its pages, sources, events, size and expiry, and read back whole", (t) => {
  const { vault } = open(t);
  const saved = vault.save(note("preço do plano Pro do Nuvemix hoje"));
  assert.match(saved.id, /^[0-9a-f-]{36}$/);
  assert.equal(saved.createdAt, "2026-11-15T12:00:00.000Z");
  assert.equal(saved.expiresAt, "2026-12-05T12:00:00.000Z", "20 days by default");
  assert.equal(saved.pinned, false);
  assert.equal(saved.freshness, "volatile");
  assert.equal(saved.normalizedQuery, "preco plano pro nuvemix");
  assert.equal(saved.sourceCount, 1);
  assert.ok(saved.bytes > 100, "the size counts text and pages");
  assert.deepEqual(vault.get(saved.id), saved);
  assert.deepEqual(vault.pages(saved.id), [{ url: "https://example.com/a", title: "Fonte", text: "Texto da página.", fetchedAt: "2026-11-15T12:00:00.000Z" }]);
  assert.deepEqual(vault.list().map(({ id, sourceCount }) => [id, sourceCount]), [[saved.id, 1]]);
  assert.equal("details" in (vault.list()[0] ?? {}), false, "the list carries no details");
});

test("the migration is idempotent: reopening the file keeps the notes", (t) => {
  const { vault, filename, close, track } = open(t);
  const saved = vault.save(note("node lts"));
  close();
  const again = track(new SQLiteResearchVault(filename, { now: () => Date.UTC(2026, 10, 16) }));
  assert.equal(again.get(saved.id)?.query, "node lts");
  const third = new SQLiteResearchVault(filename, { now: () => Date.UTC(2026, 10, 16) });
  third.close();
});

test("notes expire after the TTL, unless pinned; an expired note is gone for readers even before the purge", (t) => {
  const { vault, clock } = open(t, { ttlDays: 2 });
  const old = vault.save(note("primeira"));
  const kept = vault.save(note("fixada"));
  assert.equal(vault.setPinned(kept.id, true), true);
  clock.at += 2 * day + 1;
  assert.equal(vault.get(old.id), undefined);
  assert.equal(vault.latest("s1")?.id, kept.id);
  assert.deepEqual(vault.list().map(({ id }) => id), [kept.id]);
  assert.deepEqual(vault.pages(old.id), []);
  assert.equal(vault.purgeExpired(), 1);
  assert.equal(vault.purgeExpired(), 0);
  assert.equal(vault.get(kept.id)?.pinned, true);
  clock.at += 400 * day;
  assert.equal(vault.purgeExpired(), 0, "pinned notes never expire");
  assert.equal(vault.setPinned(kept.id, false), true);
  assert.equal(vault.get(kept.id), undefined, "unpinned and long past its date");
  assert.equal(vault.setPinned(old.id, true), false);
});

test("the note limit removes the oldest unpinned notes and their pages", (t) => {
  const { vault, clock, filename } = open(t, { maxNotes: 3 });
  const ids: string[] = [];
  for (const query of ["a", "b", "c"]) { ids.push(vault.save(note("pergunta " + query)).id); clock.at += 1_000; }
  vault.setPinned(ids[0] as string, true);
  const fourth = vault.save(note("pergunta d"));
  assert.deepEqual(vault.list().map(({ id }) => id), [fourth.id, ids[2], ids[0]], "b was the oldest unpinned");
  const db = new DatabaseSync(filename);
  const pages = db.prepare("SELECT count(*) n FROM research_pages").get();
  db.close();
  assert.equal(Number(pages?.n), 3, "pages of the removed note went with it");
});

test("the byte ceiling removes the oldest unpinned notes but never the one just saved", (t) => {
  const big = "x".repeat(4_000);
  const { vault, clock } = open(t, { maxBytes: 10_000 });
  const first = vault.save(note("um", { details: big }));
  clock.at += 1_000;
  const second = vault.save(note("dois", { details: big }));
  clock.at += 1_000;
  const third = vault.save(note("tres", { details: big }));
  assert.equal(vault.get(first.id), undefined);
  assert.ok(vault.get(second.id) && vault.get(third.id), "the two newest stay");
  assert.ok(vault.totalBytes() <= 10_000, "under the byte ceiling");
  const huge = vault.save(note("enorme", { details: "y".repeat(20_000) }));
  assert.ok(vault.get(huge.id), "a note larger than the ceiling still stays until the next one");
  assert.deepEqual(vault.list().map(({ id }) => id), [huge.id]);
});

test("pages are capped in size and number, and duplicates are dropped", (t) => {
  const { vault } = open(t);
  const pages = Array.from({ length: 12 }, (_, index) => ({ url: `https://example.com/${index % 10}`, title: "T", text: "p".repeat(20_000), fetchedAt: "2026-11-15T12:00:00.000Z" }));
  const saved = vault.save(note("muitas páginas", { pages }));
  const stored = vault.pages(saved.id);
  assert.equal(stored.length, vaultLimits.pagesPerNote);
  assert.ok(stored.every(({ text }) => text.length === vaultLimits.pageChars), "each page is cut at the limit");
});

test("text fields are data: SQL in a query, a summary or a URL changes nothing else", (t) => {
  const { vault, filename } = open(t);
  const keep = vault.save(note("nota inocente"));
  const attack = "x'); DROP TABLE research_notes; --";
  const saved = vault.save(note(attack, { summary: attack, details: attack + " [1]",
    sources: [{ n: 1, title: attack, url: "https://example.com/?q=' OR 1=1 --", accessed: "2026-11-15", read: false }],
    pages: [{ url: "https://example.com/'; DELETE FROM research_pages; --", title: attack, text: attack, fetchedAt: "2026-11-15T12:00:00.000Z" }] }));
  assert.equal(vault.get(saved.id)?.query, attack);
  assert.equal(vault.get(keep.id)?.query, "nota inocente");
  assert.equal(vault.findReusable(attack, day)?.id, saved.id);
  assert.deepEqual(vault.search("' OR '1'='1"), []);
  assert.equal(vault.delete("' OR 1=1 --"), false);
  assert.equal(vault.get("' OR 1=1 --"), undefined);
  assert.equal(vault.latest("s1' OR '1'='1"), undefined);
  assert.equal(vault.setPinned(saved.id + "' OR 1=1", true), false);
  assert.equal(vault.count(), 2);
  const db = new DatabaseSync(filename);
  assert.equal(Number(db.prepare("SELECT count(*) n FROM research_pages").get()?.n), 2);
  db.close();
});

test("delete removes one note for real; clear removes all, pinned included", (t) => {
  const { vault } = open(t);
  const a = vault.save(note("a"));
  const b = vault.save(note("b"));
  vault.setPinned(b.id, true);
  vault.linkTurn("turn-1", "s1", a.id);
  assert.equal(vault.delete(a.id), true);
  assert.equal(vault.delete(a.id), false);
  assert.equal(vault.turnNotes("s1").size, 0, "the turn link goes with the note");
  assert.equal(vault.clear(), 1);
  assert.equal(vault.count(), 0);
  assert.equal(vault.totalBytes(), 0);
});

test("latest is per session; turn links survive and point to live notes only", (t) => {
  const { vault, clock } = open(t, { ttlDays: 1 });
  const first = vault.save(note("um", { sessionId: "s1" }));
  clock.at += 1_000;
  const second = vault.save(note("dois", { sessionId: "s2" }));
  assert.equal(vault.latest("s1")?.id, first.id);
  assert.equal(vault.latest("s2")?.id, second.id);
  assert.equal(vault.latest("s3"), undefined);
  vault.linkTurn("t1", "s1", first.id);
  vault.linkTurn("t1", "s1", first.id);
  assert.deepEqual([...vault.turnNotes("s1")], [["t1", first.id]]);
  clock.at += 2 * day;
  assert.equal(vault.turnNotes("s1").size, 0);
});

test("findReusable needs the same question (or nearly) inside the window", (t) => {
  const { vault, clock } = open(t);
  const saved = vault.save(note("qual o preço do plano Pro do Nuvemix?"));
  assert.equal(vault.findReusable("Pesquisa o preço do plano Pro do Nuvemix, por favor", day)?.id, saved.id, "same normalized question");
  assert.equal(vault.findReusable("preço do plano Família do Nuvemix", day), undefined, "another plan is another question");
  assert.equal(vault.findReusable("nuvemix", day), undefined);
  clock.at += day + 1;
  assert.equal(vault.findReusable("preço do plano Pro do Nuvemix", day), undefined, "too old for this window");
  assert.equal(vault.findReusable("preço do plano Pro do Nuvemix", 7 * day)?.id, saved.id);
  clock.at += 1_000;
  const newer = vault.save(note("preço do plano Pro do Nuvemix"));
  assert.equal(vault.findReusable("preço do plano pro do nuvemix", 7 * day)?.id, newer.id, "the newest wins");
});

test("search finds a note by an approximate question", (t) => {
  const { vault } = open(t);
  const node = vault.save(note("qual a versão mais recente do Node.js"));
  vault.save(note("compara Next.js e Remix hoje"));
  assert.equal(vault.search("versão do node.js")[0]?.id, node.id);
  assert.deepEqual(vault.search("receita de bolo"), []);
});

test("the vault never shows up in the user's memory, its search, or the memory block of the prompt", (t) => {
  const { vault, filename, track } = open(t);
  vault.save(note("Zorbex Cloud Pro 9000 existe?", { summary: "Não encontrei o Zorbex Cloud Pro 9000.", details: "Não encontrei o Zorbex Cloud Pro 9000 [1]." }));
  const memory = track(new SQLiteMemoryStore(filename));
  assert.deepEqual(memory.list(), []);
  assert.deepEqual(memory.search("Zorbex Cloud Pro 9000"), []);
  assert.equal(memoryBlockFor(memory, "o que você sabe sobre mim e sobre o Zorbex?"), undefined);
  memory.add({ kind: "fact", text: "Prefere TypeScript" });
  assert.doesNotMatch(memoryBlockFor(memory, "Zorbex")?.text ?? "", /Zorbex/);
  assert.equal(vault.count(), 1);
});

test("vaultOptions and reuseWindows read the environment and fall back on bad values", () => {
  assert.deepEqual(vaultOptions({}), { ttlDays: 20, maxNotes: 200 });
  assert.deepEqual(vaultOptions({ VOID_RESEARCH_TTL_DAYS: "7", VOID_RESEARCH_MAX_NOTES: "50" }), { ttlDays: 7, maxNotes: 50 });
  assert.deepEqual(vaultOptions({ VOID_RESEARCH_TTL_DAYS: "0", VOID_RESEARCH_MAX_NOTES: "abc" }), { ttlDays: 20, maxNotes: 200 });
  assert.deepEqual(reuseWindows({}), { explicitMs: 900_000, volatileMs: day, stableMs: 7 * day });
  assert.deepEqual(reuseWindows({ VOID_RESEARCH_REUSE_HOURS: "6" }), { explicitMs: 900_000, volatileMs: day / 4, stableMs: 7 * day / 4 });
  assert.deepEqual(reuseWindows({ VOID_RESEARCH_REUSE_HOURS: "-1" }), reuseWindows({}));
});

// ---------- rules: freshness, key, triggers, follow-ups ----------

test("freshnessOf: versions, prices, news and dated questions are volatile; concepts are stable", () => {
  for (const query of ["qual a versão mais recente do Node.js", "quanto custa o plano Pro", "preço do iPhone 17", "o que há de novo no React",
    "cotação do dólar", "compara Next.js e Remix hoje", "notícias sobre IA", "melhores notebooks de 2026", "última release do Deno", "status do GitHub agora"]) {
    assert.equal(freshnessOf(query), "volatile", query);
  }
  for (const query of ["o que é uma race condition", "história do protocolo HTTP", "como funciona o garbage collector do Go",
    "quem foi Alan Turing", "diferença entre TCP e UDP", "Zorbex Cloud Pro 9000"]) {
    assert.equal(freshnessOf(query), "stable", query);
  }
});

test("normalizeQuery drops request words, accents, case and punctuation, and keeps product names", () => {
  assert.equal(normalizeQuery("Pesquisa sobre o serviço Zorbex Cloud Pro 9000, por favor!"), "servico zorbex cloud pro 9000");
  assert.equal(normalizeQuery("pesquisa o serviço zorbex cloud pro 9000"), "servico zorbex cloud pro 9000");
  assert.equal(normalizeQuery("Compara Next.js e Remix hoje, com fontes"), "compara next.js remix");
  assert.equal(normalizeQuery("C++ ou C#?"), "c++ ou c#");
  assert.equal(normalizeQuery("pesquisa"), "pesquisa", "nothing but filler keeps the words");
});

const triggers = [
  "pesquisa sobre o serviço Zorbex Cloud Pro 9000", "pesquise o preço do MacBook Air", "Pesquisa qual a versão mais recente do Node.js",
  "void, pesquisa o que é o Bun", "por favor pesquise sobre a Tavily", "pode pesquisar o preço do dólar?", "você consegue pesquisar sobre o Deno 3?",
  "faz uma pesquisa sobre frameworks de teste", "faça uma busca sobre a Brave Search API", "busca o preço do PS6", "busque notícias sobre a OpenAI",
  "procura um restaurante japonês em Recife", "procura na internet quanto custa o Kindle", "me pesquisa as novidades do TypeScript",
  "o que há de novo no React?", "o que tem de novo no Next.js", "quais as novidades do Python?", "qual a versão mais recente do Node.js?",
  "qual é a última versão do Deno", "qual a versão LTS atual do Node", "compara Next.js e Remix hoje", "compare Bun e Deno atualmente",
  "compara Next.js e Remix hoje, com fontes", "quem ganhou o Nobel de Física? com fontes", "me explica o que é o RAG, com links",
  "vê na internet se o GitHub tá fora do ar", "dá uma olhada na web sobre o Tauri 3",
];
const nonTriggers = [
  "oi", "bom dia, tudo certo?", "o que você acha de TypeScript?", "o que você lembra de mim?", "valeu!", "me explica o que é uma race condition",
  "pesquisa de mercado é importante?", "como funciona busca binária?", "busca binária ou busca linear?", "a pesquisa que você fez estava errada",
  "gostei da pesquisa", "não pesquisa nada, só responde", "sem pesquisar, o que você acha?", "busca na memória onde eu trabalho",
  "procura na conversa o que eu disse ontem", "procura no código onde está o bug", "pesquisa", "pesquisa de novo", "compara Next.js e Remix",
  "qual a sua versão?", "abre as pesquisas", "lembra que eu gosto de pesquisar sobre astronomia", "procura-se desenvolvedor",
  "o que há de novo?", "tenho uma pesquisa científica pra revisar",
];

test("researchRequest recognizes explicit research requests", () => {
  for (const message of triggers) assert.ok(researchRequest(message), "should trigger: " + message);
});

test("researchRequest leaves casual talk, memory questions and nouns alone", () => {
  for (const message of nonTriggers) assert.equal(researchRequest(message), undefined, "should not trigger: " + message);
});

test("researchRequest keeps the user's words as the query and flags requests that lean on the conversation", () => {
  assert.deepEqual(researchRequest("  pesquisa sobre o serviço Zorbex Cloud Pro 9000 "), { query: "pesquisa sobre o serviço Zorbex Cloud Pro 9000", needsContext: false });
  assert.equal(researchRequest("pesquisa isso aí pra mim")?.needsContext, true);
  assert.equal(researchRequest("pesquisa o preço dele")?.needsContext, true);
  assert.equal(researchRequest("pesquisa Bun")?.needsContext, true, "one word alone may need context");
  assert.equal(researchRequest("qual a versão mais recente do Node.js?")?.needsContext, false);
});

test("vaultCommand reads follow-ups about the stored research, with one typo per word forgiven", () => {
  const kinds = (message: string) => { const command = vaultCommand(message); return command ? `${command.kind}${command.generic ? ":generic" : ""}` : undefined; };
  for (const message of ["mostra as fontes", "Mostra as fontes!", "quais as fontes?", "quais são as fontes?", "fontes", "me mostra as fontes", "mostre as fontes da pesquisa",
    "cadê as fontes?", "quais fontes você usou?", "void, mostra as fontes por favor", "mostra as fontse", "mosrta as fontes", "msotra as fontes", "quais as referências?"]) {
    assert.equal(kinds(message), "sources", message);
  }
  for (const message of ["me dá os links", "manda os links", "de onde veio isso?", "de onde você tirou isso?", "links"]) assert.equal(kinds(message), "sources:generic", message);
  for (const message of ["detalha", "detalha mais", "detalhe isso", "mais detalhes", "quero mais detalhes", "explica melhor", "me explica isso melhor", "detlha", "mais detlhes", "aprofunda"]) {
    assert.equal(kinds(message), "details:generic", message);
  }
  for (const message of ["como você pesquisou?", "como voce pesquisou isso", "como vc pesquisou?", "como foi que você pesquisou?", "o que você pesquisou?",
    "onde você buscou?", "como você pesqisou?", "qual foi o método?"]) {
    assert.equal(kinds(message), "method", message);
  }
  for (const message of ["pesquisa de novo", "pesquise novamente", "busca de novo", "refaz a pesquisa", "atualiza a pesquisa", "pesquisa isso de novo"]) assert.equal(kinds(message), "redo", message);
  for (const message of ["atualiza", "atualiza isso", "atualize os dados"]) assert.equal(kinds(message), "redo:generic", message);
  assert.deepEqual(vaultCommand("pesquisa de novo: preço do plano Pro do Nuvemix"), { kind: "redo", generic: false, query: "preço do plano Pro do Nuvemix" });
});

test("vaultCommand leaves ordinary messages alone", () => {
  for (const message of ["oi", "quais as fontes de energia renovável mais baratas?", "explica melhor como funciona o event loop do Node",
    "mostra as fontes tipográficas do projeto", "detalha o plano de migração pro Postgres", "como você pesquisaria isso em SQL?",
    "atualiza o README com as mudanças", "pesquisa sobre o Bun", "me dá os links do repositório e da documentação", "fontes históricas divergem sobre isso",
    "como você está?", "detalhes do pedido 123"]) {
    assert.equal(vaultCommand(message), undefined, message);
  }
});
