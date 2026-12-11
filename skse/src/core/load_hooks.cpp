// Ported in part from SKSE Load Time Profiler (see load_hooks.h for its notice).

#include "load_hooks.h"

#include "json_line.h"

#include <array>
#include <atomic>
#include <cstring>

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <Windows.h>

extern "C"
{
    void ModRewindRegisterHook();  // register_hook.asm
    void* ModRewindNextRegister = nullptr;
    void* ModRewindWrapListener(const char* a_sender, void* a_callback, void* a_returnTo) noexcept;
}

namespace mm
{
    namespace
    {
        bool IsCode(const void* a_address)
        {
            MEMORY_BASIC_INFORMATION info{};
            return a_address && ::VirtualQuery(a_address, &info, sizeof(info)) != 0 && info.State == MEM_COMMIT &&
                   (info.Protect & PAGE_GUARD) == 0 &&
                   (info.Protect & (PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE | PAGE_EXECUTE_WRITECOPY)) != 0;
        }

        constexpr std::size_t kMaxListeners = 4096;
        constexpr std::size_t kStubSize = 32;

        struct Listener
        {
            void (*original)(void*) = nullptr;
            char module[64] = {};
        };

        std::array<Listener, kMaxListeners> g_listeners;
        std::atomic<std::size_t>            g_next{ 0 };
        std::uint8_t*                       g_stubs = nullptr;
        ListenerTimer                       g_timer;

        // The start of SKSE::MessagingInterface::Message.
        struct Message
        {
            const char*   sender;
            std::uint32_t type;
        };

        void Handle(Listener* a_listener, void* a_message)
        {
            const auto message = static_cast<const Message*>(a_message);
            g_timer.begin(a_listener->module, message ? message->type : 0xFFFFFFFF);
            a_listener->original(a_message);  // no catch: whatever it does, it does as before
            g_timer.end();
        }

        // mov rdx, rcx; mov rcx, listener; mov rax, Handle; jmp rax. A jump with the stack
        // untouched, so a crash further in still walks back through it.
        void* Stub(std::size_t a_index)
        {
            auto*      code = g_stubs + a_index * kStubSize;
            const auto listener = &g_listeners[a_index];
            const auto handle = &Handle;
            code[0] = 0x48, code[1] = 0x8B, code[2] = 0xD1;
            code[3] = 0x48, code[4] = 0xB9;
            std::memcpy(code + 5, &listener, sizeof(listener));
            code[13] = 0x48, code[14] = 0xB8;
            std::memcpy(code + 15, &handle, sizeof(handle));
            code[23] = 0xFF, code[24] = 0xE0;
            std::memset(code + 25, 0xCC, kStubSize - 25);
            ::FlushInstructionCache(::GetCurrentProcess(), code, kStubSize);
            return code;
        }

        // The DLL an address is in: its name without folder or ".dll", as UTF-8.
        bool ModuleName(const void* a_address, char (&a_out)[64], HMODULE& a_module)
        {
            if (!::GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                    static_cast<LPCWSTR>(a_address), &a_module)) {
                return false;
            }
            wchar_t     path[1024];
            const auto  length = ::GetModuleFileNameW(a_module, path, 1024);
            std::wstring_view name(path, length);
            if (const auto slash = name.find_last_of(L"\\/"); slash != std::wstring_view::npos) {
                name.remove_prefix(slash + 1);
            }
            if (const auto dot = name.find_last_of(L'.'); dot != std::wstring_view::npos) {
                name = name.substr(0, dot);
            }
            const auto text = WideToUtf8(name);
            const auto copied = text.copy(a_out, sizeof(a_out) - 1);
            a_out[copied] = 0;
            return copied > 0;
        }

