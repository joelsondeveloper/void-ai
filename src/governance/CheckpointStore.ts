import { createHash, randomUUID } from "node:crypto";
import type { Database, Queryable, Row, StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";
import { decodeCheckpoint, encodeCheckpoint, type ExecutionCheckpoint } from "./checkpoint.js";

export interface CheckpointLease {
  checkpoint: ExecutionCheckpoint;
  /** The checkpoint is encoded when called: later changes to the object need another save. */
  save(checkpoint: ExecutionCheckpoint): Promise<void>;
  release(): Promise<void>;
}

export interface CheckpointStore {
  claim(id: string, initial?: ExecutionCheckpoint): Promise<CheckpointLease>;
  load(id: string): Promise<ExecutionCheckpoint | undefined>;
}

/** How long a Postgres claim lasts without a heartbeat, and how often the owner renews it. */
export const leaseMs = 60_000;
const heartbeatMs = 15_000;

const digest = (json: string): string => createHash("sha256").update(json).digest("hex");

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    return true;
  }
}

export class SqlCheckpointStore implements CheckpointStore {
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;
  private readonly heartbeats = new Set<NodeJS.Timeout>();

  constructor(source: StorageSource, private readonly now: () => number = Date.now) {
    const { db, close } = openStore(source, (raw) => raw.exec(`
      CREATE TABLE IF NOT EXISTS executions (
        id TEXT PRIMARY KEY, json TEXT NOT NULL, hash TEXT NOT NULL,
        owner TEXT, pid INTEGER
      ) STRICT;
    `));
    this.db = db;
    this.closeDatabase = close;
  }

  async close(): Promise<void> {
    for (const heartbeat of this.heartbeats) clearInterval(heartbeat);
    this.heartbeats.clear();
    await this.closeDatabase();
  }

  async delete(id: string): Promise<void> {
    await this.db.run("DELETE FROM executions WHERE id = ?", [id]);
  }

  async load(id: string): Promise<ExecutionCheckpoint | undefined> {
    const row = await this.db.get("SELECT json, hash FROM executions WHERE id = ?", [id]);
    return row ? this.read(id, row) : undefined;
  }

  async claim(id: string, initial?: ExecutionCheckpoint): Promise<CheckpointLease> {
    const owner = randomUUID();
    const encoded = initial ? encodeCheckpoint(initial) : undefined;
    const checkpoint = await this.db.transaction("execution:" + id, async (tx) => {
      const row = await tx.get("SELECT * FROM executions WHERE id = ?", [id]);
      if (row) {
        if (initial) throw new Error("Execution ID already exists.");
        if (this.ownedByAnother(row)) throw new Error("Execution is already owned by another active run.");
        const current = this.read(id, row);
        await this.own(tx, id, owner);
        return current;
      }
      if (!initial || !encoded || initial.id !== id) throw new Error("Execution checkpoint not found.");
      const created = decodeCheckpoint(encoded);
      await tx.run("INSERT INTO executions (id, json, hash) VALUES (?, ?, ?)", [id, encoded, digest(encoded)]);
      await this.own(tx, id, owner);
      return created;
    });
    // A serverless instance that dies stops renewing: the claim lapses and the execution can be recovered.
    const heartbeat = this.db.dialect === "postgres" ? setInterval(() => {
      void this.db.run("UPDATE executions SET lease_until = ? WHERE id = ? AND owner = ?", [this.now() + leaseMs, id, owner])
        .catch(() => {});
    }, heartbeatMs).unref() : undefined;
    if (heartbeat) this.heartbeats.add(heartbeat);

    return {
      checkpoint,
      save: async (updated) => {
        if (updated.id !== id) throw new Error("Checkpoint ID mismatch.");
        const json = encodeCheckpoint(updated);
        const result = await this.db.run("UPDATE executions SET json = ?, hash = ? WHERE id = ? AND owner = ?",
          [json, digest(json), id, owner]);
        if (result.changes !== 1) throw new Error("Checkpoint ownership was lost.");
      },
      release: async () => {
        if (heartbeat) { clearInterval(heartbeat); this.heartbeats.delete(heartbeat); }
        const holder = this.db.dialect === "postgres" ? "lease_until = NULL" : "pid = NULL";
        await this.db.run(`UPDATE executions SET owner = NULL, ${holder} WHERE id = ? AND owner = ?`, [id, owner]);
      },
    };
  }

  /** Locally the owner is a process that may have died; in production, an instance whose lease may have lapsed. */
  private ownedByAnother(row: Row): boolean {
    if (row.owner == null) return false;
    if (this.db.dialect === "postgres") return typeof row.lease_until !== "number" || row.lease_until > this.now();
    return typeof row.pid !== "number" || processAlive(row.pid);
  }

  private async own(tx: Queryable, id: string, owner: string): Promise<void> {
    if (this.db.dialect === "postgres") {
      await tx.run("UPDATE executions SET owner = ?, lease_until = ? WHERE id = ?", [owner, this.now() + leaseMs, id]);
    } else await tx.run("UPDATE executions SET owner = ?, pid = ? WHERE id = ?", [owner, process.pid, id]);
  }

  private read(id: string, row: Row): ExecutionCheckpoint {
    if (typeof row.json !== "string" || row.hash !== digest(row.json)) throw new Error("Execution checkpoint integrity check failed.");
    const checkpoint = decodeCheckpoint(row.json);
    if (checkpoint.id !== id) throw new Error("Checkpoint ID mismatch.");
    return checkpoint;
  }
}
