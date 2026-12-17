// WindowRecipe UI Automation helper.
// Reads JSON-lines requests from stdin and writes one JSON-lines response per request.
// Commands: {"id":1,"cmd":"focus"} | {"id":2,"cmd":"elementAt","x":620,"y":310}
//           | {"id":3,"cmd":"capture","path":"C:\\...\\shot.png","x":0,"y":0,"width":2560,"height":1600}
// Never returns values for password fields.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;

internal static class UiaHelper
{
    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(POINT point);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 1 << 20 };

    private static int Main()
    {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { /* older Windows: continue */ }
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            Dictionary<string, object> request;
            try { request = Json.Deserialize<Dictionary<string, object>>(line); }
            catch { continue; }
            if (request == null) continue;
            object id;
            request.TryGetValue("id", out id);
            try
            {
                var cmd = Convert.ToString(request["cmd"], CultureInfo.InvariantCulture);
                object data;
                if (cmd == "focus") data = QueryFocus();
                else if (cmd == "elementAt")
                {
                    var x = Convert.ToInt32(request["x"], CultureInfo.InvariantCulture);
                    var y = Convert.ToInt32(request["y"], CultureInfo.InvariantCulture);
                    data = QueryAt(x, y);
                }
                else if (cmd == "capture")
                {
                    var path = Convert.ToString(request["path"], CultureInfo.InvariantCulture);
                    var x = Convert.ToInt32(request["x"], CultureInfo.InvariantCulture);
                    var y = Convert.ToInt32(request["y"], CultureInfo.InvariantCulture);
                    var width = Convert.ToInt32(request["width"], CultureInfo.InvariantCulture);
                    var height = Convert.ToInt32(request["height"], CultureInfo.InvariantCulture);
                    data = CaptureToFile(path, x, y, width, height);
                }
                else throw new ArgumentException("unknown command");
                Write(new Dictionary<string, object> { { "id", id }, { "ok", true }, { "data", data } });
            }
            catch (Exception ex)
            {
                Write(new Dictionary<string, object> { { "id", id }, { "ok", false }, { "error", ex.GetType().Name + ": " + ex.Message } });
            }
        }
        return 0;
    }

    private static void Write(object payload)
    {
        Console.Out.WriteLine(Json.Serialize(payload));
        Console.Out.Flush();
    }

    /// <summary>
    /// Native GDI screen capture (CopyFromScreen + PNG encode) into a file.
    /// Called from the main process only; the rectangle is in physical pixels and is
    /// clamped to the virtual screen so a 1 px DIP rounding overshoot cannot occur.
    /// Saved via a temp file + rename so readers never see a half-written PNG.
    /// </summary>
    private static Dictionary<string, object> CaptureToFile(string path, int x, int y, int width, int height)
    {
        if (string.IsNullOrEmpty(path)) throw new ArgumentException("capture path is empty");
        if (width <= 0 || height <= 0 || width > 8192 || height > 8192)
            throw new ArgumentException("capture rect is invalid");
        var screen = System.Windows.Forms.SystemInformation.VirtualScreen;
        var left = Math.Max(x, screen.Left);
        var top = Math.Max(y, screen.Top);
        var right = Math.Min((long)x + width, (long)screen.Left + screen.Width);
        var bottom = Math.Min((long)y + height, (long)screen.Top + screen.Height);
        if (right <= left || bottom <= top)
            throw new ArgumentException("capture rect is outside the virtual screen");
        var captureWidth = (int)(right - left);
        var captureHeight = (int)(bottom - top);
        var directory = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
        var temp = path + ".tmp-" + Guid.NewGuid().ToString("N");
        try
        {
            using (var bitmap = new System.Drawing.Bitmap(captureWidth, captureHeight, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
            {
                using (var graphics = System.Drawing.Graphics.FromImage(bitmap))
                {
                    graphics.CopyFromScreen(left, top, 0, 0, new System.Drawing.Size(captureWidth, captureHeight),
                        System.Drawing.CopyPixelOperation.SourceCopy);
                }
                bitmap.Save(temp, System.Drawing.Imaging.ImageFormat.Png);
            }
            if (File.Exists(path)) File.Delete(path);
            File.Move(temp, path);
        }
        finally
        {
            try { if (File.Exists(temp)) File.Delete(temp); } catch { }
        }
        return new Dictionary<string, object>
        {
            { "path", path },
            { "width", captureWidth },
            { "height", captureHeight },
            { "x", left },
            { "y", top }
        };
    }

    private static Dictionary<string, object> QueryFocus()
    {
        try
        {
            var element = AutomationElement.FocusedElement;
            return Describe(element);
        }
        catch
        {
            // Focus can disappear between events; fall back to foreground window only.
            return DescribeForegroundOnly();
        }
    }

    private static Dictionary<string, object> QueryAt(int x, int y)
    {
        try
        {
            var element = AutomationElement.FromPoint(new Point(x, y));
            return Describe(element);
        }
        catch
        {
            return DescribeForegroundOnly();
        }
    }

    private static Dictionary<string, object> DescribeForegroundOnly()
    {
        var hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero) return null;
        try
        {
            var window = AutomationElement.FromHandle(hwnd);
            return new Dictionary<string, object> { { "window", DescribeWindow(window) }, { "element", null } };
        }
        catch { return null; }
    }

    private static Dictionary<string, object> Describe(AutomationElement element)
    {
        if (element == null || element == AutomationElement.RootElement) return null;
        var window = element;
        try
        {
            var walker = TreeWalker.ControlViewWalker;
            var current = element;
            for (var i = 0; i < 40; i++)
            {
                var parent = walker.GetParent(current);
                if (parent == null || parent == AutomationElement.RootElement) break;
                current = parent;
            }
            window = current;
            // If the clicked element itself is a top-level window, window == element.
        }
        catch { window = element; }
        return new Dictionary<string, object>
        {
            { "window", DescribeWindow(window) },
            { "element", DescribeElement(element) }
        };
    }

    private static Dictionary<string, object> DescribeWindow(AutomationElement window)
    {
        if (window == null) return null;
        try
        {
            if (window == AutomationElement.RootElement) return null;
            var current = window.Current;
            var hwnd = current.NativeWindowHandle;
            var processId = current.ProcessId;
            var processName = "";
            try { processName = Process.GetProcessById(processId).ProcessName + ".exe"; } catch { }
            return new Dictionary<string, object>
            {
                { "handle", hwnd != 0 ? hwnd.ToString(CultureInfo.InvariantCulture) : null },
                { "title", current.Name ?? "" },
                { "processName", processName },
                { "processId", processId },
                { "rectPhysical", DescribeRect(current.BoundingRectangle) }
            };
        }
        catch { return null; }
    }

    private static Dictionary<string, object> DescribeRect(Rect rect)
    {
        if (rect.IsEmpty || double.IsInfinity(rect.Width) || double.IsInfinity(rect.Height) ||
            rect.Width <= 0 || rect.Height <= 0) return null;
        return new Dictionary<string, object>
        {
            { "x", Math.Round(rect.X) },
            { "y", Math.Round(rect.Y) },
            { "width", Math.Round(rect.Width) },
            { "height", Math.Round(rect.Height) }
        };
    }

    private static Dictionary<string, object> DescribeElement(AutomationElement element)
    {
        if (element == null) return null;
        try
        {
            var current = element.Current;
            var isPassword = current.IsPassword;
            var controlTypeName = (current.ControlType == null ? "" : current.ControlType.ProgrammaticName).Replace("ControlType.", "");
            var isEditable = false;
            var valueSupported = false;
            string value = null;
            try
            {
                object patternObject;
                if (element.TryGetCurrentPattern(ValuePattern.Pattern, out patternObject))
                {
                    var pattern = (ValuePattern)patternObject;
                    valueSupported = true;
                    isEditable = !pattern.Current.IsReadOnly;
                    if (!isPassword) value = pattern.Current.Value ?? "";
                }
            }
            catch { }
            // 现代 Windows 11 记事本的“文本编辑器”等文档控件只暴露 TextPattern，不暴露 ValuePattern。
            // 仅对明确非密码、启用的 Edit/Document 控件读取开头 5000 字符用于输入前后差分
            //（内容可编辑的 Group 控件不在此列，其 TextPattern 往往读不到正文，仍走 ASCII 兜底）。
            // 这仍然只在本机内存中比较，并且不改变“密码框绝不读取”的约束。
            if (!valueSupported && !isPassword && (controlTypeName == "Edit" || controlTypeName == "Document") &&
                current.IsEnabled && current.IsKeyboardFocusable)
            {
                try
                {
                    object textPatternObject;
                    if (element.TryGetCurrentPattern(TextPattern.Pattern, out textPatternObject))
                    {
                        var textPattern = (TextPattern)textPatternObject;
                        value = textPattern.DocumentRange.GetText(5000) ?? "";
                        isEditable = true;
                    }
                }
                catch { }
            }
            var name = current.Name ?? "";
            if (name.Length > 200) name = name.Substring(0, 200);
            var automationId = current.AutomationId ?? "";
            if (automationId.Length > 200) automationId = automationId.Substring(0, 200);
            if (value != null && value.Length > 5000) value = value.Substring(0, 5000);
            return new Dictionary<string, object>
            {
                { "name", name },
                { "controlType", controlTypeName },
                { "automationId", automationId },
                { "isPassword", isPassword },
                { "isEditable", isEditable },
                { "valueSupported", valueSupported },
                { "value", isPassword ? null : value },
                { "rectPhysical", DescribeRect(current.BoundingRectangle) }
            };
        }
        catch { return null; }
    }
}
