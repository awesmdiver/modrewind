#pragma once

#include <cstdint>
#include <filesystem>

namespace mm
{
    // ModRewindRunRecorder.ini, next to the plugin in Data\SKSE\Plugins. Every key is optional;
    // a missing file or key gives the default, and out-of-range values are pulled back into range.
    struct Settings
    {
        bool          enabled = true;
        std::int64_t  heartbeatSeconds = 5;   // 1..60
        std::int64_t  stopAfterSeconds = 10;  // 3..600
        std::int64_t  slowLoadSeconds = 60;   // 10..3600
        std::uint64_t maxRunFileMB = 16;      // 1..1024
        std::int64_t  stutterMs = 1000;       // 500..9000, and always below StopAfterSeconds
        bool          loadTimes = true;       // time plugin files and SKSE mods while they load

        static Settings Load(const std::filesystem::path& a_iniPath);
    };
}
