// 해밀 프런트 화면 — HaemilViewer.exe (Windows 단일 실행 파일, .NET Framework 4.x)
//
// 프런트 PC 에서 이 프로그램 하나만 켜 두면, 두 개의 창을 StayOps 서버로 올려 줍니다.
//   1번 창(SMP 객실 현황판)  →  https://stayops.193-123-164-212.sslip.io/front-viewer/
//   2번 창(JWC CMS 6-3F 밝히는 CCTV) →  https://stayops.193-123-164-212.sslip.io/cctv/bright/   (보기 전용)
//
// 원칙
//  · 프런트 PC 는 **나가는 연결(아웃바운드 WSS)** 하나만 엽니다 — 공유기·방화벽 설정을 건드리지 않습니다.
//  · cloudflared 같은 임시 터널·문자(SOLAPI) 발송은 쓰지 않습니다. 주소는 haemil 고정 주소입니다.
//  · 1번 창만 터치·클릭을 받습니다. 2번 창(CCTV)은 보기 전용입니다(서버도 403 으로 막습니다).
//  · 2번 창은 **온디맨드** — 서버가 { "type":"watch", "slot":"cctv", "active":true } 를 내려 줄 때만
//    찍어서 보냅니다. 보는 사람이 없으면(active:false) 화면은 대기(0fps)입니다.
//  · SMP(객실 현황판)가 관리자 권한으로 떠 있어도 입력이 닿도록 이 프로그램도 관리자 권한으로 뜹니다
//    (app.manifest 의 requireAdministrator — UIPI 차단 방지).
//  · 외부 라이브러리 없음: .NET Framework 기본 기능(ClientWebSocket·GDI+)만 씁니다.
//
// 빌드
//   csc.exe /target:winexe /out:HaemilViewer.exe /win32manifest:app.manifest HaemilViewer.cs
//   (/r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll)
//   GitHub Actions(.github/workflows/front-viewer-exe.yml)가 windows-latest 에서 자동으로 빌드합니다.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

// ============================================================================
// 1. 아주 작은 JSON (외부 라이브러리 없이 읽고 쓰기)
// ============================================================================
internal static class Json
{
    public static object Parse(string text)
    {
        int i = 0;
        object value = ReadValue(text, ref i);
        SkipWs(text, ref i);
        return value;
    }

    private static void SkipWs(string s, ref int i)
    {
        while (i < s.Length)
        {
            char c = s[i];
            if (c == ' ' || c == '\t' || c == '\r' || c == '\n') { i++; continue; }
            break;
        }
    }

    private static void Expect(string s, ref int i, string word)
    {
        if (i + word.Length > s.Length) throw new FormatException("JSON 이 짧습니다.");
        for (int k = 0; k < word.Length; k++)
        {
            if (s[i + k] != word[k]) throw new FormatException("JSON: " + word + " 기대");
        }
        i += word.Length;
    }

    private static object ReadValue(string s, ref int i)
    {
        SkipWs(s, ref i);
        if (i >= s.Length) throw new FormatException("JSON 이 일찍 끝났습니다.");
        char c = s[i];
        if (c == '{') return ReadObject(s, ref i);
        if (c == '[') return ReadArray(s, ref i);
        if (c == '"') return ReadString(s, ref i);
        if (c == 't') { Expect(s, ref i, "true"); return true; }
        if (c == 'f') { Expect(s, ref i, "false"); return false; }
        if (c == 'n') { Expect(s, ref i, "null"); return null; }
        return ReadNumber(s, ref i);
    }

    private static Dictionary<string, object> ReadObject(string s, ref int i)
    {
        Dictionary<string, object> map = new Dictionary<string, object>();
        i++; // {
        SkipWs(s, ref i);
        if (i < s.Length && s[i] == '}') { i++; return map; }
        for (;;)
        {
            SkipWs(s, ref i);
            string key = ReadString(s, ref i);
            SkipWs(s, ref i);
            if (i >= s.Length || s[i] != ':') throw new FormatException("JSON: ':' 기대");
            i++;
            map[key] = ReadValue(s, ref i);
            SkipWs(s, ref i);
            if (i >= s.Length) throw new FormatException("JSON 이 일찍 끝났습니다.");
            if (s[i] == ',') { i++; continue; }
            if (s[i] == '}') { i++; return map; }
            throw new FormatException("JSON: ',' 또는 '}' 기대");
        }
    }

    private static List<object> ReadArray(string s, ref int i)
    {
        List<object> list = new List<object>();
        i++; // [
        SkipWs(s, ref i);
        if (i < s.Length && s[i] == ']') { i++; return list; }
        for (;;)
        {
            list.Add(ReadValue(s, ref i));
            SkipWs(s, ref i);
            if (i >= s.Length) throw new FormatException("JSON 이 일찍 끝났습니다.");
            if (s[i] == ',') { i++; continue; }
            if (s[i] == ']') { i++; return list; }
            throw new FormatException("JSON: ',' 또는 ']' 기대");
        }
    }

    private static string ReadString(string s, ref int i)
    {
        if (i >= s.Length || s[i] != '"') throw new FormatException("JSON: 문자열 기대");
        i++;
        StringBuilder sb = new StringBuilder();
        while (i < s.Length)
        {
            char c = s[i];
            i++;
            if (c == '"') return sb.ToString();
            if (c != '\\') { sb.Append(c); continue; }
            if (i >= s.Length) break;
            char e = s[i];
            i++;
            if (e == '"') sb.Append('"');
            else if (e == '\\') sb.Append('\\');
            else if (e == '/') sb.Append('/');
            else if (e == 'b') sb.Append('\b');
            else if (e == 'f') sb.Append('\f');
            else if (e == 'n') sb.Append('\n');
            else if (e == 'r') sb.Append('\r');
            else if (e == 't') sb.Append('\t');
            else if (e == 'u')
            {
                if (i + 4 <= s.Length)
                {
                    int code = 0;
                    if (int.TryParse(s.Substring(i, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out code))
                    {
                        sb.Append((char)code);
                    }
                    i += 4;
                }
            }
            else sb.Append(e);
        }
        throw new FormatException("JSON: 문자열이 닫히지 않았습니다.");
    }

    private static object ReadNumber(string s, ref int i)
    {
        int start = i;
        while (i < s.Length)
        {
            char c = s[i];
            bool ok = (c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E';
            if (!ok) break;
            i++;
        }
        if (i == start) throw new FormatException("JSON: 값을 읽지 못했습니다.");
        string text = s.Substring(start, i - start);
        double d;
        if (double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out d)) return d;
        throw new FormatException("JSON: 숫자가 아닙니다 — " + text);
    }

    // ---- JSON 쓰기 -------------------------------------------------------
    public static string Quote(string value)
    {
        if (value == null) return "null";
        StringBuilder sb = new StringBuilder(value.Length + 2);
        sb.Append('"');
        for (int i = 0; i < value.Length; i++)
        {
            char c = value[i];
            if (c == '"') sb.Append("\\\"");
            else if (c == '\\') sb.Append("\\\\");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\t') sb.Append("\\t");
            else if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
            else sb.Append(c);
        }
        sb.Append('"');
        return sb.ToString();
    }

    // ---- 읽기 도우미 -----------------------------------------------------
    public static string GetString(Dictionary<string, object> map, string key)
    {
        object v;
        if (map == null || !map.TryGetValue(key, out v) || v == null) return null;
        string s = v as string;
        if (s != null) return s;
        return Convert.ToString(v, CultureInfo.InvariantCulture);
    }

    public static double GetNumber(Dictionary<string, object> map, string key, double fallback)
    {
        object v;
        if (map == null || !map.TryGetValue(key, out v) || v == null) return fallback;
        if (v is double) return (double)v;
        string s = v as string;
        double d;
        if (s != null && double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out d)) return d;
        return fallback;
    }

    public static Dictionary<string, object> GetObject(Dictionary<string, object> map, params string[] path)
    {
        Dictionary<string, object> cur = map;
        for (int i = 0; i < path.Length; i++)
        {
            if (cur == null) return null;
            object v;
            if (!cur.TryGetValue(path[i], out v)) return null;
            cur = v as Dictionary<string, object>;
        }
        return cur;
    }
}

// JSON 객체를 순서대로 만든다(프레임 JSON 이 커서 문자열 더하기보다 빠르다).
internal sealed class JsonBuilder
{
    private readonly StringBuilder _sb = new StringBuilder(1024);
    private bool _first = true;
    private bool _closed;

    public JsonBuilder() { _sb.Append('{'); }

    // 키를 쓰고 값 자리를 연다 — 첫 키가 아니면 쉼표를 먼저 넣는다.
    private void Key(string key)
    {
        if (_closed) throw new InvalidOperationException("이미 닫힌 JSON 입니다.");
        if (!_first) _sb.Append(',');
        _first = false;
        _sb.Append(Json.Quote(key)).Append(':');
    }

    public JsonBuilder Str(string key, string value)
    {
        Key(key);
        _sb.Append(Json.Quote(value));
        return this;
    }

    public JsonBuilder Num(string key, double value)
    {
        Key(key);
        _sb.Append(value.ToString("0.###", CultureInfo.InvariantCulture));
        return this;
    }

    public JsonBuilder Int(string key, long value)
    {
        Key(key);
        _sb.Append(value.ToString(CultureInfo.InvariantCulture));
        return this;
    }

    public JsonBuilder Bool(string key, bool value)
    {
        Key(key);
        _sb.Append(value ? "true" : "false");
        return this;
    }

    public JsonBuilder Null(string key)
    {
        Key(key);
        _sb.Append("null");
        return this;
    }

    // 이미 JSON 으로 만든 문자열(중첩 객체)을 그대로 넣는다.
    public JsonBuilder Raw(string key, string raw)
    {
        Key(key);
        _sb.Append(raw == null ? "null" : raw);
        return this;
    }

    public override string ToString()
    {
        if (!_closed) { _sb.Append('}'); _closed = true; }
        return _sb.ToString();
    }
}

