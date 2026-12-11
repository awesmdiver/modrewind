#pragma once

// The two places the plugin listens in while the game loads. Game-free (the plugin does the
// patching of the game; this finds the place and wraps SKSE's message listeners).
//
// The listener wrapping (a small stub per listener that times its handler) and the choice of the
// per-file load call are ported from SKSE Load Time Profiler:
//   Copyright (C) 2026 A. Ege Yilmaz, https://github.com/QTR-Modding/SKSELoadTimeProfiler
//   GPL-3.0-or-later with a Skyrim modding exception and a linking exception.
//   From src/MessagingProfiler.cpp and src/Hooks.cpp (v1.3.3); changed here in 2026-12.
// ModRewind is GPL-3.0.

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>

namespace mm
{
    // ---------------------------------------------------------------- the per-file load call

    // The game versions whose per-file load call has been checked in the game's own file.
    bool FileLoadHookKnown(unsigned a_major, unsigned a_minor, unsigned a_build, bool a_vr);

    // The one place in the game's code where it reads one plugin file, found by the instructions
    // around the call (movzx r8d,dil; mov rdx,rbx; mov rcx,rsi; call ?; xor dil,dil). The call's
    // own target is not compared: another mod may already have put its hook on it. Nothing unless
    // there is exactly one such place. Returns the call's offset from a_code.
    std::optional<std::size_t> FindFileLoadCall(const std::uint8_t* a_code, std::size_t a_size);

    // ---------------------------------------------------------------- SKSE's message listeners

    // The start of SKSE's messaging interface, as plugins are handed it.
    using RegisterFn = bool (*)(std::uint32_t a_handle, const char* a_sender, void* a_callback);
    struct MessagingTable
    {
        std::uint32_t interfaceVersion;
        RegisterFn    registerListener;
    };

    // Called around each wrapped handler. a_module is the mod's DLL name without ".dll".
    struct ListenerTimer
    {
        void (*begin)(const char* a_module, std::uint32_t a_message) = nullptr;
        void (*end)() = nullptr;
    };

    // Replaces a_table's register function, so listeners registered from SKSE's own messages from
    // now on are timed. The registration itself is passed straight on (a jump, so whatever is next
    // still sees the mod that asked as its caller). False, and nothing changed, when the table does
    // not look as expected.
    bool WrapListeners(MessagingTable* a_table, const ListenerTimer& a_timer);
}
