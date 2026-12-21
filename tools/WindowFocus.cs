// Tiny no-dependency Windows helper for the plugin's foreground detection & focus handoff.
// Build: %WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:exe /platform:x64 /optimize+ /out:dsh-window.exe WindowFocus.cs
// Commands:
//   foreground -> {"ok":true,"isDsh":bool}
//   focus      -> {"ok":true,"focused":bool}
// Identifies DSH via Chrome_WidgetWin class + owning executable name (resilient to
// theme plugins altering the window title), with a title suffix fallback.
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class WindowFocus
{
    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint ASFW_ANY = 0xFFFFFFFF;

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int count);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern bool BringWindowToTop(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindowAsync(IntPtr hwnd, int command);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    private static extern void SwitchToThisWindow(IntPtr hwnd, bool altTab);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

    [DllImport("user32.dll")]
    private static extern bool AllowSetForegroundWindow(uint dwProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageName(IntPtr hProcess, uint flags, StringBuilder exeName, ref int size);

    private static string GetProcessExeName(IntPtr hwnd)
    {
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        if (pid == 0) return string.Empty;
        IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (handle == IntPtr.Zero) return string.Empty;
        try
        {
            var sb = new StringBuilder(1024);
            int size = sb.Capacity;
            if (!QueryFullProcessImageName(handle, 0, sb, ref size) || size <= 0) return string.Empty;
            string full = sb.ToString(0, size);
            int slash = full.LastIndexOf('\\');
            return slash >= 0 ? full.Substring(slash + 1) : full;
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    private static bool IsDshWindow(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) return false;
        var cls = new StringBuilder(128);
        if (GetClassName(hwnd, cls, cls.Capacity) <= 0) return false;
        if (!cls.ToString().StartsWith("Chrome_WidgetWin", StringComparison.Ordinal)) return false;

        string exe = GetProcessExeName(hwnd);
        if (exe.Length > 0)
        {
            if (string.Equals(exe, "DshNotifyCard.exe", StringComparison.OrdinalIgnoreCase)) return false;
            if (string.Equals(exe, "DeepSeek Harness.exe", StringComparison.OrdinalIgnoreCase)
                || string.Equals(exe, "DeepSeek-Harness.exe", StringComparison.OrdinalIgnoreCase)
                || string.Equals(exe, "dsh-desktop.exe", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            return false;
        }

        // Fallback for restricted tokens where OpenProcess is denied.
        var title = new StringBuilder(512);
        if (GetWindowText(hwnd, title, title.Capacity) <= 0) return false;
        return title.ToString().EndsWith("DeepSeek Harness", StringComparison.Ordinal);
    }

    private static bool IsDshForeground()
    {
        return IsDshWindow(GetForegroundWindow());
    }

    private static IntPtr FindDshWindow()
    {
        IntPtr best = IntPtr.Zero;
        EnumWindows((hwnd, ignored) =>
        {
            if (!IsDshWindow(hwnd)) return true;
            best = hwnd;
            // Prefer the visible main window if a hidden helper also matches.
            return !IsWindowVisible(hwnd);
        }, IntPtr.Zero);
        return best;
    }

    private static bool TryFocus()
    {
        if (IsDshForeground()) return true;
        IntPtr target = FindDshWindow();
        if (target == IntPtr.Zero) return false;
        try
        {
            AllowSetForegroundWindow(ASFW_ANY);
            IntPtr foreground = GetForegroundWindow();
            uint ignored;
            uint foregroundThread = foreground == IntPtr.Zero ? 0 : GetWindowThreadProcessId(foreground, out ignored);
            uint currentThread = GetCurrentThreadId();
            bool attached = foregroundThread != 0 && foregroundThread != currentThread && AttachThreadInput(currentThread, foregroundThread, true);
            try
            {
                ShowWindowAsync(target, IsIconic(target) ? 9 : 5);
                BringWindowToTop(target);
                SetForegroundWindow(target);
                if (!IsDshForeground()) SwitchToThisWindow(target, true);
            }
            finally
            {
                if (attached) AttachThreadInput(currentThread, foregroundThread, false);
            }
            Thread.Sleep(60);
        }
        catch { /* report the observed result below */ }
        return IsDshForeground();
    }

    private static int Main(string[] args)
    {
        string command = args.Length == 0 ? "foreground" : args[0].ToLowerInvariant();
        if (command == "foreground")
        {
            Console.WriteLine("{\"ok\":true,\"isDsh\":" + (IsDshForeground() ? "true" : "false") + "}");
            return 0;
        }
        if (command == "focus")
        {
            bool focused = TryFocus();
            Console.WriteLine("{\"ok\":true,\"focused\":" + (focused ? "true" : "false") + "}");
            return focused ? 0 : 2;
        }
        Console.Error.WriteLine("usage: dsh-window.exe foreground|focus");
        return 64;
    }
}
