// The mini-VOID in the packed app, with a real mouse: node desktop-app/mini.mjs <folder with VOID.exe> [folder for the pictures]
// A fake page reports the states. It needs a screen, and that no other VOID is open: it is what CI runs.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

const exe = resolve(process.argv[2] ?? ".", "VOID.exe"), pictures = resolve(process.argv[3] ?? join(tmpdir(), "void-mini"));
mkdirSync(pictures, { recursive: true });
const script = (name) => fileURLToPath(new URL(name, import.meta.url));
const server = createServer((request, response) => request.method === "GET"
  ? response.writeHead(200, { "Content-Type": "text/html" }).end("<title>fake</title>")
  : response.writeHead(503, { "Content-Type": "application/json" }).end("{}"));
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const home = `http://127.0.0.1:${server.address().port}/`;
const env = { ...process.env, VOID_DESKTOP_URL: home, VOID_LINK_HOME: mkdtempSync(join(tmpdir(), "void-mini-")), VOID_LINK_DRY_RUN: "1",
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9333" };

async function page(expression) {
  const found = (await fetch("http://127.0.0.1:9333/json").then((r) => r.json()).catch(() => [])).find((entry) => entry.type === "page" && entry.url.startsWith(home));
  if (!found) return;
  const socket = new WebSocket(found.webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  const answer = new Promise((done) => { socket.onmessage = ({ data }) => done(JSON.parse(data)); });
  socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  const { result } = await answer;
  socket.close();
  return result.result.value;
}
async function until(what, check, ms = 20_000) {
  let value;
  for (const end = Date.now() + ms; Date.now() < end; await wait(200)) { value = await check(); if (value) { console.log("ok ·", what); return value; } }
  assert.fail(`${what}: ${JSON.stringify(await look().catch(String))}`);
}

let app, hands, answers;
const ask = async (line) => { hands.stdin.write(line + "\n"); const { value, done } = await answers.next(); assert.ok(!done, "mini-window.ps1 ended"); return JSON.parse(value); };
const look = () => ask("look");
async function start() {
  app = spawn(exe, { env, stdio: "ignore" });
  hands = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script("mini-window.ps1"), String(app.pid)], { stdio: ["pipe", "pipe", "inherit"] });
  answers = createInterface(hands.stdout)[Symbol.asyncIterator]();
  await until("a página abriu", () => page("document.title === 'fake'"), 40_000);
}
async function stop() {
  hands.stdin.end();
  app.kill();
  await wait(1_500);
}
const again = (flag) => spawn(exe, [flag], { env, stdio: "ignore" });
/** The page says a state, with a voice that goes up and down 15 times a second, as console.tsx does. */
const state = (mode, voiced) => page(`clearInterval(window.voice); voidDesktop.report({ type: "core", mode: "${mode}", level: 0 });
  ${voiced ? `window.voice = setInterval(() => voidDesktop.report({ type: "core", mode: "${mode}", level: Math.abs(Math.sin(Date.now() / 300)) }), 66);` : ""} true`);
async function cost(what) {
  await wait(3_000);
  const before = await ask("cost");
  await wait(8_000);
  const after = await ask("cost"), seconds = (after.at - before.at) / 1000;
  const part = (key) => (100 * (after[key] - before[key]) / seconds).toFixed(2) + "%";
  console.log(`medida · ${what}: VOID.exe ${part("app")} de um núcleo, ${after.appMB} MB; app inteiro ${part("all")} de um núcleo`);
  return { cpu: 100 * (after.app - before.app) / seconds, mb: after.appMB };
}

