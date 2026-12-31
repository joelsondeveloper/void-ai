import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { EmbeddedLink, type LinkState, type ToApp } from "../desktop/embedded.js";
import { SimulatedExecutor } from "../desktop/executor.js";
import { claimLink } from "../desktop/host.js";
import { tempDirectory } from "./support/sqliteTemp.js";

/** VOID's side of the Link routes, with one device token that can be revoked and a queue. */
function server() {
  const world = { token: "vdl_good", down: false, queue: [] as { name: string; params: unknown }[], results: [] as unknown[], hellos: [] as boolean[],
    /** Which hellos said that this PC gives notices, and the notice that is due. */
    gives: [] as boolean[], due: undefined as string | undefined, asked: [] as Record<string, unknown>[], revision: 1, broken: false };
  const answer = (path: string, token: string | undefined, body: Record<string, unknown>): [number, unknown] => {
    if (path.endsWith("/pair")) return body.code === "123456" ? [200, { token: world.token, deviceId: "d", name: body.name }]
      : [401, { error: { message: "Código inválido ou vencido." } }];
    if (token !== "Bearer " + world.token) return [401, { error: { message: "Dispositivo não pareado ou revogado." } }];
    if (path.endsWith("/hello")) { world.hellos.push(body.paused === true); world.gives.push(body.secretary === 1); return [200, { name: "PC da sala" }]; }
    if (path.endsWith("/token")) return [503, {}];
    if (path.endsWith("/result")) { world.results.push(body); return [200, { ok: true }]; }
    if (path.endsWith("/secretary")) {
      world.asked.push(body);
      if (world.broken) return [503, {}];
      const now = Date.now();
      if (body.op === "sync") return [200, { enabled: true, now, revision: world.revision, open: ["k"], notices: world.due ? [{ key: "k", text: world.due, at: now - 1, manner: "speak", important: false }] : [] }];
      if (body.op === "claim") return [200, { claim: world.due ? { token: "t", manner: "speak", text: `Lembrete: ${world.due}.`, keys: ["k"], more: false, leaseMs: 45_000 } : null }];
      if (body.op === "start") { const text = `Lembrete: ${world.due}.`; world.due = undefined; return [200, { speak: { text, keys: ["k"] } }]; }
      return [200, { ok: true }];
    }
    const next = body.paused ? undefined : world.queue.shift();
    return [200, { action: next ? { id: "a", ...next, expiresInMs: 5_000 } : null, ...(world.gives.at(-1) ? { secretary: world.revision } : {}) }];
  };
  const request = (async (input: URL | string, init?: RequestInit) => {
    if (world.down) throw new TypeError("fetch failed");
    const [status, data] = answer(new URL(input).pathname, new Headers(init?.headers).get("authorization") ?? undefined, JSON.parse(String(init?.body)));
    return Response.json(data, { status });
  }) as typeof fetch;
  return { world, answer, request };
}

function embedded(options: { claim?: () => Promise<(() => void) | undefined>; exit?: () => void } = {}) {
  const { world, request } = server();
  const sent: ToApp[] = [];
  const executor = new SimulatedExecutor();
  const link = new EmbeddedLink({ send: (message) => sent.push(message), fetch: request, executor, version: "t",
    claim: options.claim ?? (async () => () => {}), ...(options.exit ? { exit: options.exit } : {}),
    sleep: (_, signal) => new Promise((resolve) => { const timer = setTimeout(resolve, 5); signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true }); }) });
  const until = async (what: string, ready: () => boolean) => {
    for (let i = 0; i < 400; i++) { if (ready()) return; await new Promise((resolve) => setTimeout(resolve, 5)); }
    assert.fail(what + ": " + JSON.stringify(sent.slice(-4)));
  };
  const last = () => sent.filter((message) => message.type === "state").at(-1);
  const state = (wanted: LinkState) => until("state " + wanted, () => last()?.state === wanted);
  const say = (message: unknown) => link.receive(JSON.stringify(message));
  return { world, sent, executor, link, until, last, state, say };
}

