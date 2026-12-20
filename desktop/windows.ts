/**
 * The Windows side of the Void Link's actions: fixed PowerShell scripts (parameters only through the VOID_LINK_INPUT
 * environment variable, as JSON), the folders the user registered (kept on this PC, never on the server) and the
 * file lists whose ids file.open accepts.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync, mkdirSync } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, extname, join, sep } from "node:path";
import { fold, words } from "../src/desktop/aliases.js";

/** One C# helper for keys, typing, windows and the volume, compiled by the scripts that need it. */
export const nativeHelper = String.raw`
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume { int f(); int g(); int h(); int i(); int SetMasterVolumeLevelScalar(float level, Guid ctx); int j();
  int GetMasterVolumeLevelScalar(out float level); int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid ctx); int GetMute(out bool mute); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int ctx, int p, out IAudioEndpointVolume v); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCom { }
public static class VoidLinkNative {
  static IAudioEndpointVolume Endpoint() {
    var e = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom()); IMMDevice d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d));
    IAudioEndpointVolume v; var id = typeof(IAudioEndpointVolume).GUID; Marshal.ThrowExceptionForHR(d.Activate(ref id, 23, 0, out v)); return v; }
  public static float GetVolume() { float v; Marshal.ThrowExceptionForHR(Endpoint().GetMasterVolumeLevelScalar(out v)); return v; }
  public static void SetVolume(float v) { Marshal.ThrowExceptionForHR(Endpoint().SetMasterVolumeLevelScalar(v, Guid.Empty)); }
  public static bool GetMute() { bool m; Marshal.ThrowExceptionForHR(Endpoint().GetMute(out m)); return m; }
  public static void SetMute(bool m) { Marshal.ThrowExceptionForHR(Endpoint().SetMute(m, Guid.Empty)); }
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void Key(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); keybd_event(vk, 0, 2, UIntPtr.Zero); }
  public static void Chord(byte modifier, byte vk) { keybd_event(modifier, 0, 0, UIntPtr.Zero); keybd_event(vk, 0, 0, UIntPtr.Zero);
    keybd_event(vk, 0, 2, UIntPtr.Zero); keybd_event(modifier, 0, 2, UIntPtr.Zero); }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KEYBDINPUT ki; [FieldOffset(16)] long pad1; [FieldOffset(24)] long pad2; [FieldOffset(32)] long pad3; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  public static void Type(string text) {
    foreach (char c in text) {
      if (c == '\r') continue;
      if (c == '\n') { Key(0x0D); continue; }
      var down = new INPUT { type = 1, ki = new KEYBDINPUT { scan = c, flags = 4 } };
      var up = new INPUT { type = 1, ki = new KEYBDINPUT { scan = c, flags = 4 | 2 } };
      SendInput(2, new[] { down, up }, Marshal.SizeOf(typeof(INPUT)));
      System.Threading.Thread.Sleep(4);
    }
  }
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
}
'@
$in = if ($env:VOID_LINK_INPUT) { $env:VOID_LINK_INPUT | ConvertFrom-Json } else { $null }
`;

/**
 * Windows of the first candidate that has any. Only the process name or the app's part of the title counts (the text
 * after the last dash: "carta - Word"), as whole words: a page titled "reset your password" is not Word.
 */
export const windowMatch = String.raw`
function Get-VoidWords($text) {
  $plain = ([string]$text).ToLowerInvariant().Normalize([Text.NormalizationForm]::FormD) -replace '[\p{Mn}\u200B]', ''
  ' ' + (($plain -replace '[^a-z0-9+]+', ' ').Trim()) + ' '
}
function Find-VoidWindows($names) {
  $open = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {
    $app = ($_.MainWindowTitle -split '\s[-\u2013\u2014]\s')[-1]
    [pscustomobject]@{ Process = $_; Words = (Get-VoidWords $_.ProcessName) + '|' + (Get-VoidWords $app) } })
  foreach ($name in $names) {
    $wanted = Get-VoidWords $name
    if (-not $wanted.Trim()) { continue }
    $hit = @($open | Where-Object { $_.Words.Contains($wanted) } | ForEach-Object { $_.Process })
    if ($hit.Count) { return $hit }
  }
}`;

