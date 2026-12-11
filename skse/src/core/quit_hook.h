#pragma once

// Where the quit hook may go, and the last look before writing there. Game-free, so it is tested.
// The rule: only patch an address a published source confirms for that exact game version. Anything
// else gets no hook; the quit flag is still watched (TECHNICAL.md, "How a quit is recorded").

#include <cstdint>
#include <optional>

namespace mm
{
    // The offset of WinMain's call to Main::Shutdown from the start of WinMain (Address Library
    // id 35545 on SE, 36544 on AE), or nothing for a game version we have no source for.
    // The version is the game's own, e.g. (1, 6, 1170).
    std::optional<std::uintptr_t> QuitHookOffset(unsigned a_major, unsigned a_minor, unsigned a_build, bool a_vr);

    // True when a_site holds a 5-byte call (E8 rel32) whose target is also code. The site and the
    // target must both be committed, executable memory; nothing else is read.
    bool IsCallToCode(const void* a_site);
}
