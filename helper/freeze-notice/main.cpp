// modrewind-freeze-notice: the small notice window ("Skyrim looks frozen", "Skyrim crashed").
//
// Started by the app (lib/freeze-notice.js) when it sees a freeze in a running game; never by the game. It is a window
// of its own: always on top, never activated (the keyboard and mouse stay with the game, even when its x is clicked),
// no taskbar button, and it neither draws into the game nor sends it a message. It sits where Windows' own notices do:
// the bottom right of the main screen (the one with the taskbar clock), 24 px inside its work area, so just above a
// taskbar of any height, and it grows upward with its lines. A game in exclusive full screen covers every window; when
// Windows says one is running, it is on the main screen and there is a second screen, the notice goes to that one.
//
// It closes on its x, when the app that started it (--parent) ends, or when the game (--game) ends; the app also ends it
// when the game moves again. The words come from the app: --title, then one --line each; **text** is drawn bold.
//
// After a crash (lib/crash-notice.js) there is no game, so --game is left out.
// It then has one button (--button) that opens ModRewind's own page (--open, nothing but http://127.0.0.1) and closes.
//
//   modrewind-freeze-notice.exe --parent <pid> [--game <pid>] --title <text> --line <text> [--line <text>...]
//       [--button <text> --open <address>]
//   --render <file.bmp>   draw the window into a picture and end, showing nothing (for checking the look)
//   --open-only <address> open that page of ModRewind and end (what the button starts, outside the tray's group)

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <Windows.h>
#include <winhttp.h>
#include <ShellScalingApi.h>
#include <objbase.h>
#include <shellapi.h>
#include <windowsx.h>

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cwchar>
#include <string>
#include <vector>

namespace
{
    // ModRewind's dark theme (web/public/style.css): --panel, --text, --muted, --amber, --warn-line, --btn-p-bg and -text.
    constexpr COLORREF kPanel = RGB(0x1b, 0x1e, 0x26);
    constexpr COLORREF kText = RGB(0xf1, 0xf5, 0xf9);
    constexpr COLORREF kMuted = RGB(0xad, 0xb5, 0xc4);
    constexpr COLORREF kAmber = RGB(0xf6, 0xc4, 0x53);
    constexpr COLORREF kLine = RGB(0x7a, 0x5c, 0x28);
    constexpr COLORREF kButton = RGB(0xe0, 0xa0, 0x30);
    constexpr COLORREF kButtonText = RGB(0x14, 0x16, 0x1b);

    std::wstring g_title;
    std::vector<std::wstring> g_lines;
    std::wstring g_button, g_open;
    int g_dpi = 96;
    SIZE g_size{};
    RECT g_close{};
    RECT g_press{}; // the button, empty when there is none
    HFONT g_plain = nullptr, g_bold = nullptr, g_head = nullptr, g_small = nullptr;

    int Px(int v) { return MulDiv(v, g_dpi, 96); }

