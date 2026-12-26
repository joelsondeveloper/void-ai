import { execFile, spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { appCandidates, fold, knownFolders, saidWord, words } from "../src/desktop/aliases.js";
import { limits, safeFolderPath, searchSites, type SearchSite, validateAction } from "../src/desktop/catalog.js";
import { spotifyNoun } from "../src/desktop/spotify.js";
import { FileIndex, findFiles, FolderRegistry, forbiddenFolder, insideRoots, mediaKeys, newestFiles, openable, scripts,
  shortName } from "./windows.js";

/**
 * What runs an action on this PC. Every action is validated against the shared catalog again here, whatever the
 * server sent. Programs are started with an argument list, never a shell string; PowerShell only runs fixed scripts,
 * with the parameters in an environment variable as JSON.
 */
export interface ActionResult { ok: boolean; detail: string }

export interface Executor {
  readonly kind: "simulated" | "windows";
  run(name: string, params: unknown): Promise<ActionResult>;
  /** Called once connected: gets ready behind the scenes what the first request would wait for. Never throws. */
  prepare?(): void;
}

/** Dry run: says what it would do and touches nothing (tests, CI, `npm run link -- --dry-run`). */
export class SimulatedExecutor implements Executor {
  readonly kind = "simulated";
  readonly ran: { name: string; params: Record<string, unknown> }[] = [];

  async run(name: string, params: unknown): Promise<ActionResult> {
    const checked = validateAction(name, params);
    if (!checked.ok) return { ok: false, detail: checked.reason };
    this.ran.push({ name: checked.spec.name, params: checked.params });
    return { ok: true, detail: `(simulado) ${checked.spec.summary(checked.params)}.` };
  }
}

/** A fixed PowerShell script, passed encoded: nothing of the request is ever concatenated into it. */
export function powershell(script: string, input?: unknown, timeoutMs = 20_000): Promise<string> {
  const encoded = Buffer.from("[Console]::OutputEncoding = [Text.Encoding]::UTF8\n" + script, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: "utf8",
        env: { ...process.env, VOID_LINK_INPUT: input === undefined ? "" : JSON.stringify(input) } },
      (error, stdout) => { if (error) reject(error); else resolve(stdout); });
  });
}

export interface StartApp { name: string; appId: string }

/** Names people use for apps whose Start menu name differs, kept for the single-name resolution below. */
export const appAliases: Readonly<Record<string, readonly string[]>> = {
  "bloco de notas": ["notepad", "bloco de notas"], notepad: ["notepad", "bloco de notas"],
};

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

/** A spoken name, or a description with several possible apps: the first candidate installed wins. */
export function resolveSpoken(name: string, apps: readonly StartApp[]): { app: StartApp } | { candidates: StartApp[] } | undefined {
  let ambiguous: { candidates: StartApp[] } | undefined;
  for (const candidate of appCandidates(name)) {
    const found = resolveApp(candidate, apps);
    if (found && "app" in found) return found;
    ambiguous ??= found;
  }
  if (ambiguous) return ambiguous;
  // A slip of the tongue or the keyboard ("calculadra"): one edit per long word, and only when a single app fits.
  const need = words(name);
  const close = need.length ? apps.filter((app) => { const have = new Set(words(app.name)); return need.every((word) => saidWord(word, have)); }) : [];
  return close.length === 1 ? { app: close[0]! } : close.length > 1 ? { candidates: close.slice(0, 4) } : undefined;
}

const appIdPattern = /^[^"<>|\r\n\u0000]{1,300}$/;

function launch(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: "ignore", windowsHide: false, shell: false });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

function run(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 10_000 }, (error) => { if (error) reject(error); else resolve(); });
  });
}

export interface WindowsDeps {
  listApps?: () => Promise<StartApp[]>;
  /** Starts a program detached (apps, URLs, folders, files). */
  start?: (file: string, args: string[]) => Promise<void>;
  /** Runs a program and waits (shutdown.exe). */
  exec?: (file: string, args: string[]) => Promise<void>;
  ps?: (script: string, input?: unknown) => Promise<string>;
  folders?: FolderRegistry;
  /** Paths of the known folders (Downloads, Documentos…); defaults to asking Windows. */
  knownPaths?: () => Promise<Record<string, string>>;
  /** The 30 s countdown of sleep (restart and shutdown use Windows' own). */
  countdownMs?: number;
}

/** After this the list of apps is still used, and the request that used it renews it behind. */
const appsFreshMs = 10 * 60_000;

const countdownWords: Record<string, string> = { "system.sleep": "suspender", "system.restart": "reiniciar", "system.shutdown": "desligar" };