// ============================================================================
// 2. 설정 — viewer.json (서버 주소·토큰·두 창의 크기/품질)
// ============================================================================
internal sealed class SlotConfig
{
    public string TitleMatch = "";
    public int Width = 640;
    public int Height = 360;
    public int MaxFps = 4;
    public int Quality = 60;

    public SlotConfig() { }

    public SlotConfig(string titleMatch, int width, int height, int maxFps, int quality)
    {
        TitleMatch = titleMatch;
        Width = width;
        Height = height;
        MaxFps = maxFps;
        Quality = quality;
    }

    // 초당 프레임 → 캡처 간격(ms). 80ms(12.5fps) 보다 촘촘히는 잡지 않는다.
    public int MinIntervalMs
    {
        get
        {
            int fps = MaxFps < 1 ? 1 : MaxFps;
            int ms = 1000 / fps;
            return ms < 80 ? 80 : ms;
        }
    }

    public string ToJson()
    {
        return "{ \"titleMatch\": " + Json.Quote(TitleMatch)
            + ", \"width\": " + Width.ToString(CultureInfo.InvariantCulture)
            + ", \"height\": " + Height.ToString(CultureInfo.InvariantCulture)
            + ", \"maxFps\": " + MaxFps.ToString(CultureInfo.InvariantCulture)
            + ", \"quality\": " + Quality.ToString(CultureInfo.InvariantCulture) + " }";
    }
}

internal sealed class AppConfig
{
    public const string DefaultServerUrl = "wss://stayops.193-123-164-212.sslip.io/api/front-viewer/ws";

    public string ServerWsUrl;
    public string Token;
    public SlotConfig Smp;
    public SlotConfig Cctv;
    // 화면이 멈춰 있어도 이 간격마다 한 장은 보낸다(연결이 살아 있음을 화면에 보여 준다).
    public int ForceEveryMs;

    public AppConfig()
    {
        ServerWsUrl = DefaultServerUrl;
        Token = "";
        // 1번 창(SMP)은 창 전체를 줄이지 않고 16개 객실 타일만 잘라 고화질로 보낸다 —
        // 이 Width/Height 는 상태 표시용으로만 쓰고, 캡처 크기는 잘린 원본 해상도(최대 폭 1600)가 정한다.
        Smp = new SlotConfig("SMP", 720, 450, 4, 62);
        Cctv = new SlotConfig("6-3F", 640, 360, 3, 56);
        ForceEveryMs = 2500;
    }

    public static AppConfig Load(string dir)
    {
        AppConfig cfg = new AppConfig();
        string file = Path.Combine(dir, "viewer.json");
        try
        {
            if (File.Exists(file))
            {
                Dictionary<string, object> root = Json.Parse(File.ReadAllText(file)) as Dictionary<string, object>;
                if (root != null)
                {
                    string url = Json.GetString(root, "serverWsUrl");
                    if (!string.IsNullOrEmpty(url)) cfg.ServerWsUrl = url.Trim();
                    string token = Json.GetString(root, "token");
                    if (token != null) cfg.Token = token.Trim();
                    double force = Json.GetNumber(root, "forceEveryMs", cfg.ForceEveryMs);
                    if (force >= 500) cfg.ForceEveryMs = (int)force;
                    ApplySlot(cfg.Smp, Json.GetObject(root, "slots", "smp"));
                    ApplySlot(cfg.Cctv, Json.GetObject(root, "slots", "cctv"));
                }
            }
            else
            {
                cfg.Save(dir);
            }
        }
        catch (Exception)
        {
            // 설정 파일이 깨졌어도 기본값으로 뜬다(창 선택은 window.json 에 따로 있다).
        }
        // 환경변수가 있으면 그쪽을 먼저 믿는다(여러 대를 같은 파일로 돌릴 때).
        string envUrl = Environment.GetEnvironmentVariable("STAYOPS_SERVER_WS_URL");
        string envToken = Environment.GetEnvironmentVariable("STAYOPS_FRONT_VIEWER_TOKEN");
        if (!string.IsNullOrEmpty(envUrl)) cfg.ServerWsUrl = envUrl.Trim();
        if (!string.IsNullOrEmpty(envToken)) cfg.Token = envToken.Trim();
        return cfg;
    }

    public static void ApplySlot(SlotConfig slot, Dictionary<string, object> map)
    {
        if (slot == null || map == null) return;
        string match = Json.GetString(map, "titleMatch");
        if (!string.IsNullOrEmpty(match)) slot.TitleMatch = match;
        double w = Json.GetNumber(map, "width", slot.Width);
        double h = Json.GetNumber(map, "height", slot.Height);
        double fps = Json.GetNumber(map, "maxFps", slot.MaxFps);
        double q = Json.GetNumber(map, "quality", slot.Quality);
        if (w >= 160 && w <= 2560) slot.Width = (int)w;
        if (h >= 120 && h <= 1440) slot.Height = (int)h;
        if (fps >= 1 && fps <= 12) slot.MaxFps = (int)fps;
        if (q >= 20 && q <= 95) slot.Quality = (int)q;
    }

    public void Save(string dir)
    {
        StringBuilder sb = new StringBuilder();
        sb.AppendLine("{");
        sb.AppendLine("  \"serverWsUrl\": " + Json.Quote(ServerWsUrl) + ",");
        sb.AppendLine("  \"token\": " + Json.Quote(Token) + ",");
        sb.AppendLine("  \"forceEveryMs\": " + ForceEveryMs.ToString(CultureInfo.InvariantCulture) + ",");
        sb.AppendLine("  \"slots\": {");
        sb.AppendLine("    \"smp\": " + Smp.ToJson() + ",");
        sb.AppendLine("    \"cctv\": " + Cctv.ToJson());
        sb.AppendLine("  }");
        sb.AppendLine("}");
        try
        {
            File.WriteAllText(Path.Combine(dir, "viewer.json"), sb.ToString(), new UTF8Encoding(false));
        }
        catch (Exception)
        {
            // 저장 실패는 치명적이지 않다(다음에 다시 저장).
        }
    }
}

// ============================================================================
// 3. 고른 창 기억 — window.json (예전 파일이 있으면 그대로 승계한다)
// ============================================================================
internal sealed class WindowStore
{
    private readonly string _path;
    private readonly Dictionary<string, Dictionary<string, object>> _bySlot =
        new Dictionary<string, Dictionary<string, object>>();

    public WindowStore(string dir)
    {
        _path = Path.Combine(dir, "window.json");
        Load();
    }

    private void Load()
    {
        try
        {
            if (!File.Exists(_path)) return;
            Dictionary<string, object> root = Json.Parse(File.ReadAllText(_path)) as Dictionary<string, object>;
            if (root == null) return;
            string[] slots = new string[] { "smp", "cctv" };
            for (int i = 0; i < slots.Length; i++)
            {
                string slot = slots[i];
                Dictionary<string, object> one = Json.GetObject(root, slot);
                if (one != null) { _bySlot[slot] = one; continue; }
                // 옛 형식 승계: { "smpTitle": "…", "cctvTitle": "…" } 또는 { "smp": "창 제목" }
                object legacy;
                if (root.TryGetValue(slot + "Title", out legacy) && legacy is string)
                {
                    Dictionary<string, object> map = new Dictionary<string, object>();
                    map["title"] = legacy;
                    _bySlot[slot] = map;
                }
                else if (root.TryGetValue(slot, out legacy) && legacy is string)
                {
                    Dictionary<string, object> map = new Dictionary<string, object>();
                    map["title"] = legacy;
                    _bySlot[slot] = map;
                }
            }
        }
        catch (Exception)
        {
            // 깨진 파일은 무시 — 다시 고르면 된다.
        }
    }

    public string TitleOf(string slot)
    {
        Dictionary<string, object> one;
        if (!_bySlot.TryGetValue(slot, out one)) return null;
        return Json.GetString(one, "title");
    }

    public void Save(string slot, string title, string process)
    {
        Dictionary<string, object> one = new Dictionary<string, object>();
        one["title"] = title;
        one["process"] = process;
        one["savedAt"] = DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture);
        _bySlot[slot] = one;
        StringBuilder sb = new StringBuilder();
        sb.AppendLine("{");
        sb.AppendLine("  \"smp\": " + OneJson("smp") + ",");
        sb.AppendLine("  \"cctv\": " + OneJson("cctv"));
        sb.AppendLine("}");
        try
        {
            File.WriteAllText(_path, sb.ToString(), new UTF8Encoding(false));
        }
        catch (Exception)
        {
            // 저장 실패는 치명적이지 않다.
        }
    }

    private string OneJson(string slot)
    {
        Dictionary<string, object> one;
        if (!_bySlot.TryGetValue(slot, out one)) return "null";
        return "{ \"title\": " + Json.Quote(Json.GetString(one, "title"))
            + ", \"process\": " + Json.Quote(Json.GetString(one, "process"))
            + ", \"savedAt\": " + Json.Quote(Json.GetString(one, "savedAt")) + " }";
    }
}

// ============================================================================
// 4. Win32 — 창 찾기·캡처·입력
// ============================================================================
internal sealed class WindowInfo
{
    public IntPtr Handle;
    public string Title = "";
    public string Process = "";
    public uint Pid;

    public string Describe()
    {
        string proc = string.IsNullOrEmpty(Process) ? "" : "  [" + Process + "]";
        return Title + proc;
    }
}

