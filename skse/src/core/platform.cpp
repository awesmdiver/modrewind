#include "platform.h"

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <Windows.h>
#include <realtimeapiset.h>
#include <KnownFolders.h>
#include <ShlObj.h>

namespace mm
{
    std::int64_t SteadyMs()
    {
        ULONGLONG t = 0;
        ::QueryUnbiasedInterruptTime(&t);  // 100 ns steps, stops while the PC sleeps
        return static_cast<std::int64_t>(t / 10000ULL);
    }

    WindowState QueryWindow(void* a_hwnd)
    {
        WindowState state;
        const auto hwnd = static_cast<HWND>(a_hwnd);
        if (!hwnd || !::IsWindow(hwnd)) {
            return state;
        }
        state.known = true;
        state.minimised = ::IsIconic(hwnd) != FALSE;
        const HWND fg = ::GetForegroundWindow();
        DWORD fgPid = 0;
        if (fg) {
            ::GetWindowThreadProcessId(fg, &fgPid);
        }
        state.background = fgPid != ::GetCurrentProcessId();
        return state;
    }

    unsigned long ProcessId()
    {
        return ::GetCurrentProcessId();
    }

    std::filesystem::path ExePath()
    {
        std::wstring buf(32768, L'\0');
        const auto len = ::GetModuleFileNameW(nullptr, buf.data(), static_cast<DWORD>(buf.size()));
        buf.resize(len);
        return buf;
    }

    std::filesystem::path OwnModuleDir()
    {
        HMODULE self = nullptr;
        ::GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            reinterpret_cast<LPCWSTR>(&OwnModuleDir), &self);
        std::wstring buf(32768, L'\0');
        const auto len = ::GetModuleFileNameW(self, buf.data(), static_cast<DWORD>(buf.size()));
        buf.resize(len);
        return std::filesystem::path(buf).parent_path();
    }

    std::filesystem::path AppDiaryFolder(const wchar_t* a_key)
    {
        std::wstring buf(32768, L'\0');
        auto bytes = static_cast<DWORD>(buf.size() * sizeof(wchar_t));
        if (::RegGetValueW(HKEY_CURRENT_USER, a_key, L"DiaryFolder", RRF_RT_REG_SZ, nullptr, buf.data(), &bytes) != ERROR_SUCCESS) {
            return {};
        }
        buf.resize(::wcsnlen(buf.data(), bytes / sizeof(wchar_t)));
        std::filesystem::path out(buf);
        std::error_code ec;
        if (!out.is_absolute() || !std::filesystem::is_directory(out, ec)) {
            return {};
        }
        return out;
    }

    std::filesystem::path DocumentsFolder()
    {
        PWSTR raw = nullptr;
        std::filesystem::path out;
        if (SUCCEEDED(::SHGetKnownFolderPath(FOLDERID_Documents, KF_FLAG_DEFAULT, nullptr, &raw)) && raw) {
            out = raw;
        }
        if (raw) {
            ::CoTaskMemFree(raw);
        }
        return out;
    }
}
