# Eyes and hands of mini.mjs on the mini-VOID: reads one command per line and answers one line of JSON to each.
param([int]$id)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing @'
using System; using System.Diagnostics; using System.Drawing; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public class Mini {
  struct Rect { public int L, T, R, B; }
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr l);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(int flags, int x, int y, int data, IntPtr extra);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h, int how);
  static int app;
  public static void Start(int id) { SetProcessDPIAware(); app = id; }
  static IntPtr Find(string name) {
    var found = IntPtr.Zero;
    EnumWindows((h, l) => {
      int owner; GetWindowThreadProcessId(h, out owner);
      var title = new StringBuilder(99); GetWindowText(h, title, 99);
      if (owner == app && title.ToString() == name) found = h;
      return true;
    }, IntPtr.Zero);
    return found;
  }
  static string B(bool value) { return value ? "true" : "false"; }
  public static string Look() {
    IntPtr h = Find("mini-VOID"), main = Find("VOID"); Rect r = new Rect();
    if (h != IntPtr.Zero) GetWindowRect(h, out r);
    return String.Format("{{\"exists\":{0},\"visible\":{1},\"x\":{2},\"y\":{3},\"side\":{4},\"style\":{5},\"front\":{6},\"window\":{7}}}",
      B(h != IntPtr.Zero), B(h != IntPtr.Zero && IsWindowVisible(h)), r.L, r.T, r.R - r.L, h == IntPtr.Zero ? 0 : GetWindowLong(h, -20),
      B(h != IntPtr.Zero && GetForegroundWindow() == h), B(main != IntPtr.Zero && IsWindowVisible(main)));
  }
  public static void Show(int how) { ShowWindowAsync(Find("VOID"), how); }
  public static void Move(int x, int y) { SetCursorPos(x, y); mouse_event(1, 0, 0, 0, IntPtr.Zero); Thread.Sleep(150); }
  public static void Button(int flag) { mouse_event(flag, 0, 0, 0, IntPtr.Zero); Thread.Sleep(150); }
  public static void Shot(string file) {
    Rect r; GetWindowRect(Find("mini-VOID"), out r);
    using (var image = new Bitmap(r.R - r.L + 40, r.B - r.T + 40)) {
      using (var g = Graphics.FromImage(image)) g.CopyFromScreen(r.L - 20, r.T - 20, 0, 0, image.Size);
      image.Save(file);
    }
  }
}
'@
[Mini]::Start($id)
# VOID.exe and every process it started: seconds of CPU so far and private memory.
function Get-Cost {
  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId
  $tree = @($id)
  do { $before = $tree.Count; $tree = @($tree + ($all | Where-Object { $tree -contains $_.ParentProcessId }).ProcessId | Sort-Object -Unique) } while ($tree.Count -ne $before)
  $live = @(Get-Process -Id $tree -ErrorAction SilentlyContinue)
  $app = $live | Where-Object Id -eq $id
  @{ app = $app.CPU; appMB = [math]::Round($app.PrivateMemorySize64 / 1MB, 1); all = ($live | Measure-Object CPU -Sum).Sum; at = [Environment]::TickCount } | ConvertTo-Json -Compress
}
while ($line = [Console]::In.ReadLine()) {
  $word, $a, $b = $line -split ' ', 3
  switch ($word) {
    'look' { [Mini]::Look() }
    'move' { [Mini]::Move([int]$a, [int]$b); '{}' }
    'down' { [Mini]::Button(2); '{}' }
    'up' { [Mini]::Button(4); '{}' }
    'right' { [Mini]::Button(8); [Mini]::Button(16); '{}' }
    'shot' { [Mini]::Shot($a); '{}' }
    'minimize' { [Mini]::Show(6); '{}' }
    'restore' { [Mini]::Show(9); '{}' }
    'cost' { Get-Cost }
  }
}
