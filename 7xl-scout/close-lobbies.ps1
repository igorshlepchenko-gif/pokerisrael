Add-Type -TypeDefinition @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public class CL {
 public delegate bool P(IntPtr h, IntPtr l);
 [DllImport("user32.dll")] public static extern bool EnumWindows(P p, IntPtr l);
 [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 public static int Run(uint target){ int n=0; IntPtr main=IntPtr.Zero; EnumWindows((h,l)=>{ uint pid; GetWindowThreadProcessId(h,out pid); if(pid==target && IsWindowVisible(h)){ var sb=new StringBuilder(256); GetWindowText(h,sb,256); string t=sb.ToString(); if(t=="7XL") main=h; else if(t!=""){ PostMessage(h,0x0010,IntPtr.Zero,IntPtr.Zero); n++; } } return true;}, IntPtr.Zero); if(main!=IntPtr.Zero) SetForegroundWindow(main); return n; }
}
"@
$p = Get-Process GGnet | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
"closed: " + [CL]::Run([uint32]$p.Id)