/** Fixed scripts by action. None of them ever receives the request as code. */
export const scripts = {
  appList: `Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | Select-Object ProcessName, MainWindowTitle | ConvertTo-Json -Compress`,
  appFocus: nativeHelper + windowMatch + String.raw`
$w = Find-VoidWindows $in.names | Select-Object -First 1
if ($w) { if ([VoidLinkNative]::IsIconic($w.MainWindowHandle)) { [void][VoidLinkNative]::ShowWindow($w.MainWindowHandle, 9) }
  # Windows only lets a background process change the foreground right after some input: a tap of Alt is enough.
  [VoidLinkNative]::Key(0x12)
  if ([VoidLinkNative]::SetForegroundWindow($w.MainWindowHandle)) { $w.MainWindowTitle } else { throw 'foreground refused' } }`,
  appClose: nativeHelper + windowMatch + String.raw`
$ws = @(Find-VoidWindows $in.names | Select-Object -First 5)
foreach ($w in $ws) { [void]$w.CloseMainWindow() }
($ws | ForEach-Object { $_.MainWindowTitle }) -join '; '`,
  minimizeAll: `(New-Object -ComObject Shell.Application).MinimizeAll()`,
  snap: nativeHelper + String.raw`
$vk = @{ esquerda = 0x25; direita = 0x27; maximizar = 0x26 }[$in.side]
[VoidLinkNative]::Chord(0x5B, [byte]$vk)`,
  /**
   * Play for Spotify's own media session, only when Windows says it is paused: the session's play command, never the
   * play/pause key. Reads the playback state and nothing else (no title, artist or position).
   */
  spotifyPlay: String.raw`
Start-Sleep -Seconds 2
$state = 'unknown'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = @([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1') })[0]
  function Wait-Void($operation, $type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation)); if ($task.Wait(2000)) { $task.Result } else { throw 'timeout' } }
  $managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]
  $manager = Wait-Void ($managerType::RequestAsync()) $managerType
  $session = @($manager.GetSessions() | Where-Object { $_.SourceAppUserModelId -match '^Spotify' })[0]
  if ($session) {
    $now = [string]$session.GetPlaybackInfo().PlaybackStatus
    if ($now -eq 'Playing') { $state = 'playing' }
    elseif ($now -eq 'Paused') { if (Wait-Void ($session.TryPlayAsync()) ([bool])) { $state = 'started' } }
  }
} catch { $state = 'unknown' }
$state`,
  mediaKey: nativeHelper + `[VoidLinkNative]::Key([byte]$in.vk)`,
  volume: nativeHelper + String.raw`
if ($in.op -eq 'set') { [VoidLinkNative]::SetMute($false); [VoidLinkNative]::SetVolume([float]($in.level / 100)) }
elseif ($in.op -eq 'up') { [VoidLinkNative]::SetMute($false); [VoidLinkNative]::SetVolume([Math]::Min(1, [VoidLinkNative]::GetVolume() + 0.1)) }
elseif ($in.op -eq 'down') { [VoidLinkNative]::SetVolume([Math]::Max(0, [VoidLinkNative]::GetVolume() - 0.1)) }
elseif ($in.op -eq 'mute') { [VoidLinkNative]::SetMute(-not [VoidLinkNative]::GetMute()) }
@{ level = [Math]::Round([VoidLinkNative]::GetVolume() * 100); muted = [VoidLinkNative]::GetMute() } | ConvertTo-Json -Compress`,
  status: String.raw`
$b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
$os = Get-CimInstance Win32_OperatingSystem
$cpu = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
$disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$($env:SystemDrive)'"
$net = Get-NetConnectionProfile -ErrorAction SilentlyContinue | Select-Object -First 1
@{ battery = if ($b) { $b.EstimatedChargeRemaining } else { $null }; charging = if ($b) { $b.BatteryStatus -eq 2 } else { $null };
   cpu = [Math]::Round($cpu); ramFree = [Math]::Round($os.FreePhysicalMemory / 1MB, 1); ramTotal = [Math]::Round($os.TotalVisibleMemorySize / 1MB, 1);
   diskFree = [Math]::Round($disk.FreeSpace / 1GB); diskTotal = [Math]::Round($disk.Size / 1GB);
   network = if ($net) { $net.Name } else { $null }; online = if ($net) { [string]$net.IPv4Connectivity } else { $null } } | ConvertTo-Json -Compress`,
  sleep: `Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)`,
  clipboardRead: `Get-Clipboard -Raw -Format Text`,
  clipboardWrite: `$in = $env:VOID_LINK_INPUT | ConvertFrom-Json; Set-Clipboard -Value $in.text`,
  type: nativeHelper + String.raw`Start-Sleep -Milliseconds 300; [VoidLinkNative]::Type([string]$in.text)`,
  knownFolders: String.raw`
@{ downloads = (New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path
   documentos = [Environment]::GetFolderPath('MyDocuments'); 'area de trabalho' = [Environment]::GetFolderPath('Desktop')
   imagens = [Environment]::GetFolderPath('MyPictures'); musicas = [Environment]::GetFolderPath('MyMusic'); videos = [Environment]::GetFolderPath('MyVideos') } | ConvertTo-Json -Compress`,
} as const;

export const mediaKeys = { "media.playPause": 0xb3, "media.next": 0xb0, "media.previous": 0xb1 } as const;

