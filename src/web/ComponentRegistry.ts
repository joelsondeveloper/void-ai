import { createHash } from "node:crypto";
import type { AgentTaskEvent } from "../runtime/AgentOperation.js";
import { WriteTail, type Database, type Row, type StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";
import { previewPermission, type ComponentDraft, type ComponentRef } from "./render-contracts.js";
import type { DisplaySchema } from "./ui-contracts.js";

type Artifact = { kind: "react"; draft: ComponentDraft } | { kind: "display"; schema: DisplaySchema };
type Version = { ref: ComponentRef; artifact: Artifact };

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function componentId(sessionId: string, key: string) {
  return hash(JSON.stringify([sessionId, key.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ")]));
}

export class ComponentRegistry {
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;
  private readonly writes = new WriteTail();

  constructor(source: StorageSource) {
    const { db, close } = openStore(source, (raw) => {
    raw.exec(`
      CREATE TABLE IF NOT EXISTS ui_components (
        id TEXT NOT NULL, version INTEGER NOT NULL, session_id TEXT NOT NULL, title TEXT NOT NULL, lookup_key TEXT,
        artifact TEXT NOT NULL, digest TEXT NOT NULL, permission TEXT NOT NULL,
        task_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (id, version)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS ui_components_session ON ui_components (session_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS ui_agent_tasks (
        task_id TEXT PRIMARY KEY, execution_id TEXT NOT NULL, parent_task_id TEXT, caller TEXT NOT NULL,
        agent_id TEXT NOT NULL, capability TEXT NOT NULL, status TEXT NOT NULL,
        started_at TEXT NOT NULL, finished_at TEXT
      ) STRICT;
    `);
    // Additive migration for databases created before failure diagnostics were persisted.
    if (!raw.prepare("PRAGMA table_info(ui_agent_tasks)").all().some(row => row.name === "failure_category")) {
      raw.exec("ALTER TABLE ui_agent_tasks ADD COLUMN failure_category TEXT");
    }
    });
    this.db = db;
    this.closeDatabase = close;
  }

  async catalog(sessionId: string): Promise<{ key: string; title: string; version: number }[]> {
    return (await this.db.all(`SELECT lookup_key, title, version FROM ui_components c
      WHERE session_id = ? AND lookup_key IS NOT NULL AND
        version = (SELECT MAX(version) FROM ui_components WHERE id = c.id)
      ORDER BY created_at DESC LIMIT 12`, [sessionId])).flatMap(({ lookup_key, title, version }) =>
      typeof lookup_key === "string" && typeof title === "string" && typeof version === "number"
        ? [{ key: lookup_key, title, version }] : []);
  }

  async latest(sessionId: string, key: string): Promise<Version | undefined> {
    const id = componentId(sessionId, key);
    const row = await this.db.get(`SELECT version, artifact, digest FROM ui_components
      WHERE session_id = ? AND id = ? ORDER BY version DESC LIMIT 1`, [sessionId, id]);
    return this.read(id, row);
  }

  save(sessionId: string, key: string, artifact: Artifact, taskId: string): Promise<Version> {
    const id = componentId(sessionId, key);
    const json = JSON.stringify(artifact);
    const digest = hash(json);
    const title = artifact.kind === "react" ? artifact.draft.title : artifact.schema.title;
    const permission = artifact.kind === "react" ? previewPermission : "declarative-display";
    const lookupKey = /^[a-z0-9-]{1,64}$/.test(key) ? key : null;
    return this.db.transaction("component:" + id, async (tx) => {
      const row = await tx.get(`INSERT INTO ui_components
        (id, version, session_id, title, lookup_key, artifact, digest, permission, task_id, created_at)
        SELECT ?, COALESCE(MAX(version), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ? FROM ui_components WHERE id = ?
        HAVING COALESCE((SELECT digest FROM ui_components WHERE id = ? ORDER BY version DESC LIMIT 1), '') <> ?
        RETURNING version`,
        [id, sessionId, title, lookupKey, json, digest, permission, taskId, new Date().toISOString(), id, id, digest]);
      if (typeof row?.version === "number") return { ref: { id, version: row.version }, artifact };
      const duplicate = await tx.get(`SELECT version, artifact, digest FROM ui_components
        WHERE session_id = ? AND id = ? AND digest = ? ORDER BY version DESC LIMIT 1`, [sessionId, id, digest]);
      const version = this.read(id, duplicate);
      if (!version) throw new Error("Component version was not persisted.");
      return version;
    });
  }

  async preview(sessionId: string, ref: ComponentRef): Promise<ComponentDraft | undefined> {
    const row = await this.db.get(`SELECT version, artifact, digest FROM ui_components
      WHERE session_id = ? AND id = ? AND version = ? AND permission = ?`,
      [sessionId, ref.id, ref.version, previewPermission]);
    const artifact = this.read(ref.id, row)?.artifact;
    return artifact?.kind === "react" ? artifact.draft : undefined;
  }

  /** Called from the synchronous task listener: the write is queued, in order. */
  trace(event: AgentTaskEvent): Promise<void> {
    const snapshot = { ...event };
    return this.writes.push(async () => {
      if (snapshot.status === "running") {
        await this.db.run(`INSERT INTO ui_agent_tasks (task_id, execution_id, parent_task_id, caller, agent_id, capability, status, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
          ON CONFLICT(task_id) DO UPDATE SET status = excluded.status, started_at = excluded.started_at,
            finished_at = NULL, failure_category = NULL`, [snapshot.taskId, snapshot.executionId, snapshot.parentTaskId ?? null,
          snapshot.caller, snapshot.agentId, snapshot.capability, snapshot.status, snapshot.at]);
      } else {
        await this.db.run("UPDATE ui_agent_tasks SET status = ?, finished_at = ?, failure_category = ? WHERE task_id = ?",
          [snapshot.status, snapshot.at, snapshot.failureCategory ?? null, snapshot.taskId]);
      }
    }, () => console.warn("VOID: falha ao gravar o rastro de uma tarefa."));
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.flush();
    await this.db.run("DELETE FROM ui_components WHERE session_id = ?", [sessionId]);
  }

  flush(): Promise<void> { return this.writes.settled(); }

  async close(): Promise<void> {
    await this.writes.settled();
    await this.closeDatabase();
  }

  private read(id: string, row: Row | undefined): Version | undefined {
    if (!row) return;
    if (typeof row.version !== "number" || typeof row.artifact !== "string" || hash(row.artifact) !== row.digest) {
      throw new Error("Component artifact is corrupt.");
    }
    return { ref: { id, version: row.version }, artifact: JSON.parse(row.artifact) as Artifact };
  }
}
