import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { MemoryError, memoryLimits, normalizeMemoryText, searchStem, searchTerms, SqlMemoryStore } from "../src/conversation/MemoryStore.js";
import type { StorageSource } from "../src/storage/database.js";
import { postgresSchema, withoutPostgres } from "./support/postgres.js";
import { hasFts5, tempDirectory, withoutFts5 } from "./support/sqliteTemp.js";

const file = () => join(tempDirectory("void-memory-"), "memory.sqlite");
/** FTS5 only runs where SQLite has it, Postgres only where there is one; the SQLite fallback runs everywhere. */
const modes = ["fts5", "fallback", "postgres"] as const;
type Mode = typeof modes[number];
const only = (mode: Mode) => ({ skip: mode === "fts5" ? withoutFts5 : mode === "postgres" && withoutPostgres });

function clock() {
  let at = Date.parse("2026-11-11T12:00:00.000Z");
  return () => new Date(at += 1_000);
}

/** One database that can be opened more than once: a SQLite file, or a Postgres schema. */
async function place(t: TestContext, mode: Mode): Promise<() => StorageSource> {
  if (mode !== "postgres") {
    const filename = file();
    return () => filename;
  }
  const isolated = await postgresSchema(t);
  return () => isolated.connect();
}

function openAt(t: TestContext, mode: Mode, source: StorageSource) {
  const store = new SqlMemoryStore(source, { ...(mode === "postgres" ? {} : { search: mode }), now: clock() });
  t.after(async () => { try { await store.close(); } catch { /* already closed */ } });
  return store;
}

async function open(t: TestContext, mode: Mode, filename?: string) {
  return openAt(t, mode, filename ?? (await place(t, mode))());
}

const rejects = (action: () => Promise<unknown>, code: MemoryError["code"]) =>
  assert.rejects(action, (error) => error instanceof MemoryError && error.code === code);

test("the runtime check picks FTS5 when this Node's SQLite has it, and the fallback otherwise", (t) => {
  const store = new SqlMemoryStore(file());
  t.after(() => store.close());
  assert.equal(store.searchMode, hasFts5 ? "fts5" : "fallback");
});

test("asking for FTS5 where SQLite lacks it fails on open instead of silently searching another way", { skip: hasFts5 && "este SQLite tem FTS5" }, () => {
  assert.throws(() => new SqlMemoryStore(file(), { search: "fts5" }), /não tem FTS5/);
});

