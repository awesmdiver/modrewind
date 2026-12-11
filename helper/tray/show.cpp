// Show a file in Explorer, in front. Our server is a background program: Explorer started by it only flashes on the
// taskbar. This runs as its own short process, asks the shell to open the folder with the file selected (which uses a
// window already open on that folder), then brings that window forward by sharing input with whichever window is in
// front (the way Vortex Collection Tools brings its file dialogs forward). It says whether the window really got there.
// The path arrives as an argument; nothing is built into a command or a script.

#include <windows.h>

#include <exdisp.h>
#include <shlguid.h>
#include <shlobj.h>
#include <shobjidl.h>

#include <algorithm>
#include <string>

#include "show.h"

namespace
{
    template <class T>
    struct Com
    {
        T* p = nullptr;
        ~Com() { if (p) p->Release(); }
        T* operator->() const { return p; }
        T** operator&() { return &p; }
        explicit operator bool() const { return p != nullptr; }
    };

    std::wstring PathOf(PCIDLIST_ABSOLUTE pidl)
    {
        PWSTR text = nullptr;
        if (FAILED(SHGetNameFromIDList(pidl, SIGDN_FILESYSPATH, &text))) return {};
        std::wstring out = text;
        CoTaskMemFree(text);
        while (out.size() > 3 && out.back() == L'\\') out.pop_back();
        return out;
    }

    struct Found
    {
        HWND window = nullptr;
        HWND tab = nullptr;    // the folder's own part of that window
        bool showing = false;  // the folder is the tab that can be seen, not one behind another
    };

    // Windows 11 keeps a window's tabs as ShellTabWindowClass children, the one on show first. Without them (older
    // Windows) a window shows one folder.
    bool Showing(HWND window, HWND tab)
    {
        const HWND first = FindWindowExW(window, nullptr, L"ShellTabWindowClass", nullptr);
        return !first || !tab || first == tab || IsChild(first, tab);
    }

    // Turns the window to the folder's tab. Windows has no documented call for this: 0xA221 is Explorer's own "go to tab
    // N". Whether it worked is looked at, never assumed, so a Windows that drops it leads to the path on the page.
    bool ShowTab(const Found& found)
    {
        int count = 0;
        for (HWND t = nullptr; (t = FindWindowExW(found.window, t, L"ShellTabWindowClass", nullptr)) != nullptr;) ++count;
        for (int n = 1; n <= count; ++n) {
            const HWND first = FindWindowExW(found.window, nullptr, L"ShellTabWindowClass", nullptr);
            DWORD_PTR ignored = 0;
            SendMessageTimeoutW(first, WM_COMMAND, 0xA221, n, SMTO_ABORTIFHUNG, 1000, &ignored);
            for (int i = 0; i < 10; ++i) {
                if (Showing(found.window, found.tab)) return true;
                Sleep(30);
            }
        }
        return false;
    }

