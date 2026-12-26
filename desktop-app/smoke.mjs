// The packed app, for real, against a fake VOID on this PC: node desktop-app/smoke.mjs <folder with VOID.exe>
// Simulated executor, throwaway Link folder, no microphone. It is what CI runs; it needs that no other VOID is open.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const exe = resolve(process.argv[2] ?? ".", "VOID.exe"), debug = 9333;
const world = { token: "vdl_smoke", queue: [{ name: "web.open", params: { url: "github.com" } }], results: [], hellos: 0 };
const server = createServer(async (request, response) => {
  let text = "";
  for await (const chunk of request) text += chunk;
  const say = (status, data) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
  if (request.method === "GET") return response.writeHead(200, { "Content-Type": "text/html" }).end("<title>fake</title><p>fake VOID</p>");
  const body = JSON.parse(text || "{}");
  if (request.url.endsWith("/pair")) {
    if (body.code !== "123456") return say(401, { error: { message: "Código inválido." } });
    world.token = "vdl_paired";
    return say(200, { token: world.token, deviceId: "d", name: body.name });
  }
  if (request.headers.authorization !== "Bearer " + world.token) return say(401, { error: { message: "revogado" } });
  if (request.url.endsWith("/hello")) { world.hellos++; world.paused = body.paused; return say(200, { name: "PC de teste" }); }
  if (request.url.endsWith("/next")) { const next = world.queue.shift(); return say(200, { action: next ? { id: "a", ...next, expiresInMs: 9e3 } : null }); }
  if (request.url.endsWith("/result")) { world.results.push(body); return say(200, {}); }
  say(503, {});
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const home = `http://127.0.0.1:${server.address().port}`;
const folder = mkdtempSync(join(tmpdir(), "void-smoke-")), file = join(folder, "device.json");
writeFileSync(file, JSON.stringify({ server: home, token: world.token, deviceId: "d", name: "PC" }));
const env = { ...process.env, VOID_DESKTOP_URL: home, VOID_LINK_HOME: folder, VOID_LINK_DRY_RUN: "1",
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debug}` };

async function until(what, check, ms = 40_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(250)) { const value = await check(); if (value) { console.log("ok ·", what); return value; } }
  assert.fail(what);
}
const pages = () => fetch(`http://127.0.0.1:${debug}/json`).then((r) => r.json()).catch(() => []);
/** Runs an expression in the page whose address starts with `url`. */
async function run(url, expression) {
  const page = (await pages()).find((entry) => entry.type === "page" && entry.url.startsWith(url));
  if (!page) return;
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  const answer = new Promise((done) => { socket.onmessage = ({ data }) => done(JSON.parse(data)); });
  socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  const { result } = await answer;
  socket.close();
  return result.result.value;
}
const links = () => execFileSync("powershell.exe", ["-NoProfile", "-Command",
  "(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*link.mjs*' }).ProcessId"], { encoding: "utf8" }).split(/\s+/).filter(Boolean);
const status = "http://tauri.localhost";
const heading = () => run(status, "document.getElementById('state').textContent");

let app = spawn(exe, { env, stdio: "ignore" });
const administrator = execFileSync("powershell.exe", ["-NoProfile", "-Command",
  "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)"], { encoding: "utf8" }).trim() === "True";
/** Closed and opened again, as Windows opens it: no window, and nobody clicks. */
async function again(environment) {
  if (app.exitCode === null && app.signalCode === null) app.kill();
  await until("fechado", () => links().length === 0);
  await wait(2_000);
  app = spawn(exe, ["--tray"], { env: environment, stdio: "ignore" });
}
const openStatus = () => spawn(exe, ["--status"], { env, stdio: "ignore" });
try {
  await until("o Link embutido conecta com o token do arquivo do terminal", () => world.hellos > 0);
  await until("e roda a ação (simulada)", () => world.results.length === 1);
  assert.equal(world.results[0].ok, true);
  await until("o token foi para o Windows e o arquivo em texto puro sumiu", () => !existsSync(file));
  await until("a página do VOID abriu", () => run(home, "document.title === 'fake'"));
  for (const command of ["link_view", "link_pair", "link_pause"]) {
    const refused = await run(home, `window.__TAURI_INTERNALS__.invoke("${command}", { code: "123456", name: "x", on: true }).then(() => "aceito", String)`);
    assert.match(refused, /not allowed/i, command);
  }
  console.log("ok · a página do VOID não alcança o Link");

  spawn(exe, ["--status"], { env, stdio: "ignore" });
  await until("a janela de status mostra o Link", async () => await heading() === "Link em consulta");
  assert.ok(!(await run(status, "window.__TAURI_INTERNALS__.invoke('link_view').then(JSON.stringify)")).includes("vdl_"), "no token in the window");
  await run(status, "document.getElementById('pause').click()");
  await until("pausar", async () => await heading() === "Link pausado");
  await run(status, "document.getElementById('pause').click()");
  await until("retomar", async () => await heading() === "Link em consulta");

  const [first] = links();
  process.kill(Number(first));
  await until("o Link que cai volta sozinho", () => { const now = links(); return now.length === 1 && now[0] !== first; });
  world.token = "vdl_revoked";
  await until("revogado: pede para parear", async () => await heading() === "Link sem parear");
  await run(status, "document.getElementById('code').value = '123 456'; document.getElementById('pair').requestSubmit()");
  await until("pareia pela janela", async () => world.token === "vdl_paired" && await heading() === "Link em consulta");
  assert.ok(!existsSync(file));

  process.kill(app.pid);
  await until("o Link morre com o app", () => links().length === 0);

  let hellos = world.hellos;
  await again(env);
  await until("aberto como o Windows abre, o Link conecta sozinho", () => world.hellos > hellos && world.paused === false);
  openStatus();
  await until("e o status diz", async () => await heading() === "Link em consulta");
  await run(status, "document.getElementById('pause').click()");
  await until("pausado", () => world.paused === true);
  hellos = world.hellos;
  await again(env);
  await until("a pausa continua ao reabrir", () => world.hellos > hellos);
  const ran = world.results.length;
  world.queue.push({ name: "web.open", params: { url: "example.com" } });
  await wait(5_000);
  assert.deepEqual([world.paused, world.results.length], [true, ran], "paused: nothing runs");
  openStatus();
  await until("pausado no status", async () => await heading() === "Link pausado");
  world.queue.length = 0;
  await run(status, "document.getElementById('pause').click()");
  await until("retomado", () => world.paused === false);

  // The Link that acts on the PC, with an empty queue and where PowerShell cannot be found: it used to end at the start.
  const bare = Object.fromEntries(Object.entries(env).filter(([name]) => !/^(path|void_link_dry_run)$/i.test(name)));
  await again({ ...bare, PATH: join(process.env.SystemRoot, "System32") });
  // Only once it is the one running: opened too soon, the second VOID.exe would stay instead, with PowerShell and simulated.
  await until("reaberto sem PowerShell", () => links().length === 1);
  openStatus();
  await until("sem PowerShell, o Link fica de pé", async () => await heading() === (administrator ? "Link parado: app como administrador" : "Link em consulta"));
  const [stays] = links();
  await wait(3_000);
  assert.deepEqual(links(), [stays], "the same process");
  assert.equal(app.exitCode, null, "and it is the Link of the app without PowerShell");
  app.kill();
} catch (error) {
  // What the app itself says, before it goes away.
  if (!await heading().catch(() => {})) { spawn(exe, ["--status"], { env, stdio: "ignore" }); await wait(5_000); }
  console.error("app:", app.exitCode ?? "aberto", "· Link:", links(), "· páginas:", (await pages()).map(({ url }) => url),
    "· status:", await run(status, "document.body.innerText").catch(String));
  throw error;
} finally {
  try { process.kill(app.pid); } catch { /* already gone */ }
  try { execFileSync("cmdkey", [`/delete:VOID Link/${home}`], { stdio: "ignore" }); } catch { /* never kept */ }
  server.closeAllConnections();
  server.close();
}
