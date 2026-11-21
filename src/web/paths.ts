import { existsSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The project root (the folder with package.json), from this file's place, never from the process's cwd. */
export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export interface DatabasePath {
  /** Absolute path of the SQLite file the web server uses. */
  filename: string;
  /** Folder to create before opening, when the path is the default one. */
  directory?: string;
  /** A database at the 0.1 default place (web/.data) that the server no longer reads. Never migrated. */
  legacy?: string;
}

/**
 * Where the web server keeps its SQLite database. VOID_WEB_DB wins (a relative value is read from the project root);
 * otherwise <root>/.data/void-live.sqlite or void-mock.sqlite. Up to 0.1 the default was web/.data, resolved from the
 * cwd, so starting the server from another folder or moving the project could open a new, empty database.
 */
export function webDatabasePath(env: Readonly<Record<string, string | undefined>>, live: boolean, root = projectRoot): DatabasePath {
  const name = live ? "void-live.sqlite" : "void-mock.sqlite";
  const configured = env.VOID_WEB_DB?.trim();
  if (configured) return { filename: isAbsolute(configured) ? configured : resolve(root, configured) };
  const directory = resolve(root, ".data");
  const filename = resolve(directory, name);
  const old = resolve(root, "web", ".data", name);
  return { filename, directory, ...(!existsSync(filename) && existsSync(old) ? { legacy: old } : {}) };
}