/** Never opened by file.open, whatever the server asks: programs, scripts, shortcuts and installers. */
export const blockedExtensions = new Set([".exe", ".bat", ".cmd", ".com", ".ps1", ".psm1", ".psd1", ".vbs", ".vbe", ".js", ".jse",
  ".wsf", ".wsh", ".msi", ".msp", ".mst", ".scr", ".pif", ".lnk", ".url", ".hta", ".cpl", ".msc", ".reg", ".jar", ".appx", ".msix",
  ".appxbundle", ".msixbundle", ".appinstaller", ".application", ".gadget", ".inf", ".sys", ".dll", ".ocx", ".scf", ".iso", ".img",
  ".vhd", ".vhdx", ".diagcab", ".settingcontent-ms", ".library-ms", ".search-ms", ".xll", ".py", ".pyw", ".sh"]);

/** Folders that may never be registered: the system, programs and app data. */
export function forbiddenFolder(path: string): boolean {
  const p = path.toLowerCase().replace(/\\+$/, "");
  if (/^[a-z]:$/.test(p)) return true;
  return [/^[a-z]:\\windows(\\|$)/, /^[a-z]:\\program files( \(x86\))?(\\|$)/, /^[a-z]:\\programdata(\\|$)/,
    /\\appdata(\\|$)/, /^[a-z]:\\\$recycle\.bin(\\|$)/, /^[a-z]:\\system volume information(\\|$)/].some((pattern) => pattern.test(p));
}

/** The user's registered folders, in a file on this PC: the server only ever learns their names. */
export class FolderRegistry {
  constructor(private readonly file: string) {}

  all(): Record<string, string> {
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8")) as unknown;
      return data && typeof data === "object" && !Array.isArray(data) ? Object.fromEntries(Object.entries(data as Record<string, unknown>)
        .filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {};
    } catch { return {}; }
  }

  add(name: string, path: string): void {
    const all = { ...this.all(), [fold(name)]: path };
    mkdirSync(join(this.file, ".."), { recursive: true });
    writeFileSync(this.file, JSON.stringify(all, null, 2), { mode: 0o600 });
  }
}

/** Files found by file.find and downloads.recent, by short id. Only these ids open, and only inside the allowed roots. */
export class FileIndex {
  private readonly entries = new Map<string, string>();

  remember(path: string): string {
    for (const [id, known] of this.entries) if (known === path) return id;
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
    const id = [...randomBytes(6)].map((byte) => alphabet[byte % alphabet.length]).join("");
    this.entries.set(id, path);
    if (this.entries.size > 300) this.entries.delete(this.entries.keys().next().value!);
    return id;
  }

  get(id: string): string | undefined { return this.entries.get(id); }
}

/** Whether `path` (resolved, links followed) lies inside one of `roots`. */
export async function insideRoots(path: string, roots: readonly string[]): Promise<boolean> {
  let real: string;
  try { real = (await realpath(path)).toLowerCase(); } catch { return false; }
  for (const root of roots) {
    let base: string;
    try { base = realpathSync(root).toLowerCase().replace(/\\+$/, ""); } catch { continue; }
    if (real === base || real.startsWith(base + sep)) return true;
  }
  return false;
}

/** Files whose name has every word of the query, breadth first, never following links, within limits. */
export async function findFiles(roots: readonly { label: string; path: string }[], query: string, max = 5, budget = 6_000):
  Promise<{ label: string; path: string }[]> {
  const wanted = words(query);
  const found: { label: string; path: string }[] = [];
  let scanned = 0;
  for (const root of roots) {
    const queue: { path: string; depth: number }[] = [{ path: root.path, depth: 0 }];
    while (queue.length && found.length < max && scanned < budget) {
      const { path, depth } = queue.shift()!;
      let entries;
      try { entries = await readdir(path, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (++scanned > budget || found.length >= max) break;
        if (entry.isSymbolicLink() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const full = join(path, entry.name);
        if (entry.isDirectory()) { if (depth < 4) queue.push({ path: full, depth: depth + 1 }); continue; }
        if (!entry.isFile()) continue;
        const name = words(entry.name);
        if (wanted.every((word) => name.some((part) => part.includes(word)))) found.push({ label: root.label, path: full });
      }
    }
  }
  return found;
}

/** The newest files of a folder (not subfolders). */
export async function newestFiles(folder: string, max = 5): Promise<string[]> {
  let entries;
  try { entries = await readdir(folder, { withFileTypes: true }); } catch { return []; }
  const files = await Promise.all(entries.filter((entry) => entry.isFile() && !entry.name.startsWith(".")).slice(0, 2_000)
    .map(async (entry) => { const full = join(folder, entry.name); try { return { full, at: (await stat(full)).mtimeMs }; } catch { return undefined; } }));
  return files.filter((file) => !!file).sort((a, b) => b.at - a.at).slice(0, max).map(({ full }) => full);
}

export const openable = (path: string) => !blockedExtensions.has(extname(path).toLowerCase());
export const shortName = (path: string) => basename(path);