    HFONT Font(int points, int weight)
    {
        return CreateFontW(-MulDiv(points, g_dpi, 72), 0, 0, 0, weight, FALSE, FALSE, FALSE, DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Segoe UI");
    }

    // One line: runs between ** markers alternate plain and bold. Returns its width; draws when draw is set.
    int Line(HDC dc, const std::wstring& text, int x, int y, bool draw)
    {
        int width = 0;
        bool bold = false;
        size_t from = 0;
        for (;;) {
            const size_t mark = text.find(L"**", from);
            const std::wstring run = text.substr(from, mark == std::wstring::npos ? std::wstring::npos : mark - from);
            if (!run.empty()) {
                SelectObject(dc, bold ? g_bold : g_plain);
                SetTextColor(dc, bold ? kText : kMuted);
                SIZE s{};
                GetTextExtentPoint32W(dc, run.c_str(), static_cast<int>(run.size()), &s);
                if (draw) TextOutW(dc, x + width, y, run.c_str(), static_cast<int>(run.size()));
                width += s.cx;
            }
            if (mark == std::wstring::npos) return width;
            bold = !bold;
            from = mark + 2;
        }
    }

    // As wide as the longest line, so no line ever wraps or is cut.
    void Measure()
    {
        g_plain = Font(11, FW_NORMAL);
        g_bold = Font(11, FW_BOLD);
        g_head = Font(14, FW_SEMIBOLD);
        g_small = Font(12, FW_NORMAL);
        HDC dc = CreateCompatibleDC(nullptr);
        SelectObject(dc, g_head);
        SIZE s{};
        GetTextExtentPoint32W(dc, g_title.c_str(), static_cast<int>(g_title.size()), &s);
        int width = s.cx + Px(36);
        for (const auto& l : g_lines) width = std::max(width, Line(dc, l, 0, 0, false));
        const int lines = Px(52) + Px(24) * static_cast<int>(g_lines.size());
        g_press = {};
        if (!g_button.empty()) {
            SelectObject(dc, g_bold);
            SIZE b{};
            GetTextExtentPoint32W(dc, g_button.c_str(), static_cast<int>(g_button.size()), &b);
            g_press = { Px(20), lines + Px(6), Px(20) + b.cx + Px(32), lines + Px(38) };
            width = std::max(width, static_cast<int>(b.cx) + Px(32));
        }
        DeleteDC(dc);
        g_size = { width + Px(38), g_button.empty() ? lines + Px(12) : static_cast<int>(g_press.bottom) + Px(16) };
        g_close = { g_size.cx - Px(34), Px(8), g_size.cx - Px(8), Px(34) };
    }

    void Paint(HDC dc)
    {
        const RECT all{ 0, 0, g_size.cx, g_size.cy };
        HBRUSH panel = CreateSolidBrush(kPanel), line = CreateSolidBrush(kLine), amber = CreateSolidBrush(kAmber);
        FillRect(dc, &all, panel);
        FrameRect(dc, &all, line);
        const RECT bar{ 0, 0, Px(4), g_size.cy };
        FillRect(dc, &bar, amber);
        DeleteObject(panel);
        DeleteObject(line);
        DeleteObject(amber);

        SetBkMode(dc, TRANSPARENT);
        SelectObject(dc, g_head);
        SetTextColor(dc, kAmber);
        TextOutW(dc, Px(20), Px(12), g_title.c_str(), static_cast<int>(g_title.size()));
        SelectObject(dc, g_small);
        SetTextColor(dc, kMuted);
        RECT x = g_close;
        DrawTextW(dc, L"✕", 1, &x, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
        int y = Px(48);
        for (const auto& l : g_lines) {
            Line(dc, l, Px(20), y, true);
            y += Px(24);
        }
        if (!g_button.empty()) {
            HBRUSH fill = CreateSolidBrush(kButton);
            FillRect(dc, &g_press, fill);
            DeleteObject(fill);
            SelectObject(dc, g_bold);
            SetTextColor(dc, kButtonText);
            RECT b = g_press;
            DrawTextW(dc, g_button.c_str(), -1, &b, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);
        }
    }

    // ModRewind's own page, in the player's browser. Their click is what lets it come to the front.
    // Only ModRewind's own page: http://127.0.0.1:<port>, then nothing, or /, ? or #. A start that only looked right
    // would let "http://127.0.0.1:47830@another.site" through.
    bool OwnPage(const std::wstring& url)
    {
        const std::wstring start = L"http://127.0.0.1:";
        if (url.rfind(start, 0) != 0) return false;
        size_t i = start.size();
        while (i < url.size() && url[i] >= L'0' && url[i] <= L'9') ++i;
        const size_t digits = i - start.size();
        if (digits < 1 || digits > 5) return false;
        if (i < url.size() && url[i] != L'/' && url[i] != L'?' && url[i] != L'#') return false;
        for (const wchar_t c : url) {
            if (c <= L' ' || c == 0x7F || c == L'@' || c == L'\\' || c == L'"' || c == L'\'') return false;
        }
        return true;
    }

    // Asks ModRewind to show the page it already has open (lib/page-open.js). false: open one.
    bool AlreadyOpen()
    {
        const size_t colon = std::wstring(L"http://127.0.0.1").size();
        const INTERNET_PORT port = static_cast<INTERNET_PORT>(wcstoul(g_open.c_str() + colon + 1, nullptr, 10));
        const size_t hash = g_open.find(L'#');
        std::string body = "{\"part\":\"";
        // OwnPage has let through no quote, backslash, space or control character.
        for (size_t i = hash; hash != std::wstring::npos && i < g_open.size(); ++i) {
            if (g_open[i] < 0x7F) body += static_cast<char>(g_open[i]);
        }
        body += "\"}";
        bool handled = false;
        HINTERNET session = WinHttpOpen(L"ModRewind", WINHTTP_ACCESS_TYPE_NO_PROXY, nullptr, nullptr, 0);
        if (!session) return false;
        WinHttpSetTimeouts(session, 2000, 2000, 2000, 10000);
        HINTERNET connection = WinHttpConnect(session, L"127.0.0.1", port, 0);
        HINTERNET request = connection ? WinHttpOpenRequest(connection, L"POST", L"/api/page/open", nullptr, nullptr, nullptr, 0) : nullptr;
        const wchar_t* headers = L"X-ModRewind: 1\r\nContent-Type: application/json\r\n";
        if (request && WinHttpSendRequest(request, headers, static_cast<DWORD>(-1), body.data(), static_cast<DWORD>(body.size()),
                static_cast<DWORD>(body.size()), 0) && WinHttpReceiveResponse(request, nullptr)) {
            char answer[256]{};
            DWORD got = 0;
            if (WinHttpReadData(request, answer, sizeof(answer) - 1, &got)) handled = strstr(answer, "\"handled\":true") != nullptr;
        }
        if (request) WinHttpCloseHandle(request);
        if (connection) WinHttpCloseHandle(connection);
        WinHttpCloseHandle(session);
        return handled;
    }

    void ShellOpen()
    {
        if (!OwnPage(g_open)) return; // the sink itself: nothing but ModRewind's own page is ever opened (security review S5)
        SHELLEXECUTEINFOW run{};
        run.cbSize = sizeof(run);
        run.fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI; // finish before this program ends
        run.lpVerb = L"open";
        run.lpFile = g_open.c_str();
        run.nShow = SW_SHOWNORMAL;
        ShellExecuteExW(&run);
    }

    // The tray keeps this program in a group that ends with ModRewind (helper/tray). A browser started from here must
    // not be in it, so a copy of this program steps out of the group and opens the page.
    void Open()
    {
        wchar_t self[MAX_PATH * 2]{};
        if (GetModuleFileNameW(nullptr, self, static_cast<DWORD>(std::size(self)))) {
            std::wstring command = L"\"" + std::wstring(self) + L"\" --open-only \"" + g_open + L"\"";
            STARTUPINFOW si{ sizeof(si) };
            PROCESS_INFORMATION pi{};
            if (g_open.find(L'"') == std::wstring::npos
                && CreateProcessW(self, command.data(), nullptr, nullptr, FALSE, CREATE_BREAKAWAY_FROM_JOB, nullptr, nullptr, &si, &pi)) {
                AllowSetForegroundWindow(pi.dwProcessId);
                CloseHandle(pi.hThread);
                CloseHandle(pi.hProcess);
                return;
            }
        }
        ShellOpen(); // a group that doesn't let anything out (not the tray's)
    }

    LRESULT CALLBACK WindowProc(HWND w, UINT msg, WPARAM wp, LPARAM lp)
    {
        switch (msg) {
        case WM_MOUSEACTIVATE:
            return MA_NOACTIVATE;
        case WM_LBUTTONUP: {
            const POINT p{ GET_X_LPARAM(lp), GET_Y_LPARAM(lp) };
            if (PtInRect(&g_close, p)) DestroyWindow(w);
            else if (PtInRect(&g_press, p)) {
                ShowWindow(w, SW_HIDE);
                Open();
                DestroyWindow(w);
            }
            return 0;
        }
        case WM_SETCURSOR: {
            POINT p{};
            GetCursorPos(&p);
            ScreenToClient(w, &p);
            SetCursor(LoadCursorW(nullptr, PtInRect(&g_press, p) || PtInRect(&g_close, p) ? IDC_HAND : IDC_ARROW));
            return TRUE;
        }
        case WM_TIMER:
            // A borderless game can put itself back on top.
            SetWindowPos(w, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            return 0;
        case WM_PAINT: {
            PAINTSTRUCT ps;
            HDC dc = BeginPaint(w, &ps);
            Paint(dc);
            EndPaint(w, &ps);
            return 0;
        }
        case WM_DESTROY:
            PostQuitMessage(0);
            return 0;
        default:
            return DefWindowProcW(w, msg, wp, lp);
        }
    }

    struct Find
    {
        DWORD pid;
        HWND window;
        long long area;
    };

    // The game's biggest visible window. Reads window facts only; sends it nothing.
    BOOL CALLBACK EachWindow(HWND w, LPARAM lp)
    {
        auto* f = reinterpret_cast<Find*>(lp);
        DWORD pid = 0;
        GetWindowThreadProcessId(w, &pid);
        RECT r{};
        if (pid != f->pid || !IsWindowVisible(w) || !GetWindowRect(w, &r)) return TRUE;
        const long long area = static_cast<long long>(r.right - r.left) * (r.bottom - r.top);
        if (area > f->area) {
            f->area = area;
            f->window = w;
        }
        return TRUE;
    }

    struct Other
    {
        HMONITOR not_this;
        HMONITOR found;
    };

    BOOL CALLBACK EachMonitor(HMONITOR m, HDC, LPRECT, LPARAM lp)
    {
        auto* o = reinterpret_cast<Other*>(lp);
        if (m == o->not_this) return TRUE;
        o->found = m;
        return FALSE;
    }

    // The main screen, unless a game in exclusive full screen covers it and there is another one.
    HMONITOR PickMonitor(DWORD gamePid)
    {
        const HMONITOR primary = MonitorFromPoint(POINT{ 0, 0 }, MONITOR_DEFAULTTOPRIMARY);
        QUERY_USER_NOTIFICATION_STATE state{};
        if (FAILED(SHQueryUserNotificationState(&state)) || state != QUNS_RUNNING_D3D_FULL_SCREEN) return primary;
        // A game known to be on another screen leaves the main one clear.
        Find f{ gamePid, nullptr, 0 };
        EnumWindows(EachWindow, reinterpret_cast<LPARAM>(&f));
        if (f.window && MonitorFromWindow(f.window, MONITOR_DEFAULTTOPRIMARY) != primary) return primary;
        Other o{ primary, nullptr };
        EnumDisplayMonitors(nullptr, nullptr, EachMonitor, reinterpret_cast<LPARAM>(&o));
        return o.found ? o.found : primary;
    }

    bool Render(const wchar_t* file)
    {
        Measure();
        BITMAPINFO bi{};
        bi.bmiHeader = { sizeof(BITMAPINFOHEADER), g_size.cx, g_size.cy, 1, 32, BI_RGB, 0, 0, 0, 0, 0 };
        void* bits = nullptr;
        HDC dc = CreateCompatibleDC(nullptr);
        HBITMAP bmp = CreateDIBSection(dc, &bi, DIB_RGB_COLORS, &bits, nullptr, 0);
        if (!bmp) return false;
        SelectObject(dc, bmp);
        Paint(dc);
        GdiFlush();
        const DWORD bytes = static_cast<DWORD>(g_size.cx * g_size.cy * 4);
        BITMAPFILEHEADER head{};
        head.bfType = 0x4D42;
        head.bfOffBits = sizeof(head) + sizeof(BITMAPINFOHEADER);
        head.bfSize = head.bfOffBits + bytes;
        FILE* out = nullptr;
        if (_wfopen_s(&out, file, L"wb") != 0 || !out) return false;
        fwrite(&head, sizeof(head), 1, out);
        fwrite(&bi.bmiHeader, sizeof(BITMAPINFOHEADER), 1, out);
        fwrite(bits, 1, bytes, out);
        fclose(out);
        DeleteDC(dc);
        DeleteObject(bmp);
        return true;
    }
}

int WINAPI wWinMain(_In_ HINSTANCE instance, _In_opt_ HINSTANCE, _In_ PWSTR, _In_ int)
{
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    int argc = 0;
    wchar_t** argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    DWORD parentPid = 0, gamePid = 0;
    bool hasGame = false;
    const wchar_t* render = nullptr;
    bool openOnly = false;
    for (int i = 1; argv && i + 1 < argc; i += 2) {
        const std::wstring key = argv[i];
        const wchar_t* value = argv[i + 1];
        if (key == L"--parent") parentPid = wcstoul(value, nullptr, 10);
        else if (key == L"--game") {
            gamePid = wcstoul(value, nullptr, 10);
            hasGame = true;
        }
        else if (key == L"--button") g_button = value;
        else if (key == L"--open") g_open = value;
        else if (key == L"--title") g_title = value;
        else if (key == L"--line") g_lines.emplace_back(value);
        else if (key == L"--render") render = value;
        else if (key == L"--open-only") {
            g_open = value;
            openOnly = true;
        }
    }
    if (openOnly) {
        if (!OwnPage(g_open)) return 2;
        CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        if (!AlreadyOpen()) ShellOpen();
        return 0;
    }
    if (g_title.empty() || g_lines.empty()) return 2;
    // A button always has somewhere to go, and only ever to this PC.
    if (g_button.empty() != g_open.empty() || (!g_open.empty() && !OwnPage(g_open))) return 2;
    if (render) return Render(render) ? 0 : 1;

    // The app (and the game, when one is named) must be running, or there is nothing to say.
    const DWORD count = hasGame ? 2 : 1;
    HANDLE waits[2] = { OpenProcess(SYNCHRONIZE, FALSE, parentPid), hasGame ? OpenProcess(SYNCHRONIZE, FALSE, gamePid) : nullptr };
    if (!waits[0] || (hasGame && !waits[1])) return 3;
    if (WaitForMultipleObjects(count, waits, FALSE, 0) != WAIT_TIMEOUT) return 3;
    if (!g_open.empty()) CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);

    HMONITOR monitor = PickMonitor(gamePid);
    UINT dpiX = 96, dpiY = 96;
    if (SUCCEEDED(GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &dpiX, &dpiY))) g_dpi = static_cast<int>(dpiX);
    Measure();
    MONITORINFO mi{ sizeof(mi) };
    GetMonitorInfoW(monitor, &mi);
    // Bottom right of the work area; never past its left or top edge.
    const int x = std::max(static_cast<int>(mi.rcWork.left), static_cast<int>(mi.rcWork.right - g_size.cx) - Px(24));
    const int y = std::max(static_cast<int>(mi.rcWork.top), static_cast<int>(mi.rcWork.bottom - g_size.cy) - Px(24));

    WNDCLASSW wc{};
    wc.lpfnWndProc = WindowProc;
    wc.hInstance = instance;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.lpszClassName = L"ModRewindFreezeNotice";
    RegisterClassW(&wc);
    HWND w = CreateWindowExW(WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, wc.lpszClassName, g_title.c_str(),
        WS_POPUP, x, y, g_size.cx, g_size.cy, nullptr, nullptr, instance, nullptr);
    if (!w) return 1;
    SetWindowPos(w, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
    SetTimer(w, 1, 1000, nullptr);

    for (;;) {
        const DWORD r = MsgWaitForMultipleObjects(count, waits, FALSE, INFINITE, QS_ALLINPUT);
        if (r != WAIT_OBJECT_0 + count) break; // the app or the game ended
        MSG msg;
        while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
            if (msg.message == WM_QUIT) return 0;
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    return 0;
}