for (const mode of modes) {
  test(`[${mode}] creates, reads and lists records oldest first`, only(mode), async (t) => {
    const store = await open(t, mode);
    assert.equal(store.searchMode, mode);
    const { record, created, removed } = await store.add({ kind: "profile", text: "  Se chama   Joelson ", sessionId: "s1", sourceTurnId: "turn-1" });
    assert.equal(created, true);
    assert.deepEqual(removed, []);
    assert.equal(record.text, "Se chama Joelson");
    assert.equal(record.kind, "profile");
    assert.equal(record.sessionId, "s1");
    assert.equal(record.sourceTurnId, "turn-1");
    assert.equal(record.createdAt, record.updatedAt);
    await store.add({ kind: "fact", text: "Prefere TypeScript a JavaScript" });
    assert.deepEqual((await store.list()).map(({ text }) => text), ["Se chama Joelson", "Prefere TypeScript a JavaScript"]);
    assert.deepEqual((await store.list("fact")).map(({ kind }) => kind), ["fact"]);
    assert.deepEqual(await store.get(record.id), record);
    assert.equal(await store.get("not-a-uuid"), undefined);
    assert.equal(await store.count(), 2);
  });

  test(`[${mode}] search ranks by shared words, ignores accents and case, and leaves unrelated records out`, only(mode), async (t) => {
    const store = await open(t, mode);
    await store.add({ kind: "fact", text: "Mora em Recife" });
    await store.add({ kind: "fact", text: "Gosta de café coado" });
    const both = (await store.add({ kind: "fact", text: "Trabalha com logística em Recife, no turno da noite" })).record;
    await store.add({ kind: "profile", text: "Desenvolvedor TypeScript" });
    const results = await store.search("como anda a LOGISTICA aí em recife?");
    assert.equal(results[0]?.id, both.id);
    assert.deepEqual(results.map(({ text }) => text).sort(), ["Mora em Recife", "Trabalha com logística em Recife, no turno da noite"]);
    // Prefix matching: "cafe" finds "café", "desenvolv" finds "Desenvolvedor".
    assert.deepEqual((await store.search("cafe")).map(({ text }) => text), ["Gosta de café coado"]);
    assert.deepEqual((await store.search("desenvolv")).map(({ kind }) => kind), ["profile"]);
    assert.deepEqual(await store.search("recife", { kinds: ["profile"] }), []);
    assert.equal((await store.search("recife", { limit: 1 })).length, 1);
    assert.deepEqual(await store.search("xadrez"), []);
    // Stopwords alone and FTS5 syntax never match or throw.
    assert.deepEqual(await store.search("de o a"), []);
    assert.deepEqual(await store.search('" OR * NEAR( ) recife^'), await store.search("recife"));
  });

  test(`[${mode}] dedupes by normalized text and touches the existing record`, only(mode), async (t) => {
    const store = await open(t, mode);
    const first = (await store.add({ kind: "fact", text: "Gosta de café coado." })).record;
    const again = await store.add({ kind: "fact", text: "gosta  de CAFÉ, coado!!" });
    assert.equal(again.created, false);
    assert.equal(again.record.id, first.id);
    assert.equal(again.record.text, "Gosta de café coado.");
    assert.ok(again.record.updatedAt > first.updatedAt);
    assert.equal((await store.get(first.id))?.updatedAt, again.record.updatedAt);
    assert.equal(await store.count(), 1);
    assert.equal((await store.check({ kind: "fact", text: "GOSTA DE CAFÉ COADO" }))?.id, first.id);
    assert.equal(await store.check({ kind: "fact", text: "Gosta de chá" }), undefined);
    assert.equal(normalizeMemoryText(" Olá,   Mundo! "), "olá mundo");
  });

  test(`[${mode}] rejects invalid input, oversized text and a full store, and never deletes to make room`, only(mode), async (t) => {
    const store = await open(t, mode);
    await rejects(() => store.add({ kind: "fact", text: "   ...  " }), "invalid");
    await rejects(() => store.add({ kind: "other" as "fact", text: "x" }), "invalid");
    await rejects(() => store.add({ kind: "fact", text: 42 as unknown as string }), "invalid");
    await rejects(() => store.add({ kind: "fact", text: "linha\u0000nula" }), "invalid");
    await rejects(() => store.add({ kind: "fact", text: "ok", sessionId: "../x" }), "invalid");
    await rejects(() => store.add({ kind: "fact", text: "a".repeat(memoryLimits.textChars + 1) }), "too_long");
    await store.add({ kind: "fact", text: "a".repeat(memoryLimits.textChars) });
    await store.add({ kind: "summary", text: "b ".repeat(memoryLimits.summaryChars / 2).trim() });
    await rejects(() => store.add({ kind: "summary", text: "c".repeat(memoryLimits.summaryChars + 1) }), "too_long");
    for (let index = await store.count(); index < memoryLimits.records; index++) await store.add({ kind: "fact", text: `fato número ${index}` });
    assert.equal(await store.count(), memoryLimits.records);
    // Changed in v2: at the limit, the oldest session summary makes room for what the user said. This used to be
    // refused. Facts and profile lines are still never dropped automatically.
    assert.equal((await store.add({ kind: "fact", text: "um fato a mais" })).created, true);
    assert.deepEqual(await store.list("summary"), []);
    assert.equal(await store.count(), memoryLimits.records);
    await rejects(() => store.add({ kind: "fact", text: "mais um ainda" }), "full");
    await rejects(() => store.add({ kind: "summary", text: "resumo sem lugar" }), "full");
    await assert.rejects(() => store.add({ kind: "profile", text: "outro" }), /limite de 500 registros.*Nada foi apagado/);
    // A duplicate still resolves to the existing record when full.
    assert.equal((await store.add({ kind: "fact", text: "Fato número 7" })).created, false);
    assert.equal(await store.count(), memoryLimits.records);
  });

  test(`[${mode}] summaries rotate, keeping the three most recent and reporting what was removed`, only(mode), async (t) => {
    const store = await open(t, mode);
    const ids: string[] = [];
    for (const n of [1, 2, 3]) ids.push((await store.add({ kind: "summary", text: `Resumo ${n}` })).record.id);
    const fourth = await store.add({ kind: "summary", text: "Resumo 4" });
    assert.deepEqual(fourth.removed, [ids[0]]);
    assert.deepEqual((await store.list("summary")).map(({ text }) => text), ["Resumo 2", "Resumo 3", "Resumo 4"]);
    assert.deepEqual((await store.search("resumo", { limit: 10 })).length, 3);
  });

  test(`[${mode}] delete and clear remove rows for real, including from search`, only(mode), async (t) => {
    const store = await open(t, mode);
    const keep = (await store.add({ kind: "fact", text: "Mora em Recife" })).record;
    const drop = (await store.add({ kind: "fact", text: "Mora em Olinda" })).record;
    assert.equal(await store.delete(drop.id), true);
    assert.equal(await store.delete(drop.id), false);
    assert.equal(await store.delete("../../etc"), false);
    assert.equal(await store.get(drop.id), undefined);
    assert.deepEqual((await store.search("mora")).map(({ id }) => id), [keep.id]);
    // Deleted text can be saved again: nothing was left behind as a tombstone.
    assert.equal((await store.add({ kind: "fact", text: "Mora em Olinda" })).created, true);
    assert.equal(await store.clear(), 2);
    assert.deepEqual(await store.list(), []);
    assert.deepEqual(await store.search("mora"), []);
  });

  test(`[${mode}] update replaces the text in place, re-indexes it and validates like add`, only(mode), async (t) => {
    const store = await open(t, mode);
    const record = (await store.add({ kind: "fact", text: "Mora em Recife", sessionId: "s1" })).record;
    const other = (await store.add({ kind: "fact", text: "Gosta de café" })).record;
    const updated = await store.update(record.id, "Mora em Olinda");
    assert.deepEqual({ ...updated, updatedAt: "" }, { ...record, text: "Mora em Olinda", updatedAt: "" });
    assert.ok(updated.updatedAt > record.updatedAt);
    assert.deepEqual(await store.get(record.id), updated);
    assert.deepEqual((await store.search("olinda")).map(({ id }) => id), [record.id]);
    assert.deepEqual(await store.search("recife"), []);
    // The old text is free again and the new one is taken.
    assert.equal((await store.add({ kind: "fact", text: "mora em recife" })).created, true);
    await rejects(() => store.update(record.id, "gosta de CAFÉ!"), "invalid");
    await assert.rejects(() => store.update(record.id, "gosta de café"), new RegExp(`id ${other.id}`));
    await rejects(() => store.update(record.id, "senha: hunter22"), "secret");
    await rejects(() => store.update(record.id, "x".repeat(301)), "too_long");
    await rejects(() => store.update("00000000-0000-4000-8000-000000000000", "ok"), "not_found");
    await rejects(() => store.update("nope", "ok"), "not_found");
    assert.equal((await store.get(record.id))?.text, "Mora em Olinda");
    // Updating to the same text (or a case variant of it) is allowed.
    assert.equal((await store.update(record.id, "MORA EM OLINDA")).text, "MORA EM OLINDA");
  });

  test(`[${mode}] records and summary marks survive reopening the file`, only(mode), async (t) => {
    const database = await place(t, mode);
    const first = openAt(t, mode, database());
    const record = (await first.add({ kind: "fact", text: "Usa Biome no lugar do ESLint" })).record;
    await first.markSummarized("old-session", 4);
    await first.close();
    const second = openAt(t, mode, database());
    assert.deepEqual(await second.list(), [record]);
    assert.deepEqual((await second.search("biome")).map(({ id }) => id), [record.id]);
    assert.equal(await second.summarizedTurns("old-session"), 4);
    assert.equal(await second.summarizedTurns("never"), 0);
    await second.markSummarized("old-session", 6);
    assert.equal(await second.summarizedTurns("old-session"), 6);
  });

  test(`[${mode}] secrets are rejected before anything is written`, only(mode), async (t) => {
    const store = await open(t, mode);
    const key = "sk-or-v1-" + "a1b2c3d4".repeat(6);
    await assert.rejects(() => store.add({ kind: "fact", text: "Minha chave é " + key }), (error) =>
      error instanceof MemoryError && error.code === "secret" && !error.message.includes(key) && /chave de API/.test(error.message));
    assert.equal(await store.count(), 0);
  });
}