    // The Explorer window on this folder, if there is one. A tab on show wins over one behind.
    Found FolderWindow(const std::wstring& folder)
    {
        Found found;
        Com<IShellWindows> windows;
        if (FAILED(CoCreateInstance(CLSID_ShellWindows, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&windows)))) return found;
        long count = 0;
        windows->get_Count(&count);
        for (long i = 0; i < count && !found.showing; ++i) {
            VARIANT index{};
            index.vt = VT_I4;
            index.lVal = i;
            Com<IDispatch> item;
            if (FAILED(windows->Item(index, &item)) || !item) continue;
            Com<IWebBrowserApp> app;
            Com<IServiceProvider> services;
            Com<IShellBrowser> browser;
            Com<IShellView> view;
            Com<IFolderView> folderView;
            Com<IPersistFolder2> shown;
            if (FAILED(item->QueryInterface(IID_PPV_ARGS(&app))) || FAILED(item->QueryInterface(IID_PPV_ARGS(&services))) ||
                FAILED(services->QueryService(SID_STopLevelBrowser, IID_PPV_ARGS(&browser))) || FAILED(browser->QueryActiveShellView(&view)) ||
                FAILED(view->QueryInterface(IID_PPV_ARGS(&folderView))) || FAILED(folderView->GetFolder(IID_PPV_ARGS(&shown)))) {
                continue;
            }
            PIDLIST_ABSOLUTE pidl = nullptr;
            if (FAILED(shown->GetCurFolder(&pidl)) || !pidl) continue;
            const bool same = _wcsicmp(PathOf(pidl).c_str(), folder.c_str()) == 0;
            CoTaskMemFree(pidl);
            if (!same) continue;
            SHANDLE_PTR top = 0;
            if (FAILED(app->get_HWND(&top)) || !top) continue;
            found.window = reinterpret_cast<HWND>(top);
            found.tab = nullptr;
            if (FAILED(browser->GetWindow(&found.tab))) found.tab = nullptr;
            found.showing = Showing(found.window, found.tab);
        }
        return found;
    }

    bool InFront(HWND window)
    {
        const HWND front = GetForegroundWindow();
        return front && (front == window || GetAncestor(front, GA_ROOTOWNER) == window);
    }

    struct Titled
    {
        const wchar_t* text;
        HWND window = nullptr;
    };

    // Windows hands them over front to back, so the first is the one used last.
    BOOL CALLBACK FindTitled(HWND window, LPARAM into)
    {
        auto* wanted = reinterpret_cast<Titled*>(into);
        wchar_t title[512]{};
        if (IsWindowVisible(window) && GetWindowTextW(window, title, 512) && wcsstr(title, wanted->text)) {
            wanted->window = window;
            return FALSE;
        }
        return TRUE;
    }

    bool BringForward(HWND window)
    {
        if (IsIconic(window)) ShowWindow(window, SW_RESTORE);
        for (int attempt = 0; attempt < 4; ++attempt) {
            const HWND front = GetForegroundWindow();
            const DWORD theirs = front ? GetWindowThreadProcessId(front, nullptr) : 0;
            const DWORD mine = GetCurrentThreadId();
            const bool attached = theirs && theirs != mine && AttachThreadInput(mine, theirs, TRUE);
            // The second time round: a key nothing uses, so Windows counts this program as the last to be typed at.
            if (attempt) {
                INPUT key{};
                key.type = INPUT_KEYBOARD;
                key.ki.wVk = 0xE8;
                key.ki.dwFlags = KEYEVENTF_KEYUP;
                SendInput(1, &key, sizeof(key));
            }
            BringWindowToTop(window);
            SetForegroundWindow(window);
            if (attached) AttachThreadInput(mine, theirs, FALSE);
            for (int i = 0; i < 10; ++i) {
                if (InFront(window)) return true;
                Sleep(30);
            }
        }
        return false;
    }
}

namespace modrewind
{
    int FrontTitle(const wchar_t* text)
    {
        if (!text || wcslen(text) < 8) return kNotShown; // never any window that merely has a short word in it
        Titled wanted{ text };
        // The browser takes a moment to put the page's new title on its window.
        for (const ULONGLONG until = GetTickCount64() + 1500; !wanted.window && GetTickCount64() < until; Sleep(50)) {
            EnumWindows(FindTitled, reinterpret_cast<LPARAM>(&wanted));
        }
        if (!wanted.window) return kNotShown;
        return BringForward(wanted.window) ? kShownInFront : kShownBehind;
    }

    int ShowFile(const wchar_t* path)
    {
        const DWORD attributes = GetFileAttributesW(path);
        if (attributes == INVALID_FILE_ATTRIBUTES) return kNotShown;
        if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE))) return kNotShown;
        int result = kNotShown;
        PIDLIST_ABSOLUTE item = nullptr;
        if (SUCCEEDED(SHParseDisplayName(path, nullptr, &item, 0, nullptr)) && item) {
            PIDLIST_ABSOLUTE parent = ILCloneFull(item);
            ILRemoveLastID(parent);
            const std::wstring folder = PathOf(parent);
            if (!folder.empty() && SUCCEEDED(SHOpenFolderAndSelectItems(item, 0, nullptr, 0))) {
                result = kShownBehind;
                Found found;
                ULONGLONG until = GetTickCount64() + 6000;
                for (; GetTickCount64() < until; Sleep(100)) {
                    found = FolderWindow(folder);
                    if (!found.window || !IsWindowVisible(found.window)) continue;
                    if (found.showing) break;
                    // A tab behind another one: give the shell a moment to turn to it by itself.
                    until = (std::min)(until, GetTickCount64() + 800);
                }
                if (found.window && BringForward(found.window) && (found.showing || ShowTab(found))) result = kShownInFront;
            }
            CoTaskMemFree(parent);
            CoTaskMemFree(item);
        }
        CoUninitialize();
        return result;
    }
}
