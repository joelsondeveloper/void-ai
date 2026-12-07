import { randomUUID } from "node:crypto";
import type { Database, Row, StorageSource } from "../storage/database.js";
import { WriteTail } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";
import type { Notice } from "./contracts.js";
import { isUiEvent, type UiEvent } from "./ui-contracts.js";

/**
 * What the web API has to know from one request to the next, in the database: on Vercel two requests of the same
 * session may reach two instances, and an instance may be gone a minute later. The running turn (and the requests to
 * stop it), the notices and last interface action of each session, a revision that tells an event stream there is
 * something new, the voice stitching ids and who is streaming voice. Locally it is the same SQLite file as the rest.
 */
export interface RunningTurn {
  turnId: string;
  executionId: string | null;
  request?: string;
  draft?: string;
  speech?: string;
}

/** A request to the instance that runs a turn: stop the generation, or pause or cancel its execution. */
export type Control = "abort" | "pause" | "cancel";

/** How long a running turn is believed without a heartbeat. */
export const turnLeaseMs = 15_000;
const noticesPerSession = 80;
const stitchAgeMs = 24 * 3_600_000;
/** A voice stream never lasts longer than the function that serves it. */
const voiceAgeMs = 60_000;

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return !(error instanceof Error && "code" in error && error.code === "ESRCH"); }
}

const text = (value: unknown) => typeof value === "string" ? value : undefined;

export class SqlWebState {
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;
  private readonly writes = new WriteTail();

  constructor(source: StorageSource, private readonly now: () => number = Date.now) {
    const { db, close } = openStore(source, (raw) => raw.exec(`
      CREATE TABLE IF NOT EXISTS web_turns (
        session_id TEXT PRIMARY KEY, turn_id TEXT NOT NULL, execution_id TEXT, request TEXT, draft TEXT, speech TEXT,
        owner TEXT NOT NULL, pid INTEGER, lease_until INTEGER NOT NULL, control TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS web_revisions (session_id TEXT PRIMARY KEY, revision INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS web_notices (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, json TEXT NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS web_notices_session ON web_notices(session_id);
      CREATE TABLE IF NOT EXISTS web_ui (session_id TEXT PRIMARY KEY, json TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS web_stitches (key TEXT PRIMARY KEY, ids TEXT NOT NULL, updated_at INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS web_voice (token TEXT PRIMARY KEY, created_at INTEGER NOT NULL, superseded INTEGER NOT NULL DEFAULT 0) STRICT;
    `));
    this.db = db;
    this.closeDatabase = close;
  }

  /** Waits for the writes started from the callbacks of a running turn. */
  flush(): Promise<void> { return this.writes.settled(); }

  async close(): Promise<void> {
    await this.writes.settled();
    await this.closeDatabase();
  }

  private alive(row: Row): boolean {
    if (Number(row.lease_until) <= this.now()) return false;
    // Locally the owner is a process on this computer: after a restart its turn is interrupted at once.
    return this.db.dialect === "postgres" || typeof row.pid !== "number" || processAlive(row.pid);
  }

  private pid(): number | null { return this.db.dialect === "postgres" ? null : process.pid; }

