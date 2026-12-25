/** The owner's voiceprint between devices (docs/research/voice-owner.md): several devices against the real API. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { inviteId, inviteMs, newGroupKey, openPrint, ownerPrintFormat, printSize, readCode, sealPrint, showCode, staleMs, type SyncStatus } from "../src/web/owner-sync.js";
import { createWebHandler } from "../src/web/api.js";
import { hashPassword } from "../src/web/auth.js";
import { SqlOwnerVault } from "../src/web/owner-vault.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { SqliteDatabase } from "../src/storage/sqlite.js";
import { ownerModelId, type OwnerRecord, type OwnerStore } from "../web/app/owner-store.ts";
import { OwnerSync } from "../web/app/owner-sync.ts";
import { postgresSchema, withoutPostgres } from "./support/postgres.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const site = "void.example", origin = "https://" + site, password = "uma senha bem comprida";
const passwordHash = await hashPassword(password);
const print = (seed: number): OwnerRecord => ({ model: ownerModelId, created: 1_700_000_000_000 + seed,
  centroid: Array.from({ length: printSize }, (_, at) => Math.fround(Math.sin(seed + at))), prints: [[1, 2, 3]] });

class MemoryStore implements OwnerStore {
  record: OwnerRecord | undefined;
  group: Uint8Array | undefined;
  async load() { return this.record; }
  async save(record: OwnerRecord) { this.record = record; }
  async erase() { this.record = this.group = undefined; }
  async loadGroupKey() { return this.group; }
  async saveGroupKey(key: Uint8Array | undefined) { this.group = key; }
}

async function account(t: TestContext) {
  const filename = join(tempDirectory("void-owner-sync-"), "web.sqlite");
  const runtime = createWebRuntime({ filename, mockDelay: 0, periodicPurge: false });
  t.after(() => runtime.close());
  const handler = createWebHandler(runtime, { hosted: true, auth: { passwordHash, sessionSecret: "segredo-de-sessao-usado-apenas-nos-testes-0001" } });
  const sent: string[] = [];
  const send = async (path: string, init: RequestInit = {}, cookie?: string) => {
    if (init.body) sent.push(path + " " + String(init.body));
    return handler(new Request(origin + path, { method: init.method ?? "GET", headers: { host: site, ...(init.method ? { origin } : {}),
      "content-type": "application/json", ...(cookie ? { cookie } : {}) }, ...(init.body ? { body: init.body } : {}) }));
  };
  const signIn = async () => (await send("/api/auth/login", { method: "POST", body: JSON.stringify({ password }) })).headers.get("set-cookie")!.split(";")[0]!;
  const clock = { now: Date.now() };
  async function device(record?: OwnerRecord) {
    const cookie = await signIn(), store = new MemoryStore(), kept = new Map<string, string>();
    store.record = record;
    const net = { online: true, answer: undefined as undefined | ((path: string, response: Response) => Promise<Response>) };
    const sync = new OwnerSync(store, () => ({ getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => { kept.set(key, value); }, removeItem: (key) => { kept.delete(key); } }),
      async (path, init) => {
        if (!net.online) throw new TypeError("offline");
        const response = await send(path, init, cookie);
        return net.answer ? net.answer(path, response) : response;
      }, () => clock.now);
    return { store, kept, net, sync, cookie };
  }
  /** Two devices sharing the voiceprint of the first. */
  async function pair() {
    const first = await device(print(1)), second = await device();
    await first.sync.start(first.store.record!);
    await second.sync.join((await first.sync.invite()).code);
    return { first, second };
  }
  return { filename, runtime, send, sent, device, pair, clock };
}
const close = (a: number[], b: number[]) => assert.deepEqual(a.map((value) => Math.fround(value)), b.map((value) => Math.fround(value)));

test("the format names the model file this site serves", () => {
  const file = readFileSync("web/public/models/campplus-zh-en-advanced.onnx");
  assert.ok(ownerPrintFormat.startsWith(ownerModelId + "/"));
  assert.ok(ownerPrintFormat.endsWith("/" + createHash("sha256").update(file).digest("hex")));
});

