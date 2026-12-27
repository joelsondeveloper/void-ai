import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { createWebHandler } from "../src/web/api.js";
import type { Session, Snapshot } from "../src/web/contracts.js";
import { longStory, rehearse, rehearsing } from "../src/web/rehearsal.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { onlyStops } from "../src/web/voice-listening.js";
import { speakableText } from "../src/web/voice-text.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const env = (values: Record<string, string>) => values as NodeJS.ProcessEnv;

test("only a preview without the model key rehearses: never production, never this computer", () => {
  assert.equal(rehearsing(env({ VERCEL: "1", VERCEL_ENV: "preview" })), true);
  assert.equal(rehearsing(env({ VERCEL: "1", VERCEL_ENV: "preview", OPENROUTER_API_KEY: "k" })), false);
  assert.equal(rehearsing(env({ VERCEL: "1", VERCEL_ENV: "production" })), false);
  assert.equal(rehearsing(env({})), false);
});

test("the fixed answers: a long story without stop words, a simulated action, and what was heard", () => {
  for (const ask of ["me conta uma história", "Me fale um pouco sobre você"]) assert.equal(rehearse(ask), longStory);
  // The system voice says about 14 to 17 characters a second.
  const { length } = speakableText(longStory);
  assert.ok(length > 560 && length < 760, String(length));
  assert.ok(longStory.split(/\s+/).every((word) => !onlyStops(word)));
  assert.match(rehearse("abre o YouTube")!, /^Simulação: abri YouTube\./);
  assert.match(rehearse("Beleza você poderia agora Abrir o YouTube")!, /^Simulação: abri YouTube\./);
  assert.match(rehearse("eu quero que você abra meu spotify")!, /^Simulação: abri spotify\./);
  assert.match(rehearse("minimiza tudo")!, /^Simulação/);
  assert.match(rehearse("me conta uma piada")!, /faroleiro/);
  assert.equal(rehearse("que dia é hoje"), "Modo de teste. Ouvi: que dia é hoje");
  assert.equal(rehearse("abre o workspace"), undefined, "the interface's own commands really run");
});

test("in the runtime: the answer comes with no model, and a paired PC gets nothing", async (t) => {
  let calls = 0;
  const runtime = createWebRuntime({ filename: join(tempDirectory("void-rehearsal-"), "w.sqlite"), database: null, rehearsal: rehearse,
    mock: { id: "web-demo", async generate() { calls++; throw new Error("no model here"); } } });
  t.after(() => runtime.close());
  const { code } = await runtime.desktop.store.createPairingCode();
  await runtime.desktop.store.pair({ code, name: "PC", platform: "windows", capabilities: ["web", "apps"] });
  const handler = createWebHandler(runtime, { port: () => 3030 });
  const send = (path: string, body?: unknown) => handler(new Request("http://127.0.0.1:3030" + path, { method: body ? "POST" : "GET",
    headers: { host: "127.0.0.1:3030", origin: "http://127.0.0.1:3030", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  const { id } = await (await send("/api/sessions", {})).json() as Session;
  for (const [at, [message, reply]] of ([["me conta uma história", longStory], ["abre o youtube", rehearse("abre o youtube")!]] as const).entries()) {
    assert.equal((await send(`/api/sessions/${id}/messages`, { id: randomUUID(), message, effort: "auto" })).status, 202);
    let snapshot!: Snapshot;
    for (let i = 0; i < 300; i++) {
      snapshot = await (await send("/api/sessions/" + id)).json() as Snapshot;
      if (!snapshot.active && snapshot.turns[at]?.response) break;
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
    assert.equal(snapshot.turns[at]?.response, reply);
  }
  assert.equal(calls, 0);
  assert.ok(!(await runtime.desktop.store.recentLog()).some(({ event }) => event === "requested"));
});