/** The real executor for Windows. */
export class WindowsExecutor implements Executor {
  readonly kind = "windows";
  private apps: { at: number; list: StartApp[] } | undefined;
  private loading: Promise<StartApp[]> | undefined;
  private known: Record<string, string> | undefined;
  private readonly files = new FileIndex();
  private sleepTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly listApps: () => Promise<StartApp[]>;
  private readonly start: (file: string, args: string[]) => Promise<void>;
  private readonly exec: (file: string, args: string[]) => Promise<void>;
  private readonly ps: (script: string, input?: unknown) => Promise<string>;
  private readonly folders: FolderRegistry;
  private readonly knownPaths: () => Promise<Record<string, string>>;
  private readonly countdownMs: number;

  constructor(deps: WindowsDeps = {}) {
    this.ps = deps.ps ?? powershell;
    this.listApps = deps.listApps ?? (() => WindowsExecutor.startApps(this.ps));
    this.start = deps.start ?? launch;
    this.exec = deps.exec ?? run;
    this.folders = deps.folders ?? new FolderRegistry(join(process.env.VOID_LINK_HOME?.trim() || join(homedir(), ".void-link"), "folders.json"));
    this.knownPaths = deps.knownPaths ?? (async () => JSON.parse((await this.ps(scripts.knownFolders)).trim()) as Record<string, string>);
    this.countdownMs = deps.countdownMs ?? 30_000;
  }

  /** Get-StartApps lists desktop and Store apps with the id that shell:AppsFolder opens. */
  static async startApps(ps: (script: string) => Promise<string> = powershell): Promise<StartApp[]> {
    const out = await ps("Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress");
    const parsed: unknown = JSON.parse(out.trim() || "[]");
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.flatMap((item) => item && typeof item === "object" && typeof item.Name === "string" && typeof item.AppID === "string"
      ? [{ name: item.Name as string, appId: item.AppID as string }] : []);
  }

  prepare() {
    if (!this.apps) void this.loadApps().catch(() => {});
  }

  /** One reading at a time: Get-StartApps takes 4 to 7 s on a slow PC, and VOID gives up on the action soon after. */
  private loadApps(): Promise<StartApp[]> {
    this.loading ??= this.listApps().then((list) => {
      // Windows answering nothing does not erase the apps already known.
      if (list.length || !this.apps) this.apps = { at: Date.now(), list };
      return this.apps.list;
    }).finally(() => { this.loading = undefined; });
    return this.loading;
  }

  /** Looks in the list at hand. Only a miss waits for a new reading: the app may have been installed just now. */
  private async inApps<T>(find: (apps: readonly StartApp[]) => T | undefined): Promise<T | undefined> {
    if (!this.apps) return find(await this.loadApps());
    const { at, list } = this.apps;
    const found = find(list);
    if (found === undefined) return find(await this.loadApps().catch(() => list));
    if (Date.now() - at > appsFreshMs) void this.loadApps().catch(() => {});
    return found;
  }

  /** Every folder file.find and file.open may touch: the known ones and those the user registered here. */
  private async roots(): Promise<{ label: string; path: string }[]> {
    this.known ??= await this.knownPaths().catch(() => ({}));
    const known = Object.entries(this.known).filter(([, path]) => typeof path === "string" && path).map(([label, path]) => ({ label, path }));
    const own = Object.entries(this.folders.all()).map(([label, path]) => ({ label, path }));
    return [...known, ...own];
  }

  private listed(paths: { label?: string; path: string }[], empty: string, title: string): ActionResult {
    if (!paths.length) return { ok: true, detail: empty };
    // The ids in brackets are the only ones file.open accepts (the VOID reads them from this result).
    const lines = paths.map(({ label, path }) => `[${this.files.remember(path)}] ${shortName(path)}${label ? ` (${label})` : ""}`);
    return { ok: true, detail: `${title}: ${lines.join("; ")}.` };
  }

