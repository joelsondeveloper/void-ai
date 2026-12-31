# Closes VOID's window (or the one whose title ends like this) as its X does, and says whether it is still on screen.
param([int]$id, [string]$title = "VOID")
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public class Win {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr l);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  public static bool Close(int id, string wanted) {
    var found = IntPtr.Zero;
    EnumWindows((h, l) => {
      int owner; GetWindowThreadProcessId(h, out owner);
      var title = new StringBuilder(99); GetWindowText(h, title, 99);
      if (owner == id && title.ToString().EndsWith(wanted) && IsWindowVisible(h)) found = h;
      return true;
    }, IntPtr.Zero);
    if (found == IntPtr.Zero) throw new Exception("no window");
    PostMessage(found, 16, IntPtr.Zero, IntPtr.Zero);
    Thread.Sleep(1500);
    return IsWindowVisible(found);
  }
}
'@
# An error alone would still leave with 0.
try { [Win]::Close($id, $title) } catch { [Console]::Error.WriteLine($_); exit 1 }