  /** Takes the session's single turn slot, across instances. Returns the owner token, or undefined when it is taken. */
  claimTurn(sessionId: string, turn: RunningTurn): Promise<string | undefined> {
    const owner = randomUUID();
    return this.db.transaction("turn:" + sessionId, async (tx) => {
      const row = await tx.get("SELECT * FROM web_turns WHERE session_id = ?", [sessionId]);
      if (row && this.alive(row)) return undefined;
      await tx.run("DELETE FROM web_turns WHERE session_id = ?", [sessionId]);
      await tx.run(`INSERT INTO web_turns (session_id, turn_id, execution_id, request, owner, pid, lease_until)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [sessionId, turn.turnId, turn.executionId, turn.request ?? null, owner, this.pid(), this.now() + turnLeaseMs]);
      return owner;
    });
  }

  /** The turn some instance is running for this session, if any. */
  async runningTurn(sessionId: string): Promise<RunningTurn | undefined> {
    const row = await this.db.get("SELECT * FROM web_turns WHERE session_id = ?", [sessionId]);
    if (!row || !this.alive(row)) return undefined;
    const request = text(row.request), draft = text(row.draft), speech = text(row.speech);
    return { turnId: String(row.turn_id), executionId: text(row.execution_id) ?? null,
      ...(request === undefined ? {} : { request }), ...(draft ? { draft } : {}), ...(speech ? { speech } : {}) };
  }

  /** The owner renews its slot, publishes what changed and takes the pending request to stop, if any. */
  async beatTurn(sessionId: string, owner: string, turn: RunningTurn): Promise<Control | undefined> {
    const row = await this.db.transaction("turn:" + sessionId, async (tx) => {
      const current = await tx.get("SELECT control FROM web_turns WHERE session_id = ? AND owner = ?", [sessionId, owner]);
      if (!current) return undefined;
      await tx.run(`UPDATE web_turns SET execution_id = ?, draft = ?, speech = ?, lease_until = ?, control = NULL
        WHERE session_id = ? AND owner = ?`,
      [turn.executionId, turn.draft ?? null, turn.speech ?? null, this.now() + turnLeaseMs, sessionId, owner]);
      return current;
    });
    const control = row?.control;
    return control === "abort" || control === "pause" || control === "cancel" ? control : undefined;
  }

  async releaseTurn(sessionId: string, owner: string): Promise<void> {
    await this.db.run("DELETE FROM web_turns WHERE session_id = ? AND owner = ?", [sessionId, owner]);
  }

  /** Asks the instance running this turn to stop it. False when no instance runs it any more. */
  async controlTurn(sessionId: string, turnId: string, control: Control): Promise<boolean> {
    if (!await this.runningTurn(sessionId)) return false;
    const { changes } = await this.db.run("UPDATE web_turns SET control = ? WHERE session_id = ? AND turn_id = ?",
      [control, sessionId, turnId]);
    return changes === 1;
  }

  async revision(sessionId: string): Promise<number> {
    return Number((await this.db.get("SELECT revision FROM web_revisions WHERE session_id = ?", [sessionId]))?.revision ?? 0);
  }

  private async bumpNow(sessionId: string): Promise<void> {
    await this.db.run(`INSERT INTO web_revisions (session_id, revision) VALUES (?, 1)
      ON CONFLICT (session_id) DO UPDATE SET revision = web_revisions.revision + 1`, [sessionId]);
  }

  /** Something an event stream of this session should read again. */
  bump(sessionId: string): Promise<void> { return this.write(() => this.bumpNow(sessionId)); }

  private write(action: () => Promise<unknown>): Promise<void> {
    return this.writes.push(action, () => { console.warn("VOID web: falha ao gravar o estado da sessão."); });
  }

  addNotice(sessionId: string, notice: Notice): Promise<void> {
    return this.write(async () => {
      await this.db.run("INSERT INTO web_notices (id, session_id, type, json) VALUES (?, ?, ?, ?)",
        [notice.id, sessionId, notice.type, JSON.stringify(notice)]);
      await this.db.run(`DELETE FROM web_notices WHERE session_id = ? AND rowid NOT IN
        (SELECT rowid FROM web_notices WHERE session_id = ? ORDER BY rowid DESC LIMIT ${noticesPerSession})`, [sessionId, sessionId]);
      await this.bumpNow(sessionId);
    });
  }

  async notices(sessionId: string): Promise<Notice[]> {
    await this.flush();
    return (await this.db.all("SELECT json FROM web_notices WHERE session_id = ? ORDER BY rowid", [sessionId]))
      .map((row) => JSON.parse(String(row.json)) as Notice);
  }

  /** Memory notices quote what was saved: erasing memory erases them too. */
  async forgetMemoryNotices(): Promise<void> {
    await this.flush();
    await this.db.run("DELETE FROM web_notices WHERE type = 'memory'");
  }

  /** The latest interface action of a session; snapshots carry it, also after an event stream reconnects. */
  publishUi(sessionId: string, event: UiEvent): Promise<void> {
    return this.write(async () => {
      await this.db.run("INSERT INTO web_ui (session_id, json) VALUES (?, ?) ON CONFLICT (session_id) DO UPDATE SET json = excluded.json",
        [sessionId, JSON.stringify(event)]);
      await this.bumpNow(sessionId);
    });
  }

  async latestUi(sessionId: string): Promise<UiEvent | undefined> {
    await this.flush();
    const row = await this.db.get("SELECT json FROM web_ui WHERE session_id = ?", [sessionId]);
    const event: unknown = row ? JSON.parse(String(row.json)) : undefined;
    return isUiEvent(event) ? event : undefined;
  }

  /** ElevenLabs request ids of the parts already spoken, per turn, for stitching the next part. */
  async stitches(key: string): Promise<(string | null)[]> {
    const row = await this.db.get("SELECT ids FROM web_stitches WHERE key = ?", [key]);
    return row ? JSON.parse(String(row.ids)) as (string | null)[] : [];
  }

  async saveStitch(key: string, part: number, requestId: string | null): Promise<void> {
    await this.db.transaction("stitch:" + key, async (tx) => {
      const row = await tx.get("SELECT ids FROM web_stitches WHERE key = ?", [key]);
      const ids = row ? JSON.parse(String(row.ids)) as (string | null)[] : [];
      for (let index = 0; index < part; index++) ids[index] ??= null;
      ids[part] = requestId;
      await tx.run(`INSERT INTO web_stitches (key, ids, updated_at) VALUES (?, ?, ?)
        ON CONFLICT (key) DO UPDATE SET ids = excluded.ids, updated_at = excluded.updated_at`, [key, JSON.stringify(ids), this.now()]);
    });
  }

  /** A new voice stream: the ones before it, on any instance, are told to let go. */
  claimVoice(): Promise<string> {
    const token = randomUUID();
    return this.db.transaction("voice-stream", async (tx) => {
      await tx.run("DELETE FROM web_voice WHERE created_at <= ?", [this.now() - voiceAgeMs]);
      await tx.run("UPDATE web_voice SET superseded = 1");
      await tx.run("INSERT INTO web_voice (token, created_at) VALUES (?, ?)", [token, this.now()]);
      return token;
    });
  }

  async voiceSuperseded(token: string): Promise<boolean> {
    return Number((await this.db.get("SELECT superseded FROM web_voice WHERE token = ?", [token]))?.superseded ?? 1) === 1;
  }

  /** True while an older stream has not let go yet. */
  async voiceBusy(token: string): Promise<boolean> {
    return !!await this.db.get("SELECT token FROM web_voice WHERE superseded = 1 AND token <> ? AND created_at > ? LIMIT 1",
      [token, this.now() - voiceAgeMs]);
  }

  async releaseVoice(token: string): Promise<void> {
    await this.db.run("DELETE FROM web_voice WHERE token = ?", [token]);
  }

  /** Everything kept for a session that is being deleted. */
  async forgetSession(sessionId: string): Promise<void> {
    await this.flush();
    for (const table of ["web_turns", "web_notices", "web_ui", "web_revisions"]) {
      await this.db.run(`DELETE FROM ${table} WHERE session_id = ?`, [sessionId]);
    }
  }

  /** Leftovers of instances that died, and stitching ids nobody will ask for again. */
  async sweep(): Promise<number> {
    const now = this.now();
    const turns = await this.db.run("DELETE FROM web_turns WHERE lease_until <= ?", [now]);
    const stitches = await this.db.run("DELETE FROM web_stitches WHERE updated_at <= ?", [now - stitchAgeMs]);
    const voice = await this.db.run("DELETE FROM web_voice WHERE created_at <= ?", [now - voiceAgeMs]);
    return turns.changes + stitches.changes + voice.changes;
  }
}
