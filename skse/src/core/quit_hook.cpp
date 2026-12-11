#include "quit_hook.h"

#include <cstring>

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <Windows.h>

namespace mm
{
    namespace
    {
        // Source: SSE Engine Fixes (aers/EngineFixesSkyrim64, MIT), whose "safe exit" replaces this
        // very call. SE 1.5.97 +0x35 and AE +0x1AE: src/patches/safe_exit.h (7.x). AE +0x1AE was
        // the same in 2021 to 2024 (src/patches/safeexit.cpp: tag 6.0.2 for 1.6.317 and later,
        // commit f592d56e for 1.6.629 and later, commit 93f46c5c for 1.6.1170).
        constexpr unsigned kSE = 97;  // 1.5.97
        constexpr unsigned kAE[] = { 317, 318, 323, 342, 353, 629, 640, 659, 1130, 1170, 1179 };  // 1.6.x

        bool IsCode(const void* a_address)
        {
            MEMORY_BASIC_INFORMATION info{};
            if (!a_address || ::VirtualQuery(a_address, &info, sizeof(info)) == 0 || info.State != MEM_COMMIT) {
                return false;
            }
            if ((info.Protect & PAGE_GUARD) != 0) {
                return false;
            }
            return (info.Protect & (PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE | PAGE_EXECUTE_WRITECOPY)) != 0;
        }
    }

    std::optional<std::uintptr_t> QuitHookOffset(unsigned a_major, unsigned a_minor, unsigned a_build, bool a_vr)
    {
        if (a_vr || a_major != 1) {
            return std::nullopt;
        }
        if (a_minor == 5 && a_build == kSE) {
            return 0x35;
        }
        if (a_minor == 6) {
            for (const auto build : kAE) {
                if (build == a_build) {
                    return 0x1AE;
                }
            }
        }
        return std::nullopt;
    }

    bool IsCallToCode(const void* a_site)
    {
        const auto site = static_cast<const std::uint8_t*>(a_site);
        if (!IsCode(site) || !IsCode(site + 4) || site[0] != 0xE8) {
            return false;
        }
        std::int32_t rel = 0;
        std::memcpy(&rel, site + 1, sizeof(rel));
        return IsCode(reinterpret_cast<const void*>(reinterpret_cast<std::intptr_t>(site) + 5 + rel));
    }
}
