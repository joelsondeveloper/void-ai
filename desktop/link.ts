/**
 * Void Link: the program on the PC that runs the VOID's desktop actions (docs/research/desktop-agent.md).
 *
 *   npm run link -- pair         pairs this PC with the code the VOID says ("void, pareia o PC")
 *   npm run link                 runs, with the real Windows executor
 *   npm run link -- --dry-run    runs, saying what it would do and touching nothing
 *   npm run link -- forget       erases this PC's token (revoke it in the VOID too)
 *
 * While running: p pauses or resumes, q quits. It never runs as administrator.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { capabilities } from "../src/desktop/catalog.js";
import { type Executor, SimulatedExecutor, WindowsExecutor } from "./executor.js";
import { claimLink, isAdministrator, linkHome as directory, pairDevice, serverUrl, windowsSession } from "./host.js";
import { LinkClient, LinkError } from "./link-client.js";

const file = join(directory, "device.json");
const defaultServer = process.env.VOID_LINK_SERVER?.trim() || "https://void-ai-roan.vercel.app";

interface Saved { server: string; token: string; deviceId: string; name: string }

function load(): Saved | undefined {
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as Saved;
    return typeof saved.server === "string" && typeof saved.token === "string" ? saved : undefined;
  } catch { return undefined; }
}

async function pair() {
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const server = serverUrl(await ask.question(`Endereço do VOID [${defaultServer}]: `) || defaultServer);
    if (!server) throw new Error("Endereço inválido: use https://… (ou http://127.0.0.1:porta no modo local).");
    const name = (await ask.question(`Nome deste PC [${hostname()}]: `)).trim() || hostname();
    const code = (await ask.question("Código de 6 dígitos que o VOID disse: ")).replace(/\s+/g, "");
    const paired = await pairDevice(fetch, server, code, name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(file, JSON.stringify({ server, ...paired } satisfies Saved, null, 2), { mode: 0o600 });
    console.log(`Pareado como "${paired.name}". Agora rode: npm run link`);
  } finally { ask.close(); }
}

async function run(dryRun: boolean) {
  const saved = load();
  if (!saved) throw new Error("Este terminal não tem pareamento (o app do VOID guarda o dele). Diga \"void, pareia o PC\" e rode: npm run link -- pair");
  if (!dryRun && process.platform !== "win32") throw new Error("O executor real é só para Windows. Use --dry-run.");
  if (!dryRun && await isAdministrator()) throw new Error("Não rode o Void Link como administrador: abra um terminal comum.");
  if (!await claimLink()) throw new Error("Já há um Void Link aberto neste PC, no app do VOID ou em outro terminal.");
  const executor: Executor = dryRun ? new SimulatedExecutor() : new WindowsExecutor();
  const log = (line: string) => console.log(`[${new Date().toLocaleTimeString("pt-BR")}] ${line}`);
  const client = new LinkClient(saved.server, saved.token, { fetch, executor, log, ...(process.platform === "win32" ? { session: windowsSession } : {}) });
  const hello = await client.call("hello", { capabilities }) as { name?: string; paused?: boolean; push?: boolean };
  log(`Void Link de "${hello.name ?? saved.name}" conectado a ${saved.server} (${dryRun ? "simulado" : "executor Windows"}).` +
    `${hello.paused ? " Pausado no VOID: diga \"retomar Link\"." : ""} Teclas: p pausa/retoma, q sai.`);
  executor.prepare?.();
  const stop = new AbortController();
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", (key: Buffer) => {
      const char = key.toString().toLowerCase();
      if (char === "q" || char === "\u0003") stop.abort();
      if (char === "p") {
        client.paused = !client.paused;
        log(client.paused ? "Pausado: nenhuma ação roda até apertar p de novo." : "Retomado.");
        void client.call("hello").catch(() => {});
      }
    });
  }
  process.once("SIGINT", () => stop.abort());
  try { await client.run(stop.signal); }
  catch (error) {
    if (error instanceof LinkError && error.status === 401) throw new Error("O VOID não reconhece mais este PC (revogado?). Pareie de novo: npm run link -- pair");
    throw error;
  } finally {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();
  }
  log("Void Link encerrado.");
}

const args = process.argv.slice(2);
try {
  if (args[0] === "pair") await pair();
  else if (args[0] === "forget") { rmSync(file, { force: true }); console.log("Token apagado. Revogue o dispositivo no VOID também."); }
  else if (args.every((arg) => arg === "--dry-run")) await run(args.includes("--dry-run"));
  else { console.log("Uso: npm run link [-- pair | forget | --dry-run]"); process.exitCode = 2; }
} catch (error) {
  console.error("Void Link: " + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
}
