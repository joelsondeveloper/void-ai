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
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { capabilities } from "../src/desktop/catalog.js";
import { powershell, SimulatedExecutor, WindowsExecutor, type Executor } from "./executor.js";
import { LinkClient, LinkError, type SessionState } from "./link-client.js";

const directory = process.env.VOID_LINK_HOME?.trim() || join(homedir(), ".void-link");
const file = join(directory, "device.json");
const defaultServer = process.env.VOID_LINK_SERVER?.trim() || "https://void-ai-roan.vercel.app";

interface Saved { server: string; token: string; deviceId: string; name: string }

function load(): Saved | undefined {
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as Saved;
    return typeof saved.server === "string" && typeof saved.token === "string" ? saved : undefined;
  } catch { return undefined; }
}

/** https, or plain http only on this computer (the local server, for development). */
function serverUrl(text: string): string | undefined {
  try {
    const url = new URL(text.trim());
    const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return;
    return url.origin;
  } catch { return undefined; }
}

const sessionScript = String.raw`
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class VoidLinkIdle {
  [StructLayout(LayoutKind.Sequential)] struct Info { public uint Size; public uint Time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Info info);
  public static uint Ms() { Info i = new Info(); i.Size = (uint)Marshal.SizeOf(i); GetLastInputInfo(ref i); return (uint)Environment.TickCount - i.Time; }
}
'@
$locked = [bool](Get-Process LogonUI -ErrorAction SilentlyContinue)
@{ locked = $locked; idleMs = [VoidLinkIdle]::Ms() } | ConvertTo-Json -Compress`;

async function windowsSession(): Promise<SessionState> {
  const parsed = JSON.parse((await powershell(sessionScript)).trim()) as { locked?: unknown; idleMs?: unknown };
  return { locked: parsed.locked === true, idleMs: Number(parsed.idleMs) || 0 };
}

async function isAdministrator(): Promise<boolean> {
  const out = await powershell("([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)");
  return out.trim().toLowerCase() === "true";
}

async function pair() {
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const server = serverUrl(await ask.question(`Endereço do VOID [${defaultServer}]: `) || defaultServer);
    if (!server) throw new Error("Endereço inválido: use https://… (ou http://127.0.0.1:porta no modo local).");
    const name = (await ask.question(`Nome deste PC [${hostname()}]: `)).trim() || hostname();
    const code = (await ask.question("Código de 6 dígitos que o VOID disse: ")).replace(/\s+/g, "");
    const response = await fetch(new URL("/api/desktop/link/pair", server), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name: name.slice(0, 60), platform: "windows", capabilities }),
    });
    const data = await response.json().catch(() => ({})) as { token?: string; deviceId?: string; name?: string; error?: { message?: string } };
    if (!response.ok || !data.token || !data.deviceId) throw new Error(data.error?.message ?? `HTTP ${response.status}`);
    mkdirSync(directory, { recursive: true });
    writeFileSync(file, JSON.stringify({ server, token: data.token, deviceId: data.deviceId, name: data.name ?? name } satisfies Saved, null, 2), { mode: 0o600 });
    console.log(`Pareado como "${data.name ?? name}". Agora rode: npm run link`);
  } finally { ask.close(); }
}

async function run(dryRun: boolean) {
  const saved = load();
  if (!saved) throw new Error("Este PC não está pareado. Diga \"void, pareia o PC\" e rode: npm run link -- pair");
  if (!dryRun && process.platform !== "win32") throw new Error("O executor real é só para Windows. Use --dry-run.");
  if (!dryRun && await isAdministrator()) throw new Error("Não rode o Void Link como administrador: abra um terminal comum.");
  const executor: Executor = dryRun ? new SimulatedExecutor() : new WindowsExecutor();
  const log = (line: string) => console.log(`[${new Date().toLocaleTimeString("pt-BR")}] ${line}`);
  const client = new LinkClient(saved.server, saved.token, { fetch, executor, log, ...(process.platform === "win32" ? { session: windowsSession } : {}) });
  const hello = await client.call("hello", { capabilities }) as { name?: string; paused?: boolean; push?: boolean };
  log(`Void Link de "${hello.name ?? saved.name}" conectado a ${saved.server} (${dryRun ? "simulado" : "executor Windows"}).` +
    `${hello.paused ? " Pausado no VOID: diga \"retomar Link\"." : ""} Teclas: p pausa/retoma, q sai.`);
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
