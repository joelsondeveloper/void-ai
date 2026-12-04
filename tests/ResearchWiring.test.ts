import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { PageError, PageFetcher } from "../src/research/pageFetcher.js";
import { researchWebFromEnv } from "../src/research/web.js";
import { ProviderUsage } from "../src/web/provider-usage.js";
import { createWebRuntime } from "../src/web/runtime.js";

const key = ["tvly", "wiring", "y".repeat(20)].join("-");

test("VOID_WEB_RESEARCH=off removes the web; without keys, page reading stays and search is reported missing", () => {
  for (const value of ["off", "OFF", "0", "false"]) assert.equal(researchWebFromEnv({ VOID_WEB_RESEARCH: value }), undefined);
  const plain = researchWebFromEnv({});
  assert.ok(plain?.pages instanceof PageFetcher, "page reading stays on");
  assert.equal(plain?.search, undefined);
  assert.equal(plain?.searchUnavailable, "missing_key");
  assert.equal(researchWebFromEnv({ TAVILY_API_KEY: key })?.search?.id, "tavily");
  assert.equal(researchWebFromEnv({ VOID_DEBUG_RESEARCH: "1" })?.debug, true);
});

test("the production page reader uses the strict network policy", async () => {
  const web = researchWebFromEnv({});
  for (const url of ["http://127.0.0.1/", "http://localhost/", "http://169.254.169.254/", "http://[::1]/", "http://10.0.0.1/"]) {
    await assert.rejects(web!.pages.fetch(url, AbortSignal.timeout(2_000)), (error: unknown) => error instanceof PageError && error.code === "blocked", url);
  }
});

test("search calls are recorded in the provider telemetry without the query", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "void-search-usage-"));
  const filename = join(directory, "usage.sqlite");
  const usage = new ProviderUsage(filename, () => 1_000_000);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  await usage.search({ provider: "tavily", failed: false, rateLimited: false, ms: 300 });
  await usage.search({ provider: "tavily", failed: true, httpStatus: 429, rateLimited: true, ms: 50 });
  await usage.close();
  const db = new DatabaseSync(filename);
  const rows = db.prepare("SELECT provider, model, outcome, http, limit_kind FROM provider_attempts ORDER BY id").all();
  db.close();
  assert.deepEqual(rows.map((row) => ({ ...row })), [
    { provider: "tavily", model: "research", outcome: "ok", http: null, limit_kind: null },
    { provider: "tavily", model: "research", outcome: "failed", http: 429, limit_kind: "rate" },
  ]);
});

test("the web runtime gives the researcher web tools only when it has a research web", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "void-research-runtime-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const mock = createWebRuntime({ filename: join(directory, "a.sqlite") });
  assert.equal(mock.permissions.has("web-research"), false);
  await mock.close();
  const web = createWebRuntime({ filename: join(directory, "b.sqlite"), researchWeb: researchWebFromEnv({}) ?? null });
  assert.equal(web.permissions.has("web-research"), true);
  await web.close();
  const off = createWebRuntime({ filename: join(directory, "c.sqlite"), live: true, researchWeb: null });
  assert.equal(off.permissions.has("web-research"), false);
  await off.close();
});