test("the Link in the app pairs, runs, pauses and notices that it was revoked", async (t) => {
  const { world, sent, executor, link, until, last, state, say } = embedded();
  t.after(() => link.stop());
  await link.receive("lixo");
  await say({ type: "start", elevated: false, server: "https://void.example" });
  assert.equal(last()?.state, "unpaired");
  await say({ type: "pair", code: "000000", name: "PC" });
  assert.deepEqual(sent.at(-1), { type: "pair-failed", reason: "Código inválido ou vencido." });
  await say({ type: "pair", code: "123 456", name: "PC" });
  await state("online");
  assert.deepEqual(sent.filter(({ type }) => type === "paired"), [{ type: "paired", token: "vdl_good", name: "PC" }]);
  assert.equal(sent.filter((message) => JSON.stringify(message).includes("vdl_")).length, 1, "the token is only in the pairing answer");

  world.queue.push({ name: "web.open", params: { url: "github.com" } }, { name: "shell.run", params: { command: "calc" } }, { name: "clipboard.read", params: {} });
  await until("three results", () => world.results.length === 3);
  assert.deepEqual(executor.ran.map(({ name }) => name), ["web.open", "clipboard.read"], "the catalog is checked here too");
  const actions = sent.filter((message) => message.type === "action");
  assert.deepEqual(actions.map(({ ok }) => ok), [true, false, true]);
  assert.match(actions[2]!.text, /conteúdo omitido/);

  await say({ type: "pause", on: true });
  assert.equal(last()?.paused, true);
  assert.equal(world.hellos.at(-1), true, "VOID knows it at once");
  world.queue.push({ name: "web.open", params: { url: "example.com" } });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(world.results.length, 3, "paused: nothing runs");
  await say({ type: "pause", on: false });
  await until("the queue runs on resuming", () => world.results.length === 4);

  world.down = true;
  await state("offline");
  world.down = false;
  await state("online");
  world.token = "vdl_other";
  await state("unpaired");
});

test("the executor gets ready once the Link is connected, and never when it may not run", async (t) => {
  const { world, executor, link, until, say } = embedded();
  t.after(() => link.stop());
  let hellosBefore = -1;
  Object.assign(executor, { prepare: () => { hellosBefore = world.hellos.length; } });
  await say({ type: "start", elevated: false, server: "https://void.example", token: "vdl_good" });
  await until("prepared", () => hellosBefore >= 0);
  assert.equal(hellosBefore, 1, "after VOID answered, so it does not compete with connecting");

  const refused = embedded();
  let prepared = false;
  Object.assign(refused.executor, { prepare: () => { prepared = true; } });
  await refused.say({ type: "start", elevated: true, server: "https://void.example", token: "vdl_good" });
  await refused.state("elevated");
  assert.equal(prepared, false);
});

test("a pause survives a restart of the Link", async (t) => {
  const { world, link, last, state, say } = embedded();
  t.after(() => link.stop());
  await say({ type: "start", elevated: false, server: "https://void.example", token: "vdl_good", paused: true });
  await state("online");
  assert.equal(last()?.paused, true);
  assert.deepEqual(world.hellos, [true]);
  // This VOID has no push (503): paused, nothing else is asked, and that answer must not read as "no connection".
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(last()?.state, "online");
  assert.equal(last()?.mode, "poll");
});

test("a paused Link still gives the notices: the app shows them, and its buttons answer", async (t) => {
  const { world, sent, link, until, say } = embedded();
  t.after(() => link.stop());
  const desk = { type: "desk", locked: false, active: true, page: false, notifies: true };
  await say(desk);
  await say({ type: "start", elevated: false, server: "https://void.example", token: "vdl_good", paused: true });
  await until("the first sync", () => world.asked.some(({ op }) => op === "sync"));
  assert.deepEqual(world.gives, [true], "VOID knows from the first hello");
  world.due = "sair";
  world.revision++;
  await until("the notice", () => sent.some(({ type }) => type === "notice"));
  const notice = sent.find((message) => message.type === "notice")!;
  assert.deepEqual([notice.text, notice.sound], ["Lembrete: sair.", true]);
  assert.ok(!world.asked.some(({ op }) => op === "start"), "not before Windows showed it");
  await say({ type: "notice-shown", id: notice.id, ok: true });
  await until("start", () => world.asked.some(({ op }) => op === "start"));
  await say({ type: "notice-answer", id: notice.id, answer: "done" });
  await until("the answer", () => world.asked.some(({ op, answer }) => op === "answer" && answer === "done"));

  await say({ ...desk, notifies: false });
  assert.equal(world.gives.at(-1), false, "VOID leaves it to the phone at once");
  await say(desk);
  assert.equal(world.gives.at(-1), true);
  world.token = "vdl_other";
  await until("unpaired", () => sent.some((message) => message.type === "state" && message.state === "unpaired"));
});

test("a paused Link does not say it is offline because only the notices failed", async (t) => {
  const { world, sent, link, until, say } = embedded();
  t.after(() => link.stop());
  world.broken = true;
  await say({ type: "desk", locked: false, active: true, page: false, notifies: true });
  await say({ type: "start", elevated: false, server: "https://void.example", token: "vdl_good", paused: true });
  await until("the failed sync", () => world.asked.length > 0);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const states = sent.flatMap((message) => message.type === "state" ? [message.state] : []);
  assert.deepEqual([states.at(-1), states.includes("offline")], ["online", false]);
});