internal static class Win32
{
    public const uint WM_MOUSEMOVE = 0x0200;
    public const uint WM_LBUTTONDOWN = 0x0201;
    public const uint WM_LBUTTONUP = 0x0202;
    public const uint WM_LBUTTONDBLCLK = 0x0203;
    public const uint WM_MOUSEWHEEL = 0x020A;
    public const uint WM_KEYDOWN = 0x0100;
    public const uint WM_KEYUP = 0x0101;
    public const uint WM_CHAR = 0x0102;
    public const uint PW_RENDERFULLCONTENT = 0x00000002;
    public const uint SRCCOPY = 0x00CC0020;

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT
    {
        public int X;
        public int Y;
    }

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")]
    public static extern bool GetClientRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool IsZoomed(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")]
    public static extern IntPtr GetWindowDC(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern int ReleaseDC(IntPtr hWnd, IntPtr hdc);
    [DllImport("user32.dll")]
    public static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("gdi32.dll")]
    public static extern bool BitBlt(IntPtr dest, int x, int y, int width, int height,
        IntPtr src, int srcX, int srcY, uint rop);

    public static string TitleOf(IntPtr hWnd)
    {
        int len = GetWindowTextLength(hWnd);
        if (len <= 0) return "";
        StringBuilder sb = new StringBuilder(len + 2);
        GetWindowText(hWnd, sb, sb.Capacity);
        return sb.ToString().Trim();
    }

    public static string ProcessNameOf(uint pid)
    {
        try
        {
            Process p = Process.GetProcessById((int)pid);
            return p.ProcessName;
        }
        catch (Exception)
        {
            return "";
        }
    }

    // 화면에 떠 있는, 제목이 있는 창 목록(우리 프로그램 창은 뺀다).
    public static List<WindowInfo> ListTopWindows(string excludeTitle)
    {
        List<WindowInfo> list = new List<WindowInfo>();
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            if (!IsWindowVisible(hWnd)) return true;
            string title = TitleOf(hWnd);
            if (title.Length == 0) return true;
            if (excludeTitle != null && string.Equals(title, excludeTitle, StringComparison.Ordinal)) return true;
            uint pid = 0;
            GetWindowThreadProcessId(hWnd, out pid);
            WindowInfo info = new WindowInfo();
            info.Handle = hWnd;
            info.Title = title;
            info.Process = ProcessNameOf(pid);
            info.Pid = pid;
            list.Add(info);
            return true;
        }, IntPtr.Zero);
        return list;
    }

    // 저장해 둔 제목 → 같은 제목 → 제목 일부 → 기본 키워드 순서로 창을 다시 찾는다.
    public static WindowInfo Resolve(string savedTitle, string keyword)
    {
        List<WindowInfo> all = ListTopWindows(null);
        if (!string.IsNullOrEmpty(savedTitle))
        {
            for (int i = 0; i < all.Count; i++)
            {
                if (string.Equals(all[i].Title, savedTitle, StringComparison.OrdinalIgnoreCase)) return all[i];
            }
            for (int i = 0; i < all.Count; i++)
            {
                if (all[i].Title.IndexOf(savedTitle, StringComparison.OrdinalIgnoreCase) >= 0) return all[i];
            }
        }
        if (!string.IsNullOrEmpty(keyword))
        {
            for (int i = 0; i < all.Count; i++)
            {
                if (all[i].Title.IndexOf(keyword, StringComparison.OrdinalIgnoreCase) >= 0) return all[i];
            }
        }
        return null;
    }
}

// ============================================================================
// 5. 화면 캡처 — 창 그림 → JPEG
//    2번 창(CCTV)은 창 전체를 목표 크기(640×360) 안에 맞춰 줄이고,
//    1번 창(SMP)은 창 전체를 줄이지 않고 16개 객실 타일 구역만 먼저 잘라 낸다(고화질).
// ============================================================================
internal static class ScreenCapture
{
    private const int SIG_W = 24;
    private const int SIG_H = 14;

    // ---- 1번 창(SMP) 크롭 기준 (원본 창 기준 0~1 비율) ----------------------
    //  프런트 화면 사진 실측: 가로 12.6%~96.4%, 세로 10.0%~55.8%.
    //  왼쪽 시계·객실상태·집계표, 위 툴바, 오른쪽 좁은 메뉴바, 아래 빈 여백을 잘라 낸다.
    //  stayops/public/front-viewer/index.html 의 CROP_X·CROP_Y·CROP_W·CROP_H 와 같은 값이어야
    //  터치 좌표 역보정(원본 창 0~1)이 PC 창 위치와 정확히 맞는다.
    public const double SMP_CROP_X = 0.126;
    public const double SMP_CROP_Y = 0.100;
    public const double SMP_CROP_W = 0.838;
    public const double SMP_CROP_H = 0.458;
    // 잘라 낸 폭이 이 값을 넘을 때만 이 폭으로 줄인다 — 그 이하(1440px 등)는 원본 해상도 그대로.
    public const int SMP_MAX_WIDTH = 1600;
    // 1번 창은 글자가 작아 720px 로 줄이면 뭉개진다 — 고화질(85)로 보낸다.
    public const int SMP_QUALITY = 85;

    // 창을 잡아 **원본 크기 그대로** 돌려준다(없으면 null).
    //  · PrintWindow(PW_RENDERFULLCONTENT) 로 뒤에 가려진 창도 잡는다.
    //  · 실패하면 창 DC 에서 BitBlt 로 한 번 더 시도한다(GPU 가속 창 대비).
    private static Bitmap Grab(IntPtr hWnd)
    {
        Win32.RECT rect;
        if (!Win32.GetWindowRect(hWnd, out rect)) return null;
        int sw = rect.Right - rect.Left;
        int sh = rect.Bottom - rect.Top;
        if (sw < 16 || sh < 16) return null;

        Bitmap src = new Bitmap(sw, sh, PixelFormat.Format24bppRgb);
        bool ok = false;
        try
        {
            using (Graphics g = Graphics.FromImage(src))
            {
                IntPtr hdc = g.GetHdc();
                try { ok = Win32.PrintWindow(hWnd, hdc, Win32.PW_RENDERFULLCONTENT); }
                finally { g.ReleaseHdc(hdc); }
            }
            if (!ok)
            {
                using (Graphics g = Graphics.FromImage(src))
                {
                    IntPtr dst = g.GetHdc();
                    IntPtr srcDc = Win32.GetWindowDC(hWnd);
                    try { ok = Win32.BitBlt(dst, 0, 0, sw, sh, srcDc, 0, 0, Win32.SRCCOPY); }
                    finally
                    {
                        Win32.ReleaseDC(hWnd, srcDc);
                        g.ReleaseHdc(dst);
                    }
                }
            }
            if (!ok)
            {
                src.Dispose();
                return null;
            }
            return src;
        }
        catch (Exception)
        {
            src.Dispose();
            return null;
        }
    }

    // 창 전체를 목표 크기 안에 맞춰 줄인 Bitmap 을 돌려준다(2번 창 CCTV 용).
    public static Bitmap Scaled(IntPtr hWnd, int targetW, int targetH)
    {
        Bitmap src = Grab(hWnd);
        if (src == null) return null;
        try
        {
            int sw = src.Width;
            int sh = src.Height;
            int tw = Math.Max(160, targetW);
            int th = Math.Max(120, targetH);
            double scale = Math.Min((double)tw / sw, (double)th / sh);
            int dw = (int)Math.Round(sw * scale);
            int dh = (int)Math.Round(sh * scale);
            if (dw < 2) dw = 2;
            if (dh < 2) dh = 2;

            Bitmap dstBmp = new Bitmap(dw, dh, PixelFormat.Format24bppRgb);
            try
            {
                using (Graphics g2 = Graphics.FromImage(dstBmp))
                {
                    g2.InterpolationMode = InterpolationMode.HighQualityBilinear;
                    g2.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g2.DrawImage(src, new Rectangle(0, 0, dw, dh));
                }
            }
            catch (Exception)
            {
                dstBmp.Dispose();
                return null;
            }
            return dstBmp;
        }
        finally
        {
            src.Dispose();
        }
    }

    // 원본 창에서 크롭 구역만 잘라 낸 Bitmap 을 돌려준다(1번 창 SMP 용).
    //  · 잘라 낸 폭이 maxWidth 이하면 **원본 해상도 그대로** 둔다 — 줄이지도 늘리지도 않는다.
    //  · 그보다 넓을 때만 최대 폭(maxWidth)으로 줄인다(비율 유지).
    public static Bitmap Cropped(IntPtr hWnd, double nx, double ny, double nw, double nh, int maxWidth)
    {
        Bitmap src = Grab(hWnd);
        if (src == null) return null;
        try
        {
            int x = (int)Math.Round(nx * src.Width);
            int y = (int)Math.Round(ny * src.Height);
            int w = (int)Math.Round(nw * src.Width);
            int h = (int)Math.Round(nh * src.Height);
            if (x < 0) x = 0;
            if (y < 0) y = 0;
            if (x + w > src.Width) w = src.Width - x;
            if (y + h > src.Height) h = src.Height - y;
            if (w < 8 || h < 8) return null;

            Bitmap cut = null;
            try
            {
                // 확대·축소가 아니라 잘라 내기만 하므로 Clone 이 픽셀 그대로 가장 정확하다.
                cut = src.Clone(new Rectangle(x, y, w, h), PixelFormat.Format24bppRgb);
            }
            catch (Exception)
            {
                if (cut != null) cut.Dispose();
                return null;
            }

            int limit = maxWidth < 320 ? 320 : maxWidth;
            if (w <= limit) return cut;   // 잘라 낸 폭이 1600 이하 — 원본 해상도 그대로 보낸다

            int dw = limit;
            int dh = (int)Math.Round((double)h * limit / w);
            if (dh < 8) dh = 8;
            Bitmap small = null;
            try
            {
                small = new Bitmap(dw, dh, PixelFormat.Format24bppRgb);
                using (Graphics g2 = Graphics.FromImage(small))
                {
                    g2.InterpolationMode = InterpolationMode.HighQualityBilinear;
                    g2.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g2.DrawImage(cut, new Rectangle(0, 0, dw, dh));
                }
            }
            catch (Exception)
            {
                if (small != null) small.Dispose();
                cut.Dispose();
                return null;
            }
            cut.Dispose();
            return small;
        }
        finally
        {
            src.Dispose();
        }
    }

