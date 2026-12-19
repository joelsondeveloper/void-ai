import { execFile, spawn } from "node:child_process";
import { fold } from "../src/desktop/intents.js";
import { validateAction } from "../src/desktop/catalog.js";

/**
 * What runs an action on this PC. Every action is validated against the shared catalog again here, whatever the
 * server sent. Programs are started with an argument list, never a shell string; PowerShell only runs fixed scripts.
 */
export interface ActionResult { ok: boolean; detail: string }

export interface Executor {
  readonly kind: "simulated" | "windows";
  run(name: string, params: unknown): Promise<ActionResult>;
}

/** Dry run: says what it would do and touches nothing (tests, CI, `npm run link -- --dry-run`). */
export class SimulatedExecutor implements Executor {
  readonly kind = "simulated";
  readonly ran: { name: string; params: Record<string, unknown> }[] = [];

  async run(name: string, params: unknown): Promise<ActionResult> {
    const checked = validateAction(name, params);
    if (!checked.ok) return { ok: false, detail: checked.reason };
    this.ran.push({ name: checked.spec.name, params: checked.params });
    return { ok: true, detail: `(simulado) ${checked.spec.name} ${JSON.stringify(checked.params)}` };
  }
}

/** A fixed PowerShell script, passed encoded: nothing of the request is ever concatenated into it. */
export function powershell(script: string, timeoutMs = 15_000): Promise<string> {
  const encoded = Buffer.from("[Console]::OutputEncoding = [Text.Encoding]::UTF8\n" + script, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" },
      (error, stdout) => { if (error) reject(error); else resolve(stdout); });
  });
}

export interface StartApp { name: string; appId: string }

/** Names people use for apps whose Start menu name differs (more in stage 2). */
export const appAliases: Readonly<Record<string, readonly string[]>> = {
  "bloco de notas": ["notepad", "bloco de notas"],
  notepad: ["notepad", "bloco de notas"],
  calculadora: ["calculadora", "calculator"],
  "vs code": ["visual studio code"],
  vscode: ["visual studio code"],
  "explorador de arquivos": ["explorador de arquivos", "file explorer"],
  navegador: ["google chrome", "microsoft edge"],
  chrome: ["google chrome"],
  edge: ["microsoft edge"],
  terminal: ["terminal", "windows terminal"],
};

const words = (text: string) => fold(text).split(/[^a-z0-9]+/).filter(Boolean);

/** The app a spoken name points to, or the candidates when it is ambiguous, or nothing. */
export function resolveApp(query: string, apps: readonly StartApp[]): { app: StartApp } | { candidates: StartApp[] } | undefined {
  const wanted = fold(query).trim();
  const names = [wanted, ...(appAliases[wanted] ?? [])];
  for (const name of names) {
    const exact = apps.filter((app) => fold(app.name) === name);
    if (exact.length === 1) return { app: exact[0]! };
    if (exact.length > 1) return { candidates: exact };
  }
  for (const name of names) {
    const need = words(name);
    if (!need.length) continue;
    const containing = apps.filter((app) => { const have = words(app.name); return need.every((word) => have.includes(word)); });
    if (containing.length === 1) return { app: containing[0]! };
    if (containing.length > 1) {
      // "word" alone and "Word 2016" and "WordPad": the shortest name wins only when it is clearly the one.
      const sorted = [...containing].sort((a, b) => words(a.name).length - words(b.name).length);
      if (words(sorted[0]!.name).length === need.length && words(sorted[1]!.name).length > need.length) return { app: sorted[0]! };
      return { candidates: sorted.slice(0, 4) };
    }
  }
  return undefined;
}

const appIdPattern = /^[^"<>|\r\n\u0000]{1,300}$/;

function launch(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: "ignore", windowsHide: false, shell: false });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

/** The real executor for Windows: stage 1 runs web.open and app.open. */
export class WindowsExecutor implements Executor {
  readonly kind = "windows";
  private apps: { at: number; list: StartApp[] } | undefined;

  constructor(private readonly listApps: () => Promise<StartApp[]> = WindowsExecutor.startApps,
    private readonly start: (file: string, args: string[]) => Promise<void> = launch) {}

  /** Get-StartApps lists desktop and Store apps with the id that shell:AppsFolder opens. */
  static async startApps(): Promise<StartApp[]> {
    const out = await powershell("Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress");
    const parsed: unknown = JSON.parse(out.trim() || "[]");
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.flatMap((item) => item && typeof item === "object" && typeof item.Name === "string" && typeof item.AppID === "string"
      ? [{ name: item.Name as string, appId: item.AppID as string }] : []);
  }

  private async appList(): Promise<StartApp[]> {
    if (!this.apps || Date.now() - this.apps.at > 10 * 60_000) this.apps = { at: Date.now(), list: await this.listApps() };
    return this.apps.list;
  }

  async run(name: string, params: unknown): Promise<ActionResult> {
    const checked = validateAction(name, params);
    if (!checked.ok) return { ok: false, detail: checked.reason };
    try {
      if (checked.spec.name === "web.open") {
        await this.start("explorer.exe", [String(checked.params.url)]);
        return { ok: true, detail: String(checked.params.url) };
      }
      if (checked.spec.name === "app.open") {
        const found = resolveApp(String(checked.params.name), await this.appList());
        if (!found) return { ok: false, detail: `não achei um app chamado "${checked.params.name}"` };
        if ("candidates" in found) return { ok: false, detail: `há mais de um app: ${found.candidates.map(({ name: n }) => n).join(", ")}. Diga qual` };
        if (!appIdPattern.test(found.app.appId)) return { ok: false, detail: "identificador de app inválido" };
        await this.start("explorer.exe", ["shell:AppsFolder\\" + found.app.appId]);
        return { ok: true, detail: found.app.name };
      }
      return { ok: false, detail: "ação ainda não suportada neste PC" };
    } catch {
      return { ok: false, detail: "o Windows recusou abrir" };
    }
  }
}
