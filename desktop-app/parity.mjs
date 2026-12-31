// The PC app against the web (web/browser/parity.mjs), each with a MOCK server of its own:
//   node --import tsx desktop-app/parity.mjs <folder with VOID.exe>
// No microphone, no paid call. It needs that no other VOID is open. What CI runs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { differences, parity, runParity } from "../web/browser/parity.mjs";

const exe = resolve(process.argv[2] ?? ".", "VOID.exe"), debug = 9333;
/** The differences that are right, each with its reason. */
const declared = {
  // The mini-VOID is a window of the app: a browser has nothing to show or hide.
  "configuracoes-Aparência": [{ line: /^\s*"switch · Mostrar bolinha flutuante",?$/ }],
  // The browser's own permission. The app's notification is Windows', by the Link (secretary, phase 4A).
  "configuracoes-Secretário": [{ line: /^\s*"button · Permitir notificações",?$/ }, { line: /^\s*"switch · Mostrar o texto na tela bloqueada",?$/ }],
};

async function serve(port) {
  const child = spawn(process.execPath, ["--import", "tsx", "web/server.mjs"], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true,
    env: { ...process.env, VOID_WEB_PORT: String(port), VOID_WEB_DB: join(mkdtempSync(join(tmpdir(), "void-parity-")), "web.sqlite"),
      NEXT_TELEMETRY_DISABLED: "1", OPENROUTER_API_KEY: "", ELEVENLABS_API_KEY: "", VOID_ELEVENLABS_TTS: "0" } });
  await new Promise((done, fail) => { child.once("exit", () => fail(new Error("o servidor não abriu"))); child.stdout.on("data", (text) => { if (String(text).includes("VOID MOCK")) done(); }); });
  return child;
}
const webPort = 3411, appPort = 3412, home = `http://127.0.0.1:${appPort}/`;
const link = mkdtempSync(join(tmpdir(), "void-parity-link-"));
const open = () => spawn(exe, { stdio: "ignore", env: { ...process.env, VOID_DESKTOP_URL: home, VOID_LINK_DRY_RUN: "1", VOID_LINK_HOME: link, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debug}` } });
async function attach() {
  for (let i = 0; i < 80; i++, await wait(500)) {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debug}`).catch(() => undefined);
    const page = browser?.contexts().flatMap((context) => context.pages()).find((page) => page.url().startsWith(home));
    if (page) { page.setDefaultTimeout(12_000); return { browser, page }; }
    await browser?.close();
  }
  throw new Error("a janela do app não abriu");
}

const servers = await Promise.all([serve(webPort), serve(appPort)]);
const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
let app, web;
try {
  web = await chromium.launch({ headless: false, ...(existsSync(edge) ? { executablePath: edge } : { channel: "chromium" }),
    args: ["--window-size=1000,700", "--autoplay-policy=no-user-gesture-required"] });
  const page = await (await web.newContext({ viewport: null, permissions: ["microphone", "clipboard-write"] })).newPage();
  page.setDefaultTimeout(12_000);
  await page.goto(`http://127.0.0.1:${webPort}/`);
  await page.locator('[aria-label="Estado do sistema"]').filter({ hasText: "MOCK" }).waitFor({ state: "attached" });
  const reference = await runParity(page);
  await web.close();

  app = open();
  let shell = await attach();
  const inside = await runParity(shell.page);
  for (const { id, what } of parity) console.log(`${reference[id].ok ? "web ok" : "WEB FALHOU"} · ${inside[id].ok ? "app ok" : "APP FALHOU"} · ${id} · ${what}`);
  const lines = differences(reference, inside, declared);

  // Only in the app: the full screen really covers the monitor (Edge under Playwright does not resize), F11 included, and what was kept survives closing the program.
  await shell.page.keyboard.press("F11");
  await shell.page.waitForFunction(() => innerHeight === screen.height, null, { timeout: 8_000 }).catch(() => lines.push("f11: não cobriu a tela"));
  await shell.page.keyboard.press("F11");
  await shell.page.evaluate(() => { localStorage.setItem("parity-kept", "sim"); document.cookie = "parity_kept=sim; max-age=3600; path=/"; });
  await wait(3_000);
  await shell.browser.close();
  app.kill();
  await wait(3_000);
  app = open();
  shell = await attach();
  const kept = await shell.page.evaluate(() => [localStorage.getItem("parity-kept"), document.cookie.includes("parity_kept=sim")]);
  if (!kept[0] || !kept[1]) lines.push("reabrir: o app perdeu o que estava guardado (" + kept + ")");
  await shell.browser.close();
  assert.deepEqual(lines, [], "\n" + lines.join("\n"));
  console.log("Paridade completa.");
} finally {
  await web?.close().catch(() => {});
  app?.kill();
  for (const server of servers) server.kill();
}
