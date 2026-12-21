/** What a deployment needs from the API and the configuration: what a preview may spend, its database, and cleanup. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { databaseIdentity, DatabaseRefused, deployment, migrationUrl, prepareDatabase } from "../src/storage/deploy.js";
import { createWebHandler, deleteSessionConfirmation } from "../src/web/api.js";
import { spending } from "../src/web/app.js";
import type { Session, Snapshot } from "../src/web/contracts.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { postgresSchema, withoutPostgres } from "./support/postgres.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const env = (values: Record<string, string>) => values as NodeJS.ProcessEnv;
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

test("a preview spends no paid credit, whatever its variables say; production and this computer follow them", () => {
  const values = { VOID_ELEVENLABS_TTS: "1", ELEVENLABS_API_KEY: "k" };
  for (const preview of [{ VERCEL: "1", VERCEL_ENV: "preview" }, { VERCEL: "1", VERCEL_ENV: "development" }, { VERCEL: "1" }]) {
    const result = spending(env({ ...values, ...preview, VOID_PAID: "on" }));
    assert.equal(result.paid, null, JSON.stringify(preview));
    assert.equal(result.voiceEnv.VOID_ELEVENLABS_TTS, "0");
  }
  for (const other of [{ VERCEL: "1", VERCEL_ENV: "production" }, {}]) {
    const result = spending(env({ ...values, ...other }));
    assert.equal("paid" in result, false);
    assert.equal(result.voiceEnv.VOID_ELEVENLABS_TTS, "1");
  }
  assert.equal(deployment(env({ VERCEL_ENV: "production" })), undefined, "only on Vercel");
});

test("the pooled and the direct address are one database; two databases are never mistaken for one", () => {
  const pooled = "postgres://u:p@ep-cold-sky-123-pooler.sa-east-1.aws.neon.tech/void?sslmode=require";
  const direct = "postgres://u:p@ep-cold-sky-123.sa-east-1.aws.neon.tech/void?sslmode=require";
  const branch = "postgres://u:p@ep-warm-sea-456.sa-east-1.aws.neon.tech/void?sslmode=require";
  assert.equal(databaseIdentity(pooled), databaseIdentity(direct));
  assert.notEqual(databaseIdentity(pooled), databaseIdentity(branch));
  assert.notEqual(databaseIdentity(pooled), databaseIdentity(direct.replace("/void?", "/outro?")));
  assert.equal(migrationUrl(env({ DATABASE_URL: pooled, DATABASE_URL_UNPOOLED: direct })), direct);
  assert.equal(migrationUrl(env({ DATABASE_URL: pooled })), pooled);
  assert.equal(migrationUrl(env({ DATABASE_URL_UNPOOLED: direct })), undefined, "without the served address there is nothing to prepare");
  assert.throws(() => migrationUrl(env({ DATABASE_URL: branch, DATABASE_URL_UNPOOLED: direct })), DatabaseRefused);
});

test("[postgres] a preview is refused on production's database, and accepted on a branch copied from it",
  { skip: withoutPostgres }, async (t) => {
    const { database } = await postgresSchema(t);
    assert.deepEqual(await prepareDatabase(database, "producao", "production"), [], "already migrated");
    await assert.rejects(prepareDatabase(database, "producao", "preview"), DatabaseRefused);
    await prepareDatabase(database, "producao", "production");
    await prepareDatabase(database, "producao");
    // A branch carries production's row, under another address.
    await prepareDatabase(database, "branch", "preview");
    await prepareDatabase(database, "branch", "preview");
    await assert.rejects(prepareDatabase(database, "branch", "production"), DatabaseRefused);
  });

test("the Vercel project runs the migrations in the build, cleans daily and keeps CI's Node", () => {
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { buildCommand: string; outputDirectory: string; crons: { path: string; schedule: string }[] };
  const manifest = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string>; engines: { node: string } };
  assert.equal(vercel.buildCommand, "npm run vercel-build");
  assert.match(manifest.scripts["vercel-build"]!, /db-migrate\.ts && node scripts\/vendor-ort\.mjs && next build web --webpack$/);
  assert.equal(vercel.outputDirectory, "web/.next");
  assert.deepEqual(vercel.crons.map(({ path }) => path), ["/api/cron/purge"]);
  assert.match(vercel.crons[0]!.schedule, /^\d+ \d+ \* \* \*$/, "once a day: the free plan's limit");
  assert.match(readFileSync(".github/workflows/ci.yml", "utf8"), new RegExp("node-version: " + manifest.engines.node.split(".")[0]));
  assert.match(readFileSync("web/app/api/[...path]/route.ts", "utf8"), /maxDuration = 300/);
});

test("deleting a session removes its conversation and leaves the others", async (t) => {
  const runtime = createWebRuntime({ filename: join(tempDirectory("void-delete-"), "web.sqlite"), mockDelay: 0, periodicPurge: false, maxCalls: 5 });
  const deferred: Promise<unknown>[] = [];
  const handler = createWebHandler(runtime, { hosted: true, defer: (work) => { deferred.push(work); } });
  const alive = setInterval(() => {}, 1_000);
  t.after(async () => { await Promise.all(deferred); await runtime.close(); clearInterval(alive); });
  const send = (path: string, method = "GET", payload?: object) => handler(new Request("https://void.example" + path, {
    method, headers: { host: "void.example", origin: "https://void.example", "content-type": "application/json" },
    ...(payload ? { body: JSON.stringify(payload) } : {}) }));
  const create = async () => "/api/sessions/" + (await (await send("/api/sessions", "POST", {})).json() as Session).id;
  const gone = await create(), kept = await create();
  for (const path of [gone, kept]) {
    await send(path + "/messages", "POST", { id: randomUUID(), message: "Analise esta função e compare alternativas.", effort: "auto" });
    for (let attempt = 0; ; attempt++) {
      const state = await (await send(path)).json() as Snapshot;
      if (!state.active && state.turns[0]?.response) { assert.ok(state.executions.length); break; }
      assert.ok(attempt < 500, "the turn ends");
      await wait(10);
    }
  }
  await Promise.all(deferred);
  assert.equal((await send(gone, "DELETE", {})).status, 400, "needs the confirmation");
  assert.equal((await send(gone, "DELETE", { confirm: deleteSessionConfirmation })).status, 200);
  assert.equal((await send(gone)).status, 404);
  assert.deepEqual((await (await send("/api/sessions")).json() as Session[]).map(({ id }) => "/api/sessions/" + id), [kept]);
  assert.equal(((await (await send(kept)).json()) as Snapshot).turns.length, 1);
  assert.equal((await send("/api/sessions", "DELETE", {})).status, 405);
});
