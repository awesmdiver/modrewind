#include "settings.h"

#include <algorithm>

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <Windows.h>

namespace mm
{
    namespace
    {
        std::int64_t ReadInt(const std::filesystem::path& a_ini, const wchar_t* a_key, std::int64_t a_default,
            std::int64_t a_min, std::int64_t a_max)
        {
            const auto value = static_cast<std::int64_t>(static_cast<int>(
                ::GetPrivateProfileIntW(L"General", a_key, static_cast<int>(a_default), a_ini.c_str())));
            return std::clamp(value, a_min, a_max);
        }
    }

    Settings Settings::Load(const std::filesystem::path& a_iniPath)
    {
        Settings s;
        s.enabled = ReadInt(a_iniPath, L"Enabled", 1, 0, 1) != 0;
        s.heartbeatSeconds = ReadInt(a_iniPath, L"HeartbeatSeconds", s.heartbeatSeconds, 1, 60);
        s.stopAfterSeconds = ReadInt(a_iniPath, L"StopAfterSeconds", s.stopAfterSeconds, 3, 600);
        s.slowLoadSeconds = ReadInt(a_iniPath, L"SlowLoadSeconds", s.slowLoadSeconds, 10, 3600);
        s.maxRunFileMB = static_cast<std::uint64_t>(
            ReadInt(a_iniPath, L"MaxRunFileMB", static_cast<std::int64_t>(s.maxRunFileMB), 1, 1024));
        // A stutter ends before a stop would begin: kept under StopAfterSeconds (at least 3 s).
        s.stutterMs = std::min(ReadInt(a_iniPath, L"StutterMs", s.stutterMs, 500, 9000), s.stopAfterSeconds * 1000 - 500);
        s.loadTimes = ReadInt(a_iniPath, L"LoadTimes", 1, 0, 1) != 0;
        return s;
    }
}
