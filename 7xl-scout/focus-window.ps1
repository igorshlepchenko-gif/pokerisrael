param([string]$Title)
Add-Type -TypeDefinition @"
using System; using System.Text; using System.Runtime.InteropServices;
public class FW {
 public delegate bool P(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] public static extern bool EnumWindows(P p, IntPtr l);
 [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
 public static string Front(string title){ string r="none"; EnumWindows((h,l)=>{ var sb=new StringBuilder(256); GetWindowText(h,sb,256); if(sb.ToString()==title){ ShowWindow(h,9); SetForegroundWindow(h); r=h.ToString(); return false;} return true;}, IntPtr.Zero); return r; }
}
"@
[FW]::Front($Title)
