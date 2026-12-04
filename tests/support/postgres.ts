import type { TestContext } from "node:test";
import { isolatedPostgres, type IsolatedPostgres } from "../../src/storage/isolated.js";

/** The Postgres the storage tests run against, besides SQLite: CI starts one; locally it is optional. */
export const postgresUrl = process.env.DATABASE_URL_TEST?.trim() ?? "";

/** `skip` option for tests that need Postgres. */
export const withoutPostgres: false | string = postgresUrl ? false : "defina DATABASE_URL_TEST para rodar no Postgres";

/** A migrated, empty schema of this test's own, dropped when it ends. */
export async function postgresSchema(t: TestContext): Promise<IsolatedPostgres> {
  const isolated = await isolatedPostgres(postgresUrl);
  t.after(() => isolated.drop());
  return isolated;
}
