// WindowRecipe 性能/彩排用系统输入注入器（仅测试工具，不随安装包分发）。
// 编译：csc /optimize+ /target:exe /out:tests\perf-artifacts\InputInjector.exe tests\perf\InputInjector.cs
// 用法：
//   InputInjector.exe focus <hwnd>
//   InputInjector.exe clicks <timeline.txt> <gapMs> <x,y> [<x,y> ...]
//   InputInjector.exe keys <timeline.txt> <count> <gapMs>
//   InputInjector.exe hotkey <timeline.txt> <r|s|p> [delayMs]
// 时间戳统一为 UTC epoch 毫秒，与主进程 Date.now() / 文件 mtime 对齐。
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

internal static class InputInjector
{
    private const uint INPUT_MOUSE = 0;
    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const byte VK_CONTROL = 0x11;
    private const byte VK_MENU = 0x12;
    private const byte VK_SHIFT = 0x10;
    private const byte VK_R = 0x52;
    private const byte VK_S = 0x53;
    private const byte VK_P = 0x50;

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public INPUTUNION u;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    private static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    private static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    private static long EpochMs()
    {
        return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    }

    private static string Ms(long value)
    {
        return value.ToString(CultureInfo.InvariantCulture);
    }

    private static bool ForceForeground(IntPtr hwnd)
    {
        IntPtr fg = GetForegroundWindow();
        if (fg == hwnd) return true;
        uint pid;
        uint fgThread = GetWindowThreadProcessId(fg, out pid);
        uint curThread = GetCurrentThreadId();
        bool attached = false;
        if (fgThread != 0 && fgThread != curThread)
        {
            attached = AttachThreadInput(curThread, fgThread, true);
        }
        ShowWindow(hwnd, 9); // SW_RESTORE
        BringWindowToTop(hwnd);
        bool ok = SetForegroundWindow(hwnd);
        if (attached) AttachThreadInput(curThread, fgThread, false);
        Thread.Sleep(120);
        return ok || GetForegroundWindow() == hwnd;
    }

    private static void SendLeftClick()
    {
        INPUT[] inputs = new INPUT[2];
        inputs[0].type = INPUT_MOUSE;
        inputs[0].u.mi.dwFlags = MOUSEEVENTF_LEFTDOWN;
        inputs[1].type = INPUT_MOUSE;
        inputs[1].u.mi.dwFlags = MOUSEEVENTF_LEFTUP;
        int size = Marshal.SizeOf(typeof(INPUT));
        uint sent = SendInput((uint)inputs.Length, inputs, size);
        if (sent != (uint)inputs.Length)
        {
            throw new InvalidOperationException("SendInput failed: " + Marshal.GetLastWin32Error().ToString(CultureInfo.InvariantCulture));
        }
    }

    private static void TapKey(byte vk)
    {
        keybd_event(vk, 0, 0, UIntPtr.Zero);
        Thread.Sleep(12);
        keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        Thread.Sleep(12);
    }

    private static int Main(string[] args)
    {
        try { SetProcessDPIAware(); } catch { }
        if (args.Length < 2)
        {
            Console.Error.WriteLine("usage: focus <hwnd> | clicks <file> <gapMs> <x,y>... | keys <file> <count> <gapMs> | hotkey <file> <r|s|p> [delayMs]");
            return 2;
        }
        string mode = args[0];
        if (mode == "focus")
        {
            long raw;
            IntPtr hwnd;
            if (!long.TryParse(args[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out raw))
            {
                Console.Error.WriteLine("invalid hwnd");
                return 2;
            }
            hwnd = new IntPtr(raw);
            bool ok = ForceForeground(hwnd);
            IntPtr fg = GetForegroundWindow();
            Console.WriteLine("focus_ok=" + (ok ? "true" : "false") + " foreground=" + fg.ToInt64().ToString(CultureInfo.InvariantCulture));
            return ok ? 0 : 1;
        }
        if (mode == "clicks")
        {
            if (args.Length < 4)
            {
                Console.Error.WriteLine("clicks needs timeline, gap, and at least one point");
                return 2;
            }
            string file = args[1];
            int gap = int.Parse(args[2], CultureInfo.InvariantCulture);
            List<string> lines = new List<string>();
            long previous = 0;
            for (int i = 3; i < args.Length; i++)
            {
                string[] parts = args[i].Split(',');
                int x = int.Parse(parts[0], CultureInfo.InvariantCulture);
                int y = int.Parse(parts[1], CultureInfo.InvariantCulture);
                if (i > 3)
                {
                    long elapsed = EpochMs() - previous;
                    long wait = gap - elapsed;
                    if (wait > 0) Thread.Sleep((int)wait);
                }
                SetCursorPos(x, y);
                Thread.Sleep(12);
                long at = EpochMs();
                lines.Add("click," + (i - 3).ToString(CultureInfo.InvariantCulture) + "," + Ms(at) + "," + x.ToString(CultureInfo.InvariantCulture) + "," + y.ToString(CultureInfo.InvariantCulture));
                SendLeftClick();
                previous = at;
            }
            File.WriteAllLines(file, lines.ToArray());
            Console.WriteLine("clicks=" + (args.Length - 3).ToString(CultureInfo.InvariantCulture));
            return 0;
        }
        if (mode == "keys")
        {
            if (args.Length < 4)
            {
                Console.Error.WriteLine("keys needs timeline, count, gap");
                return 2;
            }
            string file = args[1];
            int count = int.Parse(args[2], CultureInfo.InvariantCulture);
            int gap = int.Parse(args[3], CultureInfo.InvariantCulture);
            List<string> lines = new List<string>();
            long previous = 0;
            for (int i = 0; i < count; i++)
            {
                if (i > 0)
                {
                    long elapsed = EpochMs() - previous;
                    long wait = gap - elapsed;
                    if (wait > 0) Thread.Sleep((int)wait);
                }
                long at = EpochMs();
                keybd_event(VK_SHIFT, 0, 0, UIntPtr.Zero);
                previous = at;
                lines.Add("key," + i.ToString(CultureInfo.InvariantCulture) + "," + Ms(at));
                Thread.Sleep(1);
                keybd_event(VK_SHIFT, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
            }
            File.WriteAllLines(file, lines.ToArray());
            Console.WriteLine("keys=" + count.ToString(CultureInfo.InvariantCulture));
            return 0;
        }
        if (mode == "hotkey")
        {
            if (args.Length < 3)
            {
                Console.Error.WriteLine("hotkey needs timeline and r|s|p");
                return 2;
            }
            string file = args[1];
            string combo = args[2].ToLowerInvariant();
            int delay = args.Length >= 4 ? int.Parse(args[3], CultureInfo.InvariantCulture) : 0;
            byte vk;
            if (combo == "r") vk = VK_R;
            else if (combo == "s") vk = VK_S;
            else if (combo == "p") vk = VK_P;
            else
            {
                Console.Error.WriteLine("unknown hotkey");
                return 2;
            }
            if (delay > 0) Thread.Sleep(delay);
            keybd_event(VK_CONTROL, 0, 0, UIntPtr.Zero);
            keybd_event(VK_MENU, 0, 0, UIntPtr.Zero);
            Thread.Sleep(15);
            long at = EpochMs();
            keybd_event(vk, 0, 0, UIntPtr.Zero);
            Thread.Sleep(25);
            keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
            keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
            keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
            File.WriteAllLines(file, new string[] { "hotkey," + combo + "," + Ms(at) });
            Console.WriteLine("hotkey=" + combo);
            return 0;
        }
        Console.Error.WriteLine("unknown mode: " + mode);
        return 2;
    }
}
