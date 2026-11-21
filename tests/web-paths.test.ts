import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { projectRoot, webDatabasePath } from "../src/web/paths.js";

test("the project root is the folder with package.json, whatever the cwd", () => {
  assert.ok(existsSync(join(projectRoot, "package.json")), "package.json at the root");
  assert.ok(existsSync(join(projectRoot, "web", "server.mjs")), "web/server.mjs under the root");
});

test("the default database is <root>/.data, by mode, and never depends on the cwd", (t) => {
  const root = mkdtempSync(join(tmpdir(), "void-paths-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(webDatabasePath({}, true, root), { filename: resolve(root, ".data", "void-live.sqlite"), directory: resolve(root, ".data") });
  assert.equal(webDatabasePath({}, false, root).filename, resolve(root, ".data", "void-mock.sqlite"));
  assert.equal(webDatabasePath({ VOID_WEB_DB: "  " }, false, root).filename, resolve(root, ".data", "void-mock.sqlite"));
});

test("VOID_WEB_DB wins: absolute as given, relative read from the project root; no folder is created for it", (t) => {
  const root = mkdtempSync(join(tmpdir(), "void-paths-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const absolute = join(tmpdir(), "elsewhere.sqlite");
  assert.deepEqual(webDatabasePath({ VOID_WEB_DB: absolute }, true, root), { filename: absolute });
  assert.deepEqual(webDatabasePath({ VOID_WEB_DB: "tmp/x.sqlite" }, true, root), { filename: resolve(root, "tmp", "x.sqlite") });
});

test("a database left at the 0.1 place (web/.data) is reported, not read and not migrated", (t) => {
  const root = mkdtempSync(join(tmpdir(), "void-paths-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "web", ".data"), { recursive: true });
  writeFileSync(join(root, "web", ".data", "void-live.sqlite"), "");
  const path = webDatabasePath({}, true, root);
  assert.equal(path.filename, resolve(root, ".data", "void-live.sqlite"));
  assert.equal(path.legacy, resolve(root, "web", ".data", "void-live.sqlite"));
  assert.equal(webDatabasePath({}, false, root).legacy, undefined, "only the same mode's file");
  mkdirSync(join(root, ".data"));
  writeFileSync(join(root, ".data", "void-live.sqlite"), "");
  assert.equal(webDatabasePath({}, true, root).legacy, undefined, "no notice once the new one exists");
});
