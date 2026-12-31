// The whole life of the installed app: node desktop-app/installer.mjs <setup.exe> <newer setup.exe> <public key> <another public key's signature of the newer setup>
// Installs for this user, starts with Windows, updates itself from a fake server only when nobody is looking, and leaves
// nothing behind. CI only: it installs, and it needs that no other VOID is open. Both setups were built with a throwaway key
// and this address: http://127.0.0.1:47831.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { manifest } from "./manifest.mjs";

const [setup, newer, publicKey, wrongSignature] = process.argv.slice(2);
const newVersion = "99.0.0", version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const home = "http://127.0.0.1:47831/", debug = 9333;
const folder = join(process.env.LOCALAPPDATA, "VOID"), exe = join(folder, "VOID.exe");
const good = manifest(newer, newVersion, home + "setup.exe", publicKey);
const bad = structuredClone(good);
bad.platforms["windows-x86_64"].signature = readFileSync(wrongSignature, "utf8").trim();

/** VOID's side of the Link for one reminder (docs/secretary-devices.md): `start` only comes after Windows showed the notification. */
const secretary = { on: false, gives: false, asked: [] };
async function linked(request, response) {
  let text = "";
  for await (const part of request) text += part;
  const body = JSON.parse(text || "{}"), op = request.url.slice("/api/desktop/link/".length), now = Date.now();
  if (op === "hello") secretary.gives = body.secretary === 1;
  if (op === "secretary") secretary.asked.push(body.op);
  const given = secretary.asked.includes("start"), token = op === "token";
  const answer = op === "pair" ? { deviceId: "d", name: "PC de teste", token: "vdl_" + "t".repeat(43) }
    : op !== "secretary" ? { ok: true, name: "PC de teste", action: null }
    : body.op === "sync" ? { enabled: true, now, revision: 1, open: [], notices: given ? [] : [{ key: "k", text: "teste do instalador", at: now - 1, manner: "speak", important: false }] }
    : body.op === "claim" ? { claim: { token: "c", manner: "speak", text: "Lembrete: teste do instalador.", keys: ["k"], more: false, leaseMs: 45_000 } }
    : body.op === "start" ? { speak: { text: "Lembrete: teste do instalador.", keys: ["k"] } } : { ok: true };
  response.writeHead(token ? 503 : 200, { "Content-Type": "application/json" }).end(JSON.stringify(token ? {} : answer));
}
const seen = { pages: 0, looks: 0, downloads: 0 };
let offered = bad;
const server = createServer((request, response) => {
  if (request.url === "/latest.json") { seen.looks++; return response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(offered)); }
  if (request.url === "/setup.exe") { seen.downloads++; return response.writeHead(200, { "Content-Type": "application/octet-stream" }).end(readFileSync(newer)); }
  if (request.method === "GET" && request.url === "/") { seen.pages++; return response.writeHead(200, { "Content-Type": "text/html" }).end("<title>fake</title>"); }
  if (secretary.on && request.url?.startsWith("/api/desktop/link/")) return void linked(request, response);
  response.writeHead(503, { "Content-Type": "application/json" }).end("{}");
});
await new Promise((done) => server.listen(47831, "127.0.0.1", done));

const test = { VOID_DESKTOP_URL: home, VOID_LINK_DRY_RUN: "1", VOID_LINK_HOME: mkdtempSync(join(tmpdir(), "void-installer-")) };
const env = { ...process.env, ...test, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debug}` };
const shell = (command) => execFileSync("powershell.exe", ["-NoProfile", "-Command", command], { encoding: "utf8" }).trim();
const script = (name, ...args) => execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL(name, import.meta.url)), ...args], { encoding: "utf8" }).trim();
const installedVersion = () => existsSync(exe) ? shell(`(Get-Item '${exe}').VersionInfo.ProductVersion`) : "";
const startsWithWindows = () => shell(`(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue).VOID`);
const running = (name, path) => shell(`(Get-Process ${name} -ErrorAction SilentlyContinue | Where-Object Path -eq '${path}').Id`).split(/\s+/).filter(Boolean).map(Number);
const links = () => running("node", join(folder, "link", "node.exe"));
const apps = () => running("VOID", exe);
async function until(what, check, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(500)) { const value = await check(); if (value) { console.log("ok ·", what); return value; } }
  assert.fail(`${what}: ${JSON.stringify({ seen, secretary, version: installedVersion(), apps: apps(), links: links() })}`);
}
async function page(expression, where = home) {
  const found = (await fetch(`http://127.0.0.1:${debug}/json`).then((r) => r.json()).catch(() => [])).find((entry) => entry.type === "page" && entry.url.startsWith(where));
  if (!found) return;
  const socket = new WebSocket(found.webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  const answer = new Promise((done) => { socket.onmessage = ({ data }) => done(JSON.parse(data)); });
  socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  const { result } = await answer;
  socket.close();
  return result.result.value;
}
/** close-window.ps1 fails when no VOID window is on screen. */
const windowOnScreen = (id) => { try { script("close-window.ps1", String(id)); return true; } catch { return false; } };
const open = (...args) => spawn(exe, args, { env, stdio: "ignore" });
const report = (value) => page(`voidDesktop.report(${JSON.stringify(value)}); true`);

