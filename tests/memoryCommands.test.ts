import assert from "node:assert/strict";
import test from "node:test";
import { memoryCommand } from "../src/conversation/memoryCommands.js";
import { SqlMemoryStore } from "../src/conversation/MemoryStore.js";

test("terminal /memory lists, /forget ID deletes one, /forget all deletes everything", async (t) => {
  const store = new SqlMemoryStore(":memory:");
  t.after(() => store.close());
  assert.equal(await memoryCommand(store, "/memory", []), "Memória vazia.");
  const a = (await store.add({ kind: "profile", text: "Se chama Joelson" })).record;
  await store.add({ kind: "fact", text: "Prefere TypeScript" });
  const listing = (await memoryCommand(store, "/memory", [])).split("\n");
  assert.match(listing[0] ?? "", /^2 registro\(s\), guardados em texto puro/);
  assert.match(listing[1] ?? "", new RegExp(`^${a.id} · perfil · \\d{4}-\\d{2}-\\d{2} · Se chama Joelson$`));
  assert.equal(await memoryCommand(store, "/forget", [a.id]), "Registro apagado.");
  assert.equal(await memoryCommand(store, "/forget", [a.id]), "Registro não encontrado.");
  assert.equal(await memoryCommand(store, "/forget", ["abc"]), "ID inválido. Copie o ID completo mostrado por /memory.");
  assert.equal(await memoryCommand(store, "/forget", []), "Use /forget ID ou /forget all.");
  assert.equal(await memoryCommand(store, "/forget", ["all", "now"]), "Use /forget ID ou /forget all.");
  assert.equal(await memoryCommand(store, "/forget", ["all"]), "1 registro(s) apagado(s). A memória está vazia.");
  assert.equal(await memoryCommand(store, "/forget", ["all"]), "A memória já estava vazia.");
  assert.equal(await store.count(), 0);
});
