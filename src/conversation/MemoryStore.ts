import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Database, Queryable, StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";
import { detectSecret, secretRefusal } from "./secrets.js";

export const memoryKinds = ["profile", "fact", "summary"] as const;
export type MemoryKind = typeof memoryKinds[number];

/** Something VOID keeps about the host's user across sessions. It belongs to the user, not to a session. */
export const memoryOrigins = ["explicit", "extracted", "summary"] as const;
/** explicit: the user asked to remember it. extracted: the host inferred it from what the user said. summary: a session summary. */
export type MemoryOrigin = typeof memoryOrigins[number];

export interface MemoryRecord {
  readonly id: string;
  readonly kind: MemoryKind;
  readonly text: string;
  readonly origin: MemoryOrigin;
  /** Normalized theme ("trabalho", "moradia", "gosta:cafe"). One record per topic: a new statement replaces the old one. */
  readonly topic?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Conversation turn that produced the record, when there was one. */
  readonly sourceTurnId?: string;
  /** Session where it was recorded. Informational only: every session sees every record. */
  readonly sessionId?: string;
}

export interface MemoryInput {
  readonly kind: MemoryKind;
  readonly text: string;
  /** Defaults to "summary" for summaries and "explicit" otherwise. */
  readonly origin?: MemoryOrigin;
  readonly sourceTurnId?: string;
  readonly sessionId?: string;
}

export interface MemoryWrite {
  readonly record: MemoryRecord;
  /** False when the same normalized text was already stored; the existing record is returned and touched. */
  readonly created: boolean;
  /** Older summaries removed by the rotation that keeps only the latest few. Always empty for other kinds. */
  readonly removed: readonly string[];
}

export const memoryLimits = Object.freeze({ textChars: 300, summaryChars: 1_200, records: 500, summaries: 3, queryChars: 500 });

export type MemoryErrorCode = "invalid" | "too_long" | "full" | "secret" | "not_found";

/** Safe to show to the model or the user: messages never repeat the rejected text. */
export class MemoryError extends Error {
  override readonly name = "MemoryError";
  constructor(readonly code: MemoryErrorCode, message: string) { super(message); }
}

/** What remember() did with a statement about a topic. */
export interface TopicWrite {
  readonly record: MemoryRecord;
  /** created: no record had this topic. updated: the record of this topic got the new text. unchanged: same text as before. */
  readonly outcome: "created" | "updated" | "unchanged";
}

export interface MemorySearch {
  /** At most this many results. Defaults to 5, capped at 50. */
  readonly limit?: number;
  readonly kinds?: readonly MemoryKind[];
}

export interface MemoryStore {
  /**
   * "fts5" when SQLite has full-text search, "fallback" (word-overlap scoring) when it does not, "postgres" in
   * production (Portuguese full text without accents). All keep the same contract.
   */
  readonly searchMode: "fts5" | "fallback" | "postgres";
  /** Validates without writing and returns the duplicate already stored, if any. Throws MemoryError. */
  check(input: MemoryInput): Promise<MemoryRecord | undefined>;
  /** Throws MemoryError when the text is empty, too long, looks like a secret or the store is full. */
  add(input: MemoryInput): Promise<MemoryWrite>;
  /**
   * Replaces the text of a record, keeping its id, kind and creation date. Same validation as add. Throws
   * MemoryError not_found for an unknown id and invalid when another record already holds the same text.
   */
  update(id: string, text: string): Promise<MemoryRecord>;
  /**
   * Stores a statement under a topic, replacing the text of the record that already holds the topic instead of
   * adding a second one. A record without topic that has the same text takes the topic. Same validation as add.
   */
  remember(input: MemoryInput & { readonly topic: string }): Promise<TopicWrite>;
  /** Gives a topic to a record that has none. Returns false when the id is unknown or the topic is already taken. */
  adoptTopic(id: string, topic: string): Promise<boolean>;
  byTopic(topic: string): Promise<MemoryRecord | undefined>;
  get(id: string): Promise<MemoryRecord | undefined>;
  /** Oldest first. */
  list(kind?: MemoryKind): Promise<MemoryRecord[]>;
  count(): Promise<number>;
  /** Records sharing words with the query, most relevant first. Records with nothing in common are left out. */
  search(query: string, options?: MemorySearch): Promise<MemoryRecord[]>;
  /** Removes the row for real. Returns false when the id does not exist. */
  delete(id: string): Promise<boolean>;
  /** Removes every record and returns how many were removed. */
  clear(): Promise<number>;
  /** Turns of a conversation session already covered by a summary (0 when none). */
  summarizedTurns(sessionId: string): Promise<number>;
  markSummarized(sessionId: string, turns: number): Promise<void>;
}

