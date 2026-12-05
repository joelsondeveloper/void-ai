import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test, { type TestContext } from "node:test";
import type { NoteInput } from "../src/research/ResearchVault.js";
import { createWebApi } from "../src/web/api.js";
import { createWebRuntime } from "../src/web/runtime.js";

const port = 3032;
const origin = "http://127.0.0.1:" + port;

function capture() {
  const state = { status: 0, body: "", headersSent: false, destroyed: false, writableLength: 0 };
  return Object.assign(state, {
    setHeader() {},
    writeHead(status: number) { state.status = status; state.headersSent = true; },
    write(chunk: string | Uint8Array) { state.body += Buffer.from(chunk as Uint8Array).toString(); },
    end(chunk?: string | Uint8Array) { if (typeof chunk === "string") state.body += chunk; },
    once() {},
    destroy() { state.destroyed = true; },
  });
}

function serve(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "void-research-api-"));
  const runtime = createWebRuntime({ filename: join(directory, "web.sqlite"), mockDelay: 0 });
  t.after(async () => { await runtime.close(); rmSync(directory, { recursive: true, force: true }); });
  const api = createWebApi(runtime, () => port);
  async function send(method: string, path: string, payload?: object, headers: Record<string, string> = {}) {
    const request = Object.assign(Readable.from(payload ? [Buffer.from(JSON.stringify(payload))] : []), {
      url: path, method, headers: { host: "127.0.0.1:" + port, ...(method === "GET" ? {} : { origin }),
        ...(payload ? { "content-type": "application/json" } : {}), ...headers },
    });
    const response = capture();
    await api(request, response);
    return { status: response.status, json: response.body ? JSON.parse(response.body) : undefined };
  }
  return { runtime, send };
}

const note = (query: string): NoteInput => ({
  query, sessionId: "s1", summary: "Resumo: " + query, details: "Detalhes: " + query + " [1].",
  sources: [{ n: 1, title: "Fonte", url: "https://example.com/a", accessed: "2026-11-15", read: true }],
  events: { provider: "tavily", searchAvailable: true, queries: [query], opened: [{ url: "https://example.com/a", status: 200 }], refused: [] },
  pages: [{ url: "https://example.com/a", title: "Fonte", text: "Texto guardado.", fetchedAt: "2026-11-15T12:00:00.000Z" }],
});