// What the app started by the installer sees: it comes from Explorer, not from this process.
for (const [name, value] of Object.entries(test)) execFileSync("setx", [name, value], { stdio: "ignore" });
try {
  assert.equal(spawnSync(setup, ["/S"]).status, 0);
  for (const file of ["VOID.exe", "uninstall.exe", "link/node.exe", "link/link.mjs"]) assert.ok(existsSync(join(folder, file)), file);
  assert.equal(installedVersion(), version);
  assert.equal(shell(`(Get-AuthenticodeSignature '${join(folder, "link", "node.exe")}').Status`), "Valid");
  assert.ok(existsSync(join(process.env.APPDATA, "Microsoft/Windows/Start Menu/Programs/VOID.lnk")), "in the Start menu");
  console.log(`medida · instalador de ${(statSync(setup).size / 1048576).toFixed(1)} MB`);
  console.log("ok · instala só para este usuário, sem perguntar nada");

  let app = open();
  await until("a página abriu", () => page("document.title === 'fake'"));
  assert.equal(startsWithWindows(), `"${exe}" --tray`);
  await until("o Link roda da pasta instalada", () => links().length === 1);
  // A reminder with nobody at the PC but the page open: the page has 30 s to speak it, and then Windows shows it.
  secretary.on = true;
  spawnSync(exe, ["--status"], { env, timeout: 20_000 });
  const status = "http://tauri.localhost";
  await until("a janela de status abriu", () => page("!!window.__TAURI_INTERNALS__", status));
  await page("window.__TAURI_INTERNALS__.invoke('link_pair', { code: '123456', name: 'PC de teste' }).then(() => true)", status);
  await until("pareado, o VOID sabe que este PC dá avisos", () => secretary.gives, 45_000);
  await until("o Windows mostrou a notificação do lembrete", () => secretary.asked.includes("start"), 60_000);
  secretary.on = false;
  script("close-window.ps1", String(app.pid), "Status");
  await until("a janela de status fechou", async () => await page("true", status) === undefined);
  await report({ type: "bubble", on: false });
  await report({ type: "core", mode: "sleep", level: 0 });
  await until("procura uma versão nova", () => seen.looks === 1);
  await wait(40_000);
  assert.equal(seen.downloads, 0, "with the window open nothing happens");
  console.log("ok · com a janela aberta, espera");
  script("close-window.ps1", String(app.pid));
  await until("na bandeja e em silêncio, baixa", () => seen.downloads === 1);
  await wait(6_000);
  assert.deepEqual(apps(), [app.pid], "the app goes on");
  assert.equal(installedVersion(), version, "a package signed with another key is never opened");
  assert.equal(links().length, 1, "and so does the Link");
  console.log("ok · recusa um pacote assinado com outra chave");
  app.kill();
  await until("o app fechou", () => !apps().length && !links().length);

  offered = good;
  const before = { ...seen };
  app = open("--tray");
  await until("como o Windows abre: a página carrega", () => page("document.title === 'fake'"));
  assert.equal(windowOnScreen(app.pid), false, "without a window");
  await report({ type: "core", mode: "speak", level: 0.5 });
  await until("procura de novo", () => seen.looks > before.looks);
  await wait(40_000);
  assert.equal(seen.downloads, before.downloads, "never in the middle of an answer");
  console.log("ok · enquanto o VOID fala, espera");
  const pages = seen.pages;
  await report({ type: "core", mode: "sleep", level: 0 });
  await until("atualiza sozinho", () => installedVersion() === newVersion, 90_000);
  await until("e volta sozinho, com o Link e a página", () => apps().length === 1 && links().length === 1 && seen.pages > pages, 60_000);
  const [updated] = apps();
  assert.notEqual(updated, app.pid);
  assert.equal(windowOnScreen(updated), false, "back behind the tray icon");
  assert.equal(await page("voidDesktop.bubble"), false, "the settings stay");
  assert.equal(startsWithWindows(), `"${exe}" --tray`);
  await wait(25_000);
  assert.deepEqual(apps(), [updated], "the same version is not installed again");

  assert.equal(spawnSync(newer, ["/S"]).status, 0);
  assert.equal(installedVersion(), newVersion);
  assert.deepEqual(apps(), [], "the setup closes the app by itself");
  console.log("ok · instalar por cima com o app aberto");

  spawnSync(join(folder, "uninstall.exe"), ["/S"]);
  await until("remover apaga o programa", () => !existsSync(folder));
  // The registry is the last thing the uninstaller cleans, after the folder.
  await until("e tira do início do Windows", () => startsWithWindows() === "");
  console.log("Instalador completo.");
} finally {
  for (const id of apps()) try { process.kill(id); } catch { /* already gone */ }
  for (const name of Object.keys(test)) spawnSync("reg", ["delete", "HKCU\\Environment", "/v", name, "/f"]);
  server.closeAllConnections();
  server.close();
}