const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isMemoryId = (value: unknown): value is string => typeof value === "string" && uuidPattern.test(value);

/** Lowercase, punctuation and symbols removed, repeated whitespace collapsed. Two texts with the same key are duplicates. */
export function normalizeMemoryText(text: string): string {
  return text.normalize("NFC").toLowerCase().replace(/[\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim();
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();

// Folded the same way as the terms (no accents), otherwise "não" or "você" would never match.
const stopwords = new Set(fold("a o e é as os um uma uns umas de do da dos das no na nos nas num numa em ao aos à às por pra pro para com sem " +
  "que se eu tu ele ela nós vós eles elas me te lhe mim meu minha meus minhas seu sua seus suas isso isto aquilo esse essa este esta " +
  "não sim mais muito já também como quando onde qual quais quem ou mas foi ser ter tem está estou sou vai vou " +
  "você vc vcs diga diz dizer fala falar conta contar sabe saber sei lembra lembre lembrar lembrou memória alguma algum alguém " +
  "coisa coisas sobre aqui aí lá então porque pq tudo nada até agora ainda só pode posso favor por favor oi olá " +
  "the an and or of to in on at for is are was be it this that my your i you me we with what where who do does tell know").split(" "));

/** Accent-insensitive search terms, the same way the FTS5 tokenizer (unicode61, remove_diacritics 2) splits text. */
export function searchTerms(text: string): string[] {
  const words = fold(text).split(/[^\p{L}\p{N}]+/u);
  return [...new Set(words.filter((word) => word.length >= 2 && !stopwords.has(word)))].slice(0, 16);
}

/**
 * A light Portuguese stem: the first five letters, so "trabalho", "trabalha" and "trabalhar" meet on "traba".
 * Shorter terms are kept whole. Search matches any word that starts with the stem, in both search paths.
 */
export const searchStem = (term: string) => term.length > 5 ? term.slice(0, 5) : term;

let fts5: boolean | undefined;
function fts5Available(): boolean {
  if (fts5 !== undefined) return fts5;
  const probe = new DatabaseSync(":memory:");
  try {
    probe.exec("CREATE VIRTUAL TABLE void_fts5_probe USING fts5(x)");
    return fts5 = true;
  } catch { return fts5 = false; }
  finally { probe.close(); }
}

function createSchema(db: DatabaseSync, indexed: boolean): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_records (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('profile', 'fact', 'summary')),
      text TEXT NOT NULL,
      normalized TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      source_turn_id TEXT,
      session_id TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS memory_records_kind ON memory_records(kind, updated_at);
    CREATE TABLE IF NOT EXISTS memory_summary_marks (
      session_id TEXT PRIMARY KEY,
      turns INTEGER NOT NULL CHECK (turns >= 0),
      updated_at TEXT NOT NULL
    ) STRICT;
  `);
  // Columns added after the first release. Existing rows keep working: origin is derived from the kind.
  const columns = db.prepare("PRAGMA table_info(memory_records)").all().map(({ name }) => name);
  if (!columns.includes("origin")) {
    db.exec("ALTER TABLE memory_records ADD COLUMN origin TEXT NOT NULL DEFAULT 'explicit'");
    db.exec("UPDATE memory_records SET origin = 'summary' WHERE kind = 'summary'");
  }
  if (!columns.includes("topic")) db.exec("ALTER TABLE memory_records ADD COLUMN topic TEXT");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS memory_records_topic ON memory_records(topic) WHERE topic IS NOT NULL");
  if (!indexed) return;
  // The index is derived data. Rebuilding it on open also repairs writes made by a fallback-mode process.
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(id UNINDEXED, body, tokenize = 'unicode61 remove_diacritics 2');
      DELETE FROM memory_fts; INSERT INTO memory_fts(id, body) SELECT id, text FROM memory_records;`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function cleanText(kind: MemoryKind, raw: unknown): string {
  if (typeof raw !== "string") throw new MemoryError("invalid", "O texto da memória precisa ser uma string.");
  // Facts and profile lines are one line each; summaries may keep paragraphs.
  const text = kind === "summary" ? raw.replace(/[^\S\n]+/g, " ").replace(/\n{3,}/g, "\n\n").trim() : raw.replace(/\s+/g, " ").trim();
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) throw new MemoryError("invalid", "O texto tem caracteres de controle.");
  if (!normalizeMemoryText(text)) throw new MemoryError("invalid", "O texto da memória está vazio.");
  const limit = kind === "summary" ? memoryLimits.summaryChars : memoryLimits.textChars;
  if (text.length > limit) throw new MemoryError("too_long", `O texto passa de ${limit} caracteres. Resuma em uma frase curta.`);
  const secret = detectSecret(text);
  if (secret) throw new MemoryError("secret", secretRefusal(secret));
  return text;
}

const topicPattern = /^[a-z0-9]+(?:[:-][a-z0-9]+)*$/;
function cleanTopic(value: unknown): string {
  if (typeof value !== "string" || value.length > 80 || !topicPattern.test(value)) throw new MemoryError("invalid", "Tema de memória inválido.");
  return value;
}

function optionalId(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new MemoryError("invalid", `${label} inválido.`);
  return value;
}

export class SqlMemoryStore implements MemoryStore {
  readonly searchMode: "fts5" | "fallback" | "postgres";
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;
  private readonly now: () => Date;

  /** `search` chooses the SQLite search path; on Postgres it has no effect. */
  constructor(source: StorageSource, options: { search?: "auto" | "fts5" | "fallback"; now?: () => Date } = {}) {
    const requested = options.search ?? "auto";
    const sqlite = typeof source === "string" || source.dialect === "sqlite";
    const indexed = sqlite && requested !== "fallback" && fts5Available();
    if (sqlite && requested === "fts5" && !indexed) throw new Error("O SQLite deste Node não tem FTS5.");
    this.searchMode = sqlite ? indexed ? "fts5" : "fallback" : "postgres";
    const { db, close } = openStore(source, (raw) => createSchema(raw, indexed));
    this.db = db;
    this.closeDatabase = close;
    this.now = options.now ?? (() => new Date());
  }

  close(): Promise<void> { return this.closeDatabase(); }

  async check(input: MemoryInput): Promise<MemoryRecord | undefined> {
    return (await this.validate(this.db, input)).existing;
  }

  add(input: MemoryInput): Promise<MemoryWrite> {
    return this.write(async (tx): Promise<MemoryWrite> => {
      const { kind, text, normalized, existing, sourceTurnId, sessionId, origin } = await this.validate(tx, input);
      const at = this.now().toISOString();
      if (existing) {
        await tx.run("UPDATE memory_records SET updated_at = ? WHERE id = ?", [at, existing.id]);
        return { record: { ...existing, updatedAt: at }, created: false, removed: [] };
      }
      const id = await this.insert(tx, { kind, text, normalized, at, sourceTurnId, sessionId, origin });
      const removed = kind !== "summary" ? [] : (await tx.all(
        "SELECT id FROM memory_records WHERE kind = 'summary' ORDER BY created_at DESC, rowid DESC",
      )).slice(memoryLimits.summaries).flatMap(({ id: old }) => typeof old === "string" ? [old] : []);
      for (const old of removed) await this.remove(tx, old);
      const record: MemoryRecord = { id, kind, text, origin, createdAt: at, updatedAt: at,
        ...(sourceTurnId ? { sourceTurnId } : {}), ...(sessionId ? { sessionId } : {}) };
      return { record, created: true, removed };
    });
  }

  remember(input: MemoryInput & { readonly topic: string }): Promise<TopicWrite> {
    return this.write(async (tx): Promise<TopicWrite> => {
      const topic = cleanTopic(input.topic);
      if (input.kind === "summary") throw new MemoryError("invalid", "Resumos não têm tema.");
      const text = cleanText(input.kind, input.text);
      const normalized = normalizeMemoryText(text);
      const at = this.now().toISOString();
      const held = await this.topicOf(tx, topic);
      const same = await tx.get("SELECT * FROM memory_records WHERE normalized = ?", [normalized]);
      const twin = same ? this.read(same) : undefined;
      if (held && twin?.id === held.id) {
        await tx.run("UPDATE memory_records SET updated_at = ? WHERE id = ?", [at, held.id]);
        return { record: { ...held, updatedAt: at }, outcome: "unchanged" };
      }
      if (twin) {
        // The same sentence is already stored elsewhere. It becomes the record of this topic; a stale one goes away.
        const takes = twin.topic === undefined || held !== undefined;
        if (held) await this.remove(tx, held.id);
        if (takes) await tx.run("UPDATE memory_records SET topic = ?, updated_at = ? WHERE id = ?", [topic, at, twin.id]);
        return { record: { ...twin, updatedAt: at, ...(takes ? { topic } : {}) }, outcome: held ? "updated" : "unchanged" };
      }
      if (held) {
        await this.rewrite(tx, held.id, text, normalized, at);
        return { record: { ...held, text, updatedAt: at }, outcome: "updated" };
      }
      const { sourceTurnId, sessionId, origin, kind } = await this.validate(tx, input);
      const id = await this.insert(tx, { kind, text, normalized, at, sourceTurnId, sessionId, origin, topic });
      return { record: { id, kind, text, origin, topic, createdAt: at, updatedAt: at,
        ...(sourceTurnId ? { sourceTurnId } : {}), ...(sessionId ? { sessionId } : {}) }, outcome: "created" };
    });
  }

  async adoptTopic(id: string, topic: string): Promise<boolean> {
    if (!isMemoryId(id)) return false;
    const clean = cleanTopic(topic);
    return this.write(async (tx) => !await this.topicOf(tx, clean) && (await tx.run(
      "UPDATE memory_records SET topic = ? WHERE id = ? AND topic IS NULL AND kind <> 'summary'", [clean, id])).changes === 1);
  }

  byTopic(topic: string): Promise<MemoryRecord | undefined> {
    return this.topicOf(this.db, topic);
  }

  update(id: string, text: string): Promise<MemoryRecord> {
    return this.write(async (tx) => {
      const current = await this.find(tx, id);
      if (!current) throw new MemoryError("not_found", "Não existe registro com esse id.");
      const clean = cleanText(current.kind, text);
      const normalized = normalizeMemoryText(clean);
      const other = await tx.get("SELECT id FROM memory_records WHERE normalized = ? AND id <> ?", [normalized, id]);
      if (other) throw new MemoryError("invalid", `Já existe outro registro com esse texto (id ${String(other.id)}). Apague um dos dois com forget.`);
      const at = this.now().toISOString();
      await this.rewrite(tx, id, clean, normalized, at);
      return { ...current, text: clean, updatedAt: at };
    });
  }

  get(id: string): Promise<MemoryRecord | undefined> {
    return this.find(this.db, id);
  }

  list(kind?: MemoryKind): Promise<MemoryRecord[]> {
    return this.listed(this.db, kind);
  }

  count(): Promise<number> {
    return this.total(this.db);
  }

  async search(query: string, options: MemorySearch = {}): Promise<MemoryRecord[]> {
    const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 5)));
    const kinds = options.kinds?.length ? options.kinds.filter((kind) => memoryKinds.includes(kind)) : [...memoryKinds];
    const terms = searchTerms(query.slice(0, memoryLimits.queryChars));
    if (!terms.length || !kinds.length) return [];
    const stems = [...new Set(terms.map(searchStem))];
    const placeholders = kinds.map(() => "?").join(", ");
    if (this.searchMode === "postgres") return this.searchPostgres(terms, stems, kinds, limit);
    if (this.searchMode === "fts5") {
      // Terms only hold letters and digits, so quoting them is enough to keep FTS5 syntax out of the query.
      const match = stems.map((stem) => `"${stem}"*`).join(" OR ");
      return (await this.db.all(`
        SELECT r.* FROM memory_fts f JOIN memory_records r ON r.id = f.id
        WHERE memory_fts MATCH ? AND r.kind IN (${placeholders})
        ORDER BY bm25(memory_fts), r.updated_at DESC, r.rowid DESC LIMIT ?
      `, [match, ...kinds, limit])).map((row) => this.read(row));
    }
    const scored = (await this.db.all(`SELECT *, rowid AS position FROM memory_records WHERE kind IN (${placeholders})`, kinds))
      .map((row) => {
        const words = searchTerms(String(row.text));
        const score = stems.filter((stem) => words.some((word) => word.startsWith(stem))).length;
        return { row, score, position: Number(row.position) };
      })
      .filter(({ score }) => score > 0);
    scored.sort((a, b) => b.score - a.score || String(b.row.updated_at).localeCompare(String(a.row.updated_at)) ||
      b.position - a.position);
    return scored.slice(0, limit).map(({ row }) => this.read(row));
  }

  /** Portuguese full text and word prefixes, both without accents; plain ILIKE when neither finds anything. */
  private async searchPostgres(terms: string[], stems: string[], kinds: readonly MemoryKind[], limit: number): Promise<MemoryRecord[]> {
    const placeholders = kinds.map(() => "?").join(", ");
    try {
      const rows = await this.db.all(`
        SELECT r.* FROM memory_records r, to_tsquery('void_pt', ?) AS pt, to_tsquery('void_plain', ?) AS plain
        WHERE r.kind IN (${placeholders}) AND (to_tsvector('void_pt', r.text) @@ pt OR to_tsvector('void_plain', r.text) @@ plain)
        ORDER BY ts_rank(to_tsvector('void_pt', r.text), pt) + ts_rank(to_tsvector('void_plain', r.text), plain) DESC,
          r.updated_at DESC, r.rowid DESC LIMIT ?
      `, [terms.join(" | "), stems.map((stem) => `${stem}:*`).join(" | "), ...kinds, limit]);
      if (rows.length) return rows.map((row) => this.read(row));
    } catch { console.warn("VOID: a busca textual do Postgres falhou; usando ILIKE."); }
    const matches = stems.map(() => "(' ' || public.unaccent(normalized)) ILIKE ?").join(" OR ");
    return (await this.db.all(`
      SELECT * FROM memory_records WHERE kind IN (${placeholders}) AND (${matches})
      ORDER BY updated_at DESC, rowid DESC LIMIT ?
    `, [...kinds, ...stems.map((stem) => `% ${stem}%`), limit])).map((row) => this.read(row));
  }

  async delete(id: string): Promise<boolean> {
    if (!isMemoryId(id)) return false;
    return this.write((tx) => this.remove(tx, id));
  }

  clear(): Promise<number> {
    return this.write(async (tx) => {
      const { changes } = await tx.run("DELETE FROM memory_records");
      if (this.searchMode === "fts5") await tx.run("DELETE FROM memory_fts");
      return changes;
    });
  }

  async summarizedTurns(sessionId: string): Promise<number> {
    const row = await this.db.get("SELECT turns FROM memory_summary_marks WHERE session_id = ?", [sessionId]);
    return typeof row?.turns === "number" ? row.turns : 0;
  }

  async markSummarized(sessionId: string, turns: number): Promise<void> {
    if (!optionalId(sessionId, "Sessão") || !Number.isSafeInteger(turns) || turns < 0) throw new MemoryError("invalid", "Marca de resumo inválida.");
    await this.db.run(`INSERT INTO memory_summary_marks (session_id, turns, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET turns = excluded.turns, updated_at = excluded.updated_at`,
      [sessionId, turns, this.now().toISOString()]);
  }

  /** Every change to the records goes through one lock: validation (duplicates, limits) and the write are atomic. */
  private write<T>(action: (tx: Queryable) => Promise<T>): Promise<T> {
    return this.db.transaction("memory", action);
  }

  private async topicOf(db: Queryable, topic: string): Promise<MemoryRecord | undefined> {
    const row = await db.get("SELECT * FROM memory_records WHERE topic = ?", [topic]);
    return row ? this.read(row) : undefined;
  }

  private async find(db: Queryable, id: string): Promise<MemoryRecord | undefined> {
    if (!isMemoryId(id)) return undefined;
    const row = await db.get("SELECT * FROM memory_records WHERE id = ?", [id]);
    return row ? this.read(row) : undefined;
  }

  private async listed(db: Queryable, kind?: MemoryKind): Promise<MemoryRecord[]> {
    const rows = kind === undefined
      ? await db.all("SELECT * FROM memory_records ORDER BY created_at, rowid")
      : await db.all("SELECT * FROM memory_records WHERE kind = ? ORDER BY created_at, rowid", [kind]);
    return rows.map((row) => this.read(row));
  }

  private async total(db: Queryable): Promise<number> {
    const row = await db.get("SELECT count(*) AS total FROM memory_records");
    return typeof row?.total === "number" ? row.total : 0;
  }

  private async validate(db: Queryable, input: MemoryInput) {
    if (!memoryKinds.includes(input.kind)) throw new MemoryError("invalid", "Tipo de memória inválido.");
    const text = cleanText(input.kind, input.text);
    const sourceTurnId = optionalId(input.sourceTurnId, "Turno de origem");
    const sessionId = optionalId(input.sessionId, "Sessão");
    const normalized = normalizeMemoryText(text);
    const row = await db.get("SELECT * FROM memory_records WHERE normalized = ?", [normalized]);
    const existing = row ? this.read(row) : undefined;
    if (!existing) {
      // A summary replaces the oldest one once the rotation is full, so it does not grow the store. A fact or a
      // profile line may take the place of the oldest summary (see insert); it never pushes out another fact.
      const summaries = (await this.listed(db, "summary")).length;
      const rotates = input.kind === "summary" && summaries >= memoryLimits.summaries;
      const evicts = input.kind !== "summary" && summaries > 0;
      if (!rotates && !evicts && await this.total(db) >= memoryLimits.records) {
        throw new MemoryError("full", `A memória chegou ao limite de ${memoryLimits.records} registros. ` +
          "Peça ao usuário para apagar registros antigos antes de gravar novos. Nada foi apagado automaticamente.");
      }
    }
    const origin = input.origin ?? (input.kind === "summary" ? "summary" : "explicit");
    if (!memoryOrigins.includes(origin) || (origin === "summary") !== (input.kind === "summary")) {
      throw new MemoryError("invalid", "Origem de memória inválida.");
    }
    return { kind: input.kind, text, normalized, existing, sourceTurnId, sessionId, origin };
  }

  private async insert(tx: Queryable, row: { kind: MemoryKind; text: string; normalized: string; at: string; origin: MemoryOrigin;
    sourceTurnId: string | undefined; sessionId: string | undefined; topic?: string }): Promise<string> {
    // At the limit, the oldest session summary makes room. Summaries are the least important records and can be
    // written again; what the user said about themselves is never dropped automatically.
    if (row.kind !== "summary" && await this.total(tx) >= memoryLimits.records) {
      const oldest = await tx.get("SELECT id FROM memory_records WHERE kind = 'summary' ORDER BY created_at, rowid LIMIT 1");
      if (typeof oldest?.id === "string") await this.remove(tx, oldest.id);
    }
    const id = randomUUID();
    await tx.run(`INSERT INTO memory_records (id, kind, text, normalized, created_at, updated_at, source_turn_id, session_id, origin, topic)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [id, row.kind, row.text, row.normalized, row.at, row.at,
      row.sourceTurnId ?? null, row.sessionId ?? null, row.origin, row.topic ?? null]);
    if (this.searchMode === "fts5") await tx.run("INSERT INTO memory_fts(id, body) VALUES (?, ?)", [id, row.text]);
    return id;
  }

  private async rewrite(tx: Queryable, id: string, text: string, normalized: string, at: string): Promise<void> {
    await tx.run("UPDATE memory_records SET text = ?, normalized = ?, updated_at = ? WHERE id = ?", [text, normalized, at, id]);
    if (this.searchMode === "fts5") await tx.run("UPDATE memory_fts SET body = ? WHERE id = ?", [text, id]);
  }

  private async remove(tx: Queryable, id: string): Promise<boolean> {
    const { changes } = await tx.run("DELETE FROM memory_records WHERE id = ?", [id]);
    if (this.searchMode === "fts5") await tx.run("DELETE FROM memory_fts WHERE id = ?", [id]);
    return changes === 1;
  }

  private read(row: Record<string, unknown>): MemoryRecord {
    const { id, kind, text, created_at: createdAt, updated_at: updatedAt, source_turn_id: sourceTurnId, session_id: sessionId } = row;
    if (typeof id !== "string" || !memoryKinds.some((value) => value === kind) || typeof text !== "string" ||
        typeof createdAt !== "string" || typeof updatedAt !== "string") throw new Error("Invalid memory record.");
    const origin = memoryOrigins.find((value) => value === row.origin) ?? (kind === "summary" ? "summary" : "explicit");
    return { id, kind: kind as MemoryKind, text, origin, createdAt, updatedAt,
      ...(typeof row.topic === "string" ? { topic: row.topic } : {}),
      ...(typeof sourceTurnId === "string" ? { sourceTurnId } : {}), ...(typeof sessionId === "string" ? { sessionId } : {}) };
  }
}
