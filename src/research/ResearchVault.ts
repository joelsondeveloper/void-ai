import { randomUUID } from "node:crypto";
import type { Database, Queryable, Row, SqlValue, StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";
import type { ResearchSource } from "../types/research.js";
import { freshnessOf, normalizeQuery, querySimilarity, type Freshness } from "./researchIntent.js";

/**
 * The research vault: what each web research found, kept for a short time (20 days by default) in its own tables.
 * The conversation gets a short summary; sources, details, the raw pages and what was actually searched stay here
 * for follow-up questions. This is not the user's memory: nothing here goes to MemoryStore, to /api/memory, to the
 * memory block of the prompt or to the memory agent.
 */
export interface VaultEvents {
  /** Search provider used, when one is configured. */
  readonly provider?: string;
  readonly searchAvailable: boolean;
  /** Searches that were really made, in order. */
  readonly queries: readonly string[];
  /** Pages that were really read. */
  readonly opened: readonly { readonly url: string; readonly status?: number }[];
  /** Addresses the network guard refused, with the reason. */
  readonly refused: readonly { readonly url: string; readonly reason: string }[];
}

export interface VaultPage {
  readonly url: string;
  readonly title: string;
  readonly text: string;
  readonly fetchedAt: string;
}

export interface ResearchNoteMeta {
  readonly id: string;
  readonly sessionId?: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly pinned: boolean;
  readonly query: string;
  readonly normalizedQuery: string;
  readonly freshness: Freshness;
  readonly summary: string;
  readonly sourceCount: number;
  readonly bytes: number;
}

export interface ResearchNote extends ResearchNoteMeta {
  /** The full answer with [n] citations, validated by the code against `sources`. */
  readonly details: string;
  readonly sources: readonly ResearchSource[];
  readonly events: VaultEvents;
}

export interface NoteInput {
  readonly sessionId?: string | undefined;
  readonly query: string;
  readonly freshness?: Freshness;
  readonly summary: string;
  readonly details: string;
  readonly sources: readonly ResearchSource[];
  readonly events: VaultEvents;
  readonly pages: readonly VaultPage[];
}

export interface VaultOptions {
  readonly ttlDays?: number;
  readonly maxNotes?: number;
  readonly maxBytes?: number;
  readonly now?: () => number;
}

export const vaultLimits = Object.freeze({
  ttlDays: 20, maxNotes: 200, maxBytes: 24 * 1024 * 1024, pageChars: 12_000, pagesPerNote: 8,
  queryChars: 1_000, summaryChars: 1_500, detailsChars: 24_000, sources: 40,
});

const day = 86_400_000;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isNoteId = (value: unknown): value is string => typeof value === "string" && uuidPattern.test(value);

function positive(value: string | undefined, fallback: number, max: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 1 && number <= max ? number : fallback;
}

/** VOID_RESEARCH_TTL_DAYS (default 20) and VOID_RESEARCH_MAX_NOTES (default 200). Invalid values keep the default. */
export function vaultOptions(env: NodeJS.ProcessEnv = process.env): VaultOptions {
  return { ttlDays: positive(env.VOID_RESEARCH_TTL_DAYS, vaultLimits.ttlDays, 3_650),
    maxNotes: positive(env.VOID_RESEARCH_MAX_NOTES, vaultLimits.maxNotes, 10_000) };
}

const metaColumns = "id, session_id, created_at, expires_at, pinned, query, normalized_query, freshness, summary, source_count, bytes";

export class SqlResearchVault {
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;
  private readonly ttlMs: number;
  private readonly maxNotes: number;
  private readonly maxBytes: number;
  private readonly now: () => number;

  constructor(source: StorageSource, options: VaultOptions = {}) {
    this.ttlMs = (options.ttlDays ?? vaultLimits.ttlDays) * day;
    this.maxNotes = options.maxNotes ?? vaultLimits.maxNotes;
    this.maxBytes = options.maxBytes ?? vaultLimits.maxBytes;
    this.now = options.now ?? Date.now;
    // Idempotent: every statement can run again on an existing file.
    const { db, close } = openStore(source, (raw) => raw.exec(`
      CREATE TABLE IF NOT EXISTS research_notes (
        id TEXT PRIMARY KEY, session_id TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0, query TEXT NOT NULL, normalized_query TEXT NOT NULL, freshness TEXT NOT NULL,
        summary TEXT NOT NULL, details TEXT NOT NULL, sources TEXT NOT NULL, events TEXT NOT NULL,
        source_count INTEGER NOT NULL, bytes INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS research_notes_created ON research_notes(created_at);
      CREATE INDEX IF NOT EXISTS research_notes_session ON research_notes(session_id, created_at);
      CREATE INDEX IF NOT EXISTS research_notes_query ON research_notes(normalized_query, created_at);
      CREATE TABLE IF NOT EXISTS research_pages (
        note_id TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, fetched_at INTEGER NOT NULL,
        PRIMARY KEY (note_id, url)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS research_turns (
        turn_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, note_id TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS research_turns_session ON research_turns(session_id);
    `));
    this.db = db;
    this.closeDatabase = close;
  }

  close(): Promise<void> { return this.closeDatabase(); }

  /** What the interface shows next to the list. */
  get limits(): { notes: number; ttlDays: number } {
    return { notes: this.maxNotes, ttlDays: Math.round(this.ttlMs / day) };
  }

  /** Changes that touch more than one row go through one lock, so the limits hold with several instances. */
  private write<T>(action: (tx: Queryable) => Promise<T>): Promise<T> {
    return this.db.transaction("vault", action);
  }

  private meta(row: Record<string, unknown>): ResearchNoteMeta {
    return {
      id: String(row.id), ...(typeof row.session_id === "string" ? { sessionId: row.session_id } : {}),
      createdAt: new Date(Number(row.created_at)).toISOString(), expiresAt: new Date(Number(row.expires_at)).toISOString(),
      pinned: Number(row.pinned) === 1, query: String(row.query), normalizedQuery: String(row.normalized_query),
      freshness: row.freshness === "volatile" ? "volatile" : "stable", summary: String(row.summary),
      sourceCount: Number(row.source_count), bytes: Number(row.bytes),
    };
  }

  private note(row: Row | undefined): ResearchNote | undefined {
    if (!row) return undefined;
    let sources: ResearchSource[] = [];
    let events: VaultEvents = { searchAvailable: false, queries: [], opened: [], refused: [] };
    try { sources = JSON.parse(String(row.sources)) as ResearchSource[]; } catch { /* A damaged row still lists. */ }
    try { events = JSON.parse(String(row.events)) as VaultEvents; } catch { /* Same. */ }
    return { ...this.meta(row), details: String(row.details), sources, events };
  }

  /** Writes the note and its pages in one transaction, then enforces the limits. Returns the stored note. */
  async save(input: NoteInput): Promise<ResearchNote> {
    const at = this.now();
    const id = randomUUID();
    const query = input.query.trim().slice(0, vaultLimits.queryChars);
    const summary = input.summary.trim().slice(0, vaultLimits.summaryChars);
    const details = input.details.trim().slice(0, vaultLimits.detailsChars);
    if (!query || !details) throw new Error("A research note needs a query and details.");
    const sources = JSON.stringify(input.sources.slice(0, vaultLimits.sources));
    const events = JSON.stringify({
      ...(input.events.provider ? { provider: input.events.provider.slice(0, 40) } : {}),
      searchAvailable: input.events.searchAvailable, queries: input.events.queries.slice(0, 20).map((text) => text.slice(0, 300)),
      opened: input.events.opened.slice(0, 40), refused: input.events.refused.slice(0, 20),
    } satisfies VaultEvents);
    const seen = new Set<string>();
    const pages = input.pages.filter(({ url, text }) => !!url && !!text && !seen.has(url) && !!seen.add(url))
      .slice(0, vaultLimits.pagesPerNote).map((page) => ({ ...page, title: page.title.slice(0, 300), text: page.text.slice(0, vaultLimits.pageChars) }));
    const bytes = Buffer.byteLength(query + summary + details + sources + events) +
      pages.reduce((sum, { url, title, text }) => sum + Buffer.byteLength(url + title + text), 0);
    await this.write(async (tx) => {
      await tx.run(`INSERT INTO research_notes (id, session_id, created_at, expires_at, pinned, query, normalized_query, freshness,
        summary, details, sources, events, source_count, bytes) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, input.sessionId ?? null, at, at + this.ttlMs, query, normalizeQuery(query), input.freshness ?? freshnessOf(query),
          summary, details, sources, events, input.sources.length, bytes]);
      for (const page of pages) {
        await tx.run("INSERT INTO research_pages (note_id, url, title, text, fetched_at) VALUES (?, ?, ?, ?, ?)",
          [id, page.url, page.title, page.text, Date.parse(page.fetchedAt) || at]);
      }
      await this.enforce(tx, id);
    });
    return await this.get(id) as ResearchNote;
  }

  /** Expired first, then the oldest unpinned ones until the count and the byte ceiling hold. The new note stays. */
  private async enforce(tx: Queryable, keep: string): Promise<void> {
    await this.removeWhere(tx, "pinned = 0 AND expires_at <= ? AND id <> ?", this.now(), keep);
    const count = async () => Number((await tx.get("SELECT count(*) AS n FROM research_notes"))?.n);
    const total = async () => Number((await tx.get("SELECT coalesce(sum(bytes), 0) AS n FROM research_notes"))?.n);
    while (await count() > this.maxNotes || await total() > this.maxBytes) {
      const victim = await tx.get("SELECT id FROM research_notes WHERE pinned = 0 AND id <> ? ORDER BY created_at, rowid LIMIT 1", [keep]);
      if (!victim) break;
      await this.remove(tx, String(victim.id));
    }
  }

  private async remove(tx: Queryable, id: string): Promise<boolean> {
    await tx.run("DELETE FROM research_pages WHERE note_id = ?", [id]);
    await tx.run("DELETE FROM research_turns WHERE note_id = ?", [id]);
    return (await tx.run("DELETE FROM research_notes WHERE id = ?", [id])).changes > 0;
  }

  private async removeWhere(tx: Queryable, condition: string, ...values: SqlValue[]): Promise<number> {
    const ids = (await tx.all(`SELECT id FROM research_notes WHERE ${condition}`, values)).map((row) => String(row.id));
    for (const id of ids) await this.remove(tx, id);
    return ids.length;
  }

  /** Removes what expired. Pinned notes never expire. */
  purgeExpired(): Promise<number> {
    return this.write((tx) => this.removeWhere(tx, "pinned = 0 AND expires_at <= ?", this.now()));
  }

  /** An expired note that was not purged yet is already gone for every reader. */
  async get(id: string): Promise<ResearchNote | undefined> {
    if (!isNoteId(id)) return undefined;
    return this.note(await this.db.get("SELECT * FROM research_notes WHERE id = ? AND (pinned = 1 OR expires_at > ?)", [id, this.now()]));
  }

  /** Newest first, without details. */
  async list(): Promise<ResearchNoteMeta[]> {
    return (await this.db.all(
      `SELECT ${metaColumns} FROM research_notes WHERE pinned = 1 OR expires_at > ? ORDER BY created_at DESC, rowid DESC`, [this.now()],
    )).map((row) => this.meta(row));
  }

  async pages(noteId: string): Promise<VaultPage[]> {
    if (!await this.get(noteId)) return [];
    return (await this.db.all("SELECT url, title, text, fetched_at FROM research_pages WHERE note_id = ? ORDER BY rowid", [noteId]))
      .map((row) => ({ url: String(row.url), title: String(row.title), text: String(row.text), fetchedAt: new Date(Number(row.fetched_at)).toISOString() }));
  }

  /** The most recent research of a session. */
  async latest(sessionId: string): Promise<ResearchNote | undefined> {
    return this.note(await this.db.get(`SELECT * FROM research_notes WHERE session_id = ? AND (pinned = 1 OR expires_at > ?)
      ORDER BY created_at DESC, rowid DESC LIMIT 1`, [sessionId, this.now()]));
  }

  /**
   * The newest note for the same question, not older than maxAgeMs. The same normalized question first; otherwise a
   * question that shares at least `similarity` of its words (and has three or more), so a different question about
   * the same product is not answered with this one.
   */
  async findReusable(query: string, maxAgeMs: number, similarity = 0.8): Promise<ResearchNote | undefined> {
    const normalized = normalizeQuery(query);
    if (!normalized) return undefined;
    const since = this.now() - maxAgeMs;
    const exact = await this.db.get(`SELECT * FROM research_notes WHERE normalized_query = ? AND created_at >= ? AND (pinned = 1 OR expires_at > ?)
      ORDER BY created_at DESC, rowid DESC LIMIT 1`, [normalized, since, this.now()]);
    if (exact) return this.note(exact);
    if (normalized.split(" ").length < 3) return undefined;
    const candidates = await this.db.all(`SELECT id, normalized_query FROM research_notes WHERE created_at >= ? AND (pinned = 1 OR expires_at > ?)
      ORDER BY created_at DESC, rowid DESC`, [since, this.now()]);
    const match = candidates.find((row) => querySimilarity(normalized, String(row.normalized_query)) >= similarity);
    return match ? this.get(String(match.id)) : undefined;
  }

  /** Notes whose question or summary shares words with the text, best first. For "consulta aproximada". */
  async search(text: string, limit = 3): Promise<ResearchNoteMeta[]> {
    const wanted = normalizeQuery(text);
    if (!wanted) return [];
    return (await this.list()).map((note) => ({ note, score: Math.max(querySimilarity(wanted, note.normalizedQuery),
      0.6 * querySimilarity(wanted, normalizeQuery(note.summary))) }))
      .filter(({ score }) => score >= 0.2).sort((a, b) => b.score - a.score).slice(0, limit).map(({ note }) => note);
  }

  async delete(id: string): Promise<boolean> {
    if (!isNoteId(id)) return false;
    return this.write((tx) => this.remove(tx, id));
  }

  /** Removes every note, pinned ones included, and returns how many were removed. */
  clear(): Promise<number> {
    return this.write(async (tx) => {
      const total = Number((await tx.get("SELECT count(*) AS n FROM research_notes"))?.n ?? 0);
      for (const table of ["research_pages", "research_turns", "research_notes"]) await tx.run(`DELETE FROM ${table}`);
      return total;
    });
  }

  async setPinned(id: string, pinned: boolean): Promise<boolean> {
    if (!isNoteId(id) || !await this.get(id)) return false;
    return (await this.db.run("UPDATE research_notes SET pinned = ? WHERE id = ?", [pinned ? 1 : 0, id])).changes > 0;
  }

  /** Remembers which note a conversation turn created or used, so the interface can open it from the reply. */
  async linkTurn(turnId: string, sessionId: string, noteId: string): Promise<void> {
    await this.db.run(
      "INSERT INTO research_turns (turn_id, session_id, note_id) VALUES (?, ?, ?) ON CONFLICT(turn_id) DO UPDATE SET note_id = excluded.note_id",
      [turnId, sessionId, noteId]);
  }

  /** The session is gone: its turns no longer point at notes. The notes themselves stay in the vault. */
  async unlinkSession(sessionId: string): Promise<void> {
    await this.db.run("DELETE FROM research_turns WHERE session_id = ?", [sessionId]);
  }

  async turnNotes(sessionId: string): Promise<Map<string, string>> {
    return new Map((await this.db.all(`SELECT t.turn_id, t.note_id FROM research_turns t JOIN research_notes n ON n.id = t.note_id
      WHERE t.session_id = ? AND (n.pinned = 1 OR n.expires_at > ?)`, [sessionId, this.now()]))
      .map((row) => [String(row.turn_id), String(row.note_id)]));
  }

  async count(): Promise<number> { return (await this.list()).length; }
  async totalBytes(): Promise<number> {
    return Number((await this.db.get("SELECT coalesce(sum(bytes), 0) AS n FROM research_notes"))?.n);
  }
}

export type ResearchVault = SqlResearchVault;