    public static byte[] Encode(Bitmap bmp, int quality)
    {
        try
        {
            ImageCodecInfo codec = null;
            ImageCodecInfo[] codecs = ImageCodecInfo.GetImageEncoders();
            for (int i = 0; i < codecs.Length; i++)
            {
                if (codecs[i].FormatID == ImageFormat.Jpeg.Guid) { codec = codecs[i]; break; }
            }
            int q = quality < 20 ? 20 : (quality > 95 ? 95 : quality);
            using (EncoderParameters ps = new EncoderParameters(1))
            {
                ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)q);
                using (MemoryStream ms = new MemoryStream())
                {
                    if (codec != null) bmp.Save(ms, codec, ps);
                    else bmp.Save(ms, ImageFormat.Jpeg);
                    return ms.ToArray();
                }
            }
        }
        catch (Exception)
        {
            return null;
        }
    }

    // 아주 작게 줄인 흑백 지문 — 화면이 실제로 바뀌었는지 싸게 비교한다.
    public static byte[] Signature(Bitmap bmp)
    {
        try
        {
            using (Bitmap tiny = new Bitmap(SIG_W, SIG_H, PixelFormat.Format24bppRgb))
            {
                using (Graphics g = Graphics.FromImage(tiny))
                {
                    g.InterpolationMode = InterpolationMode.HighQualityBilinear;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g.DrawImage(bmp, new Rectangle(0, 0, SIG_W, SIG_H));
                }
                byte[] sig = new byte[SIG_W * SIG_H];
                for (int y = 0; y < SIG_H; y++)
                {
                    for (int x = 0; x < SIG_W; x++)
                    {
                        Color c = tiny.GetPixel(x, y);
                        sig[y * SIG_W + x] = (byte)((c.R * 299 + c.G * 587 + c.B * 114) / 1000);
                    }
                }
                return sig;
            }
        }
        catch (Exception)
        {
            return null;
        }
    }

    public static bool Differs(byte[] a, byte[] b, int threshold)
    {
        if (a == null || b == null || a.Length != b.Length) return true;
        int changed = 0;
        for (int i = 0; i < a.Length; i++)
        {
            int d = a[i] - b[i];
            if (d > 8 || d < -8) changed++;
            if (changed >= threshold) return true;
        }
        return false;
    }
}

// ============================================================================
// 6. 입력 — 1번 창에만 보낸다
// ============================================================================
internal static class InputSender
{
    private static IntPtr Point(int x, int y)
    {
        return (IntPtr)((y << 16) | (x & 0xFFFF));
    }

    private static bool ClientPoint(IntPtr hWnd, double nx, double ny, out int x, out int y)
    {
        x = 0;
        y = 0;
        Win32.RECT rect;
        if (!Win32.GetClientRect(hWnd, out rect)) return false;
        int w = rect.Right - rect.Left;
        int h = rect.Bottom - rect.Top;
        if (w <= 1 || h <= 1) return false;
        double cx = nx < 0 ? 0 : (nx > 1 ? 1 : nx);
        double cy = ny < 0 ? 0 : (ny > 1 ? 1 : ny);
        x = (int)Math.Round(cx * (w - 1));
        y = (int)Math.Round(cy * (h - 1));
        return true;
    }

    public static bool Click(IntPtr hWnd, double nx, double ny, bool doubleClick)
    {
        int x;
        int y;
        if (!ClientPoint(hWnd, nx, ny, out x, out y)) return false;
        Win32.SetForegroundWindow(hWnd);
        IntPtr lp = Point(x, y);
        Win32.PostMessage(hWnd, Win32.WM_MOUSEMOVE, IntPtr.Zero, lp);
        Win32.PostMessage(hWnd, Win32.WM_LBUTTONDOWN, (IntPtr)1, lp);
        Win32.PostMessage(hWnd, Win32.WM_LBUTTONUP, IntPtr.Zero, lp);
        if (doubleClick)
        {
            Win32.PostMessage(hWnd, Win32.WM_LBUTTONDBLCLK, (IntPtr)1, lp);
            Win32.PostMessage(hWnd, Win32.WM_LBUTTONUP, IntPtr.Zero, lp);
        }
        return true;
    }

    public static bool Move(IntPtr hWnd, double nx, double ny)
    {
        int x;
        int y;
        if (!ClientPoint(hWnd, nx, ny, out x, out y)) return false;
        return Win32.PostMessage(hWnd, Win32.WM_MOUSEMOVE, IntPtr.Zero, Point(x, y));
    }

    public static bool Scrolled(IntPtr hWnd, double nx, double ny, double notches)
    {
        int x;
        int y;
        if (!ClientPoint(hWnd, nx, ny, out x, out y)) return false;
        Win32.POINT pt = new Win32.POINT();
        pt.X = x;
        pt.Y = y;
        Win32.ClientToScreen(hWnd, ref pt);
        int delta = (int)Math.Round(notches * 120);
        if (delta == 0) return false;
        if (delta > 360) delta = 360;
        if (delta < -360) delta = -360;
        IntPtr wParam = (IntPtr)((delta & 0xFFFF) << 16);
        IntPtr lParam = Point(pt.X, pt.Y);
        Win32.SetForegroundWindow(hWnd);
        return Win32.PostMessage(hWnd, Win32.WM_MOUSEWHEEL, wParam, lParam);
    }

    private static int VirtualKey(string name)
    {
        if (string.IsNullOrEmpty(name)) return 0;
        string n = name.Trim().ToLowerInvariant();
        if (n == "enter" || n == "return") return 0x0D;
        if (n == "esc" || n == "escape") return 0x1B;
        if (n == "tab") return 0x09;
        if (n == "space") return 0x20;
        if (n == "backspace") return 0x08;
        if (n == "delete") return 0x2E;
        if (n == "up") return 0x26;
        if (n == "down") return 0x28;
        if (n == "left") return 0x25;
        if (n == "right") return 0x27;
        if (n == "home") return 0x24;
        if (n == "end") return 0x23;
        if (n == "pageup") return 0x21;
        if (n == "pagedown") return 0x22;
        if (n == "f5") return 0x74;
        if (n.Length == 1) return (int)char.ToUpperInvariant(n[0]);
        return 0;
    }

    public static bool Key(IntPtr hWnd, string name)
    {
        int vk = VirtualKey(name);
        if (vk == 0) return false;
        Win32.SetForegroundWindow(hWnd);
        Win32.PostMessage(hWnd, Win32.WM_KEYDOWN, (IntPtr)vk, IntPtr.Zero);
        Win32.PostMessage(hWnd, Win32.WM_KEYUP, (IntPtr)vk, IntPtr.Zero);
        return true;
    }

    public static bool Text(IntPtr hWnd, string text)
    {
        if (string.IsNullOrEmpty(text)) return false;
        Win32.SetForegroundWindow(hWnd);
        for (int i = 0; i < text.Length; i++)
        {
            Win32.PostMessage(hWnd, Win32.WM_CHAR, (IntPtr)(int)text[i], IntPtr.Zero);
        }
        return true;
    }
}

// ============================================================================
// 7. 서버 연결 — 아웃바운드 WSS + 지수 백오프 재연결
// ============================================================================
internal sealed class ViewerClient
{
    public string ServerUrl = AppConfig.DefaultServerUrl;
    public string Token = "";
    public volatile bool Connected;

    private ClientWebSocket _ws;
    private readonly object _lock = new object();
    private readonly SemaphoreSlim _sendLock = new SemaphoreSlim(1);

    public event EventHandler<string> Log;
    public event EventHandler<Dictionary<string, object>> Message;
    public event EventHandler StateChanged;

    public static int BackoffMs(int attempt)
    {
        // 1s → 2s → 4s → 8s → 16s → 32s → 60s(최대). 서버가 돌아오면 바로 다시 붙는다.
        if (attempt < 0) attempt = 0;
        if (attempt > 6) attempt = 6;
        int ms = 1000 * (1 << attempt);
        return ms > 60000 ? 60000 : ms;
    }

    private void WriteLog(string text)
    {
        EventHandler<string> h = Log;
        if (h != null) h(this, text);
    }

    // 안쪽 원인(InnerException)까지 이어서 보여 준다.
    // WebSocket 연결 실패는 겉메시지가 "예외가 발생한 대상..."처럼 뭉개지므로, 실제 원인
    // (TLS 협상 실패·인증서·DNS·프록시 등)을 로그에서 바로 볼 수 있게 한다.
    public static string ExceptionText(Exception ex)
    {
        if (ex == null) return "(알 수 없는 오류)";
        StringBuilder sb = new StringBuilder();
        sb.Append(ex.GetType().Name).Append(": ").Append(ex.Message);
        Exception inner = ex.InnerException;
        int depth = 0;
        while (inner != null && depth < 8)
        {
            sb.Append(Environment.NewLine).Append("  └ 안쪽 원인: ")
              .Append(inner.GetType().Name).Append(": ").Append(inner.Message);
            inner = inner.InnerException;
            depth++;
        }
        return sb.ToString();
    }

    private void SetConnected(bool value)
    {
        if (Connected == value) return;
        Connected = value;
        EventHandler h = StateChanged;
        if (h != null) h(this, EventArgs.Empty);
    }

    private ClientWebSocket Current()
    {
        lock (_lock) { return _ws; }
    }

