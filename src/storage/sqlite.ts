import { AsyncLocalStorage } from "node:async_hooks";
import { closeSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Database, Queryable, Row, SqlValue, StorageSource } from "./database.js";

export function openLocalDatabase(filename: string): DatabaseSync {
  if (filename !== ":memory:") {
    try { closeSync(openSync(filename, "wx", 0o600)); }
    catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
  }
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;");
  return db;
}

/**
 * One queue per file in this process. node:sqlite is synchronous: a statement from a second connection while a
 * transaction of the first is open would block the whole event loop waiting for a lock that can never be released.
 */
class Lane {
  private tail: Promise<unknown> = Promise.resolve();
  private pending = 0;
  readonly held = new AsyncLocalStorage<true>();

  get idle(): boolean { return this.pending === 0; }

  run<T>(action: () => T | Promise<T>): Promise<T> {
    if (this.held.getStore()) return Promise.reject(new Error("Use the transaction handle inside a transaction."));
    this.pending++;
    const next = this.tail.then(action);
    this.tail = next.then(() => { this.pending--; }, () => { this.pending--; });
    return next;
  }
}

const lanes = new Map<string, Lane>();
function laneFor(filename: string): Lane {
  if (filename === ":memory:") return new Lane();
  const key = resolve(filename);
  let lane = lanes.get(key);
  if (!lane) lanes.set(key, lane = new Lane());
  return lane;
}

export class SqliteDatabase implements Database {
  readonly dialect = "sqlite";
  /** The connection itself, for the schema of each store. */
  readonly raw: DatabaseSync;
  private readonly lane: Lane;
  private broken: unknown;
  private closed = false;

  constructor(filename: string) {
    this.raw = openLocalDatabase(filename);
    this.lane = laneFor(filename);
  }

  /** Creates or upgrades a store's tables, before any statement queued after this call. */
  setup(schema: (db: DatabaseSync) => void): void {
    if (this.lane.idle) {
      try { schema(this.raw); } catch (error) { this.raw.close(); throw error; }
    } else void this.lane.run(() => schema(this.raw)).catch((error) => { this.broken = error; });
  }

  private statement<T>(action: () => T): T {
    if (this.broken) throw this.broken;
    return action();
  }

  private readonly direct: Queryable = {
    all: async (sql, params = []) => this.statement(() => this.raw.prepare(sql).all(...params) as Row[]),
    get: async (sql, params = []) => this.statement(() => this.raw.prepare(sql).get(...params) as Row | undefined),
    run: async (sql, params = []) => this.statement(() => ({ changes: Number(this.raw.prepare(sql).run(...params).changes) })),
  };

  all(sql: string, params?: readonly SqlValue[]) { return this.lane.run(() => this.direct.all(sql, params)); }
  get(sql: string, params?: readonly SqlValue[]) { return this.lane.run(() => this.direct.get(sql, params)); }
  run(sql: string, params?: readonly SqlValue[]) { return this.lane.run(() => this.direct.run(sql, params)); }

  transaction<T>(_lock: string, action: (tx: Queryable) => Promise<T>): Promise<T> {
    return this.lane.run(async () => {
      this.statement(() => this.raw.exec("BEGIN IMMEDIATE"));
      try {
        const result = await this.lane.held.run(true, () => action(this.direct));
        this.raw.exec("COMMIT");
        return result;
      } catch (error) {
        this.raw.exec("ROLLBACK");
        throw error;
      }
    });
  }

  close(): Promise<void> {
    return this.lane.run(() => {
      if (this.closed) return;
      this.closed = true;
      this.raw.close();
    });
  }
}

/** Opens a store's database and, on SQLite, creates its tables. Postgres tables come from migrations/postgres. */
export function openStore(source: StorageSource, schema: (db: DatabaseSync) => void): { db: Database; close(): Promise<void> } {
  const own = typeof source === "string";
  const db = own ? new SqliteDatabase(source) : source;
  if (db instanceof SqliteDatabase) db.setup(schema);
  return { db, close: () => own ? db.close() : Promise.resolve() };
}
