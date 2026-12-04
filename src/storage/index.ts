import { PostgresDatabase } from "./postgres.js";

export type { Database, Queryable, Row, SqlValue, StorageSource } from "./database.js";
export { PostgresDatabase } from "./postgres.js";
export { SqliteDatabase } from "./sqlite.js";

/** DATABASE_URL present: Postgres (production). Otherwise undefined, and each store opens the local SQLite file. */
export function databaseFromEnv(env: NodeJS.ProcessEnv = process.env): PostgresDatabase | undefined {
  const url = env.DATABASE_URL?.trim();
  return url ? new PostgresDatabase(url) : undefined;
}