        // Which mod is registering. Normally the caller. Another timer that was loaded after us
        // wraps the same function and calls on to ours: then the mod is further up the stack.
        void WhoRegisters(const void* a_returnTo, char (&a_out)[64])
        {
            HMODULE self = nullptr;
            ::GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                reinterpret_cast<LPCWSTR>(&WhoRegisters), &self);
            HMODULE module = nullptr;
            if (ModuleName(a_returnTo, a_out, module) && !std::strstr(a_out, "LoadTimeProfiler")) {
                return;
            }
            void*      frames[16];
            const auto count = ::CaptureStackBackTrace(0, 16, frames, nullptr);
            for (USHORT i = 0; i < count; ++i) {
                if (ModuleName(frames[i], a_out, module) && module != self && !std::strstr(a_out, "LoadTimeProfiler")) {
                    return;
                }
            }
            std::memcpy(a_out, "unknown", sizeof("unknown"));
        }
    }

    bool FileLoadHookKnown(unsigned a_major, unsigned a_minor, unsigned a_build, bool a_vr)
    {
        return !a_vr && a_major == 1 && ((a_minor == 6 && a_build == 1170) || (a_minor == 7 && a_build == 104));
    }

    std::optional<std::size_t> FindFileLoadCall(const std::uint8_t* a_code, std::size_t a_size)
    {
        static constexpr std::uint8_t kBefore[] = { 0x44, 0x0F, 0xB6, 0xC7, 0x48, 0x8B, 0xD3, 0x48, 0x8B, 0xCE, 0xE8 };
        static constexpr std::uint8_t kAfter[] = { 0x40, 0x32, 0xFF };
        constexpr std::size_t         kLength = sizeof(kBefore) + 4 + sizeof(kAfter);
        std::optional<std::size_t>    found;
        for (std::size_t i = 0; a_size >= kLength && i <= a_size - kLength; ++i) {
            if (a_code[i] != kBefore[0] || std::memcmp(a_code + i, kBefore, sizeof(kBefore)) != 0 ||
                std::memcmp(a_code + i + sizeof(kBefore) + 4, kAfter, sizeof(kAfter)) != 0) {
                continue;
            }
            if (found) {
                return std::nullopt;
            }
            found = i + sizeof(kBefore) - 1;
        }
        return found;
    }

    bool WrapListeners(MessagingTable* a_table, const ListenerTimer& a_timer)
    {
        if (!a_table || !a_timer.begin || !a_timer.end || ModRewindNextRegister ||
            !IsCode(reinterpret_cast<const void*>(a_table->registerListener))) {
            return false;
        }
        g_stubs = static_cast<std::uint8_t*>(
            ::VirtualAlloc(nullptr, kMaxListeners * kStubSize, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE));
        if (!g_stubs) {
            return false;
        }
        DWORD old = 0;
        if (!::VirtualProtect(&a_table->registerListener, sizeof(a_table->registerListener), PAGE_READWRITE, &old)) {
            return false;
        }
        g_timer = a_timer;
        ModRewindNextRegister = reinterpret_cast<void*>(a_table->registerListener);
        a_table->registerListener = reinterpret_cast<RegisterFn>(&ModRewindRegisterHook);
        ::VirtualProtect(&a_table->registerListener, sizeof(a_table->registerListener), old, &old);
        return true;
    }
}

// Called by the register hook: what to register in the listener's place. Only listeners for SKSE's
// own messages are wrapped; on anything unexpected the listener is registered as it came.
extern "C" void* ModRewindWrapListener(const char* a_sender, void* a_callback, void* a_returnTo) noexcept
{
    try {
        if (!a_callback || !a_sender || std::strcmp(a_sender, "SKSE") != 0) {
            return a_callback;
        }
        const auto index = mm::g_next.fetch_add(1);
        if (index >= mm::kMaxListeners) {
            return a_callback;
        }
        auto& listener = mm::g_listeners[index];
        listener.original = reinterpret_cast<void (*)(void*)>(a_callback);
        mm::WhoRegisters(a_returnTo, listener.module);
        return mm::Stub(index);
    } catch (...) {
        return a_callback;
    }
}