    public async Task RunAsync(CancellationToken ct)
    {
        int attempt = 0;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await ConnectOnceAsync(ct);
                attempt = 0;
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (Exception ex)
            {
                WriteLog("연결 실패: " + ExceptionText(ex));
            }
            SetConnected(false);
            if (ct.IsCancellationRequested) break;
            int wait = BackoffMs(attempt);
            attempt++;
            WriteLog("재연결 대기 " + wait.ToString(CultureInfo.InvariantCulture) + "ms");
            try
            {
                await Task.Delay(wait, ct);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
        SetConnected(false);
    }

    private async Task ConnectOnceAsync(CancellationToken ct)
    {
        ClientWebSocket ws = new ClientWebSocket();
        ClientWebSocket old;
        lock (_lock) { old = _ws; _ws = ws; }
        if (old != null)
        {
            try { old.Dispose(); }
            catch (Exception) { }
        }
        try
        {
            try
            {
                // 서버는 토큰을 네 가지 길(헤더·쿼리·서브프로토콜)로 받는다 — 헤더를 먼저 쓴다.
                if (!string.IsNullOrEmpty(Token))
                {
                    ws.Options.SetRequestHeader("x-stayops-front-viewer-token", Token);
                }
                ws.Options.AddSubProtocol("stayops-front-viewer-v1");
                string tokenProtocol = TokenProtocol(Token);
                if (tokenProtocol != null) ws.Options.AddSubProtocol(tokenProtocol);
            }
            catch (Exception)
            {
                // 헤더를 못 넣어도 서브프로토콜로 다시 시도한다.
            }

            Uri uri = new Uri(ServerUrl);
            WriteLog("서버에 연결합니다 — " + uri.GetLeftPart(UriPartial.Path));
            using (CancellationTokenSource timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20)))
            using (CancellationTokenSource linked = CancellationTokenSource.CreateLinkedTokenSource(ct, timeout.Token))
            {
                await ws.ConnectAsync(uri, linked.Token);
            }
            if (ws.State != WebSocketState.Open) throw new InvalidOperationException("연결이 열리지 않았습니다.");
            SetConnected(true);
            WriteLog("연결되었습니다. 두 창을 고르면 화면이 올라갑니다.");
            await SendHelloAsync();
            await ReceiveLoopAsync(ws, ct);
        }
        finally
        {
            lock (_lock) { if (_ws == ws) _ws = null; }
            try { ws.Dispose(); }
            catch (Exception) { }
            SetConnected(false);
        }
    }

    // 서브프로토콜 이름은 영문·숫자·'-'·'_' 만 쓸 수 있다(서버 규칙과 같다).
    public static string TokenProtocol(string token)
    {
        if (string.IsNullOrEmpty(token)) return null;
        for (int i = 0; i < token.Length; i++)
        {
            char c = token[i];
            bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_';
            if (!ok) return null;
        }
        return "stayops-token-" + token;
    }

    private async Task SendHelloAsync()
    {
        JsonBuilder b = new JsonBuilder();
        b.Str("type", "hello");
        b.Str("hostname", Environment.MachineName);
        b.Str("platform", Environment.OSVersion.VersionString);
        b.Str("version", "1.0.0");
        await SendAsync(b.ToString());
    }

    // 전송 한 건의 상한(ms). 서버가 프레임을 읽어 가지 않으면 SendAsync 가 끝나지 않아
    // 캡처 루프가 통째로 멈추고 재연결도 돌지 못한다 — 5초에서 끊고 소켓을 버린다.
    public const int SendTimeoutMs = 5000;

    public async Task<bool> SendAsync(string json)
    {
        return await SendAsync(json, CancellationToken.None);
    }

    public async Task<bool> SendAsync(string json, CancellationToken ct)
    {
        ClientWebSocket ws = Current();
        if (ws == null || ws.State != WebSocketState.Open) return false;
        byte[] bytes = Encoding.UTF8.GetBytes(json);
        bool held = false;
        try
        {
            try
            {
                // 앞 전송이 매달려 잠금을 쥐고 있으면 여기서도 5초에서 포기한다.
                held = await _sendLock.WaitAsync(SendTimeoutMs, ct);
            }
            catch (OperationCanceledException)
            {
                return false;   // 창을 닫는 중.
            }
            if (!held)
            {
                WriteLog("보내기 대기 " + SendTimeoutMs.ToString(CultureInfo.InvariantCulture) + "ms 초과 — 연결을 다시 엽니다.");
                Abort(ws);
                return false;
            }
            // 5000ms 타임아웃 + 바깥 취소(창 닫기) 링크.
            using (CancellationTokenSource timeout = new CancellationTokenSource(SendTimeoutMs))
            using (CancellationTokenSource linked = CancellationTokenSource.CreateLinkedTokenSource(ct, timeout.Token))
            {
                await ws.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, linked.Token);
            }
            return true;
        }
        catch (OperationCanceledException)
        {
            if (!ct.IsCancellationRequested)
            {
                WriteLog("보내기 " + SendTimeoutMs.ToString(CultureInfo.InvariantCulture) + "ms 타임아웃 — 연결을 끊고 다시 붙습니다.");
                Abort(ws);
            }
            return false;
        }
        catch (Exception ex)
        {
            WriteLog("보내기 실패: " + ex.Message + " — 연결을 끊고 다시 붙습니다.");
            Abort(ws);
            return false;
        }
        finally
        {
            // 반드시 푼다 — 여기서 새면 다음 전송이 영원히 기다린다.
            if (held)
            {
                try { _sendLock.Release(); }
                catch (Exception) { }
            }
        }
    }

    // 소켓을 즉시 버린다 — ReceiveLoop 가 깨어나 RunAsync 가 곧바로 재연결한다.
    private static void Abort(ClientWebSocket ws)
    {
        try { if (ws != null) ws.Abort(); }
        catch (Exception) { }
    }

    // 동기 문맥(캡처 루프·이벤트 처리)에서 결과를 기다리지 않고 보낼 때.
    public void SendFire(string json)
    {
        Task t = SendAsync(json);
    }

    private async Task ReceiveLoopAsync(ClientWebSocket ws, CancellationToken ct)
    {
        byte[] buffer = new byte[64 * 1024];
        MemoryStream ms = new MemoryStream();
        while (!ct.IsCancellationRequested && ws.State == WebSocketState.Open)
        {
            WebSocketReceiveResult res;
            try
            {
                res = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), ct);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (Exception ex)
            {
                WriteLog("연결이 끊겼습니다: " + ex.Message);
                break;
            }
            if (res.MessageType == WebSocketMessageType.Close)
            {
                WriteLog("서버가 연결을 닫았습니다.");
                break;
            }
            ms.Write(buffer, 0, res.Count);
            if (!res.EndOfMessage) continue;
            string text = Encoding.UTF8.GetString(ms.ToArray());
            ms.SetLength(0);
            ms.Position = 0;
            if (string.IsNullOrEmpty(text)) continue;
            Dictionary<string, object> msg = null;
            try
            {
                msg = Json.Parse(text) as Dictionary<string, object>;
            }
            catch (Exception ex)
            {
                WriteLog("메시지를 읽지 못했습니다: " + ex.Message);
                continue;
            }
            if (msg != null) Dispatch(msg);
        }
    }

    private void Dispatch(Dictionary<string, object> msg)
    {
        string type = Json.GetString(msg, "type");
        if (type == "ping")
        {
            SendFire("{\"type\":\"pong\"}");
            return;
        }
        if (type == "hello-ack")
        {
            WriteLog("서버가 연결을 확인했습니다.");
            return;
        }
        EventHandler<Dictionary<string, object>> h = Message;
        if (h != null) h(this, msg);
    }

    public void Close()
    {
        ClientWebSocket ws = Current();
        if (ws == null) return;
        try { ws.Abort(); }
        catch (Exception) { }
    }
}

// ============================================================================
// 8. 창 고르기 대화상자
// ============================================================================
internal sealed class FrmPick : Form
{
    private readonly ListBox _list = new ListBox();
    private readonly List<WindowInfo> _items = new List<WindowInfo>();
    public WindowInfo Selected;

    public FrmPick(string slotLabel, List<WindowInfo> items)
    {
        Text = slotLabel + " 고르기";
        Width = 620;
        Height = 420;
        StartPosition = FormStartPosition.CenterParent;
        FormBorderStyle = FormBorderStyle.SizableToolWindow;
        Font = new Font("Malgun Gothic", 9.5f);

        Label head = new Label();
        head.Text = "올릴 창을 고르세요 (제목을 보고 고르면 됩니다).";
        head.SetBounds(12, 10, 580, 20);
        Controls.Add(head);

        _list.SetBounds(12, 34, 580, 290);
        _list.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right | AnchorStyles.Bottom;
        _list.IntegralHeight = false;
        _list.Font = new Font("Malgun Gothic", 9.5f);
        for (int i = 0; i < items.Count; i++)
        {
            _items.Add(items[i]);
            _list.Items.Add(items[i].Describe());
        }
        if (_list.Items.Count > 0) _list.SelectedIndex = 0;
        _list.DoubleClick += OnAccept;
        Controls.Add(_list);

        Button ok = new Button();
        ok.Text = "이 창 올리기";
        ok.SetBounds(392, 334, 120, 34);
        ok.Anchor = AnchorStyles.Bottom | AnchorStyles.Right;
        ok.Click += OnAccept;
        Controls.Add(ok);

        Button cancel = new Button();
        cancel.Text = "취소";
        cancel.SetBounds(516, 334, 76, 34);
        cancel.Anchor = AnchorStyles.Bottom | AnchorStyles.Right;
        cancel.DialogResult = DialogResult.Cancel;
        Controls.Add(cancel);

        AcceptButton = ok;
        CancelButton = cancel;
    }

    private void OnAccept(object sender, EventArgs e)
    {
        int index = _list.SelectedIndex;
        if (index < 0 || index >= _items.Count) return;
        Selected = _items[index];
        DialogResult = DialogResult.OK;
        Close();
    }
}

// ============================================================================
// 9. 설정 대화상자 — 서버 주소·토큰
// ============================================================================
internal sealed class FrmSettings : Form
{
    private readonly TextBox _url = new TextBox();
    private readonly TextBox _token = new TextBox();