try {
  await start();
  await until("aparece ao abrir o app, sem ninguém pedir", async () => (await look()).visible);
  assert.equal(await page("voidDesktop.bubble"), true);
  await page(`voidDesktop.report({ type: "bubble", on: false })`);
  await until("desligar a opção tira da tela na hora", async () => !(await look()).exists);
  again("--mini");
  await wait(1_500);
  assert.equal((await look()).exists, false, "turned off, nothing brings it");
  await stop();
  await start();
  await wait(2_000);
  assert.equal((await look()).exists, false, "still off after the app opens again");
  assert.deepEqual(await page("[voidDesktop.bubble, voidDesktop.mini]"), [false, false]);
  console.log("ok · desligada, não volta ao reabrir o app");
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script("close-window.ps1"), String(app.pid)]);
  assert.equal((await look()).window, false);
  const hidden = await cost("escondido, janela na bandeja");

  await page(`voidDesktop.report({ type: "bubble", on: true })`);
  const first = await until("ligar a opção mostra na hora, com o VOID na bandeja", async () => { const now = await look(); return now.visible && now.side > 50 && now; });
  // Layered, topmost, off the taskbar, never activated.
  for (const [name, bit] of Object.entries({ layered: 0x80000, topmost: 8, toolwindow: 0x80, noactivate: 0x8000000 })) assert.ok(first.style & bit, name);
  assert.equal(first.front, false, "the focus stays where it was");
  assert.equal(await page("voidDesktop.mini"), true, "the page knows someone sees it");

  await state("off");
  await ask("move 5 5");
  await ask(`shot ${join(pictures, "off.png")}`);
  const costs = { off: await cost("desligado") };
  for (const mode of ["sleep", "listen", "think", "speak"]) {
    await state(mode, mode === "listen" || mode === "speak");
    if (mode === "think") await wait(1_500);
    else costs[mode] = await cost({ sleep: "dormindo", listen: "ouvindo", speak: "falando" }[mode]);
    await ask(`shot ${join(pictures, mode + ".png")}`);
  }
  const worst = Math.max(...Object.values(costs).map(({ mb }) => mb)) - hidden.mb;
  console.log(`medida · memória a mais com o mini-VOID: ${worst.toFixed(1)} MB`);
  assert.ok(worst < 15, "light on memory");
  assert.ok(costs.off.cpu < 1 && costs.sleep.cpu < 5 && costs.speak.cpu < 15, "light on CPU");

  const middle = ({ x, y, side }) => [x + Math.round(side / 2), y + Math.round(side / 2)];
  const [x, y] = middle(first);
  await ask(`move ${x} ${y}`);
  await ask(`shot ${join(pictures, "hover.png")}`);
  await ask("down");
  for (const step of [20, 120, 260]) await ask(`move ${x - step} ${y - step}`);
  await ask("up");
  const dragged = await look();
  assert.deepEqual([dragged.x, dragged.y], [first.x - 260, first.y - 260]);
  assert.equal(dragged.window, false, "a drag is not a click");
  console.log("ok · arrastar muda de lugar");

  const video = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script("full-screen.ps1"), "5"], { stdio: "ignore" });
  await until("some com um vídeo em tela cheia", async () => !(await look()).visible);
  await until("a página para de mandar o volume", async () => await page("voidDesktop.mini") === false);
  await until("volta depois dele", async () => (await look()).visible);
  video.kill();

  await ask(`move ${middle(dragged).join(" ")}`);
  await ask("down");
  await ask("up");
  await until("o clique abre a janela inteira", async () => (await look()).window);

  // The page draws only while someone can see it: the browser itself never tells it (rules::BROWSER_ARGS).
  const seen = (value) => async () => await page("voidDesktop.seen") === value;
  await until("à vista, a página desenha", seen(true));
  await ask("minimize");
  await until("minimizada, a página para de desenhar", seen(false));
  await ask("restore");
  await until("de volta, desenha", seen(true));
  const over = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script("full-screen.ps1"), "12"], { stdio: "ignore" });
  await until("atrás de outra janela, para", seen(false));
  await page("location.reload()");
  await wait(1_000);
  await until("recarregada ali atrás, continua parada", seen(false), 14_000);
  await until("descoberta, desenha", seen(true));
  over.kill();
  // That window hid the mini-VOID too, which looks for it once a second: a click before it is back falls on nothing.
  await until("o mini-VOID volta", async () => (await look()).visible);

  await ask(`move ${middle(dragged).join(" ")}`);
  await ask("right");
  await until("o clique direito esconde", async () => !(await look()).exists);
  await until("a página fica sabendo", async () => await page("voidDesktop.mini") === false);
  await stop();
  await start();
  const back = await until("escondida, volta ao reabrir o app", async () => { const now = await look(); return now.visible && now; });
  assert.deepEqual([back.x, back.y], [dragged.x, dragged.y], "where it was left");
  await ask(`move ${middle(back).join(" ")}`);
  await ask("right");
  await until("o clique direito esconde de novo", async () => !(await look()).exists);

  again("--mini");
  const last = await until("reaparece no mesmo lugar", async () => { const now = await look(); return now.visible && now.side > 50 && now.x === dragged.x && now; });
  await ask(`move ${middle(last).join(" ")}`);
  await ask(`move ${last.x + Math.round(last.side * 0.84)} ${last.y + Math.round(last.side * 0.16)}`);
  await ask("down");
  await ask("up");
  await until("o X esconde", async () => !(await look()).exists);
  console.log("mini-VOID completo.");
} finally {
  hands?.kill();
  app?.kill();
  server.closeAllConnections();
  server.close();
}