test("the code reads back as typed by a person, and nothing else does", () => {
  const code = "0123456789ABCDEF";
  assert.equal(showCode(code), "0123-4567-89AB-CDEF");
  assert.equal(readCode(" o123-4567 89ab-cdef "), code);
  assert.equal(readCode("O1L3456789ABCDEF"), "0113456789ABCDEF");
  for (const wrong of ["", "0123", code + "0", "U123456789ABCDEF", "!123456789ABCDEF"]) assert.equal(readCode(wrong), undefined);
});

test("a package opens only with its key and its label: changed, moved back or with another model, it does not", async () => {
  const key = newGroupKey(), label = { group: "g", generation: 2, format: ownerPrintFormat };
  const sealed = await sealPrint(key, print(1), label);
  const opened = await openPrint(key, sealed, label);
  close(opened.centroid, print(1).centroid);
  assert.equal(opened.created, print(1).created);
  await assert.rejects(openPrint(newGroupKey(), sealed, label));
  for (const change of [{ group: "h" }, { generation: 3 }, { format: "outro" }]) await assert.rejects(openPrint(key, sealed, { ...label, ...change }));
  const at = sealed.data.length >> 1;
  await assert.rejects(openPrint(key, { ...sealed, data: sealed.data.slice(0, at) + (sealed.data[at] === "A" ? "B" : "A") + sealed.data.slice(at + 1) }, label));
  assert.notEqual((await sealPrint(key, print(1), label)).iv, sealed.iv);
});

test("a new device gets the voiceprint with the code; the server never has the code, the key or the numbers", async (t) => {
  const { filename, runtime, sent, device } = await account(t);
  const first = await device(print(1)), second = await device();
  await first.sync.start(first.store.record!);
  const { code } = await first.sync.invite();
  await assert.rejects(second.sync.join("0000000000000000"), /Código errado, vencido ou já usado/);
  await second.sync.join(code);
  close(second.store.record!.centroid, print(1).centroid);
  assert.deepEqual(second.store.record!.prints, [], "only the mean voiceprint travels");
  assert.deepEqual(second.store.group, first.store.group);
  const { devices } = await first.sync.status();
  assert.deepEqual(devices.map(({ id }) => id).sort(), [first.sync.link()!.device, second.sync.link()!.device].sort());
  await assert.rejects((await device()).sync.join(code), /já usado/, "one use");

  const db = new SqliteDatabase(filename);
  t.after(() => db.close());
  const rows = JSON.stringify([await db.all("SELECT * FROM voice_print"), await db.all("SELECT * FROM voice_print_invites"), await db.all("SELECT * FROM voice_print_devices")]);
  const key = Buffer.from(first.store.group!);
  const floats = Buffer.from(new Float32Array(print(1).centroid).buffer);
  for (const secret of [code, showCode(code), key.toString("base64url"), key.toString("hex"), floats.toString("base64url").slice(4, 60), String(print(1).centroid[0])]) {
    assert.ok(!(rows + sent.join()).includes(secret), "a secret reached the server");
  }
  assert.ok(rows.includes(ownerPrintFormat), "the model's version is kept beside the package");
  assert.match(rows, /"consent":"\d{4}-\d{2}-\d{2}"/);
  assert.ok(runtime.ownerVault);
});

test("an invite dies in ten minutes, and a new one replaces it", async (t) => {
  let now = 1_000_000;
  const vault = new SqlOwnerVault(join(tempDirectory("void-vault-"), "v.sqlite"), () => now);
  t.after(() => vault.close());
  const sealed = { iv: "i", data: "d" }, by = { id: "a", label: "PC" };
  assert.equal(await vault.invite("x", "g", sealed), undefined, "nothing to share");
  assert.equal(await vault.save({ group: "g", generation: 1, format: "f", ...sealed }, "2026-12-24", by), true);
  await vault.invite("x", "g", sealed);
  await vault.invite("y", "g", sealed);
  assert.equal(await vault.join("x", { id: "b", label: "PC" }), undefined);
  now += inviteMs;
  assert.equal(await vault.join("y", { id: "b", label: "PC" }), undefined);
  await vault.invite("z", "g", sealed);
  now += inviteMs + 1;
  assert.equal(await vault.sweep(), 1);
});

