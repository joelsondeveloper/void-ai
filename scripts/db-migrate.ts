// Applies the Postgres migrations to DATABASE_URL. Safe to run again. Never prints the address or its password.
import { migrate } from "../src/storage/migrate.js";
import { databaseFromEnv } from "../src/storage/index.js";

const database = databaseFromEnv();
if (!database) {
  console.error("DATABASE_URL não está definida: nada a migrar (o modo local usa SQLite).");
  process.exit(1);
}
try {
  const applied = await migrate(database);
  console.log(applied.length ? `${applied.length} migração(ões) aplicada(s).` : "O banco já está atualizado.");
} catch (error) {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "desconhecido";
  console.error(`Falha ao migrar o banco (código ${code}).`);
  process.exitCode = 1;
} finally {
  await database.close();
}
