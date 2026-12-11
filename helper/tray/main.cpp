// ModRewind.exe: ModRewind's icon in the Windows tray. TECHNICAL.md, "The tray".
//
// One program per signed-in user. It runs the app's local server (node server.js) with no window, in a job object so
// no helper is ever left behind, and hears from it over the server's own standard output: nothing new listens anywhere.
//
//   server -> tray   "@tray ..." lines (lib/tray-link.js); every other line goes to data\logs\server.log
//   tray -> server   "quit", "session-end", "check-updates", one per line
//
//   ModRewind.exe [--quiet] [--app <folder with server.js>]
//   ModRewind.exe --show-file <path>   open the file's folder with it selected, in front, then end (show.cpp)
//   ModRewind.exe --front-title <text> bring the window with that in its title to the front, then end (show.cpp)
//   --quiet           started with Windows: no browser window, no pop-up
//   --render <file>   draw the four icons into a picture and end, showing nothing (for checking the look)
//
// A second start only asks the first to open its page. WM_CLOSE to the window "ModRewindTray" quits without asking
// (an installer's way in); wait for the mutex Local\ModRewind.Tray to know it has gone: it is held until the server
// has ended. While the first is quitting (event Local\ModRewind.Leaving) a second start waits for it, then takes over.
//
// Tests only: MODREWIND_TRAY_NAME (separate names from a real copy), MODREWIND_TRAY_TRACE (a file that says what
// would be seen), MODREWIND_TRAY_ANSWER (answers its questions without showing them), MODREWIND_TRAY_REG (another
// registry key for Start with Windows), MODREWIND_TRAY_GAME (0/1 instead of looking for Skyrim),
// MODREWIND_TRAY_SILENT_MS, MODREWIND_TRAY_NO_ICON, MODREWIND_NO_BROWSER.

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <Windows.h>
#include <CommCtrl.h>
#include <shellapi.h>
#include <tlhelp32.h>
#include <objbase.h>
#include <windowsx.h>

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cwchar>
#include <string>
#include <thread>
#include <vector>

#include "show.h"

#pragma comment(linker, "\"/manifestdependency:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'\"")

namespace
{
    constexpr wchar_t kTipWaiting[] = L"ModRewind: waiting for Skyrim";
    constexpr wchar_t kTipWatching[] = L"ModRewind: watching Skyrim";
    constexpr wchar_t kTipFrozen[] = L"ModRewind: Skyrim looks frozen";
    constexpr wchar_t kTipCrashed[] = L"ModRewind: Skyrim crashed";
    constexpr wchar_t kTipStopped[] = L"ModRewind stopped. Open it to start again";

    constexpr wchar_t kRunValue[] = L"ModRewind"; // the one startup entry, shared with the installer
    constexpr wchar_t kReleases[] = L"https://github.com/awesmdiver/modrewind/releases/latest";

    enum class State { waiting, watching, frozen, crashed, stopped };
    enum : UINT { kMsgIcon = WM_APP + 1, kMsgLine, kMsgEnded, kMsgOpenAsked };
    enum : UINT { kCmdOpen = 100, kCmdWhy, kCmdStartup, kCmdUpdates, kCmdQuit, kCmdHeader };
    enum : UINT_PTR { kTimer = 1 };

    struct Line
    {
        unsigned generation;
        std::string text;
    };

    HINSTANCE g_instance = nullptr;
    HWND g_window = nullptr;
    UINT g_taskbarCreated = 0;
    std::wstring g_app, g_names, g_trace, g_logFile;
    bool g_iconShown = false;
    State g_state = State::waiting;
    std::string g_lastCrash;      // run id, or empty
    bool g_gameSaid = false;      // the server says a game is running
    int g_port = 47830;
    bool g_listening = false;
    bool g_quitting = false;
    bool g_asking = false;        // one of our boxes is up
    HWND g_box = nullptr;         // that box
    HANDLE g_leaving = nullptr;   // set once this copy is on its way out
    std::wstring g_pendingOpen;   // a page to open as soon as the server listens ("" none, "/" the front)
    bool g_pendingSet = false;
    bool g_checking = false;      // Check for updates is waiting for its answer
    ULONGLONG g_checkingSince = 0;
    bool g_loud = false;          // the player is waiting on this start, so say why it failed
    std::wstring g_asked;         // the page asked of the server, awaiting its answer
    ULONGLONG g_askedAt = 0;      // when (0: nothing awaited)
    constexpr ULONGLONG kPageWaitMs = 12000; // then it is opened anyway: the click never goes unanswered

    HANDLE g_job = nullptr, g_process = nullptr, g_toServer = nullptr, g_endWait = nullptr;
    unsigned g_generation = 0;
    ULONGLONG g_heard = 0;        // unbiased time (ms) of the server's last word
    ULONGLONG g_silentMs = 45000;
    constexpr ULONGLONG kUpdateWaitMs = 20000; // the server gives GitHub 8 s (lib/update-check.js)
    std::thread g_reader;         // reads what the server says
    CRITICAL_SECTION g_logLock;

    std::wstring Env(const wchar_t* name)
    {
        const DWORD n = GetEnvironmentVariableW(name, nullptr, 0);
        if (!n) return {};
        std::wstring out(n, L'\0');
        out.resize(GetEnvironmentVariableW(name, out.data(), n));
        return out;
    }

