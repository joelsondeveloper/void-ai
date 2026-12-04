import { randomUUID } from "node:crypto";
import { migrate, migrationsDirectory } from "./migrate.js";
import { PostgresDatabase } from "./postgres.js";

export interface IsolatedPostgres {
  readonly database: PostgresDatabase;
  /** Another pool on the same schema, as another instance of the host would have. */
  connect(): PostgresDatabase;
  /** Drops the schema and closes every pool. */
  drop(): Promise<void>;
}

/** A migrated, empty schema of its own, for tests and evals that run against a real Postgres. */
export async function isolatedPostgres(url: string): Promise<IsolatedPostgres> {
  const schema = "void_" + randomUUID().replaceAll("-", "");
  const admin = new PostgresDatabase(url, { max: 1 });
  const pools: PostgresDatabase[] = [];
  const connect = () => {
    const pool = new PostgresDatabase(url, { schema });
    pools.push(pool);
    return pool;
  };
  const drop = async () => {
    await Promise.all(pools.map((pool) => pool.close()));
    try { await admin.run(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
    finally { await admin.close(); }
  };
  try {
    await admin.run(`CREATE SCHEMA ${schema}`);
    const database = connect();
    await migrate(database, migrationsDirectory);
    return { database, connect, drop };
  } catch (error) {
    await drop().catch(() => {});
    throw error;
  }
}