test("the FTS5 index is rebuilt on open, so writes made in fallback mode are searchable", { skip: withoutFts5 }, async (t) => {
  const filename = file();
  const fallback = await open(t, "fallback", filename);
  // Create the FTS table first so the fallback writes leave it stale.
  await (await open(t, "fts5", filename)).close();
  const record = (await fallback.add({ kind: "fact", text: "Treina calistenia" })).record;
  await fallback.close();
  const fts = await open(t, "fts5", filename);
  assert.deepEqual((await fts.search("calistenia")).map(({ id }) => id), [record.id]);
});

test("the memory tables live in the same SQLite file as the conversation and are STRICT", async (t) => {
  const filename = file();
  const { SqlConversationStore } = await import("../src/conversation/ConversationStore.js");
  const conversations = new SqlConversationStore(filename);
  const store = await open(t, "fallback", filename);
  t.after(() => conversations.close());
  await conversations.recordDirect("s", "oi", "olá");
  await store.add({ kind: "fact", text: "ok" });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(filename);
  t.after(() => db.close());
  const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all();
  for (const name of ["conversation_turns", "memory_records", "memory_summary_marks"]) {
    assert.ok(tables.some((row) => row.name === name), name);
  }
  for (const name of ["memory_records", "memory_summary_marks"]) {
    assert.match(String(tables.find((row) => row.name === name)?.sql), /\)\s*STRICT$/);
  }
});

