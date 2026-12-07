/**
 * The step that prepares a database for a deployment: it applies the migrations before the new version serves traffic,
 * and keeps a preview and production from ever using the same database.
 */
import { createHash } from "node:crypto";
import type { Queryable } from "./database.js";
import { migrate } from "./migrate.js";
import type { PostgresDatabase } from "./postgres.js";

export type Deployment = "production" | "preview";

/** On Vercel, anything that is not production is a preview. Elsewhere there is no deployment to tell apart. */
export function deployment(env: NodeJS.ProcessEnv): Deployment | undefined {
  if (!env.VERCEL) return undefined;
  return env.VERCEL_ENV === "production" ? "production" : "preview";
}

/** Which database an address leads to, as a digest. Neon's pooled and direct hosts are the same database. */
export function databaseIdentity(url: string): string {
  const { hostname, port, pathname } = new URL(url);
  const host = hostname.toLowerCase().replace(/^([^.]+)-pooler(?=\.)/, "$1");
  return createHash("sha256").update(host + ":" + (port || "5432") + pathname).digest("hex");
}

/**
 * The address migrations run on: the direct one when the host gives it, the pooled one otherwise. Both must be the same
 * database, or the version would be migrated on one and served from the other.
 */
export function migrationUrl(env: NodeJS.ProcessEnv): string | undefined {
  const served = env.DATABASE_URL?.trim(), direct = env.DATABASE_URL_UNPOOLED?.trim();
  if (served && direct && databaseIdentity(served) !== databaseIdentity(direct)) {
    throw new DatabaseRefused("DATABASE_URL e DATABASE_URL_UNPOOLED apontam para bancos diferentes.");
  }
  return served ? direct || served : undefined;
}

/** A refusal whose message is safe to print: it never carries the address. */
export class DatabaseRefused extends Error {}

async function check(db: Queryable, target: Deployment, identity: string): Promise<void> {
  const row = await db.get("SELECT environment, identity FROM void_environment WHERE id = 1");
  // Another identity: a branch copied from the other environment's database, which is now its own.
  if (row && row.identity === identity && row.environment !== target) {
    throw new DatabaseRefused(`Este banco é o de ${String(row.environment)}: um deploy de ${target} precisa do próprio banco ou branch.`);
  }
}

export async function prepareDatabase(database: PostgresDatabase, identity: string, target?: Deployment): Promise<string[]> {
  // Checked before the migrations too: a preview must not change production's tables.
  if (target && (await database.get("SELECT to_regclass('void_environment') IS NOT NULL AS present"))?.present) {
    await check(database, target, identity);
  }
  const applied = await migrate(database);
  if (target) {
    await database.transaction("void:environment", async (tx) => {
      await check(tx, target, identity);
      await tx.run(`INSERT INTO void_environment (id, environment, identity) VALUES (1, ?, ?)
        ON CONFLICT (id) DO UPDATE SET environment = excluded.environment, identity = excluded.identity`, [target, identity]);
    });
  }
  return applied;
}
