import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PostgresDatabase } from "./postgres.js";

export const migrationsDirectory = fileURLToPath(new URL("../../migrations/postgres", import.meta.url));

/**
 * Applies the SQL files of migrations/postgres that were not applied yet, in name order, all in one transaction
 * under an advisory lock: running it twice, or from two instances at once, changes nothing. Returns what it applied.
 */
export async function migrate(database: PostgresDatabase, directory = migrationsDirectory): Promise<string[]> {
  const files = readdirSync(directory).filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name)).sort();
  const client = await database.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('void:migrate', 0))");
    const schema = (await client.query("SELECT current_schema() AS name")).rows[0].name as string;
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
    const done = new Set((await client.query("SELECT name FROM schema_migrations")).rows.map((row) => row.name as string));
    const applied: string[] = [];
    for (const name of files) {
      if (done.has(name)) continue;
      await client.query(readFileSync(join(directory, name), "utf8"));
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
      applied.push(name);
    }
    await client.query("COMMIT");
    if (applied.length) console.error(`VOID storage: migrações aplicadas no esquema ${schema}: ${applied.join(", ")}`);
    return applied;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