    std::string Utf8(const std::wstring& w)
    {
        if (w.empty()) return {};
        const int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
        std::string s(n, '\0');
        WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), s.data(), n, nullptr, nullptr);
        return s;
    }

    std::wstring Wide(const std::string& s)
    {
        if (s.empty()) return {};
        const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
        std::wstring w(n, L'\0');
        MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), w.data(), n);
        return w;
    }

    void Append(const std::wstring& file, const std::string& bytes)
    {
        HANDLE h = CreateFileW(file.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
            OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h == INVALID_HANDLE_VALUE) return;
        DWORD wrote = 0;
        WriteFile(h, bytes.data(), static_cast<DWORD>(bytes.size()), &wrote, nullptr);
        CloseHandle(h);
    }

    void Trace(const std::wstring& line)
    {
        if (!g_trace.empty()) Append(g_trace, Utf8(line) + "\n");
    }

    // The server's log: 1 MB, one older file kept.
    void Log(const std::string& bytes)
    {
        EnterCriticalSection(&g_logLock);
        WIN32_FILE_ATTRIBUTE_DATA info{};
        if (GetFileAttributesExW(g_logFile.c_str(), GetFileExInfoStandard, &info) && (info.nFileSizeHigh || info.nFileSizeLow > 1024 * 1024)) {
            MoveFileExW(g_logFile.c_str(), (g_logFile + L".1").c_str(), MOVEFILE_REPLACE_EXISTING);
        }
        Append(g_logFile, bytes);
        LeaveCriticalSection(&g_logLock);
    }

    // Time that does not count sleep, so a PC waking up is not a silent server.
    ULONGLONG Now()
    {
        ULONGLONG t = 0;
        QueryUnbiasedInterruptTime(&t);
        return t / 10000;
    }

    bool Exists(const std::wstring& path) { return GetFileAttributesW(path.c_str()) != INVALID_FILE_ATTRIBUTES; }

    std::wstring ExePath()
    {
        std::wstring p(32768, L'\0');
        p.resize(GetModuleFileNameW(nullptr, p.data(), static_cast<DWORD>(p.size())));
        return p;
    }

    std::wstring FullPath(const std::wstring& path)
    {
        std::wstring p(32768, L'\0');
        p.resize(GetFullPathNameW(path.c_str(), static_cast<DWORD>(p.size()), p.data(), nullptr));
        return p;
    }

    // The folder with server.js: beside this program (installed), or two up from helper\bin (the repository).
    std::wstring FindApp()
    {
        std::wstring dir = ExePath();
        dir.resize(dir.find_last_of(L'\\'));
        if (Exists(dir + L"\\server.js")) return dir;
        const std::wstring up = FullPath(dir + L"\\..\\..");
        return Exists(up + L"\\server.js") ? up : std::wstring();
    }

    // The installer's mark beside server.js: data then lives outside the program folder (lib/data-dir.js).
    bool Installed() { return Exists(g_app + L"\\installed.marker"); }

    // ------------------------------------------------------------------------------------------------ the icon

    struct Pixels
    {
        int size = 0;
        std::vector<uint32_t> bgra; // straight alpha, top row first
    };

    Pixels BasePixels(int size)
    {
        Pixels p{ size, std::vector<uint32_t>(static_cast<size_t>(size) * size, 0) };
        HICON icon = static_cast<HICON>(LoadImageW(g_instance, MAKEINTRESOURCEW(1), IMAGE_ICON, size, size, LR_DEFAULTCOLOR));
        ICONINFO info{};
        if (!icon || !GetIconInfo(icon, &info)) return p;
        BITMAPINFO bi{};
        bi.bmiHeader = { sizeof(BITMAPINFOHEADER), size, -size, 1, 32, BI_RGB, 0, 0, 0, 0, 0 };
        HDC dc = CreateCompatibleDC(nullptr);
        GetDIBits(dc, info.hbmColor, 0, size, p.bgra.data(), &bi, DIB_RGB_COLORS);
        DeleteDC(dc);
        DeleteObject(info.hbmColor);
        DeleteObject(info.hbmMask);
        DestroyIcon(icon);
        return p;
    }

    // src over dst, both straight alpha; `cover` is how much of the pixel src covers (0..1).
    uint32_t Over(uint32_t dst, uint32_t rgb, double cover)
    {
        const double sa = cover, da = ((dst >> 24) & 255) / 255.0, a = sa + da * (1 - sa);
        if (a <= 0) return 0;
        auto mix = [&](int shift) {
            const double s = (rgb >> shift) & 255, d = (dst >> shift) & 255;
            return static_cast<uint32_t>((s * sa + d * da * (1 - sa)) / a + 0.5) << shift;
        };
        return (static_cast<uint32_t>(a * 255 + 0.5) << 24) | mix(16) | mix(8) | mix(0);
    }

    // The state's dot in the bottom right corner, ringed in the taskbar's dark so it reads on the icon (mockup).
    void Dot(Pixels& p, State state)
    {
        uint32_t colour = 0;
        if (state == State::watching) colour = 0x4caf6a;
        else if (state == State::frozen) colour = 0xe0a030;
        else if (state == State::crashed) colour = 0xe05252;
        else return;
        const double outer = p.size * 0.26, inner = outer - std::max(1.0, p.size / 16.0), centre = p.size - outer;
        for (int y = 0; y < p.size; ++y) {
            for (int x = 0; x < p.size; ++x) {
                int ring = 0, dot = 0;
                for (int sy = 0; sy < 4; ++sy) {
                    for (int sx = 0; sx < 4; ++sx) {
                        const double dx = x + (sx + 0.5) / 4 - centre, dy = y + (sy + 0.5) / 4 - centre, d = dx * dx + dy * dy;
                        ring += d <= outer * outer;
                        dot += d <= inner * inner;
                    }
                }
                uint32_t& px = p.bgra[static_cast<size_t>(y) * p.size + x];
                if (ring) px = Over(px, 0x252a36, ring / 16.0);
                if (dot) px = Over(px, colour, dot / 16.0);
            }
        }
    }

    HBITMAP Bitmap(const Pixels& p)
    {
        BITMAPINFO bi{};
        bi.bmiHeader = { sizeof(BITMAPINFOHEADER), p.size, -p.size, 1, 32, BI_RGB, 0, 0, 0, 0, 0 };
        void* bits = nullptr;
        HBITMAP bmp = CreateDIBSection(nullptr, &bi, DIB_RGB_COLORS, &bits, nullptr, 0);
        if (bmp) memcpy(bits, p.bgra.data(), p.bgra.size() * 4);
        return bmp;
    }

    HICON StateIcon(State state, int size)
    {
        Pixels p = BasePixels(size);
        Dot(p, state);
        ICONINFO info{};
        info.fIcon = TRUE;
        info.hbmColor = Bitmap(p);
        std::vector<uint8_t> none(static_cast<size_t>((size + 15) / 16 * 2) * size, 0);
        info.hbmMask = CreateBitmap(size, size, 1, 1, none.data());
        HICON icon = CreateIconIndirect(&info);
        DeleteObject(info.hbmColor);
        DeleteObject(info.hbmMask);
        return icon;
    }

    // The four icons side by side at 64 px on the taskbar colour, as a BMP.
    bool Render(const std::wstring& file)
    {
        constexpr int size = 64, pad = 16;
        const State states[] = { State::waiting, State::watching, State::frozen, State::crashed };
        const int w = pad + 4 * (size + pad), h = size + 2 * pad;
        std::vector<uint32_t> all(static_cast<size_t>(w) * h, 0xff252a36);
        for (int i = 0; i < 4; ++i) {
            Pixels p = BasePixels(size);
            Dot(p, states[i]);
            for (int y = 0; y < size; ++y) {
                for (int x = 0; x < size; ++x) {
                    const uint32_t s = p.bgra[static_cast<size_t>(y) * size + x];
                    uint32_t& d = all[static_cast<size_t>(y + pad) * w + pad + i * (size + pad) + x];
                    d = Over(d, s & 0xffffff, ((s >> 24) & 255) / 255.0);
                }
            }
        }
        BITMAPFILEHEADER head{};
        head.bfType = 0x4D42;
        head.bfOffBits = sizeof(head) + sizeof(BITMAPINFOHEADER);
        head.bfSize = head.bfOffBits + static_cast<DWORD>(all.size() * 4);
        const BITMAPINFOHEADER info{ sizeof(BITMAPINFOHEADER), w, -h, 1, 32, BI_RGB, 0, 0, 0, 0, 0 };
        FILE* out = nullptr;
        if (_wfopen_s(&out, file.c_str(), L"wb") != 0 || !out) return false;
        fwrite(&head, sizeof(head), 1, out);
        fwrite(&info, sizeof(info), 1, out);
        fwrite(all.data(), 4, all.size(), out);
        fclose(out);
        return true;
    }

    const wchar_t* Tip(State s)
    {
        switch (s) {
        case State::watching: return kTipWatching;
        case State::frozen: return kTipFrozen;
        case State::crashed: return kTipCrashed;
        case State::stopped: return kTipStopped;
        default: return kTipWaiting;
        }
    }

    // Adds the icon, or changes the one there. Also how it comes back after Explorer restarts.
    void ShowIcon(bool add)
    {
        if (g_quitting || !Env(L"MODREWIND_TRAY_NO_ICON").empty()) return;
        NOTIFYICONDATAW n{};
        n.cbSize = sizeof(n);
        n.hWnd = g_window;
        n.uID = 1;
        n.uFlags = NIF_ICON | NIF_TIP | NIF_MESSAGE | NIF_SHOWTIP;
        n.uCallbackMessage = kMsgIcon;
        n.hIcon = StateIcon(g_state, GetSystemMetricsForDpi(SM_CXSMICON, GetDpiForSystem()));
        wcscpy_s(n.szTip, Tip(g_state));
        if (!add && g_iconShown) {
            g_iconShown = Shell_NotifyIconW(NIM_MODIFY, &n) != FALSE;
        } else {
            g_iconShown = Shell_NotifyIconW(NIM_ADD, &n) != FALSE; // not ready right at sign-in: the timer tries again
            if (g_iconShown) {
                n.uVersion = NOTIFYICON_VERSION_4;
                Shell_NotifyIconW(NIM_SETVERSION, &n);
                Trace(L"icon added");
            }
        }
        if (n.hIcon) DestroyIcon(n.hIcon);
    }

    void RemoveIcon()
    {
        if (!g_iconShown) return;
        NOTIFYICONDATAW n{};
        n.cbSize = sizeof(n);
        n.hWnd = g_window;
        n.uID = 1;
        Shell_NotifyIconW(NIM_DELETE, &n);
        g_iconShown = false;
    }

    void SetState(State s)
    {
        if (s == g_state) return;
        g_state = s;
        Trace(std::wstring(L"tip ") + Tip(s));
        ShowIcon(false);
    }

    // ------------------------------------------------------------------------------------------------ boxes

    // One box at a time. -> the pressed button's number (from 0), or -1 for its x / Esc.
    int Ask(const wchar_t* heading, const wchar_t* text, const std::vector<const wchar_t*>& buttons)
    {
        Trace(std::wstring(L"box ") + heading + (text ? std::wstring(L" | ") + text : L""));
        const std::wstring answer = Env(L"MODREWIND_TRAY_ANSWER");
        if (!answer.empty()) return _wtoi(answer.c_str());
        if (g_asking) return -1;
        g_asking = true;
        std::vector<TASKDIALOG_BUTTON> list;
        for (size_t i = 0; i < buttons.size(); ++i) list.push_back({ 1000 + static_cast<int>(i), buttons[i] });
        TASKDIALOGCONFIG c{};
        c.cbSize = sizeof(c);
        c.hInstance = g_instance;
        c.dwFlags = TDF_ALLOW_DIALOG_CANCELLATION | TDF_SIZE_TO_CONTENT;
        c.pszWindowTitle = L"ModRewind";
        c.pszMainInstruction = heading;
        c.pszContent = text;
        c.cButtons = static_cast<UINT>(list.size());
        c.pButtons = list.data();
        c.nDefaultButton = 1000;
        c.pfCallback = [](HWND w, UINT msg, WPARAM, LPARAM, LONG_PTR) -> HRESULT {
            if (msg == TDN_CREATED) {
                g_box = w;
                SetForegroundWindow(w);
            } else if (msg == TDN_DESTROYED) {
                g_box = nullptr;
            }
            return S_OK;
        };
        int pressed = 0;
        const HRESULT hr = TaskDialogIndirect(&c, &pressed, nullptr, nullptr);
        g_asking = false;
        return SUCCEEDED(hr) && pressed >= 1000 ? pressed - 1000 : -1;
    }

    void Say(const wchar_t* heading, const wchar_t* text) { Ask(heading, text, { L"OK" }); }

    // Leaving: a box still up is answered as if closed with its x, so it holds nothing back.
    void Leaving()
    {
        g_quitting = true;
        if (g_leaving) SetEvent(g_leaving);
        if (g_box) PostMessageW(g_box, TDM_CLICK_BUTTON, IDCANCEL, 0);
    }

    // Only ModRewind's own page on the port it listens on: http://127.0.0.1:<that port>, then nothing, or /, ? or #. A start
    // that only looked right would let "http://127.0.0.1:47830@another.site" through. Everything that fills the address
    // (Page(), from the server's words) ends here.
    bool OwnPage(const std::wstring& url)
    {
        const std::wstring start = L"http://127.0.0.1:" + std::to_wstring(g_port);
        if (url.rfind(start, 0) != 0) return false;
        if (url.size() > start.size() && url[start.size()] != L'/' && url[start.size()] != L'?' && url[start.size()] != L'#') return false;
        for (const wchar_t c : url) {
            if (c <= L' ' || c == 0x7F || c == L'@' || c == L'\\' || c == L'"' || c == L'\'') return false;
        }
        return true;
    }

    void ShellOpenNow(const std::wstring& what)
    {
        Trace(L"open " + what);
        if (!Env(L"MODREWIND_NO_BROWSER").empty()) return;
        ShellExecuteW(nullptr, L"open", what.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    }

    // Any address that came through the server's words: ModRewind's own page, or nothing (refused quietly, and logged).
    void ShellOpen(const std::wstring& what)
    {
        if (!OwnPage(what)) {
            Trace(L"refused " + what);
            Log("refused to open an address that is not ModRewind's own page\n");
            return;
        }
        ShellOpenNow(what);
    }

    // The tray's own two fixed addresses (the releases page and Windows' startup apps): literals, never from the server.
    void ShellOpenFixed(const wchar_t* fixed) { ShellOpenNow(fixed); }

    // ------------------------------------------------------------------------------------------------ the server

    // The reader ends when the server's pipe closes. Waited for, so it is never still writing the log as we exit.
    void EndReader()
    {
        if (!g_reader.joinable()) return;
        HANDLE thread = static_cast<HANDLE>(g_reader.native_handle());
        // Something outside the job still holding the pipe open: stop the read.
        for (int i = 0; i < 20 && WaitForSingleObject(thread, i ? 100 : 2000) == WAIT_TIMEOUT; ++i) CancelSynchronousIo(thread);
        if (WaitForSingleObject(thread, 0) == WAIT_OBJECT_0) g_reader.join();
        else g_reader.detach();
    }

    void ForgetServer()
    {
        if (g_endWait) UnregisterWaitEx(g_endWait, INVALID_HANDLE_VALUE);
        g_endWait = nullptr;
        if (g_toServer) CloseHandle(g_toServer);
        g_toServer = nullptr;
        if (g_job) {
            TerminateJobObject(g_job, 1); // only what this program started
            CloseHandle(g_job);
        }
        g_job = nullptr;
        if (g_process) {
            WaitForSingleObject(g_process, 5000);
            CloseHandle(g_process);
        }
        g_process = nullptr;
        g_listening = false;
        EndReader();
    }

    void ReadServer(HANDLE from, unsigned generation, HWND window)
    {
        std::string buffer;
        char chunk[4096];
        DWORD got = 0;
        while (ReadFile(from, chunk, sizeof(chunk), &got, nullptr) && got) {
            buffer.append(chunk, got);
            size_t end;
            while ((end = buffer.find('\n')) != std::string::npos) {
                std::string line = buffer.substr(0, end);
                buffer.erase(0, end + 1);
                if (!line.empty() && line.back() == '\r') line.pop_back();
                if (line.rfind("@tray ", 0) == 0) {
                    auto* msg = new Line{ generation, line.substr(6) };
                    if (!PostMessageW(window, kMsgLine, 0, reinterpret_cast<LPARAM>(msg))) delete msg;
                } else {
                    Log(line + "\r\n");
                }
            }
            if (buffer.size() > 65536) {
                Log(buffer);
                buffer.clear();
            }
        }
        if (!buffer.empty()) Log(buffer + "\r\n");
        CloseHandle(from);
    }

    void Failed(const wchar_t* heading, const wchar_t* text)
    {
        SetState(State::stopped);
        g_pendingSet = false;
        if (g_loud) {
            g_loud = false;
            Say(heading, text);
        }
    }

    void StartServer()
    {
        ForgetServer();
        g_generation++;
        g_gameSaid = false;

        std::wstring node = g_app + L"\\runtime\\node.exe";
        if (!Exists(node) && Installed()) {
            // The installed app runs only the Node.js it came with.
            Failed(L"ModRewind couldn't start", L"Some of its files are missing. Install it again.");
            return;
        }
        if (!Exists(node)) {
            wchar_t found[32768];
            node = SearchPathW(nullptr, L"node.exe", nullptr, 32768, found, nullptr) ? found : L"";
        }
        if (node.empty()) {
            Failed(L"ModRewind couldn't start", L"ModRewind needs Node.js, and it isn't installed on this PC yet.");
            return;
        }

        SECURITY_ATTRIBUTES inherit{ sizeof(inherit), nullptr, TRUE };
        HANDLE inRead = nullptr, inWrite = nullptr, outRead = nullptr, outWrite = nullptr;
        if (!CreatePipe(&inRead, &inWrite, &inherit, 0) || !CreatePipe(&outRead, &outWrite, &inherit, 0)) return;
        SetHandleInformation(inWrite, HANDLE_FLAG_INHERIT, 0);
        SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);

        g_job = CreateJobObjectW(nullptr, nullptr);
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limit{};
        // BREAKAWAY_OK: the notice helper uses it so the browser it opens is never one of ours.
        limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
        SetInformationJobObject(g_job, JobObjectExtendedLimitInformation, &limit, sizeof(limit));

        // Only the two pipe ends are handed to the server.
        HANDLE give[] = { inRead, outWrite };
        SIZE_T bytes = 0;
        InitializeProcThreadAttributeList(nullptr, 1, 0, &bytes);
        std::vector<uint8_t> memory(bytes);
        auto* attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(memory.data());
        InitializeProcThreadAttributeList(attributes, 1, 0, &bytes);
        UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, give, sizeof(give), nullptr, nullptr);
        STARTUPINFOEXW si{};
        si.StartupInfo.cb = sizeof(si);
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = inRead;
        si.StartupInfo.hStdOutput = outWrite;
        si.StartupInfo.hStdError = outWrite;
        si.lpAttributeList = attributes;

        std::wstring command = L"\"" + node + L"\" \"" + g_app + L"\\server.js\"";
        // Whether somebody is waiting to see the page (not a start with Windows): server.js, when another copy has the port.
        SetEnvironmentVariableW(L"MODREWIND_TRAY_ASKED", g_pendingSet ? L"1" : L"0");
        PROCESS_INFORMATION pi{};
        const BOOL started = CreateProcessW(node.c_str(), command.data(), nullptr, nullptr, TRUE,
            CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT, nullptr, g_app.c_str(), &si.StartupInfo, &pi);
        DeleteProcThreadAttributeList(attributes);
        CloseHandle(inRead);
        CloseHandle(outWrite);
        if (!started || !AssignProcessToJobObject(g_job, pi.hProcess)) {
            if (started) {
                TerminateProcess(pi.hProcess, 1);
                CloseHandle(pi.hThread);
                CloseHandle(pi.hProcess);
            }
            CloseHandle(inWrite);
            CloseHandle(outRead);
            Failed(L"ModRewind couldn't start", L"Windows didn't let it run.");
            return;
        }
        g_process = pi.hProcess;
        g_toServer = inWrite;
        g_heard = Now();
        g_reader = std::thread(ReadServer, outRead, g_generation, g_window);
        RegisterWaitForSingleObject(&g_endWait, g_process,
            [](void* generation, BOOLEAN) { PostMessageW(g_window, kMsgEnded, reinterpret_cast<WPARAM>(generation), 0); },
            reinterpret_cast<void*>(static_cast<uintptr_t>(g_generation)), INFINITE, WT_EXECUTEONLYONCE);
        ResumeThread(pi.hThread);
        CloseHandle(pi.hThread);
        Trace(L"server " + std::to_wstring(pi.dwProcessId));
        SetState(State::waiting);
    }

    bool Tell(const char* command)
    {
        if (!g_toServer) return false;
        const std::string line = std::string(command) + "\n";
        DWORD wrote = 0;
        return WriteFile(g_toServer, line.data(), static_cast<DWORD>(line.size()), &wrote, nullptr) != FALSE;
    }

    std::wstring Page(const std::wstring& part) { return L"http://127.0.0.1:" + std::to_wstring(g_port) + L"/" + part; }

    // The server knows whether a page is already open (lib/page-open.js): it shows that one, or says to open one.
    void AskPage(const std::wstring& part)
    {
        g_asked = part;
        g_askedAt = Now();
        const std::string line = "open " + (part.empty() ? std::string("-") : Utf8(part));
        if (!Tell(line.c_str())) {
            g_askedAt = 0;
            ShellOpen(Page(part));
        }
    }

    // The page is open but on a tab we can't turn to: say so, so the click does not look like nothing.
    void SayAlreadyOpen()
    {
        Trace(L"notice already open");
        if (!g_iconShown) return;
        NOTIFYICONDATAW n{};
        n.cbSize = sizeof(n);
        n.hWnd = g_window;
        n.uID = 1;
        n.uFlags = NIF_INFO;
        n.dwInfoFlags = NIIF_INFO;
        wcscpy_s(n.szInfoTitle, L"ModRewind");
        wcscpy_s(n.szInfo, L"ModRewind is already open in your browser.");
        Trace(Shell_NotifyIconW(NIM_MODIFY, &n) ? L"notice shown" : L"notice refused");
    }

    // Opens a page of ModRewind: at once, or when the server is listening, starting it again if it stopped.
    void Open(const std::wstring& part)
    {
        if (g_listening && g_state != State::stopped) {
            AskPage(part);
            return;
        }
        g_pendingOpen = part;
        g_pendingSet = true;
        g_loud = true;
        if (g_state == State::stopped || !g_process) StartServer();
    }

    bool SafeId(const std::string& id)
    {
        return !id.empty() && id.size() <= 100 && std::all_of(id.begin(), id.end(), [](char c) {
            return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_';
        });
    }

    std::vector<std::string> Words(const std::string& text)
    {
        std::vector<std::string> out;
        size_t from = 0;
        while (from < text.size()) {
            size_t to = text.find(' ', from);
            if (to == std::string::npos) to = text.size();
            if (to > from) out.push_back(text.substr(from, to - from));
            from = to + 1;
        }
        return out;
    }

    void Quit(bool ask);

    void Heard(const std::string& text)
    {
        const std::vector<std::string> w = Words(text);
        if (w.empty()) return;
        g_heard = Now();
        if (w[0] == "listening" && w.size() > 1) {
            g_port = atoi(w[1].c_str());
            g_listening = true;
            g_loud = false;
            Trace(L"listening " + std::to_wstring(g_port));
            SetState(State::waiting);
            if (g_pendingSet) {
                g_pendingSet = false;
                AskPage(g_pendingOpen);
            }
        } else if (w[0] == "page" && w.size() > 1) {
            if (w[1] == "new" && g_askedAt) ShellOpen(Page(g_asked));
            else if (w[1] == "behind") SayAlreadyOpen();
            g_askedAt = 0;
        } else if (w[0] == "status" && w.size() > 3) {
            g_lastCrash = SafeId(w[2]) && w[2] != "-" ? w[2] : "";
            g_gameSaid = w[3] == "1";
            SetState(w[1] == "watching" ? State::watching : w[1] == "frozen" ? State::frozen : w[1] == "crashed" ? State::crashed : State::waiting);
        } else if (w[0] == "port-modrewind" && w.size() > 1) {
            // Another copy of ModRewind is already watching: show its page and leave it to it.
            g_port = atoi(w[1].c_str());
            Trace(L"already running");
            // "handled": that copy has shown its open page.
            if (g_pendingSet && !(w.size() > 2 && w[2] == "handled")) ShellOpen(Page(g_pendingOpen));
            g_pendingSet = false;
            Quit(false);
        } else if (w[0] == "data-newer") {
            Failed(L"ModRewind couldn't start", L"Your history was saved by a newer ModRewind. Install the newer version again.");
        } else if (w[0] == "cannot-start" && w.size() > 1) {
            // lib/storage.js whyNot; the real reason is in the log.
            Failed(L"ModRewind couldn't start",
                w[1] == "full" ? L"Your drive is full. Free up space, then reopen ModRewind."
                : w[1] == "refused" ? L"Windows won't let ModRewind write to its folder. Check that nothing is blocking it, then reopen ModRewind."
                : L"Couldn't open your history (nothing was deleted). Check the log in ModRewind's data folder.");
        } else if (w[0] == "port-other" && w.size() > 1) {
            const std::wstring text2 = L"Something else is using port " + Wide(w[1]) + L", which ModRewind needs. Close that program, then open ModRewind again.";
            Failed(L"ModRewind couldn't start", text2.c_str());
        } else if (w[0] == "update" && w.size() > 1 && g_checking) {
            g_checking = false;
            const std::wstring mine = w.size() > 2 ? Wide(w[2]) : L"";
            if (w[1] == "newer" && w.size() > 3) {
                const std::wstring heading = L"ModRewind " + Wide(w[3]) + L" is ready";
                const std::wstring have = L"You have " + mine + L".";
                if (Ask(heading.c_str(), have.c_str(), { L"Open download page", L"Not now" }) == 0) ShellOpenFixed(kReleases);
            } else if (w[1] == "current") {
                const std::wstring have = L"You have " + mine + L".";
                Say(L"ModRewind is up to date", have.c_str());
            } else {
                Say(L"Couldn't check for updates", nullptr);
            }
        }
    }

    // ------------------------------------------------------------------------------------------------ the menu

    std::wstring RegBase()
    {
        const std::wstring test = Env(L"MODREWIND_TRAY_REG");
        return test.empty() ? L"Software\\Microsoft\\Windows\\CurrentVersion" : test;
    }
    std::wstring RunKey() { return RegBase() + L"\\Run"; }
    std::wstring ApprovedKey() { return RegBase() + (Env(L"MODREWIND_TRAY_REG").empty() ? L"\\Explorer\\StartupApproved\\Run" : L"\\StartupApproved\\Run"); }

    // The program the startup entry points at, or "" when there is no entry.
    std::wstring StartupProgram()
    {
        wchar_t value[2048];
        DWORD bytes = sizeof(value);
        if (RegGetValueW(HKEY_CURRENT_USER, RunKey().c_str(), kRunValue, RRF_RT_REG_SZ, nullptr, value, &bytes) != ERROR_SUCCESS) return {};
        std::wstring v = value;
        if (!v.empty() && v[0] == L'"') return v.substr(1, v.find(L'"', 1) - 1);
        return v.substr(0, v.find(L' '));
    }

    // Switched off in Windows' own startup list (Settings, or Task Manager): an odd first byte.
    bool SwitchedOffInWindows()
    {
        BYTE data[64]{};
        DWORD bytes = sizeof(data);
        return RegGetValueW(HKEY_CURRENT_USER, ApprovedKey().c_str(), kRunValue, RRF_RT_REG_BINARY, nullptr, data, &bytes) == ERROR_SUCCESS
            && bytes && (data[0] & 1);
    }

    bool StartsWithWindows()
    {
        const std::wstring program = StartupProgram();
        return !program.empty() && Exists(program) && !SwitchedOffInWindows();
    }

    void ToggleStartup()
    {
        if (StartsWithWindows()) {
            RegDeleteKeyValueW(HKEY_CURRENT_USER, RunKey().c_str(), kRunValue);
        } else {
            const std::wstring command = L"\"" + ExePath() + L"\" --quiet";
            RegSetKeyValueW(HKEY_CURRENT_USER, RunKey().c_str(), kRunValue, REG_SZ, command.c_str(),
                static_cast<DWORD>((command.size() + 1) * sizeof(wchar_t)));
            // The player's switch in Windows stays as they left it: say where it is instead.
            if (SwitchedOffInWindows()
                && Ask(L"Windows has this switched off", L"Turn ModRewind on in Windows' list of startup apps.", { L"Open startup apps", L"Not now" }) == 0) {
                ShellOpenFixed(L"ms-settings:startupapps");
            }
        }
        Trace(StartsWithWindows() ? L"startup on" : L"startup off");
    }

    bool GameRunning()
    {
        const std::wstring test = Env(L"MODREWIND_TRAY_GAME");
        if (!test.empty()) return test == L"1";
        if (g_gameSaid) return true;
        // Our own look too: it still works while the server is stopped or has not caught up. Names only.
        HANDLE all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (all == INVALID_HANDLE_VALUE) return false;
        PROCESSENTRY32W e{ sizeof(e) };
        bool found = false;
        for (BOOL more = Process32FirstW(all, &e); more && !found; more = Process32NextW(all, &e)) {
            found = _wcsicmp(e.szExeFile, L"SkyrimSE.exe") == 0 || _wcsicmp(e.szExeFile, L"SkyrimVR.exe") == 0;
        }
        CloseHandle(all);
        return found;
    }

    void Quit(bool ask)
    {
        if (g_quitting) return;
        if (ask && GameRunning()
            && Ask(L"Quit while Skyrim is running?", L"ModRewind won't notice a freeze in this game.", { L"Keep running", L"Quit" }) != 1) {
            Trace(L"kept running");
            return;
        }
        RemoveIcon();
        Leaving();
        DestroyWindow(g_window);
    }

    void Menu(int x, int y)
    {
        HMENU menu = CreatePopupMenu();
        AppendMenuW(menu, MF_STRING, kCmdHeader, L"ModRewind");
        AppendMenuW(menu, MF_STRING, kCmdOpen, L"Open ModRewind");
        AppendMenuW(menu, MF_STRING | (g_lastCrash.empty() ? MF_GRAYED : 0), kCmdWhy, L"See why: last crash");
        AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
        AppendMenuW(menu, MF_STRING | (StartsWithWindows() ? MF_CHECKED : 0), kCmdStartup, L"Start with Windows");
        AppendMenuW(menu, MF_STRING, kCmdUpdates, L"Check for updates");
        AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
        AppendMenuW(menu, MF_STRING, kCmdQuit, L"Quit");
        SetMenuDefaultItem(menu, kCmdOpen, FALSE);

        Pixels mark = BasePixels(GetSystemMetricsForDpi(SM_CXSMICON, GetDpiForSystem()));
        for (uint32_t& p : mark.bgra) { // menus want premultiplied alpha
            const uint32_t a = p >> 24;
            p = (a << 24) | ((((p >> 16) & 255) * a / 255) << 16) | ((((p >> 8) & 255) * a / 255) << 8) | ((p & 255) * a / 255);
        }
        MENUITEMINFOW item{ sizeof(item) };
        item.fMask = MIIM_BITMAP;
        item.hbmpItem = Bitmap(mark);
        SetMenuItemInfoW(menu, kCmdHeader, FALSE, &item);

        SetForegroundWindow(g_window); // or the menu would not close on a click elsewhere
        TrackPopupMenuEx(menu, TPM_RIGHTBUTTON | TPM_BOTTOMALIGN, x, y, g_window, nullptr);
        PostMessageW(g_window, WM_NULL, 0, 0);
        DestroyMenu(menu);
        DeleteObject(item.hbmpItem);
    }

    void Command(UINT id)
    {
        switch (id) {
        case kCmdHeader:
        case kCmdOpen: Open(L""); break;
        case kCmdWhy:
            if (!g_lastCrash.empty()) Open(L"#why/" + Wide(g_lastCrash));
            break;
        case kCmdStartup: ToggleStartup(); break;
        case kCmdUpdates:
            if (g_listening && g_state != State::stopped && Tell("check-updates")) {
                g_checking = true;
                g_checkingSince = Now();
            } else {
                Say(L"Couldn't check for updates", nullptr);
            }
            break;
        case kCmdQuit: Quit(true); break;
        }
    }

    LRESULT CALLBACK WindowProc(HWND w, UINT msg, WPARAM wp, LPARAM lp)
    {
        if (g_taskbarCreated && msg == g_taskbarCreated) {
            g_iconShown = false;
            ShowIcon(true);
            return 0;
        }
        switch (msg) {
        case kMsgIcon:
            if (LOWORD(lp) == WM_CONTEXTMENU) Menu(GET_X_LPARAM(wp), GET_Y_LPARAM(wp));
            else if (LOWORD(lp) == WM_LBUTTONDBLCLK || LOWORD(lp) == NIN_KEYSELECT) Open(L"");
            return 0;
        case WM_COMMAND:
            Command(LOWORD(wp));
            return 0;
        case kMsgLine: {
            Line* line = reinterpret_cast<Line*>(lp);
            const bool mine = line->generation == g_generation && !g_quitting;
            const std::string text = line->text;
            delete line;
            if (mine) Heard(text);
            return 0;
        }
        case kMsgEnded:
            if (static_cast<unsigned>(wp) != g_generation || g_quitting) return 0;
            // Its last words may still be on their way, and say why; give them the same turn first.
            SetTimer(w, 2, 500, nullptr);
            return 0;
        case kMsgOpenAsked:
            Open(L"");
            return 0;
        case WM_TIMER:
            if (wp == 2) {
                KillTimer(w, 2);
                DWORD code = 0;
                if (g_process && GetExitCodeProcess(g_process, &code) && code != STILL_ACTIVE) {
                    g_listening = false;
                    Trace(L"server ended " + std::to_wstring(code));
                    if (g_state != State::stopped) Failed(L"ModRewind couldn't start", L"It stopped while starting. Its log is in ModRewind's data folder.");
                }
                return 0;
            }
            if (!g_iconShown) ShowIcon(true);
            if (g_askedAt && Now() - g_askedAt > kPageWaitMs) {
                g_askedAt = 0;
                ShellOpen(Page(g_asked));
            }
            if (g_process && g_state != State::stopped && Now() - g_heard > g_silentMs) {
                Trace(L"server silent");
                SetState(State::stopped);
            }
            if (g_checking && Now() - g_checkingSince > kUpdateWaitMs) {
                g_checking = false;
                Say(L"Couldn't check for updates", nullptr);
            }
            return 0;
        case WM_QUERYENDSESSION:
            return TRUE;
        case WM_ENDSESSION:
            // Signing out or shutting down: no questions. The server notes the game it was watching was cut off.
            if (wp && !g_quitting) {
                Trace(L"session ending");
                Leaving(); // the server ending now is no failure: no box, and the icon does not come back
                if (Tell("session-end") && g_process) WaitForSingleObject(g_process, 3000);
                RemoveIcon();
                if (g_toServer) CloseHandle(g_toServer); // told: there is no "quit" to send on the way out
                g_toServer = nullptr;
                DestroyWindow(w);
            }
            return 0;
        case WM_CLOSE:
            Quit(false);
            return 0;
        case WM_DESTROY:
            PostQuitMessage(0);
            return 0;
        default:
            return DefWindowProcW(w, msg, wp, lp);
        }
    }
}

