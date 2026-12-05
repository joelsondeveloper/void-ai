// Applies the Postgres migrations to DATABASE_URL. Safe to run again. Never prints the address or its password.
// On Vercel it is the first step of the build, so the tables are ready before the new version serves anything.
import { DatabaseRefused, databaseIdentity, deployment, migrationUrl, prepareDatabase } from "../src/storage/deploy.js";
import { PostgresDatabase } from "../src/storage/postgres.js";

function refuse(error: unknown): never {
  if (error instanceof DatabaseRefused) console.error(error.message);
  else {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "desconhecido";
    console.error(`Falha ao migrar o banco (código ${code}).`);
  }
  process.exit(1);
}

try {
  const url = migrationUrl(process.env);
  if (!url) {
    throw new DatabaseRefused(process.env.VERCEL ? "DATABASE_URL é obrigatória na hospedagem."
      : "DATABASE_URL não está definida: nada a migrar (o modo local usa SQLite).");
  }
  const database = new PostgresDatabase(url);
  try {
    const applied = await prepareDatabase(database, databaseIdentity(url), deployment(process.env));
    console.log(applied.length ? `${applied.length} migração(ões) aplicada(s).` : "O banco já está atualizado.");
  } finally {
    await database.close();
  }
} catch (error) {
  refuse(error);
}
