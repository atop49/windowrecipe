// 录制增强 E2E 的系统级输入注入/窗口查询小工具（测试专用，不随产品分发）。
// 编译：csc /optimize+ /target:exe /out:<dir>\OsInput.exe tests\e2e\tools\OsInput.cs
using System;
using System.Runtime.InteropServices;
using System.Threading;

internal static class OsInput
{
    private const uint LEFT_DOWN = 0x0002;
    private const uint LEFT_UP = 0x0004;
    private const uint RIGHT_DOWN = 0x0008;
    private const uint RIGHT_UP = 0x0010;
    private const uint WHEEL = 0x0800;

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X, Y; }

    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);
    [DllImport("user32.dll")] private static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out RECT r);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr hwnd, out RECT r);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr hwnd, ref POINT p);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
[DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int cmd);

    private static int Num(string s) { return int.Parse(s); }
    private static void MoveTo(int x, int y) { SetCursorPos(x, y); Thread.Sleep(40); }
    private static void Key(byte vk, int holdMs)
    {
        keybd_event(vk, 0, 0, UIntPtr.Zero);
        Thread.Sleep(holdMs);
        keybd_event(vk, 0, 0x0002, UIntPtr.Zero);
    }

    public static int Main(string[] args)
    {
        SetProcessDPIAware();
        if (args.Length == 0) { Console.WriteLine("usage"); return 1; }
        try
        {
            switch (args[0])
            {
                case "pos":
                    MoveTo(Num(args[1]), Num(args[2]));
                    return 0;
                case "click":
                {
                    bool right = args.Length > 3 && args[3] == "right";
                    MoveTo(Num(args[1]), Num(args[2]));
                    Thread.Sleep(60);
                    mouse_event(right ? RIGHT_DOWN : LEFT_DOWN, 0, 0, 0, UIntPtr.Zero);
                    Thread.Sleep(60);
                    mouse_event(right ? RIGHT_UP : LEFT_UP, 0, 0, 0, UIntPtr.Zero);
                    return 0;
                }
                case "drag":
                {
                    int x1 = Num(args[1]), y1 = Num(args[2]), x2 = Num(args[3]), y2 = Num(args[4]);
                    int steps = args.Length > 5 ? Num(args[5]) : 12;
                    MoveTo(x1, y1);
                    Thread.Sleep(60);
                    mouse_event(LEFT_DOWN, 0, 0, 0, UIntPtr.Zero);
                    Thread.Sleep(80);
                    for (int i = 1; i <= steps; i++)
                    {
                        MoveTo(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps);
                        Thread.Sleep(15);
                    }
                    Thread.Sleep(80);
                    mouse_event(LEFT_UP, 0, 0, 0, UIntPtr.Zero);
                    return 0;
                }
                case "wheel":
                {
                    int x = Num(args[1]), y = Num(args[2]), delta = Num(args[3]), count = Num(args[4]);
                    int gap = args.Length > 5 ? Num(args[5]) : 70;
                    MoveTo(x, y);
                    for (int i = 0; i < count; i++)
                    {
                        mouse_event(WHEEL, 0, 0, delta, UIntPtr.Zero);
                        Thread.Sleep(gap);
                    }
                    return 0;
                }
                case "keys":
                {
                    int gap = args.Length > 2 ? Num(args[args.Length - 1]) : 120;
                    for (int i = 1; i < args.Length - 1; i++)
                    {
                        Key((byte)Num(args[i]), 35);
                        Thread.Sleep(gap);
                    }
                    return 0;
                }
    case "focus":
    {
    IntPtr h = new IntPtr(long.Parse(args[1]));
    ShowWindow(h, 9);
    // 模拟一次 Alt 轻按，绕过后台进程调用 SetForegroundWindow 时的前台锁限制（仅测试工具）。
    const byte VK_MENU = 0x12;
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    bool ok = SetForegroundWindow(h);
    keybd_event(0x12, 0, 0x0002, UIntPtr.Zero);
    if (!ok)
    {
    BringWindowToTop(h);
    ok = SetForegroundWindow(h);
    }
    return 0;
    }
                case "fg":
                    Console.WriteLine(GetForegroundWindow().ToInt64());
                    return 0;
                case "rect":
                {
                    IntPtr h = new IntPtr(long.Parse(args[1]));
                    RECT wr, cr;
                    GetWindowRect(h, out wr);
                    GetClientRect(h, out cr);
                    POINT origin = new POINT { X = 0, Y = 0 };
                    ClientToScreen(h, ref origin);
                    Console.WriteLine("{0},{1},{2},{3},{4},{5},{6},{7}",
                        wr.Left, wr.Top, wr.Right, wr.Bottom, cr.Right, cr.Bottom, origin.X, origin.Y);
                    return 0;
                }
                default:
                    Console.WriteLine("unknown command");
                    return 1;
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex.Message);
            return 2;
        }
    }
}