int WINAPI wWinMain(_In_ HINSTANCE instance, _In_opt_ HINSTANCE, _In_ PWSTR, _In_ int)
{
    g_instance = instance;
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

    bool quiet = false;
    std::wstring app, render, showFile, frontTitle;
    int argc = 0;
    wchar_t** argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    for (int i = 1; argv && i < argc; ++i) {
        const std::wstring key = argv[i];
        if (key == L"--quiet") quiet = true;
        else if (key == L"--app" && i + 1 < argc) app = argv[++i];
        else if (key == L"--render" && i + 1 < argc) render = argv[++i];
        else if (key == L"--show-file" && i + 1 < argc) showFile = argv[++i];
        else if (key == L"--front-title" && i + 1 < argc) frontTitle = argv[++i];
    }
    if (!render.empty()) return Render(render) ? 0 : 1;
    // A one-off job for the server, beside the running tray: no mutex, no icon, no server.
    if (!showFile.empty()) return modrewind::ShowFile(showFile.c_str());
    if (!frontTitle.empty()) return modrewind::FrontTitle(frontTitle.c_str());

    g_names = Env(L"MODREWIND_TRAY_NAME");
    g_trace = Env(L"MODREWIND_TRAY_TRACE");

    // One copy. The event comes first, so a second start can ask even while the first is still starting.
    HANDLE openAsked = CreateEventW(nullptr, FALSE, FALSE, (L"Local\\ModRewind.Open" + g_names).c_str());
    const std::wstring onlyName = L"Local\\ModRewind.Tray" + g_names;
    const std::wstring leavingName = L"Local\\ModRewind.Leaving" + g_names;
    HANDLE only = nullptr;
    bool taken = false;
    const auto take = [&] {
        only = CreateMutexW(nullptr, FALSE, onlyName.c_str());
        taken = !only || GetLastError() == ERROR_ALREADY_EXISTS;
    };
    take();
    // The first copy is quitting and its server is finishing up: wait for it, then be the one.
    for (const ULONGLONG until = GetTickCount64() + 35000; only && taken && GetTickCount64() < until;) {
        HANDLE event = OpenEventW(SYNCHRONIZE, FALSE, leavingName.c_str());
        const bool leaving = event && WaitForSingleObject(event, 0) == WAIT_OBJECT_0; // asked before the look
        if (event) CloseHandle(event);
        CloseHandle(only);
        take();
        if (!leaving) break;
        if (taken) Sleep(100);
    }
    if (taken) {
        if (!quiet) {
            AllowSetForegroundWindow(ASFW_ANY);
            SetEvent(openAsked);
        }
        return 0;
    }
    g_leaving = CreateEventW(nullptr, TRUE, FALSE, leavingName.c_str());
    if (g_leaving) ResetEvent(g_leaving);

    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    InitializeCriticalSection(&g_logLock);
    g_app = app.empty() ? FindApp() : FullPath(app);
    if (g_app.empty() || !Exists(g_app + L"\\server.js")) {
        if (!quiet) Say(L"ModRewind couldn't start", L"Some of its files are missing. Install it again.");
        return 1;
    }
    // Started with Windows, the working folder is System32; set our own.
    SetCurrentDirectoryW(g_app.c_str());

    std::wstring data = Env(L"MODREWIND_DATA_DIR");
    if (data.empty()) data = g_app + L"\\data";
    SetEnvironmentVariableW(L"MODREWIND_DATA_DIR", data.c_str()); // the server uses the same folder
    CreateDirectoryW(data.c_str(), nullptr);
    CreateDirectoryW((data + L"\\logs").c_str(), nullptr);
    g_logFile = data + L"\\logs\\server.log";
    SetEnvironmentVariableW(L"MODREWIND_TRAY", L"1");
    const std::wstring silent = Env(L"MODREWIND_TRAY_SILENT_MS");
    if (!silent.empty()) g_silentMs = _wtoi(silent.c_str());

    WNDCLASSW wc{};
    wc.lpfnWndProc = WindowProc;
    wc.hInstance = instance;
    const std::wstring windowClass = L"ModRewindTray" + g_names;
    wc.lpszClassName = windowClass.c_str();
    RegisterClassW(&wc);
    // A hidden ordinary window, not a message-only one: it has to hear "the taskbar is back" and "Windows is closing".
    g_window = CreateWindowExW(WS_EX_TOOLWINDOW, wc.lpszClassName, L"ModRewind", WS_POPUP, 0, 0, 0, 0, nullptr, nullptr, instance, nullptr);
    if (!g_window) return 1;
    g_taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
    SetProcessShutdownParameters(0x3FF, 0); // told before the game is closed

    Trace(std::wstring(L"tip ") + Tip(g_state));
    ShowIcon(true);
    HANDLE openWait = nullptr;
    RegisterWaitForSingleObject(&openWait, openAsked, [](void*, BOOLEAN) { PostMessageW(g_window, kMsgOpenAsked, 0, 0); },
        nullptr, INFINITE, WT_EXECUTEDEFAULT);
    SetTimer(g_window, kTimer, silent.empty() ? 5000 : 500, nullptr);

    if (!quiet) {
        g_pendingSet = true;
        g_loud = true;
    }
    StartServer();

    MSG msg;
    // g_quitting too: a box that was up when we were told to go may have taken the quit message with it.
    while (!g_quitting && GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    if (openWait) UnregisterWaitEx(openWait, INVALID_HANDLE_VALUE);
    CloseHandle(openAsked);
    // A check of a frozen game must not be cut off halfway, so the server is given the time one takes.
    // A stopped (or silent) one has nothing to finish.
    if (g_state != State::stopped && Tell("quit") && g_process) WaitForSingleObject(g_process, 25000);
    ForgetServer();
    Trace(L"quit");
    CloseHandle(only); // last: an installer, or a new start, waits for this
    return 0;
}