    public FrmSettings(string serverUrl, string token)
    {
        Text = "설정 — 서버 주소와 토큰";
        Width = 620;
        Height = 240;
        StartPosition = FormStartPosition.CenterParent;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        Font = new Font("Malgun Gothic", 9.5f);

        Label l1 = new Label();
        l1.Text = "서버 주소 (고정 주소 — 보통 그대로 두세요)";
        l1.SetBounds(14, 12, 560, 20);
        Controls.Add(l1);

        _url.SetBounds(14, 34, 570, 24);
        _url.Text = serverUrl;
        Controls.Add(_url);

        Label l2 = new Label();
        l2.Text = "토큰 (서버의 STAYOPS_FRONT_VIEWER_TOKEN 과 같은 값)";
        l2.SetBounds(14, 68, 560, 20);
        Controls.Add(l2);

        _token.SetBounds(14, 90, 570, 24);
        _token.Text = token;
        Controls.Add(_token);

        Button ok = new Button();
        ok.Text = "저장";
        ok.SetBounds(420, 130, 76, 32);
        ok.DialogResult = DialogResult.OK;
        Controls.Add(ok);

        Button cancel = new Button();
        cancel.Text = "취소";
        cancel.SetBounds(504, 130, 76, 32);
        cancel.DialogResult = DialogResult.Cancel;
        Controls.Add(cancel);

        AcceptButton = ok;
        CancelButton = cancel;
    }

    public string ServerUrl { get { return _url.Text.Trim(); } }
    public string Token { get { return _token.Text.Trim(); } }
}

// ============================================================================
// 10. 메인 창 — 두 창 캡처 + 제어
// ============================================================================
internal sealed class SlotRuntime
{
    public string Id = "";
    public string Label = "";
    public bool Interactive;
    // 온디맨드 슬롯(2번 창) — 서버의 watch 명령이 올 때만 찍는다. 1번 창은 늘 찍는다.
    public bool OnDemand;
    public volatile bool Watching;
    public SlotConfig Config;
    public IntPtr Handle = IntPtr.Zero;
    public string Title = "";
    public string Process = "";
    public int Seq;
    public int SentCount;
    public long LastSentMs;
    public byte[] LastSignature;
    public int LastWidth;
    public int LastHeight;
    public string LastNote;
    // 창 캡처(PrintWindow)가 멈춘 경우를 알아내기 위한 표시 — 한 슬롯이 멈춰도 다른 슬롯과
    // 루프는 계속 돈다.
    public volatile bool CaptureBusy;
    public long CaptureStartedMs;
    public long CaptureWarnMs;
}

internal sealed class FormMain : Form
{
    private readonly AppConfig _config;
    private readonly WindowStore _windows;
    private readonly string _dir;
    private readonly ViewerClient _client = new ViewerClient();
    private readonly Dictionary<string, SlotRuntime> _slots = new Dictionary<string, SlotRuntime>();
    private readonly System.Windows.Forms.Timer _uiTimer = new System.Windows.Forms.Timer();
    private CancellationTokenSource _cts;
    private bool _closing;

    private Label _statusLabel;
    private Label _hintLabel;
    private TextBox _logBox;
    private Button _btnSmp;
    private Button _btnCctv;
    private Button _btnReconnect;
    private Button _btnSettings;

    public FormMain(AppConfig config, WindowStore windows, string dir)
    {
        _config = config;
        _windows = windows;
        _dir = dir;

        Text = "해밀 프런트 화면 — 객실 화면 · CCTV (StayOps)";
        Width = 620;
        Height = 520;
        MinimumSize = new Size(520, 400);
        StartPosition = FormStartPosition.CenterScreen;
        Font = new Font("Malgun Gothic", 9.5f);
        AutoScaleMode = AutoScaleMode.Dpi;

        BuildSlots();
        BuildUi();

        _client.ServerUrl = _config.ServerWsUrl;
        _client.Token = _config.Token;
        _client.Log += OnClientLog;
        _client.Message += OnClientMessage;
        _client.StateChanged += OnClientState;

        Load += OnFormLoad;
        FormClosing += OnFormClosing;
    }

    private void BuildSlots()
    {
        SlotRuntime smp = new SlotRuntime();
        smp.Id = "smp";
        smp.Label = "1번 창 · 객실 화면(SMP)";
        smp.Interactive = true;
        smp.Config = _config.Smp;
        _slots["smp"] = smp;

        SlotRuntime cctv = new SlotRuntime();
        cctv.Id = "cctv";
        cctv.Label = "2번 창 · 밝히는 CCTV(6-3F)";
        cctv.Interactive = false;
        cctv.OnDemand = true;        // 서버가 시청 중이라고 할 때만 송출
        cctv.Config = _config.Cctv;
        _slots["cctv"] = cctv;
    }