  async run(name: string, params: unknown): Promise<ActionResult> {
    const checked = validateAction(name, params);
    if (!checked.ok) return { ok: false, detail: checked.reason };
    const p = checked.params;
    try {
      switch (checked.spec.name) {
        case "app.open": {
          const found = await this.inApps((apps) => resolveSpoken(String(p.name), apps));
          if (!found) return { ok: false, detail: `não achei um app chamado "${p.name}"` };
          if ("candidates" in found) return { ok: false, detail: `há mais de um app: ${found.candidates.map((app) => app.name).join(", ")}. Diga qual` };
          if (!appIdPattern.test(found.app.appId)) return { ok: false, detail: "identificador de app inválido" };
          await this.start("explorer.exe", ["shell:AppsFolder\\" + found.app.appId]);
          return { ok: true, detail: `Abri ${found.app.name}.` };
        }
        case "app.focus": {
          const title = (await this.ps(scripts.appFocus, { names: appCandidates(String(p.name)) })).trim();
          return title ? { ok: true, detail: `Trouxe ${title} para a frente.` } : { ok: false, detail: `não há janela aberta de "${p.name}"` };
        }
        case "app.list": {
          const parsed: unknown = JSON.parse((await this.ps(scripts.appList)).trim() || "[]");
          const list = (Array.isArray(parsed) ? parsed : [parsed]) as { ProcessName?: string; MainWindowTitle?: string }[];
          const names = list.map((item) => `${item.MainWindowTitle ?? item.ProcessName}`).filter(Boolean).slice(0, 15);
          return { ok: true, detail: names.length ? `Abertos: ${names.join("; ")}.` : "Nenhuma janela aberta." };
        }
        case "app.close": {
          const closed = (await this.ps(scripts.appClose, { names: appCandidates(String(p.name)) })).trim();
          return closed ? { ok: true, detail: `Pedi para fechar: ${closed}.` } : { ok: false, detail: `não há janela aberta de "${p.name}"` };
        }
        case "spotify.open": case "spotify.search": case "spotify.play": {
          const uri = checked.spec.name === "spotify.open" ? "spotify:"
            : checked.spec.name === "spotify.search" ? "spotify:search:" + encodeURIComponent(String(p.query)) : p.uri;
          if (typeof uri !== "string") return { ok: false, detail: "faltou o link salvo" };
          const installed = await this.inApps((apps) => apps.find((app) => words(app.name).includes("spotify")));
          if (!installed) return { ok: false, detail: "o Spotify não está instalado neste PC" };
          await this.start("explorer.exe", [uri]);
          // Opening a link shows it and does not start the music. A play command would resume what was paused before, not
          // the list just opened (both tested on 2026-12-19), so nothing is pressed.
          if (checked.spec.name === "spotify.play") return { ok: true, detail: `Abri ${spotifyNoun(uri)} ${p.name}, é só dar play.` };
          return { ok: true, detail: checked.spec.name === "spotify.open" ? "Abri o Spotify."
            : `Abri a busca por "${p.query}" no Spotify. Escolha e dê o play.` };
        }
        case "window.minimizeAll": await this.ps(scripts.minimizeAll); return { ok: true, detail: "Minimizei tudo." };
        case "window.snap": await this.ps(scripts.snap, { side: p.side }); return { ok: true, detail: p.side === "maximizar" ? "Maximizei a janela." : `Encaixei a janela à ${p.side}.` };
        case "web.open": await this.start("explorer.exe", [String(p.url)]); return { ok: true, detail: `Abri ${p.url}.` };
        case "web.search": {
          const url = searchSites[p.where as SearchSite](String(p.query));
          await this.start("explorer.exe", [url]);
          return { ok: true, detail: `Abri a busca por "${p.query}" no ${p.where}.` };
        }
        case "folder.open": {
          const name = String(p.name);
          const own = this.folders.all()[name];
          if (own) {
            const info = await stat(own).catch(() => undefined);
            if (!info?.isDirectory()) return { ok: false, detail: `a pasta "${name}" não existe mais (${own})` };
            await this.start("explorer.exe", [own]);
            return { ok: true, detail: `Abri a pasta ${name}.` };
          }
          const shell = knownFolders[name];
          if (!shell) return { ok: false, detail: `não conheço a pasta "${name}". Cadastre: "cadastra a pasta C:\\… como ${name}"` };
          await this.start("explorer.exe", [shell]);
          return { ok: true, detail: `Abri a pasta ${name}.` };
        }
        case "folder.add": {
          const path = safeFolderPath(p.path);
          if (!path || forbiddenFolder(path)) return { ok: false, detail: "essa pasta não pode ser cadastrada (sistema, programas ou raiz do disco)" };
          const info = await stat(path).catch(() => undefined);
          if (!info?.isDirectory()) return { ok: false, detail: `a pasta ${path} não existe` };
          this.folders.add(String(p.name), path);
          return { ok: true, detail: `Cadastrei ${path} como "${p.name}".` };
        }
        case "file.find": {
          const found = await findFiles(await this.roots(), String(p.name));
          return this.listed(found, `Não achei "${p.name}" nas pastas permitidas.`, `Achei ${found.length}`);
        }
        case "downloads.recent": {
          const downloads = (await this.roots()).find(({ label }) => label === "downloads");
          if (!downloads) return { ok: false, detail: "não achei a pasta Downloads" };
          return this.listed((await newestFiles(downloads.path)).map((path) => ({ path })), "A pasta Downloads está vazia.", "Últimos downloads");
        }
        case "file.open": {
          const path = this.files.get(String(p.id));
          if (!path) return { ok: false, detail: "esse arquivo não está na última lista; procure de novo" };
          if (!openable(path)) return { ok: false, detail: "não abro programas, scripts nem atalhos" };
          if (!await insideRoots(path, (await this.roots()).map(({ path: root }) => root))) return { ok: false, detail: "fora das pastas permitidas" };
          if (!(await stat(path).catch(() => undefined))?.isFile()) return { ok: false, detail: "o arquivo não existe mais" };
          await this.start("explorer.exe", [path]);
          return { ok: true, detail: `Abri ${shortName(path)}.` };
        }
        case "media.playPause": case "media.next": case "media.previous":
          await this.ps(scripts.mediaKey, { vk: mediaKeys[checked.spec.name] });
          return { ok: true, detail: checked.spec.name === "media.next" ? "Próxima faixa." : checked.spec.name === "media.previous" ? "Faixa anterior." : "Tocar/pausar." };
        case "volume.set": case "volume.up": case "volume.down": case "volume.mute": {
          const op = checked.spec.name.split(".")[1];
          const state = JSON.parse((await this.ps(scripts.volume, { op, level: p.level })).trim()) as { level: number; muted: boolean };
          return { ok: true, detail: state.muted ? "Som no mudo." : `Volume em ${state.level}%.` };
        }
        case "system.status": {
          const s = JSON.parse((await this.ps(scripts.status)).trim()) as Record<string, number | string | boolean | null>;
          const parts = [
            s.battery == null ? "sem bateria (na tomada)" : `bateria ${s.battery}%${s.charging ? " carregando" : ""}`,
            `CPU ${s.cpu}%`, `memória livre ${s.ramFree} de ${s.ramTotal} GB`, `disco livre ${s.diskFree} de ${s.diskTotal} GB`,
            s.network ? `rede ${s.network}${s.online === "Internet" ? " com internet" : ""}` : "sem rede",
          ];
          return { ok: true, detail: parts.join(", ") + "." };
        }
        case "system.lock": await this.start("rundll32.exe", ["user32.dll,LockWorkStation"]); return { ok: true, detail: "Tela bloqueada." };
        case "system.restart": case "system.shutdown":
          await this.exec("shutdown.exe", [checked.spec.name === "system.restart" ? "/r" : "/s", "/t", String(Math.round(this.countdownMs / 1000))]);
          return { ok: true, detail: `O PC vai ${countdownWords[checked.spec.name]} em ${Math.round(this.countdownMs / 1000)} s. Diga "cancela o desligamento" para cancelar.` };
        case "system.sleep":
          clearTimeout(this.sleepTimer);
          this.sleepTimer = setTimeout(() => { this.sleepTimer = undefined; void this.ps(scripts.sleep).catch(() => {}); }, this.countdownMs);
          return { ok: true, detail: `O PC vai suspender em ${Math.round(this.countdownMs / 1000)} s. Diga "cancela a suspensão" para cancelar.` };
        case "system.cancel": {
          const sleeping = !!this.sleepTimer;
          clearTimeout(this.sleepTimer);
          this.sleepTimer = undefined;
          // shutdown /a fails when nothing is scheduled: that is fine.
          const shutdown = await this.exec("shutdown.exe", ["/a"]).then(() => true, () => false);
          return sleeping || shutdown ? { ok: true, detail: "Cancelado." } : { ok: true, detail: "Não havia nada em contagem." };
        }
        case "clipboard.read": {
          const text = (await this.ps(scripts.clipboardRead)).replace(/\r\n/g, "\n").trim();
          if (!text) return { ok: true, detail: "A área de transferência está vazia (ou não tem texto)." };
          const cut = text.length > limits.clipboard / 3 ? text.slice(0, Math.floor(limits.clipboard / 3)) + "…" : text;
          return { ok: true, detail: `Na área de transferência: «${cut}»` };
        }
        case "clipboard.write": await this.ps(scripts.clipboardWrite, { text: p.text }); return { ok: true, detail: "Copiei para a área de transferência." };
        case "keyboard.type": await this.ps(scripts.type, { text: p.text }); return { ok: true, detail: `Digitei ${String(p.text).length} caracteres.` };
        default: return { ok: false, detail: "ação ainda não suportada neste PC" };
      }
    } catch {
      return { ok: false, detail: "o Windows recusou a ação" };
    }
  }
}
