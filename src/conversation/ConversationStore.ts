import { randomUUID } from "node:crypto";
import type { Database, Row, StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";
import type { ModelMessage, ServedModel } from "../types/model.js";
import type { Tone } from "./tone.js";
import { withoutClipboard } from "./privateText.js";

export interface ConversationTurn {
  request: string;
  response: string | null;
}

export interface ConversationStore {
  history(sessionId: string, turns: number): Promise<ModelMessage[]>;
  recordDirect(sessionId: string, request: string, response: string, turnId?: string, model?: ServedModel, ui?: boolean, tone?: Tone): Promise<void>;
  bind(sessionId: string, executionId: string, request: string, turnId?: string, introduction?: string): Promise<void>;
  find(sessionId: string, executionId: string): Promise<ConversationTurn | undefined>;
  complete(sessionId: string, executionId: string, response: string, ui?: boolean): Promise<void>;
  pending(sessionId: string): Promise<string[]>;
  /** The most recently active other session with answered turns, and those turns in order. Used for summaries. */
  previousSession?(sessionId: string): Promise<{ id: string; turns: { request: string; response: string }[] } | undefined>;
  /** Every turn of the session, oldest first (rows: id, response, …). The personality reads the earlier replies. */
  turns?(sessionId: string): Promise<Row[]>;
}

export class SqlConversationStore implements ConversationStore {
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;

  constructor(source: StorageSource) {
    const { db, close } = openStore(source, (raw) => {
    raw.exec(`
      CREATE TABLE IF NOT EXISTS conversation_turns (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        execution_id TEXT UNIQUE,
        request TEXT NOT NULL,
        response TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS conversation_session ON conversation_turns(session_id);
      CREATE TABLE IF NOT EXISTS conversation_sessions (id TEXT PRIMARY KEY) STRICT;
    `);
    const columns = raw.prepare("PRAGMA table_info(conversation_turns)").all();
    if (!columns.some(({ name }) => name === "failure")) {
      raw.exec("ALTER TABLE conversation_turns ADD COLUMN failure TEXT");
    }
    if (!columns.some(({ name }) => name === "model")) {
      raw.exec("ALTER TABLE conversation_turns ADD COLUMN model TEXT");
    }
    if (!columns.some(({ name }) => name === "ui")) {
      raw.exec("ALTER TABLE conversation_turns ADD COLUMN ui INTEGER NOT NULL DEFAULT 0");
    }
    if (!columns.some(({ name }) => name === "introduction")) {
      raw.exec("ALTER TABLE conversation_turns ADD COLUMN introduction TEXT");
    }
    if (!columns.some(({ name }) => name === "tone")) {
      raw.exec("ALTER TABLE conversation_turns ADD COLUMN tone TEXT");
    }
    });
    this.db = db;
    this.closeDatabase = close;
  }

  close(): Promise<void> { return this.closeDatabase(); }

  async createSession(id: string): Promise<void> {
    await this.db.run("INSERT INTO conversation_sessions (id) VALUES (?)", [id]);
  }

  /** Removes the session and its turns. Returns the executions those turns started. */
  deleteSession(id: string): Promise<string[]> {
    return this.db.transaction("session:" + id, async (tx) => {
      const executions = (await tx.all("SELECT execution_id FROM conversation_turns WHERE session_id = ? AND execution_id IS NOT NULL", [id]))
        .map((row) => String(row.execution_id));
      await tx.run("DELETE FROM conversation_turns WHERE session_id = ?", [id]);
      await tx.run("DELETE FROM conversation_sessions WHERE id = ?", [id]);
      return executions;
    });
  }

  /** Sessions, newest first. */
  async sessions(): Promise<Row[]> {
    return (await this.db.all(`
      SELECT id, title FROM (
        SELECT 0 AS grp, rowid AS pos, id,
          (SELECT request FROM conversation_turns WHERE session_id = conversation_sessions.id AND ui = 0 ORDER BY rowid LIMIT 1) AS title
        FROM conversation_sessions
        UNION ALL
        SELECT 1, rowid, session_id, request FROM conversation_turns
        WHERE rowid IN (SELECT min(rowid) FROM conversation_turns GROUP BY session_id)
          AND session_id NOT IN (SELECT id FROM conversation_sessions)
      ) AS listed ORDER BY grp, pos
    `)).reverse();
  }

  async hasSession(id: string): Promise<boolean> {
    return !!await this.db.get(`
      SELECT id FROM conversation_sessions WHERE id = ?
      UNION ALL SELECT session_id FROM conversation_turns WHERE session_id = ? LIMIT 1
    `, [id, id]);
  }

  turns(sessionId: string): Promise<Row[]> {
    return this.db.all(`
      SELECT id, request, response, execution_id, failure, model, introduction, ui, tone FROM conversation_turns
      WHERE session_id = ? ORDER BY rowid
    `, [sessionId]);
  }

  async beginTurn(sessionId: string, id: string, request: string): Promise<boolean> {
    const { changes } = await this.db.run(
      "INSERT INTO conversation_turns (id, session_id, request) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", [id, sessionId, request]);
    return changes === 1;
  }

  async failTurn(sessionId: string, id: string, failure: string): Promise<void> {
    await this.db.run("UPDATE conversation_turns SET failure = ? WHERE session_id = ? AND id = ? AND response IS NULL",
      [failure, sessionId, id]);
  }

  async history(sessionId: string, turns: number): Promise<ModelMessage[]> {
    if (!Number.isSafeInteger(turns) || turns < 0 || turns > 12) throw new Error("Invalid history limit.");
    const rows = (await this.db.all(`
      SELECT request, response FROM conversation_turns
      WHERE session_id = ? AND response <> '' AND ui = 0 ORDER BY rowid DESC LIMIT ?
    `, [sessionId, turns])).reverse();
    return rows.flatMap(({ request, response }): ModelMessage[] =>
      typeof request === "string" && typeof response === "string"
        ? [{ role: "user", content: request }, { role: "assistant", content: withoutClipboard(response) }] : []);
  }

  async recordDirect(sessionId: string, request: string, response: string, turnId?: string, model?: ServedModel, ui = false,
    tone?: Tone): Promise<void> {
    if (turnId !== undefined) {
      const { changes } = await this.db.run(`
        UPDATE conversation_turns SET response = ?, model = ?, ui = ?, tone = ?
        WHERE session_id = ? AND id = ? AND request = ? AND execution_id IS NULL AND response IS NULL
      `, [response, model?.returned ?? null, Number(ui), tone ?? null, sessionId, turnId, request]);
      if (changes !== 1) throw new Error("Missing conversation turn.");
      return;
    }
    await this.db.run("INSERT INTO conversation_turns (id, session_id, request, response, ui, tone) VALUES (?, ?, ?, ?, ?, ?)",
      [randomUUID(), sessionId, request, response, Number(ui), tone ?? null]);
  }

  async bind(sessionId: string, executionId: string, request: string, turnId?: string, introduction?: string): Promise<void> {
    if (turnId !== undefined) {
      const { changes } = await this.db.run(`
        UPDATE conversation_turns SET execution_id = ?, introduction = ?
        WHERE session_id = ? AND id = ? AND request = ? AND execution_id IS NULL AND response IS NULL
      `, [executionId, introduction ?? null, sessionId, turnId, request]);
      if (changes !== 1) throw new Error("Missing conversation turn.");
      return;
    }
    await this.db.run("INSERT INTO conversation_turns (id, session_id, execution_id, request, introduction) VALUES (?, ?, ?, ?, ?)",
      [randomUUID(), sessionId, executionId, request, introduction ?? null]);
  }

  async find(sessionId: string, executionId: string): Promise<ConversationTurn | undefined> {
    const row = await this.db.get("SELECT request, response FROM conversation_turns WHERE session_id = ? AND execution_id = ?",
      [sessionId, executionId]);
    if (!row) return undefined;
    const { request, response } = row;
    if (typeof request !== "string" || (response !== null && typeof response !== "string")) {
      throw new Error("Invalid conversation record.");
    }
    return { request, response };
  }

  async complete(sessionId: string, executionId: string, response: string, ui?: boolean): Promise<void> {
    await this.db.run(`
      UPDATE conversation_turns SET response = ?, failure = NULL, ui = ?
      WHERE session_id = ? AND execution_id = ? AND response IS NULL
    `, [response, ui ? 1 : 0, sessionId, executionId]);
  }

  async previousSession(sessionId: string): Promise<{ id: string; turns: { request: string; response: string }[] } | undefined> {
    const row = await this.db.get(`
      SELECT session_id FROM conversation_turns
      WHERE session_id <> ? AND response <> '' AND ui = 0 ORDER BY rowid DESC LIMIT 1
    `, [sessionId]);
    if (typeof row?.session_id !== "string") return undefined;
    const turns = (await this.db.all(`
      SELECT request, response FROM conversation_turns
      WHERE session_id = ? AND response <> '' AND ui = 0 ORDER BY rowid
    `, [row.session_id])).flatMap(({ request, response }) =>
      typeof request === "string" && typeof response === "string" ? [{ request, response: withoutClipboard(response) }] : []);
    return { id: row.session_id, turns };
  }

  async pending(sessionId: string): Promise<string[]> {
    return (await this.db.all(`
      SELECT execution_id FROM conversation_turns
      WHERE session_id = ? AND execution_id IS NOT NULL AND response IS NULL ORDER BY rowid DESC
    `, [sessionId])).flatMap(({ execution_id }) => typeof execution_id === "string" ? [execution_id] : []);
  }
}
