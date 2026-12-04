import { attachDatabasePool } from "@vercel/functions";
import pg from "pg";
import type { Database, Queryable, Row, SqlValue } from "./database.js";

// Counts, sums and epoch milliseconds come back as int8 or numeric: all of them fit a JavaScript number.
pg.types.setTypeParser(20, Number);
pg.types.setTypeParser(1700, Number);

/** `?` placeholders to `$1…`. No statement of this project has a question mark inside a string literal. */
export function numbered(sql: string): string {
  let index = 0;
  return sql.replace(/\?/g, () => "$" + ++index);
}

type Executor = Pick<pg.ClientBase, "query">;

function queryable(executor: Executor): Queryable {
  // Postgres text columns reject NUL, which a web page or a model reply may carry.
  const query = (sql: string, params: readonly SqlValue[] = []) => executor.query(numbered(sql),
    params.map((value) => typeof value === "string" && value.includes("\u0000") ? value.replaceAll("\u0000", "") : value));
  return {
    all: async (sql, params) => (await query(sql, params)).rows as Row[],
    get: async (sql, params) => (await query(sql, params)).rows[0] as Row | undefined,
    run: async (sql, params) => ({ changes: (await query(sql, params)).rowCount ?? 0 }),
  };
}

export interface PostgresOptions {
  /** Tables live in this schema instead of the default one (tests). */
  schema?: string;
  max?: number;
}

/**
 * Postgres through node-postgres, over TCP with a small pool. On Vercel's Fluid compute the instance is reused across
 * requests, and attachDatabasePool closes idle connections before it is suspended: that is what Vercel and Neon
 * recommend there (with Neon's pooled connection string), and it is the same driver CI runs against a plain Postgres.
 * @neondatabase/serverless would need a WebSocket proxy to reach anything but Neon.
 */
export class PostgresDatabase implements Database {
  readonly dialect = "postgres";
  readonly pool: pg.Pool;
  private readonly base: Queryable;
  private closed: Promise<void> | undefined;

  constructor(connectionString: string, options: PostgresOptions = {}) {
    if (options.schema && !/^[a-z0-9_]+$/.test(options.schema)) throw new Error("Invalid schema name.");
    const path = options.schema ? `SET search_path TO ${options.schema}, public` : undefined;
    // onConnect runs before the new connection is handed to anyone (pg-pool; not in @types/pg yet).
    const settings: pg.PoolConfig & { onConnect?: (client: pg.ClientBase) => Promise<unknown> } = {
      connectionString, max: options.max ?? 5, idleTimeoutMillis: 5_000, connectionTimeoutMillis: 15_000,
      ...(path ? { onConnect: (client) => client.query(path) } : {}),
    };
    this.pool = new pg.Pool(settings);
    // An idle connection the server dropped (a database that went to sleep) must not bring the process down.
    this.pool.on("error", () => console.warn("VOID storage: conexão ociosa com o Postgres encerrada."));
    if (process.env.VERCEL) attachDatabasePool(this.pool);
    this.base = queryable(this.pool);
  }

  all(sql: string, params?: readonly SqlValue[]) { return this.base.all(sql, params); }
  get(sql: string, params?: readonly SqlValue[]) { return this.base.get(sql, params); }
  run(sql: string, params?: readonly SqlValue[]) { return this.base.run(sql, params); }

  async transaction<T>(lock: string, action: (tx: Queryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let failed: Error | undefined;
    try {
      await client.query("BEGIN");
      // Held until COMMIT or ROLLBACK, so it also works behind a transaction-mode pooler.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lock]);
      const result = await action(queryable(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch((rollback: Error) => { failed = rollback; });
      throw error;
    } finally {
      client.release(failed);
    }
  }

  close(): Promise<void> { return this.closed ??= this.pool.end(); }
}