test("every route asks for the session, and refuses what is not a sealed package", async (t) => {
  const { send, device } = await account(t);
  assert.equal((await send("/api/voice-print")).status, 401);
  for (const action of ["", "/invite", "/join", "/check", "/confirm", "/erase", "/stop"]) {
    assert.equal((await send("/api/voice-print" + action, { method: "POST", body: "{}" })).status, 401, action);
  }
  const { cookie } = await device();
  const post = (action: string, payload: object) => send("/api/voice-print" + action, { method: "POST", body: JSON.stringify(payload) }, cookie);
  const id = "a".repeat(22);
  const good = { device: id, group: id, generation: 1, format: ownerPrintFormat, consent: "2026-12-24", iv: "a".repeat(16), data: "a".repeat(1056) };
  for (const change of [{ data: "a".repeat(1055) }, { iv: "" }, { generation: -1 }, { generation: 1.5 }, { format: "a b" }, { centroid: [1] }, { consent: "sim" }]) {
    assert.equal((await post("", { ...good, ...change })).status, 400, JSON.stringify(change).slice(0, 40));
  }
  assert.equal((await post("", { ...good, generation: 2 })).status, 409);
  assert.equal((await post("", good)).status, 201);
  assert.equal((await post("", { ...good, generation: 2, group: "b".repeat(22) })).status, 409, "another group does not take over");
  assert.equal((await post("/nada", {})).status, 404);
  assert.equal((await send("/api/voice-print/check/x", {}, cookie)).status, 404);
});

test("Apagar minha voz: gone from the server at once and from each device when it asks, which the list shows", async (t) => {
  const { filename, pair } = await account(t);
  const { first, second } = await pair();
  second.net.online = false;
  assert.equal(await first.sync.erase(), true);
  assert.equal(first.store.record, undefined);
  assert.equal(first.store.group, undefined);
  const db = new SqliteDatabase(filename);
  t.after(() => db.close());
  assert.deepEqual({ ...await db.get("SELECT format, iv, data FROM voice_print") }, { format: null, iv: null, data: null });
  assert.deepEqual((await first.sync.status()).erasing.map(({ id }) => id), [second.sync.link()!.device]);
  assert.equal(await second.sync.refresh(), "offline");
  assert.ok(second.store.record, "without the network it cannot know");
  second.net.online = true;
  assert.equal(await second.sync.refresh(), "erased");
  assert.equal(second.store.record, undefined);
  assert.equal(second.store.group, undefined);
  assert.equal(second.sync.link(), undefined);
  const after: SyncStatus = await first.sync.status();
  assert.equal(after.state, "none");
  assert.deepEqual(after.erasing, []);
});

test("an erasure made without the network is told later, and does not reach a voiceprint made after it", async (t) => {
  const { device, pair } = await account(t);
  const { first, second } = await pair();
  first.net.online = false;
  assert.equal(await first.sync.erase(), false);
  assert.equal(first.store.record, undefined, "gone from here at once");
  assert.equal(first.sync.erasurePending(), true);
  // Meanwhile the other device erases too and starts again.
  await second.sync.erase();
  second.store.record = print(2);
  await second.sync.start(second.store.record);
  first.net.online = true;
  assert.equal(await first.sync.refresh(), "off");
  assert.equal(first.sync.erasurePending(), false);
  assert.equal(await second.sync.refresh(), "same", "the new one stays");
  // A device that shares nothing can still erase the account's.
  const third = await device();
  assert.equal(await third.sync.erase((await third.sync.status()).group!), true);
  assert.equal(await second.sync.refresh(), "erased");
});

test("a device that was away while it was erased and made again still erases the old copy", async (t) => {
  const { pair } = await account(t);
  const { first, second } = await pair();
  await first.sync.erase();
  first.store.record = print(3);
  await first.sync.start(first.store.record);
  assert.equal((await first.sync.status()).erasing.length, 1);
  assert.equal(await second.sync.refresh(), "erased");
  assert.equal((await first.sync.status()).erasing.length, 0);
});