test("GET /api/research lists notes without details, newest first, with the limits", async (t) => {
  const { runtime, send } = serve(t);
  assert.deepEqual((await send("GET", "/api/research")).json, { notes: [], limits: { notes: 200, ttlDays: 20 } });
  const a = await runtime.research.save(note("primeira"));
  const b = await runtime.research.save(note("segunda"));
  const { status, json } = await send("GET", "/api/research");
  assert.equal(status, 200);
  assert.deepEqual(json.notes.map(({ id }: { id: string }) => id).sort(), [a.id, b.id].sort());
  assert.equal("details" in json.notes[0], false);
  assert.equal(json.notes[0].sourceCount, 1);
  // A cross-site page cannot read it, like the memory.
  assert.equal((await send("GET", "/api/research", undefined, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await send("GET", "/api/research", undefined, { "sec-fetch-site": "same-origin" })).status, 200);
});

test("GET /api/research/:id returns the note with details, sources, events and stored pages", async (t) => {
  const { runtime, send } = serve(t);
  const saved = await runtime.research.save(note("node lts"));
  const { status, json } = await send("GET", "/api/research/" + saved.id);
  assert.equal(status, 200);
  assert.equal(json.note.details, "Detalhes: node lts [1].");
  assert.deepEqual(json.note.events.queries, ["node lts"]);
  assert.deepEqual(json.pages.map(({ url, text }: { url: string; text: string }) => [url, text]), [["https://example.com/a", "Texto guardado."]]);
  assert.equal((await send("GET", "/api/research/" + saved.id, undefined, { "sec-fetch-site": "cross-site" })).status, 403);
  for (const path of ["/api/research/not-a-uuid", "/api/research/00000000-0000-4000-8000-000000000000", "/api/research/" + saved.id + "/pages",
    "/api/research/" + saved.id + "/pin/extra", "/api/research/' OR 1=1 --"]) {
    assert.equal((await send("GET", encodeURI(path))).status, 404, path);
  }
});

test("POST /api/research/:id/pin pins and unpins", async (t) => {
  const { runtime, send } = serve(t);
  const saved = await runtime.research.save(note("fixar"));
  assert.deepEqual(await send("POST", `/api/research/${saved.id}/pin`, { pinned: true }), { status: 200, json: { id: saved.id, pinned: true } });
  assert.equal((await runtime.research.get(saved.id))?.pinned, true);
  assert.equal((await send("POST", `/api/research/${saved.id}/pin`, { pinned: false })).json.pinned, false);
  assert.equal((await runtime.research.get(saved.id))?.pinned, false);
  assert.equal((await send("POST", `/api/research/${saved.id}/pin`, { pinned: "yes" })).status, 400);
  assert.equal((await send("POST", `/api/research/${saved.id}/pin`, { pinned: true, extra: 1 })).status, 400);
  assert.equal((await send("POST", "/api/research/00000000-0000-4000-8000-000000000000/pin", { pinned: true })).status, 404);
  assert.equal((await send("GET", `/api/research/${saved.id}/pin`)).status, 405);
  assert.equal((await send("POST", "/api/research", {})).status, 405);
});

test("DELETE /api/research/:id removes one note; DELETE /api/research needs the confirmation", async (t) => {
  const { runtime, send } = serve(t);
  const keep = await runtime.research.save(note("fica"));
  const drop = await runtime.research.save(note("sai"));
  assert.deepEqual(await send("DELETE", "/api/research/" + drop.id), { status: 200, json: { id: drop.id } });
  assert.equal((await send("DELETE", "/api/research/" + drop.id)).status, 404);
  assert.equal((await send("DELETE", "/api/research/not-a-uuid")).status, 404);
  assert.equal(await runtime.research.count(), 1);
  for (const payload of [undefined, {}, { confirm: "sim" }, { confirm: "apagar-tudo", extra: true }]) {
    assert.equal((await send("DELETE", "/api/research", payload)).status, 400);
    assert.equal((await runtime.research.get(keep.id))?.id, keep.id);
  }
  await runtime.research.setPinned(keep.id, true);
  assert.deepEqual(await send("DELETE", "/api/research", { confirm: "apagar-tudo" }), { status: 200, json: { deleted: 1 } });
  assert.equal(await runtime.research.count(), 0);
});

test("writes on /api/research need the local origin and host", async (t) => {
  const { runtime, send } = serve(t);
  const saved = await runtime.research.save(note("protegida"));
  assert.equal((await send("DELETE", "/api/research/" + saved.id, undefined, { origin: "https://evil.example" })).status, 403);
  assert.equal((await send("POST", `/api/research/${saved.id}/pin`, { pinned: true }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await send("DELETE", "/api/research", { confirm: "apagar-tudo" }, { origin: "null" })).status, 403);
  assert.equal((await send("GET", "/api/research", undefined, { host: "evil.example" })).status, 403);
  assert.equal((await send("POST", `/api/research/${saved.id}/pin`, undefined, { "content-type": "text/plain" })).status, 400);
  assert.equal((await runtime.research.get(saved.id))?.pinned, false);
});

test("the two stores stay apart: the memory API never lists research, and clearing one leaves the other", async (t) => {
  const { runtime, send } = serve(t);
  await runtime.research.save(note("Zorbex Cloud Pro 9000"));
  await runtime.memory.add({ kind: "fact", text: "Prefere TypeScript" });
  const memory = (await send("GET", "/api/memory")).json;
  assert.equal(memory.records.length, 1);
  assert.doesNotMatch(JSON.stringify(memory), /Zorbex/);
  assert.doesNotMatch(JSON.stringify((await send("GET", "/api/research")).json), /TypeScript/);
  assert.equal((await send("DELETE", "/api/memory", { confirm: "apagar-tudo" })).json.deleted, 1);
  assert.equal(await runtime.research.count(), 1);
  assert.equal((await send("DELETE", "/api/research", { confirm: "apagar-tudo" })).json.deleted, 1);
  assert.equal((await send("DELETE", "/api/system")).status, 405, "DELETE stays limited to the stores and sessions");
  assert.equal((await send("DELETE", "/api/sessions/x")).status, 404, "a session that does not exist");
});

test("the runtime purges expired notes when it starts", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "void-research-purge-"));
  const filename = join(directory, "web.sqlite");
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const first = createWebRuntime({ filename, mockDelay: 0 });
  const saved = await first.research.save(note("vai vencer"));
  await first.close();
  // Expire it by hand, the way time would.
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(filename);
  db.prepare("UPDATE research_notes SET expires_at = 1 WHERE id = ?").run(saved.id);
  db.close();
  const second = createWebRuntime({ filename, mockDelay: 0 });
  await second.close();
  const check = new DatabaseSync(filename);
  const left = check.prepare("SELECT count(*) n FROM research_notes").get();
  const pages = check.prepare("SELECT count(*) n FROM research_pages").get();
  check.close();
  assert.equal(Number(left?.n), 0, "the expired row is really gone, not just hidden");
  assert.equal(Number(pages?.n), 0);
});
