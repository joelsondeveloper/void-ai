import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { capabilities } from "../src/desktop/catalog.js";
import { powershell } from "./executor.js";
import { LinkError, type SessionState } from "./link-client.js";

/** What the terminal Link (link.ts) and the one inside the PC app (embedded.ts) share. */
export const linkHome = process.env.VOID_LINK_HOME?.trim() || join(homedir(), ".void-link");

/** https, or plain http only on this computer (the local server, for development). */
export function serverUrl(text: string): string | undefined {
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

export async function windowsSession(): Promise<SessionState> {
  const parsed = JSON.parse((await powershell(sessionScript)).trim()) as { locked?: unknown; idleMs?: unknown };
  return { locked: parsed.locked === true, idleMs: Number(parsed.idleMs) || 0 };
}

export async function isAdministrator(): Promise<boolean> {
  const out = await powershell("([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)");
  return out.trim().toLowerCase() === "true";
}

export interface Paired { token: string; deviceId: string; name: string }

/** Trades the code VOID said for this PC's token. */
export async function pairDevice(request: typeof fetch, server: string, code: string, name: string): Promise<Paired> {
  const response = await request(new URL("/api/desktop/link/pair", server), {
    method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({ code: code.replace(/\s+/g, ""), name: name.slice(0, 60), platform: "windows", capabilities }),
  });
  const data = await response.json().catch(() => ({})) as { token?: string; deviceId?: string; name?: string; error?: { message?: string } };
  if (!response.ok || !data.token || !data.deviceId) throw new LinkError(response.status, data.error?.message ?? `HTTP ${response.status}`);
  return { token: data.token, deviceId: data.deviceId, name: data.name ?? name };
}

/**
 * One Link per person on this PC, whether in the app or in a terminal: two of them would share out the actions. The
 * lock is a local name nobody can talk to (a named pipe), so Windows itself lets it go if the Link dies.
 * Undefined: another Link has it.
 */
export function claimLink(home = linkHome): Promise<(() => void) | undefined> {
  const name = "void-link-" + createHash("sha256").update(home.toLowerCase()).digest("hex").slice(0, 24);
  const path = process.platform === "win32" ? "\\\\.\\pipe\\" + name : process.platform === "linux" ? "\0" + name : undefined;
  if (!path) return Promise.resolve(() => {});
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE" || error.code === "EACCES") resolve(undefined); else reject(error);
    });
    server.listen(path, () => { server.unref(); resolve(() => server.close()); });
  });
}