test("a new enrolment reaches the other devices, also one made without the network", async (t) => {
  const { pair } = await account(t);
  const { first, second } = await pair();
  first.store.record = print(4);
  assert.equal(await first.sync.replace(), true);
  assert.equal(await second.sync.refresh(), "changed");
  close(second.store.record!.centroid, print(4).centroid);
  second.store.record = print(5);
  second.net.online = false;
  assert.equal(await second.sync.replace(), false);
  first.store.record = print(6);
  await first.sync.replace();
  second.net.online = true;
  assert.equal(await second.sync.refresh(), "changed", "it goes on top of the other");
  assert.equal(await first.sync.refresh(), "changed");
  close(first.store.record!.centroid, print(5).centroid);
});

test("Parar de sincronizar: the server deletes its package and each device keeps its copy", async (t) => {
  const { pair } = await account(t);
  const { first, second } = await pair();
  await first.sync.stop();
  assert.ok(first.store.record && !first.store.group);
  assert.equal((await first.sync.status()).state, "none");
  assert.equal(await second.sync.refresh(), "stopped");
  assert.ok(second.store.record && !second.store.group);
  assert.equal(await second.sync.refresh(), "off");
});

test("seven days without the server and the voiceprint is not used, until it answers", async (t) => {
  const { pair, clock } = await account(t);
  const { second } = await pair();
  second.net.online = false;
  clock.now += staleMs - 1000;
  assert.equal(await second.sync.refresh(), "offline");
  clock.now += 2000;
  assert.equal(await second.sync.refresh(), "stale");
  assert.ok(second.store.record, "not erased: only the server says that");
  second.net.online = true;
  assert.equal(await second.sync.refresh(), "same");
});

test("a server that goes back, or swaps the package, changes nothing on the device", async (t) => {
  const { pair } = await account(t);
  const { first, second } = await pair();
  first.store.record = print(7);
  await first.sync.replace();
  const lie = (change: (answer: { generation: number; print?: Record<string, unknown> }) => unknown) => {
    second.net.answer = async (path, response) => path.endsWith("/check") ? Response.json(change(await response.json() as never)) : response;
  };
  for (const change of [
    (answer: { generation: number }) => ({ ...answer, generation: 0 }),
    (answer: { print?: Record<string, unknown> }) => ({ ...answer, print: { ...answer.print, data: "A".repeat(1056) } }),
    (answer: { generation: number; print?: Record<string, unknown> }) => ({ ...answer, generation: 9, print: { ...answer.print, generation: 9 } }),
    (answer: { print?: Record<string, unknown> }) => ({ ...answer, print: { ...answer.print, format: "outro-modelo" } }),
  ] as const) {
    lie(change as never);
    // The check also moves the server's note of what this device saw; the device's own is what counts.
    assert.equal(await second.sync.refresh(), "offline");
    close(second.store.record!.centroid, print(1).centroid);
  }
  second.net.answer = undefined;
  assert.equal(await second.sync.refresh(), "changed");
});

test("a device that never shared asks the server nothing", async (t) => {
  const { device, sent } = await account(t);
  const alone = await device(print(1));
  const before = sent.length;
  assert.equal(await alone.sync.refresh(), "off");
  assert.equal(await alone.sync.erase(), true);
  assert.equal(sent.length, before);
  assert.equal(alone.kept.size, 0);
});

test("on Postgres, with its migration: two devices, the race for the code, the erasure", { skip: withoutPostgres }, async (t) => {
  const isolated = await postgresSchema(t);
  const one = new SqlOwnerVault(isolated.connect()), two = new SqlOwnerVault(isolated.connect());
  const sealed = { iv: "i", data: "d" };
  assert.equal(await one.save({ group: "g", generation: 1, format: "f", ...sealed }, "2026-12-24", { id: "a", label: "PC" }), true);
  await one.invite(await inviteId("0123456789ABCDEF"), "g", sealed);
  const taken = await Promise.all([one.join(await inviteId("0123456789ABCDEF"), { id: "b", label: "PC" }), two.join(await inviteId("0123456789ABCDEF"), { id: "c", label: "PC" })]);
  assert.equal(taken.filter(Boolean).length, 1);
  assert.equal(await two.end("g", true), true);
  assert.equal((await one.check("a", "g", 1)).state, "erased");
  await one.confirm("a");
  assert.equal((await one.status()).erasing.length, 1);
});