    private void BuildUi()
    {
        TableLayoutPanel root = new TableLayoutPanel();
        root.Dock = DockStyle.Fill;
        root.ColumnCount = 1;
        root.RowCount = 5;
        root.Padding = new Padding(12, 10, 12, 10);
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 66));
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 96));
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 40));
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 26));
        Controls.Add(root);

        // 1) 제목 + 연결 상태
        Panel head = new Panel();
        head.Dock = DockStyle.Fill;
        Label title = new Label();
        title.Text = "해밀 프런트 화면";
        title.Font = new Font("Malgun Gothic", 13f, FontStyle.Bold);
        title.SetBounds(0, 0, 400, 26);
        head.Controls.Add(title);

        _statusLabel = new Label();
        _statusLabel.SetBounds(0, 28, 560, 34);
        _statusLabel.Text = "서버에 연결하는 중…";
        head.Controls.Add(_statusLabel);
        root.Controls.Add(head, 0, 0);

        // 2) 버튼 두 줄
        TableLayoutPanel buttons = new TableLayoutPanel();
        buttons.Dock = DockStyle.Fill;
        buttons.ColumnCount = 3;
        buttons.RowCount = 2;
        for (int i = 0; i < 3; i++)
        {
            buttons.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 33.33f));
        }
        buttons.RowStyles.Add(new RowStyle(SizeType.Percent, 50));
        buttons.RowStyles.Add(new RowStyle(SizeType.Percent, 50));

        _btnSmp = MakeButton("1번 창 선택 (SMP)");
        _btnSmp.Click += delegate { PromptPick("smp"); };
        buttons.Controls.Add(_btnSmp, 0, 0);

        _btnCctv = MakeButton("2번 창 선택 (CCTV)");
        _btnCctv.Click += delegate { PromptPick("cctv"); };
        buttons.Controls.Add(_btnCctv, 1, 0);

        _btnReconnect = MakeButton("화면 다시 연결");
        _btnReconnect.Click += delegate { Reconnect(); };
        buttons.Controls.Add(_btnReconnect, 2, 0);

        Button btnFind = MakeButton("창 다시 찾기");
        btnFind.Click += delegate { ResolveAll(true); };
        buttons.Controls.Add(btnFind, 0, 1);

        _btnSettings = MakeButton("설정 (서버·토큰)");
        _btnSettings.Click += delegate { OpenSettings(); };
        buttons.Controls.Add(_btnSettings, 1, 1);

        Button btnOpen = MakeButton("보는 화면 열기");
        btnOpen.Click += delegate { OpenViewerPages(); };
        buttons.Controls.Add(btnOpen, 2, 1);

        root.Controls.Add(buttons, 0, 1);

        // 3) 안내
        _hintLabel = new Label();
        _hintLabel.Dock = DockStyle.Fill;
        _hintLabel.Text = "1번 창은 보기+터치, 2번 창(밝히는 CCTV)은 보기 전용입니다. 2번 창은 폰에서 [▶ CCTV 보기] 를 누를 때만 화면을 보냅니다(평소 대기). 이 창은 켜 두세요.";
        root.Controls.Add(_hintLabel, 0, 2);

        // 4) 기록
        _logBox = new TextBox();
        _logBox.Dock = DockStyle.Fill;
        _logBox.Multiline = true;
        _logBox.ReadOnly = true;
        _logBox.ScrollBars = ScrollBars.Vertical;
        _logBox.BackColor = Color.FromArgb(250, 250, 252);
        _logBox.Font = new Font("Consolas", 9f);
        root.Controls.Add(_logBox, 0, 3);

        // 5) 주소 안내
        Label foot = new Label();
        foot.Dock = DockStyle.Fill;
        foot.ForeColor = Color.DimGray;
        foot.Text = "/front-viewer/ (1번 창)   ·   /cctv/bright/ (2번 창, 보기 전용)";
        root.Controls.Add(foot, 0, 4);
    }

    private Button MakeButton(string text)
    {
        Button b = new Button();
        b.Text = text;
        b.Dock = DockStyle.Fill;
        b.Margin = new Padding(2);
        b.Font = new Font("Malgun Gothic", 9.5f, FontStyle.Bold);
        b.Height = 34;
        return b;
    }

    private void OnFormLoad(object sender, EventArgs e)
    {
        _uiTimer.Interval = 1000;
        _uiTimer.Tick += delegate { RefreshStatus(); };
        _uiTimer.Start();
        ResolveAll(true);
        StartWorkers();
        RefreshStatus();
        if (string.IsNullOrEmpty(_config.Token))
        {
            Log("토큰이 비어 있습니다. [설정 (서버·토큰)] 을 눌러 서버의 STAYOPS_FRONT_VIEWER_TOKEN 과 같은 값을 넣어 주세요.");
        }
    }

    private void OnFormClosing(object sender, FormClosingEventArgs e)
    {
        _closing = true;
        _uiTimer.Stop();
        StopWorkers();
        _client.Close();
    }

    private void StartWorkers()
    {
        if (_cts != null) return;
        _cts = new CancellationTokenSource();
        CancellationToken ct = _cts.Token;
        // Task.Run 으로 시작한다 — 화면(UI) 스레드의 SynchronizationContext 를 물려받으면
        // 캡처·전송·JPEG 인코딩이 UI 스레드에서 돌아 창이 멈춘다.
        Task clientTask = Task.Run(async delegate { await _client.RunAsync(ct); });
        Task captureTask = Task.Run(async delegate { await CaptureLoopAsync(ct); });
        GC.KeepAlive(clientTask);
        GC.KeepAlive(captureTask);
    }

    private void StopWorkers()
    {
        if (_cts == null) return;
        try { _cts.Cancel(); }
        catch (Exception) { }
        _cts = null;
    }

    private void Reconnect()
    {
        StopWorkers();
        _client.Close();
        _client.ServerUrl = _config.ServerWsUrl;
        _client.Token = _config.Token;
        foreach (SlotRuntime rt in _slots.Values)
        {
            rt.LastSignature = null;
            rt.LastSentMs = 0;
        }
        Log("다시 연결합니다.");
        StartWorkers();
    }

    // ---- 창 찾기 ---------------------------------------------------------
    private void ResolveAll(bool announce)
    {
        foreach (SlotRuntime rt in _slots.Values) ResolveSlot(rt, announce);
    }

    private void ResolveSlot(SlotRuntime rt, bool announce)
    {
        string saved = _windows.TitleOf(rt.Id);
        WindowInfo found = Win32.Resolve(saved, rt.Config.TitleMatch);
        if (found == null)
        {
            rt.Handle = IntPtr.Zero;
            rt.Title = "";
            rt.Process = "";
            if (announce) Log(rt.Label + ": 창을 찾지 못했습니다. [" + rt.Label + " 선택] 을 눌러 직접 골라 주세요.");
            SendSlotState(rt, "창을 찾지 못했습니다. 창이 떠 있는지 확인하고 [선택] 을 눌러 주세요.");
            return;
        }
        bool changed = rt.Handle != found.Handle;
        rt.Handle = found.Handle;
        rt.Title = found.Title;
        rt.Process = found.Process;
        if (changed) { rt.LastSignature = null; rt.LastSentMs = 0; }
        if (announce) Log(rt.Label + ": " + found.Title);
        SendSlotState(rt, null);
    }

    private void PromptPick(string slotId)
    {
        SlotRuntime rt;
        if (!_slots.TryGetValue(slotId, out rt)) return;
        List<WindowInfo> items = Win32.ListTopWindows(Text);
        if (items.Count == 0)
        {
            MessageBox.Show(this, "올릴 창이 없습니다. 객실 화면·CCTV 창을 먼저 띄워 주세요.", "해밀 프런트 화면",
                MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        using (FrmPick dlg = new FrmPick(rt.Label, items))
        {
            if (dlg.ShowDialog(this) != DialogResult.OK || dlg.Selected == null) return;
            rt.Handle = dlg.Selected.Handle;
            rt.Title = dlg.Selected.Title;
            rt.Process = dlg.Selected.Process;
            rt.LastSignature = null;
            rt.LastSentMs = 0;
            _windows.Save(slotId, dlg.Selected.Title, dlg.Selected.Process);
            Log(rt.Label + " → " + dlg.Selected.Title + " (기억해 둡니다)");
            SendSlotState(rt, null);
        }
    }

    private void SendSlotState(SlotRuntime rt, string note)
    {
        if (!_client.Connected) { rt.LastNote = note; return; }
        if (note == null && rt.LastNote == null && rt.Handle == IntPtr.Zero) return;
        rt.LastNote = note;
        JsonBuilder b = new JsonBuilder();
        b.Str("type", "slot");
        b.Str("slot", rt.Id);
        b.Bool("selected", rt.Handle != IntPtr.Zero);
        b.Str("title", rt.Title);
        b.Str("note", note);
        b.Int("width", rt.Config.Width);
        b.Int("height", rt.Config.Height);
        if (rt.Handle != IntPtr.Zero)
        {
            JsonBuilder win = new JsonBuilder();
            win.Str("hwnd", rt.Handle.ToInt64().ToString(CultureInfo.InvariantCulture));
            win.Str("process", rt.Process);
            b.Raw("window", win.ToString());
        }
        _client.SendFire(b.ToString());
    }

    // ---- 캡처 루프 -------------------------------------------------------
    // 화면 한 장 잡는 데 기다릴 수 있는 상한(ms). PrintWindow 는 상대 창이 응답하지 않으면
    // 끝나지 않을 수 있다 — 이 시간이 지나면 그 슬롯만 건너뛰고 루프는 계속 돈다.
    private const int CaptureTimeoutMs = 7000;

    private async Task CaptureLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                if (_client.Connected) await CaptureOnceAsync(ct);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (Exception ex)
            {
                // 한 바퀴가 실패해도 이 루프는 절대 멈추지 않는다(재연결과 별개로 계속 돈다).
                Log("화면을 보내지 못했습니다: " + ex.Message);
            }
            try
            {
                await Task.Delay(60, ct);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    private async Task CaptureOnceAsync(CancellationToken ct)
    {
        long now = NowMs();
        foreach (SlotRuntime rt in _slots.Values)
        {
            if (ct.IsCancellationRequested) return;
            // 슬롯 하나의 탈이 다른 슬롯·루프 전체를 막지 않게 여기서 잡는다.
            try
            {
                await CaptureSlotAsync(rt, now, ct);
            }
            catch (OperationCanceledException)
            {
                return;
            }
            catch (Exception ex)
            {
                Log(rt.Label + ": 화면을 보내지 못했습니다 — " + ex.Message);
            }
        }
    }

    private async Task CaptureSlotAsync(SlotRuntime rt, long now, CancellationToken ct)
    {
        if (rt.Handle == IntPtr.Zero) return;
        // 온디맨드 창(2번 창)은 서버가 '지금 보고 있다'고 알릴 때만 찍는다 — 평소에는 대기(0fps).
        if (rt.OnDemand && !rt.Watching) return;
        if (!Win32.IsWindow(rt.Handle))
        {
            rt.Handle = IntPtr.Zero;
            rt.Title = "";
            SendSlotState(rt, "창이 닫혔습니다. 다시 골라 주세요.");
            return;
        }
        if (Win32.IsIconic(rt.Handle)) return;   // 최소화된 창은 검게 나온다 — 건너뛴다.
        if ((now - rt.LastSentMs) < rt.Config.MinIntervalMs) return;

        // 직전 캡처가 아직 안 끝났으면(PrintWindow 가 매달린 경우) 이 슬롯만 건너뛴다.
        if (rt.CaptureBusy)
        {
            long stuck = now - rt.CaptureStartedMs;
            if (stuck >= CaptureTimeoutMs && (now - rt.CaptureWarnMs) >= 30000)
            {
                rt.CaptureWarnMs = now;
                Log(rt.Label + ": 화면 캡처가 " + (stuck / 1000).ToString(CultureInfo.InvariantCulture) + "초째 끝나지 않습니다 — 이 창은 건너뜁니다.");
            }
            return;
        }

        Bitmap bmp = await CaptureWindowAsync(rt, ct);
        if (bmp == null) return;
        try
        {
            // 변화 감지(24×14 지문)는 **보내는 그림 그대로**에서 뽑는다 — 1번 창은 잘라 낸 16실
            // 비트맵 기준이라, 잘린 구역 안에서만 달라졌는지를 본다.
            byte[] sig = ScreenCapture.Signature(bmp);
            bool force = (now - rt.LastSentMs) >= _config.ForceEveryMs;
            if (!force && !ScreenCapture.Differs(rt.LastSignature, sig, 8)) return;
            // 1번 창은 잘라 낸 고화질 그림이라 품질 85 이상으로 보낸다(글자가 뭉개지지 않게).
            int quality = (rt.Id == "smp") ? Math.Max(rt.Config.Quality, ScreenCapture.SMP_QUALITY) : rt.Config.Quality;
            byte[] jpg = ScreenCapture.Encode(bmp, quality);
            if (jpg == null || jpg.Length == 0) return;

            rt.LastSignature = sig;
            rt.LastSentMs = now;
            rt.LastWidth = bmp.Width;
            rt.LastHeight = bmp.Height;
            rt.Seq++;
            rt.LastNote = null;

            if (!_client.Connected) return;
            JsonBuilder b = new JsonBuilder();
            b.Str("type", "frame");
            b.Str("slot", rt.Id);
            b.Int("seq", rt.Seq);
            b.Str("at", DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture));
            b.Int("width", bmp.Width);
            b.Int("height", bmp.Height);
            b.Str("format", "jpeg");
            b.Int("bytes", jpg.Length);
            b.Str("title", rt.Title);
            b.Str("data", Convert.ToBase64String(jpg));
            if (await _client.SendAsync(b.ToString(), ct))
            {
                rt.SentCount++;
                // 50프레임마다 한 줄 — 화면이 실제로 올라가고 있는지 로그 창에서 바로 보이게.
                if ((rt.SentCount % 50) == 0)
                {
                    Log(rt.Label + ": " + rt.SentCount.ToString(CultureInfo.InvariantCulture) + "프레임 보냄 (" +
                        jpg.Length.ToString(CultureInfo.InvariantCulture) + "바이트, " +
                        bmp.Width.ToString(CultureInfo.InvariantCulture) + "×" + bmp.Height.ToString(CultureInfo.InvariantCulture) + ")");
                }
            }
        }
        finally
        {
            bmp.Dispose();
        }
    }

    // 캡처를 별도 스레드에서 돌리고 상한 시간만 기다린다 — PrintWindow 가 멈춰도
    // 캡처 루프가 영원히 붙잡히지 않는다.
    private async Task<Bitmap> CaptureWindowAsync(SlotRuntime rt, CancellationToken ct)
    {
        IntPtr handle = rt.Handle;
        int width = rt.Config.Width;
        int height = rt.Config.Height;
        // 1번 창(SMP)은 창 전체를 720×450 으로 줄이지 않는다 — 원본 창에서 16개 객실 타일만
        // 먼저 잘라 고화질로 보낸다(웹에서는 이중 크롭 없이 100%로 채운다).
        bool hdCrop = (rt.Id == "smp");
        Task<Bitmap> job;
        rt.CaptureBusy = true;
        rt.CaptureStartedMs = NowMs();
        try
        {
            job = Task.Run(delegate
            {
                try
                {
                    if (hdCrop)
                    {
                        return ScreenCapture.Cropped(handle,
                            ScreenCapture.SMP_CROP_X, ScreenCapture.SMP_CROP_Y,
                            ScreenCapture.SMP_CROP_W, ScreenCapture.SMP_CROP_H,
                            ScreenCapture.SMP_MAX_WIDTH);
                    }
                    return ScreenCapture.Scaled(handle, width, height);
                }
                catch (Exception) { return null; }
                finally { rt.CaptureBusy = false; }
            });
        }
        catch (Exception)
        {
            rt.CaptureBusy = false;
            return null;
        }
        Task done = await Task.WhenAny(job, Task.Delay(CaptureTimeoutMs, ct));
        if (done != job)
        {
            // 늦게 끝난 그림은 아무도 쓰지 않으므로 버린다(스레드만 남기지 않게).
            Task late = job.ContinueWith(delegate(Task<Bitmap> t)
            {
                try { Bitmap shot = t.Result; if (shot != null) shot.Dispose(); }
                catch (Exception) { }
            });
            if (!ct.IsCancellationRequested)
            {
                Log(rt.Label + ": 화면 캡처가 " + (CaptureTimeoutMs / 1000).ToString(CultureInfo.InvariantCulture) + "초 안에 끝나지 않아 건너뜁니다.");
            }
            return null;
        }
        return job.Result;
    }

    // ---- 서버 메시지 -----------------------------------------------------
    private void OnClientLog(object sender, string text)
    {
        Log(text);
    }

    private void OnClientState(object sender, EventArgs e)
    {
        RefreshStatus();
        if (_client.Connected)
        {
            // 다시 붙었으면 캡처 기준을 새로 잡는다 — 이전 지문과 같다는 이유로 새 프레임을
            // 건너뛰면 재연결 뒤에도 화면이 멈춘 것처럼 보인다.
            foreach (SlotRuntime rt in _slots.Values)
            {
                rt.LastSignature = null;
                rt.LastSentMs = 0;
            }
            Log("연결됨 — 창 상태를 새로 보냅니다(2번 창은 시청 중일 때만 화면).");
            foreach (SlotRuntime rt in _slots.Values) SendSlotState(rt, rt.Handle == IntPtr.Zero ? rt.LastNote : null);
        }
    }

    private void OnClientMessage(object sender, Dictionary<string, object> msg)
    {
        string type = Json.GetString(msg, "type");
        if (type == "select")
        {
            string wanted = Json.GetString(msg, "slot");
            if (_closing || !IsHandleCreated) return;
            try
            {
                BeginInvoke(new Action(delegate { PromptPick(wanted); }));
            }
            catch (Exception)
            {
                // 창이 닫히는 중이면 무시.
            }
            return;
        }
        if (type == "control") HandleControl(msg);
        if (type == "watch") HandleWatch(msg);
    }

    // 서버의 온디맨드 명령 — { type:'watch', slot:'cctv', active:true|false }
    //  true 가 켜지는 순간 지문·시각을 새로 잡아 첫 프레임을 바로 보낸다(1~3초 기다리지 않는다).
    private void HandleWatch(Dictionary<string, object> msg)
    {
        string slot = Json.GetString(msg, "slot");
        SlotRuntime rt;
        if (slot == null || !_slots.TryGetValue(slot, out rt) || !rt.OnDemand) return;
        bool active = false;
        object raw;
        if (msg.TryGetValue("active", out raw) && raw != null)
        {
            if (raw is bool) active = (bool)raw;
            else
            {
                double n;
                if (double.TryParse(Convert.ToString(raw, CultureInfo.InvariantCulture), NumberStyles.Float, CultureInfo.InvariantCulture, out n)) active = n != 0;
            }
        }
        if (rt.Watching == active) return;
        rt.Watching = active;
        if (active)
        {
            rt.LastSignature = null;
            rt.LastSentMs = 0;
            Log(rt.Label + ": 시청 시작 — 화면을 보냅니다.");
        }
        else
        {
            rt.LastSignature = null;
            Log(rt.Label + ": 시청자 없음 — 화면 송출을 멈춥니다(대기).");
        }
        RefreshStatus();
    }

    private void HandleControl(Dictionary<string, object> msg)
    {
        string slot = Json.GetString(msg, "slot");
        string action = Json.GetString(msg, "action");
        SlotRuntime rt;
        if (slot == null || !_slots.TryGetValue(slot, out rt)) return;
        if (!rt.Interactive)
        {
            // 2번 창(밝히는 CCTV)은 보기 전용 — 서버가 403 으로 막지만 여기서도 한 번 더 막는다.
            SendControlResult(slot, action, false, "읽기 전용 창입니다.");
            return;
        }
        if (rt.Handle == IntPtr.Zero || !Win32.IsWindow(rt.Handle))
        {
            SendControlResult(slot, action, false, "창을 찾지 못했습니다.");
            return;
        }
        double x = Json.GetNumber(msg, "x", 0.5);
        double y = Json.GetNumber(msg, "y", 0.5);
        double dy = Json.GetNumber(msg, "dy", 0);
        bool ok = false;
        string error = null;
        try
        {
            if (action == "click") ok = InputSender.Click(rt.Handle, x, y, false);
            else if (action == "dblclick") ok = InputSender.Click(rt.Handle, x, y, true);
            else if (action == "move") ok = InputSender.Move(rt.Handle, x, y);
            else if (action == "scroll") ok = InputSender.Scrolled(rt.Handle, x, y, dy);
            else if (action == "key") ok = InputSender.Key(rt.Handle, Json.GetString(msg, "key"));
            else if (action == "text") ok = InputSender.Text(rt.Handle, Json.GetString(msg, "text"));
            else error = "지원하지 않는 동작입니다: " + action;
        }
        catch (Exception ex)
        {
            error = ex.Message;
        }
        if (!ok && error == null) error = "입력을 보내지 못했습니다.";
        SendControlResult(slot, action, ok, error);
    }

    private void SendControlResult(string slot, string action, bool ok, string error)
    {
        if (!_client.Connected) return;
        JsonBuilder b = new JsonBuilder();
        b.Str("type", "control-result");
        b.Str("slot", slot);
        b.Str("action", action);
        b.Bool("ok", ok);
        b.Str("error", error);
        _client.SendFire(b.ToString());
    }

    // ---- 설정 -----------------------------------------------------------
    private void OpenSettings()
    {
        using (FrmSettings dlg = new FrmSettings(_config.ServerWsUrl, _config.Token))
        {
            if (dlg.ShowDialog(this) != DialogResult.OK) return;
            if (!string.IsNullOrEmpty(dlg.ServerUrl)) _config.ServerWsUrl = dlg.ServerUrl;
            _config.Token = dlg.Token;
            _config.Save(_dir);
            Log("설정을 저장했습니다(viewer.json). 다시 연결합니다.");
            Reconnect();
        }
    }

    private void OpenViewerPages()
    {
        try
        {
            Uri uri = new Uri(_config.ServerWsUrl);
            string baseUrl = uri.Scheme == "wss" ? "https://" + uri.Host : "http://" + uri.Host;
            if (!uri.IsDefaultPort) baseUrl = baseUrl + ":" + uri.Port.ToString(CultureInfo.InvariantCulture);
            Process.Start(baseUrl + "/front-viewer/");
        }
        catch (Exception ex)
        {
            Log("보는 화면을 열지 못했습니다: " + ex.Message);
        }
    }

    // ---- 화면 표시 -------------------------------------------------------
    private void RefreshStatus()
    {
        if (_closing) return;
        try
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action(RefreshStatus));
                return;
            }
            StringBuilder sb = new StringBuilder();
            sb.Append(_client.Connected ? "● 서버 연결됨" : "○ 서버 연결 안 됨");
            sb.Append("   ·   ");
            sb.Append(ShortSlot("smp"));
            sb.Append("   ·   ");
            sb.Append(ShortSlot("cctv"));
            string text = sb.ToString();
            if (_statusLabel.Text != text)
            {
                _statusLabel.Text = text;
                _statusLabel.ForeColor = _client.Connected ? Color.FromArgb(20, 130, 70) : Color.FromArgb(190, 60, 60);
            }
        }
        catch (Exception)
        {
            // 창이 닫히는 중.
        }
    }

    private string ShortSlot(string id)
    {
        SlotRuntime rt;
        if (!_slots.TryGetValue(id, out rt)) return "-";
        string name = id == "smp" ? "1번 창" : "2번 창";
        if (rt.Handle == IntPtr.Zero) return name + " 없음";
        if (rt.OnDemand && !rt.Watching) return name + " 대기(시청 전)";
        long age = NowMs() - rt.LastSentMs;
        string state = rt.Seq == 0 ? "대기" : (age < 6000 ? "보내는 중" : "멈춤");
        return name + " " + state;
    }

    private void Log(string text)
    {
        if (string.IsNullOrEmpty(text) || _closing) return;
        try
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<string>(Log), text);
                return;
            }
            if (_logBox == null) return;
            string line = DateTime.Now.ToString("HH:mm:ss", CultureInfo.InvariantCulture) + "  " + text;
            _logBox.AppendText(line + Environment.NewLine);
            if (_logBox.TextLength > 24000)
            {
                _logBox.Text = _logBox.Text.Substring(_logBox.TextLength - 14000);
            }
        }
        catch (Exception)
        {
            // 기록 실패는 무시.
        }
    }

    private static long NowMs()
    {
        return DateTime.UtcNow.Ticks / TimeSpan.TicksPerMillisecond;
    }
}

// ============================================================================
// 11. 시작
// ============================================================================
internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        // TLS 1.2/1.1/TLS 1.0 을 함께 켠다(.NET Framework 4.x 기본값은 TLS 1.0 이라
        // 최신 서버(Caddy·Let's Encrypt)와 핸드셰이크가 실패할 수 있다).
        //   3072 = Tls12, 768 = Tls11, 192 = Tls, 12288 = Tls13(.NET 4.8 이상에서만 존재 — 없으면 무시)
        ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)768 | SecurityProtocolType.Tls;
        try { ServicePointManager.SecurityProtocol |= (SecurityProtocolType)12288; } catch { }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string dir = Path.GetDirectoryName(Application.ExecutablePath);
        if (string.IsNullOrEmpty(dir)) dir = Environment.CurrentDirectory;
        AppConfig config = AppConfig.Load(dir);
        WindowStore windows = new WindowStore(dir);
        Application.Run(new FormMain(config, windows, dir));
    }
}
