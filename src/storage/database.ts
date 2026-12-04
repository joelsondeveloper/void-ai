/**
 * The storage interface every store is written against: plain SQL with `?` placeholders, asynchronous, with two
 * implementations (SQLite on this computer, Postgres in production). Tables have a `rowid` in both, so "insertion
 * order" is written the same way.
 */
export type SqlValue = string | number | bigint | null;
export type Row = Record<string, unknown>;

export interface Queryable {
  all(sql: string, params?: readonly SqlValue[]): Promise<Row[]>;
  get(sql: string, params?: readonly SqlValue[]): Promise<Row | undefined>;
  run(sql: string, params?: readonly SqlValue[]): Promise<{ changes: number }>;
}

export interface Database extends Queryable {
  readonly dialect: "sqlite" | "postgres";
  /**
   * Runs `action` atomically. With the same `lock`, only one transaction runs at a time across processes and
   * instances (Postgres: a transaction advisory lock; SQLite: its single write lock). Inside, use only `tx`.
   */
  transaction<T>(lock: string, action: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** A store's database: its own file (it opens and closes it) or one shared with the rest of the host. */
export type StorageSource = string | Database;

/**
 * Writes started from synchronous callbacks (usage of a model call, a trace event). Reads await them, so a read
 * after a write sees it, and the host can wait for all of them before a function is suspended.
 */
export class WriteTail {
  private tail: Promise<unknown> = Promise.resolve();

  push(write: () => Promise<unknown>, onError: (error: unknown) => void): Promise<void> {
    const next = this.tail.then(write).then(() => {}, onError);
    this.tail = next;
    return next;
  }

  async settled(): Promise<void> { await this.tail; }
}