test("before an update the Link finishes the running action, takes no other, and ends", async (t) => {
  let ended = false;
  const { world, executor, link, until, state, say } = embedded({ exit: () => { ended = true; } });
  t.after(() => link.stop());
  await say({ type: "start", elevated: false, server: "https://void.example", token: "vdl_good" });
  await state("online");
  let finish = () => {};
  let running = false;
  const run = executor.run.bind(executor);
  executor.run = async (...action) => { running = true; await new Promise<void>((resolve) => { finish = resolve; }); return run(...action); };
  world.queue.push({ name: "web.open", params: { url: "github.com" } }, { name: "web.open", params: { url: "example.com" } });
  await until("the action started", () => running);
  const left = say({ type: "leave" });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(ended, false, "not in the middle of an action");
  finish();
  await left;
  assert.equal(ended, true);
  assert.equal(world.results.length, 1, "VOID got its answer");
  assert.equal(world.queue.length, 1, "the next one waits for the new version");
});

test("one Link per PC, never as administrator, and only for an https VOID", async (t) => {
  let free = false;
  const waiting = embedded({ claim: async () => free ? () => {} : undefined });
  t.after(() => waiting.link.stop());
  const started = waiting.say({ type: "start", elevated: false, server: "https://void.example", token: "vdl_good" });
  await waiting.state("busy");
  await waiting.say({ type: "pair", code: "123456", name: "PC" });
  assert.equal(waiting.sent.at(-1)?.type, "pair-failed");
  assert.equal(waiting.world.hellos.length, 0);
  free = true;
  await started;
  await waiting.state("online");

  const admin = embedded();
  await admin.say({ type: "start", elevated: true, server: "https://void.example", token: "vdl_good" });
  assert.equal(admin.last()?.state, "elevated");
  const unsaid = embedded();
  await unsaid.say({ type: "start", server: "https://void.example", token: "vdl_good" });
  assert.equal(unsaid.last()?.state, "elevated", "an app that does not say it is refused too");
  const plain = embedded();
  await plain.say({ type: "start", elevated: false, server: "http://void.example", token: "vdl_good" });
  assert.deepEqual([...admin.world.hellos, ...unsaid.world.hellos, ...plain.world.hellos, ...plain.sent], []);
});

test("the lock is taken once and comes back when it is let go", { skip: process.platform === "darwin" }, async () => {
  const home = tempDirectory("void-link-lock-");
  const release = await claimLink(home);
  assert.ok(release);
  assert.equal(await claimLink(home), undefined);
  release();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const again = await claimLink(home);
  assert.ok(again);
  again();
});

test("the real process speaks through stdin and stdout and ends with the app", { timeout: 60_000 }, async (t) => {
  const { world, answer } = server();
  const http = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const [status, data] = answer(request.url!, request.headers.authorization, JSON.parse(text));
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  t.after(() => { http.closeAllConnections(); http.close(); });
  const child = spawn(process.execPath, ["--import", "tsx", "desktop/embedded-main.ts"], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true,
    env: { ...process.env, VOID_LINK_DRY_RUN: "1", VOID_LINK_HOME: tempDirectory("void-link-home-") } });
  t.after(() => child.kill());
  world.queue.push({ name: "web.open", params: { url: "github.com" } });
  child.stdin.write(JSON.stringify({ type: "start", elevated: false, server: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, token: "vdl_good" }) + "\n");
  for await (const line of createInterface({ input: child.stdout })) {
    const message = JSON.parse(line) as ToApp;
    if (message.type === "action") { assert.ok(message.ok); break; }
  }
  const ended = new Promise((resolve) => child.once("exit", resolve));
  child.stdin.end();
  assert.equal(await ended, 0);
});

test("the Link that acts on the PC starts without PowerShell", { timeout: 30_000 }, async (t) => {
  // Without a pairing it runs nothing and calls nobody. Its first question used to go to PowerShell, and a failure ended it.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(path|void_link_dry_run)$/i.test(name)));
  const child = spawn(process.execPath, ["--import", "tsx", "desktop/embedded-main.ts"], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true,
    env: { ...env, PATH: tempDirectory("void-link-path-"), VOID_LINK_HOME: tempDirectory("void-link-home-") } });
  t.after(() => child.kill());
  child.stdin.write(JSON.stringify({ type: "start", elevated: false, server: "http://127.0.0.1:9" }) + "\n");
  let state: LinkState | undefined;
  for await (const line of createInterface({ input: child.stdout })) {
    const message = JSON.parse(line) as ToApp;
    if (message.type === "state" && message.state !== "starting") { state = message.state; break; }
  }
  assert.equal(state, "unpaired");
});
