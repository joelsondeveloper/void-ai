/**
 * The renderer's eval harness, the half that sees pixels (docs/research/stark-ui.md, "Evals que enxergam pixels").
 * No model is called: it draws displays the host already has. The catalog's few-shot examples always; and every
 * display the models produced in the last `npm run eval:roles` (.data/eval-displays.json), when there is one.
 *
 *   npm run build:web && npm run eval:render
 *   VOID_EVAL_DISPLAYS=path/to/displays.json npm run eval:render
 *
 * Each display goes through the same validation as production, is drawn on the display bench (/dev/display, the
 * host's own renderer, started here in MOCK mode with the gallery on) and photographed to .data/eval-render/. Then:
 * computed colors outside the palette (anything not a gray), the largest channel difference of any pixel, serious or
 * critical axe violations, sideways scroll and placeholders. The table goes to stdout and .data/eval-render/report.md.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { displayExamples, displayErrors, validateDisplay } from "../src/web/display-catalog.js";
// @ts-expect-error -- plain ESM shared with the browser tests.
import { auditDisplay, openBench, showDisplay } from "../web/browser/display-audit.mjs";

interface Entry { id: string; source: string; display: unknown }
const entries: Entry[] = displayExamples.map(({ display }, index) => ({ id: "exemplo-" + (index + 1), source: "catálogo", display }));
const produced = resolve(process.env.VOID_EVAL_DISPLAYS ?? ".data/eval-displays.json");
if (existsSync(produced)) {
  const saved = JSON.parse(readFileSync(produced, "utf8")) as Record<string, { role: string; model: string; id: string; display: unknown }>;
  for (const { role, model, id, display } of Object.values(saved)) entries.push({ id: `${role}-${id}`, source: model, display });
}

const output = resolve(".data/eval-render");
mkdirSync(output, { recursive: true });
const directory = mkdtempSync(join(tmpdir(), "void-render-"));

const socket = createServer();
socket.listen(0, "127.0.0.1");
await once(socket, "listening");
const { port } = socket.address() as { port: number };
await new Promise((done) => socket.close(done));
const base = "http://127.0.0.1:" + port;
const server = spawn(process.execPath, ["--import", "tsx", "web/server.mjs"], {
  env: { ...process.env, VOID_WEB_PORT: String(port), VOID_WEB_DB: join(directory, "render.sqlite"), NEXT_TELEMETRY_DISABLED: "1",
    VOID_HUD_GALLERY: "1", OPENROUTER_API_KEY: "", ELEVENLABS_API_KEY: "", VOID_ELEVENLABS_TTS: "0" },
  stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
});
await new Promise<void>((done, fail) => {
  let log = "";
  const timer = setTimeout(() => fail(new Error("Servidor indisponível (rode npm run build:web antes): " + log)), 60_000);
  const read = (chunk: Buffer) => { log += chunk.toString(); if (log.includes("VOID MOCK —")) { clearTimeout(timer); done(); } };
  server.stdout.on("data", read);
  server.stderr.on("data", read);
  server.once("exit", () => { clearTimeout(timer); fail(new Error(log)); });
});

const rows: string[] = [];
let clean = 0, repairable = 0, grays = 0, axeClean = 0;
// Grayscale text antialiasing, as in the browser tests: ClearType fringes are not off-palette colors.
const executable = process.env.VOID_BROWSER_EXECUTABLE;
const browser = await chromium.launch({ ...(executable ? { executablePath: executable } : { channel: "chromium" }), args: ["--disable-lcd-text"] });
try {
  for (const [name, viewport] of [["desktop", { width: 1280, height: 900 }], ["390", { width: 390, height: 844 }]] as const) {
    const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.goto(base);
    await openBench(page, base);
    for (const entry of entries) {
      const validation = validateDisplay(entry.display);
      const shown = (await showDisplay(page, entry.display)) as { shown: boolean };
      const audit = await auditDisplay(page, { path: join(output, `${entry.id.replace(/[^a-z0-9-]+/gi, "_")}-${name}.png`) }) as
        { colors: string[]; chroma: number; axe: string[]; overflow: boolean; placeholders: number };
      if (name === "desktop") {
        if (!validation.issues.length) clean++;
        if (validation.display && !displayErrors(validation).length) repairable++;
      }
      if (!audit.colors.length && audit.chroma <= 2) grays++;
      if (!audit.axe.length) axeClean++;
      rows.push(`| ${entry.id} | ${entry.source} | ${name} | ${shown.shown ? "sim" : "não"} | ${displayErrors(validation).length} | ${audit.placeholders} | ` +
        `${audit.colors.length ? audit.colors.slice(0, 3).join(", ") : "—"} | ${audit.chroma} | ${audit.axe.length ? audit.axe.join("; ").slice(0, 120) : "—"} | ${audit.overflow ? "sim" : "não"} |`);
    }
    await context.close();
  }
} finally {
  await browser.close();
  server.kill();
  rmSync(directory, { recursive: true, force: true });
}

const total = entries.length;
const report = [
  `# Renderer v2: harness de renderização (${new Date().toISOString().slice(0, 10)})`, "",
  `Displays: ${total} (${displayExamples.length} do catálogo, ${total - displayExamples.length} de modelos). Fotos em .data/eval-render/.`, "",
  `- Schema sem nenhum problema: ${clean}/${total}`,
  `- Schema mostrável sem erro (placeholders inclusos): ${repairable}/${total}`,
  `- Só cinzas (cores computadas e pixels), desktop + 390: ${grays}/${total * 2}`,
  `- axe sem violação séria ou crítica, desktop + 390: ${axeClean}/${total * 2}`, "",
  "| display | origem | vista | mostrou | erros | placeholders | cores fora da paleta | croma máx. | axe | rolagem lateral |",
  "|---|---|---|---|---|---|---|---|---|---|",
  ...rows,
].join("\n");
writeFileSync(join(output, "report.md"), report + "\n");
console.log(report);
if (grays !== total * 2) process.exitCode = 1;
