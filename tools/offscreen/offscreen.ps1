# Runs a program on a hidden Windows desktop of its own, so its windows are never seen and never take the keyboard.
# Everything it starts lands there too. Not a Task View virtual desktop (a new window still comes up in front of the
# person there), and the desktop is never switched to. Waits for the program and ends with its exit code; anything it
# left running is stopped with it. Needs nothing but Windows and works in any project: copy this folder.
#
#   pwsh offscreen.ps1 <program> [arguments...]
#
# PowerShell takes apart an argument shaped like -name:value on the way in. A caller with such arguments puts the program
# and its arguments in OFFSCREEN_RUN instead, as a JSON list (offscreen.js does).
#
# The program finds OFFSCREEN_DESKTOP set to the desktop's name. Node scripts use offscreen.js instead of calling this.
# On that desktop there is no taskbar, no Explorer and no window composition (see README.md).
$ErrorActionPreference = 'Stop'
$run = @(if ($env:OFFSCREEN_RUN) { $env:OFFSCREEN_RUN | ConvertFrom-Json | ForEach-Object { $_ } } else { $args })
Remove-Item env:OFFSCREEN_RUN -ErrorAction SilentlyContinue
if (-not $run.Count) { Write-Error 'offscreen.ps1 <program> [arguments...]'; exit 2 }

Add-Type @'
using System; using System.ComponentModel; using System.Runtime.InteropServices; using System.Text;
public static class Offscreen {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct STARTUPINFO {
    public int cb; public string lpReserved, lpDesktop, lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)] struct BASIC { public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass; }
  [StructLayout(LayoutKind.Sequential)] struct IO { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct EXTENDED { public BASIC Basic; public IO Io; public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed; }
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateDesktopW(string name, string device, IntPtr devmode, int flags, uint access, IntPtr sa);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr sa, string name);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref EXTENDED info, int size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr t);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr p, uint code);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr p, out uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);

  static IntPtr Std(int which) { IntPtr h = GetStdHandle(which); if (h != IntPtr.Zero && h != (IntPtr)(-1)) SetHandleInformation(h, 1, 1); return h; }

  public static int Run(string desktop, string command, string cwd) {
    IntPtr d = CreateDesktopW(desktop, null, IntPtr.Zero, 0, 0x10000000 /* GENERIC_ALL */, IntPtr.Zero);
    if (d == IntPtr.Zero) throw new Win32Exception();
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    try {
      var limits = new EXTENDED();
      limits.Basic.LimitFlags = 0x2000 /* kill on close */ | 0x800 /* a program may start one outside, as without us */;
      if (!SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(EXTENDED)))) throw new Win32Exception();
      var si = new STARTUPINFO();
      si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
      si.lpDesktop = "winsta0\\" + desktop;
      si.dwFlags = 0x100; // use these handles
      si.hStdInput = Std(-10); si.hStdOutput = Std(-11); si.hStdError = Std(-12);
      PROCESS_INFORMATION pi;
      // Suspended until it is in the job, so nothing it starts can slip out. No console window.
      if (!CreateProcessW(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true, 0x4 | 0x08000000, IntPtr.Zero, cwd, ref si, out pi)) throw new Win32Exception();
      try {
        if (!AssignProcessToJobObject(job, pi.hProcess)) { var e = new Win32Exception(); TerminateProcess(pi.hProcess, 1); throw e; }
        ResumeThread(pi.hThread);
        WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
        uint code; GetExitCodeProcess(pi.hProcess, out code);
        return unchecked((int)code);
      } finally { CloseHandle(pi.hThread); CloseHandle(pi.hProcess); }
    } finally { CloseHandle(job); CloseDesktop(d); }
  }
}
'@

# One argument as Windows reads a command line: quoted, with the backslashes before a quote doubled.
function Quote([string]$a) {
    if ($a -ne '' -and $a -notmatch '[\s"]') { return $a }
    return '"' + (($a -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}

$desktop = "offscreen-$PID"
$env:OFFSCREEN_DESKTOP = $desktop
$command = ($run | ForEach-Object { Quote ([string]$_) }) -join ' '
exit [Offscreen]::Run($desktop, $command, (Get-Location).ProviderPath)