for (const mode of modes) {
  test(`[${mode}] Portuguese search: stopwords out, accents folded, "trabalho" meets "trabalha"`, only(mode), async (t) => {
    const store = await open(t, mode);
    const job = (await store.add({ kind: "fact", text: "O usuário trabalha na Florarte." })).record;
    await store.add({ kind: "fact", text: "Gosta de café coado" });
    await store.add({ kind: "profile", text: "Treina calistenia" });
    for (const query of ["me diga onde eu trabalho", "onde eu trabalho?", "Florarte", "você sabe alguma coisa sobre a FLORARTE?",
      "quero trabalhar menos", "trabalhou ontem"]) {
      assert.deepEqual((await store.search(query)).map(({ id }) => id), [job.id], query);
    }
    // Questions made only of stopwords, and unrelated topics, bring nothing back.
    for (const query of ["me diga onde", "você sabe?", "o que é isso", "receita de bolo", "não"]) {
      assert.deepEqual(await store.search(query), [], query);
    }
  });
}

test("search terms drop Portuguese stopwords even when written with accents", () => {
  assert.deepEqual(searchTerms("Você não sabe onde eu trabalho? Diga aí"), ["trabalho"]);
  assert.deepEqual(searchTerms("Também já está na memória"), []);
  assert.equal(searchStem("trabalhar"), "traba");
  assert.equal(searchStem("café"), "café");
});
