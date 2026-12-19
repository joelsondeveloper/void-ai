/** The server log says why a turn failed, with no secret in it, while the browser still gets only the generic error. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { OpenRouterError, OpenRouterProvider } from "../src/models/providers/OpenRouterProvider.js";
import { createWebHandler } from "../src/web/api.js";
import type { Snapshot } from "../src/web/contracts.js";
import { cause } from "../src/web/logCause.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { tempDirectory } from "./support/sqliteTemp.js";

test("a cause keeps the name, message and status, and drops every secret", () => {
  const pg = Object.assign(new Error("column \"rowid\" does not exist"), { name: "PostgresError", code: "42703", detail: "Key (email)=(a@b.com)" });
  assert.equal(cause(pg), "PostgresError [42703]: column \"rowid\" does not exist");
  const refused = new OpenRouterError("http", "OpenRouter HTTP 400.");
  refused.failure.httpStatus = 400;
  refused.providerMessage = "Invalid schema for function 'pc_x'\nkey sk-or-v1-abcdef0123456789";
  assert.match(cause(refused), /^OpenRouterError: http http=400 OpenRouter HTTP 400\. corpo="Invalid schema for function 'pc_x' key \*\*\*"$/);
  for (const secret of ["sk-or-v1-0123456789abcdef", "vdl_0123456789abcdef", "hunter2", "segredo99", "fulano@exemplo.com"]) {
    const line = cause(new Error(`falhou: postgres://dono:hunter2@host/db Authorization: Bearer segredo99 sk-or-v1-0123456789abcdef vdl_0123456789abcdef fulano@exemplo.com`));
    assert.ok(!line.includes(secret), `${secret} in ${line}`);
  }
  assert.ok(cause(new Error("x".repeat(5_000))).length <= 300);
  assert.equal(cause("texto solto com dado do usuário"), "Erro sem classe: string");
});

test("a refused request keeps the provider's explanation on the error, not in the failure the app stores", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: { code: 400, message: "Provider returned error",
    metadata: { raw: "Invalid schema for function 'pc_x'" } } }, { status: 400 }));
  const error = await new OpenRouterProvider("k").generate({ model: "a/b:free", maxOutputTokens: 10, messages: [{ role: "user", content: "oi" }] } as never)
    .then(() => undefined, (failed: unknown) => failed);
  assert.ok(error instanceof OpenRouterError);
  assert.equal(error.providerMessage, "Provider returned error | Invalid schema for function 'pc_x'");
  assert.ok(!JSON.stringify(error.failure).includes("pc_x"));
  assert.match(cause(error), /http=400.*pc_x/);
});

test("when a turn throws, the log has the cause and the browser only internal_error", async (t) => {
  const runtime = createWebRuntime({ filename: join(tempDirectory("void-log-"), "web.sqlite"), mockDelay: 0, periodicPurge: false });
  t.after(() => runtime.close());
  const site = "void.example";
  const handler = createWebHandler(runtime, { hosted: true });
  const send = (path: string, method = "GET", body?: unknown) => handler(new Request(`https://${site}${path}`, { method,
    headers: { host: site, origin: `https://${site}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  const lines: string[] = [];
  t.mock.method(console, "error", (line: string) => { lines.push(String(line)); });
  t.mock.method(runtime.desktop, "command", async () => { throw Object.assign(new Error("column \"rowid\" does not exist"), { code: "42703" }); });
  const { id } = await (await send("/api/sessions", "POST", {})).json() as { id: string };
  assert.equal((await send(`/api/sessions/${id}/messages`, "POST", { id: randomUUID(), message: "oi", effort: "auto" })).status, 202);
  let snapshot: Snapshot | undefined;
  for (let i = 0; i < 200 && (!snapshot || snapshot.active); i++) {
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    snapshot = await (await send(`/api/sessions/${id}`)).json() as Snapshot;
  }
  assert.match(lines.join("\n"), /VOID web: o turno falhou: Error \[42703\]: column "rowid" does not exist/);
  const shown = JSON.stringify(snapshot);
  assert.ok(shown.includes("internal_error"), shown);
  assert.ok(!shown.includes("rowid"), "the browser never sees the cause");
});
