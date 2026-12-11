// modrewind-pc-watch: what else is busy on the PC while a game runs, so a stutter can point at its cause.
//
// Started by the app (lib/pc-watch.js) only while a game run is live; never by the game, and it never opens another
// program (it reads the version details in program files, and Windows' counters). Every --every-ms (default 5000) it prints one JSON line:
//   {"t":<unix ms>,"cpu":<whole PC busy %>,"memFreeMB":..,"memTotalMB":..,"top":[{"name":"x.exe","pct":12.3},...],
//    "topMem":[{"name":"x.exe","mb":2150},...],"gameMB":<the --skip process's memory; absent when it is gone>,
//    "gpu":{"usedMB":..,"totalMB":..,"gameMB":..},"selfCpuMs":<this program's own processor time so far>}
// Each entry of "top" and "topMem" may also carry "product" and "desc" (the program file's own product name and
// description) and, for a shared web engine, "owner":{"name","product","desc"} (the program that started it); each
// owner's share is its own entry. lib/program-names.js turns these into the name shown.
// "gpu" is the dedicated memory of the graphics card the --skip process is on: in use by everything, the card's size,
// and that process's own. Absent when Windows' counters don't give all three.
// "pct" is a share of the whole processor (all cores) over the interval, summed over every process with that name.
// Also, each left out when Windows can't say (readings.h): "commit" (Windows' committed memory and its limit),
// "pageFile", "game" ({cpu: its share of the whole processor, commitMB, handles, threads}), "gpuLoad" (the 3D engine of
// the game's card, all programs and the game), "gpuCard" (temperature; on NVIDIA power and why it holds back) and
// "drives" (free space and how busy, for --drives and the page files' drives). Before the first sample, one line
// {"pc":{"windows":{...},"cards":[{name, driver, driverDate, installed}],"pageFileDrives":"C"}}.
// "mb" is a program's own memory (the private working set: what Task Manager's Memory column counts), summed the same
// way, so a program made of many processes isn't counted over again for what they share. "gameMB" is the whole working
// set, as Crash Logger's "Working Set" counts it. Both come from the same one call.
//
// Cheap on purpose: one NtQuerySystemInformation(SystemProcessInformation) call per sample gives every process's
// name and processor time at once, with no process handles (so protected ones like the antivirus are seen too).
// It ends on its own when the app that started it (--parent) ends.
//
//   modrewind-pc-watch.exe --parent <pid> [--every-ms 5000] [--top 5] [--skip <pid>] [--drives CE]

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <Windows.h>
#include <Pdh.h>
#include <PdhMsg.h>
#include <dxgi.h>

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cwchar>
#include <string>
#include <unordered_map>
#include <vector>

#include "readings.h"

namespace
{
    // The documented head of SYSTEM_PROCESS_INFORMATION, with the fields winternl.h leaves as "Reserved" named (the
    // layout every process tool uses; it has not changed since Windows Vista).
    struct UnicodeStr
    {
        USHORT Length;
        USHORT MaximumLength;
        PWSTR  Buffer;
    };
    struct ProcInfo
    {
        ULONG         NextEntryOffset;
        ULONG         NumberOfThreads;
        LARGE_INTEGER WorkingSetPrivateSize;
        ULONG         HardFaultCount;
        ULONG         NumberOfThreadsHighWatermark;
        ULONGLONG     CycleTime;
        LARGE_INTEGER CreateTime;
        LARGE_INTEGER UserTime;
        LARGE_INTEGER KernelTime;
        UnicodeStr    ImageName;
        LONG          BasePriority;
        HANDLE        UniqueProcessId;
        HANDLE        InheritedFromUniqueProcessId;
        ULONG         HandleCount;
        ULONG         SessionId;
        ULONG_PTR     UniqueProcessKey;
        SIZE_T        PeakVirtualSize;
        SIZE_T        VirtualSize;
        ULONG         PageFaultCount;
        SIZE_T        PeakWorkingSetSize;
        SIZE_T        WorkingSetSize;
        SIZE_T        QuotaPeakPagedPoolUsage;
        SIZE_T        QuotaPagedPoolUsage;
        SIZE_T        QuotaPeakNonPagedPoolUsage;
        SIZE_T        QuotaNonPagedPoolUsage;
        SIZE_T        PagefileUsage;  // the process's committed memory
    };
    using NtQsi = LONG(NTAPI*)(ULONG, PVOID, ULONG, PULONG);
    constexpr ULONG kSystemProcessInformation = 5;
    constexpr LONG  kInfoLengthMismatch = static_cast<LONG>(0xC0000004);

    struct Seen
    {
        std::int64_t created;
        std::int64_t cpu100ns;
    };

    std::int64_t UnixMs()
    {
        FILETIME ft;
        ::GetSystemTimeAsFileTime(&ft);
        const auto v = (static_cast<std::int64_t>(ft.dwHighDateTime) << 32) | ft.dwLowDateTime;
        return v / 10000 - 11644473600000LL;
    }

    std::int64_t Ft(const FILETIME& a_ft)
    {
        return (static_cast<std::int64_t>(a_ft.dwHighDateTime) << 32) | a_ft.dwLowDateTime;
    }

    std::string Utf8(const wchar_t* a_text, int a_len)
    {
        if (a_len <= 0) {
            return {};
        }
        const int n = ::WideCharToMultiByte(CP_UTF8, 0, a_text, a_len, nullptr, 0, nullptr, nullptr);
        std::string out(static_cast<std::size_t>(n), '\0');
        ::WideCharToMultiByte(CP_UTF8, 0, a_text, a_len, out.data(), n, nullptr, nullptr);
        return out;
    }

    std::string JsonStr(const std::string& a_text)
    {
        std::string out = "\"";
        for (const unsigned char c : a_text) {
            if (c == '"' || c == '\\') {
                out += '\\';
                out += static_cast<char>(c);
            } else if (c < 0x20) {
                char buf[8];
                std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                out += buf;
            } else {
                out += static_cast<char>(c);
            }
        }
        return out + "\"";
    }

    std::string Lower(std::string a_text)
    {
        std::transform(a_text.begin(), a_text.end(), a_text.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        return a_text;
    }

    std::string NameOf(const ProcInfo* a_proc)
    {
        return a_proc->ImageName.Buffer ? Utf8(a_proc->ImageName.Buffer, a_proc->ImageName.Length / 2) : std::string("System");
    }

    // ---------------------------------------------------------------- the programs' own names

    // SystemProcessIdInformation: a process's file from its id alone, with no handle to it.
    struct ProcImage
    {
        HANDLE     ProcessId;
        UnicodeStr ImageName;
    };
    constexpr ULONG kSystemProcessIdInformation = 88;

    struct About
    {
        std::string product;
        std::string desc;
        bool operator==(const About&) const = default;
    };

    std::string Field(const std::vector<char>& a_data, WORD a_lang, WORD a_page, const wchar_t* a_key)
    {
        wchar_t query[96];
        ::swprintf_s(query, L"\\StringFileInfo\\%04x%04x\\%s", a_lang, a_page, a_key);
        wchar_t* value = nullptr;
        UINT     length = 0;
        if (!::VerQueryValueW(a_data.data(), query, reinterpret_cast<void**>(&value), &length) || !length) {
            return {};
        }
        return Utf8(value, static_cast<int>(::wcsnlen(value, std::min<UINT>(length, 200))));
    }

    About ReadAbout(const std::wstring& a_path)
    {
        About       out;
        DWORD       unused = 0;
        const DWORD size = ::GetFileVersionInfoSizeExW(FILE_VER_GET_NEUTRAL, a_path.c_str(), &unused);
        if (!size || size > 1024 * 1024) {
            return out;
        }
        std::vector<char> data(size);
        if (!::GetFileVersionInfoExW(FILE_VER_GET_NEUTRAL, a_path.c_str(), 0, size, data.data())) {
            return out;
        }
        struct Lang { WORD lang, page; };
        Lang* langs = nullptr;
        UINT  length = 0;
        Lang  use{ 0x0409, 0x04b0 };
        if (::VerQueryValueW(data.data(), L"\\VarFileInfo\\Translation", reinterpret_cast<void**>(&langs), &length) && length >= sizeof(Lang)) {
            use = langs[0];
        }
        out.product = Field(data, use.lang, use.page, L"ProductName");
        out.desc = Field(data, use.lang, use.page, L"FileDescription");
        return out;
    }

    // Each file is read once. A file on a network share is left alone: reading it could stall.
    class Names
    {
    public:
        explicit Names(NtQsi a_query) : query(a_query) {}

        About Of(std::uintptr_t a_pid)
        {
            wchar_t   path[2048];
            ProcImage image{ reinterpret_cast<HANDLE>(a_pid), { 0, sizeof(path), path } };
            if (query(kSystemProcessIdInformation, &image, sizeof(image), nullptr) < 0 || !image.ImageName.Length) {
                return {};
            }
            const std::wstring nt(path, image.ImageName.Length / 2);
            if (nt.rfind(L"\\Device\\Mup\\", 0) == 0) {
                return {};
            }
            const auto hit = files.find(nt);
            if (hit != files.end()) {
                return hit->second;
            }
            if (files.size() > 2000) {
                files.clear();
            }
            return files.emplace(nt, ReadAbout(L"\\\\?\\GLOBALROOT" + nt)).first->second;
        }

    private:
        NtQsi                                   query;
        std::unordered_map<std::wstring, About> files;
    };

    // A web engine that many programs borrow: on its own it says nothing about whose it is.
    bool SharedEngine(const std::string& a_low)
    {
        return a_low == "msedgewebview2.exe" || a_low == "qtwebengineprocess.exe" || a_low == "cefsharp.browsersubprocess.exe";
    }

    // Windows parts that start things for others: an engine they started could be anyone's.
    bool StartsForOthers(const std::string& a_low)
    {
        for (const char* name : { "explorer.exe", "svchost.exe", "services.exe", "cmd.exe", "powershell.exe", "pwsh.exe",
                 "runtimebroker.exe", "sihost.exe", "taskhostw.exe", "wmiprvse.exe", "system" }) {
            if (a_low == name) {
                return true;
            }
        }
        return false;
    }

    // The program that started a shared engine (past the engine's own processes), or 0 when it can't be told. A parent
    // id is only believed when that process is older than its child: Windows reuses ids.
    std::uintptr_t OwnerOf(const ProcInfo* a_proc, const std::unordered_map<std::uintptr_t, const ProcInfo*>& a_all)
    {
        const auto  engine = Lower(NameOf(a_proc));
        const auto* at = a_proc;
        for (int up = 0; up < 8; ++up) {
            const auto hit = a_all.find(reinterpret_cast<std::uintptr_t>(at->InheritedFromUniqueProcessId));
            if (hit == a_all.end() || hit->second->CreateTime.QuadPart > at->CreateTime.QuadPart) {
                return 0;
            }
            at = hit->second;
            const auto name = Lower(NameOf(at));
            if (name != engine) {
                return StartsForOthers(name) ? 0 : hit->first;
            }
        }
        return 0;
    }

    // One line of the lists: every process of a name (of a name and an owner, for a shared engine).
    struct Group
    {
        std::string                 name;
        double                      cpu = 0;
        double                      mem = 0;
        std::vector<std::uintptr_t> members;
        std::uintptr_t              owner = 0;
        std::string                 ownerName;
    };

    std::string AboutJson(const About& a_about)
    {
        std::string out;
        if (!a_about.product.empty()) {
            out += ",\"product\":" + JsonStr(a_about.product);
        }
        if (!a_about.desc.empty()) {
            out += ",\"desc\":" + JsonStr(a_about.desc);
        }
        return out;
    }

    // The name and what its files say. Processes of one name that say different things get no name at all, so one
    // program is never given another's.
    std::string Who(const Group& a_group, Names& a_names)
    {
        std::string out = "\"name\":" + JsonStr(a_group.name);
        About       about;
        for (std::size_t i = 0; i < a_group.members.size() && i < 64; ++i) {
            const auto one = a_names.Of(a_group.members[i]);
            if (i && !(one == about)) {
                about = {};
                break;
            }
            about = one;
        }
        out += AboutJson(about);
        if (a_group.owner) {
            out += ",\"owner\":{\"name\":" + JsonStr(a_group.ownerName) + AboutJson(a_names.Of(a_group.owner)) + "}";
        }
        return out;
    }

    // ---------------------------------------------------------------- graphics memory

    // Windows' own "GPU Process Memory" and "GPU Adapter Memory" counters (any make of card), the card's size from DXGI.
    class Graphics
    {
    public:
        // A card with less than this of its own is a chip borrowing the PC's memory: "N% full" would mean nothing.
        static constexpr std::uint64_t kSmallestCardMB = 512;

        bool Open()
        {
            if (::PdhOpenQueryW(nullptr, 0, &query) != ERROR_SUCCESS) {
                return false;
            }
            return ::PdhAddEnglishCounterW(query, L"\\GPU Process Memory(*)\\Dedicated Usage", 0, &processes) == ERROR_SUCCESS &&
                   ::PdhAddEnglishCounterW(query, L"\\GPU Adapter Memory(*)\\Dedicated Usage", 0, &cards) == ERROR_SUCCESS;
        }

        // The card the game is on, as the counters name it; empty until known.
        const std::wstring& Card() const { return lastCard; }

        // ,"gpu":{...} for the card the game is on (the one it uses the most of), or "" when anything is missing.
        std::string Read(std::uintptr_t a_game)
        {
            if (::PdhCollectQueryData(query) != ERROR_SUCCESS) {
                return {};
            }
            const auto   mine = L"pid_" + std::to_wstring(a_game) + L"_";
            std::wstring card;  // "luid_0x..._0x..._phys_0"
            std::int64_t game = 0;
            Each(processes, [&](const std::wstring& name, std::int64_t bytes) {
                if (name.rfind(mine, 0) == 0 && bytes > game) {
                    game = bytes;
                    card = name.substr(mine.size());
                }
            });
            if (card.empty()) {
                return {};
            }
            lastCard = card;
            std::int64_t used = 0;
            Each(cards, [&](const std::wstring& name, std::int64_t bytes) {
                if (::_wcsicmp(name.c_str(), card.c_str()) == 0) {
                    used = bytes;
                }
            });
            const auto total = SizeMB(card);
            if (used <= 0 || total < kSmallestCardMB) {
                return {};
            }
            return ",\"gpu\":{\"usedMB\":" + std::to_string(used / (1024 * 1024)) + ",\"totalMB\":" + std::to_string(total) +
                   ",\"gameMB\":" + std::to_string(game / (1024 * 1024)) + "}";
        }

    private:
        template <class F>
        static void Each(PDH_HCOUNTER a_counter, F a_take)
        {
            DWORD size = 0, count = 0;
            if (::PdhGetFormattedCounterArrayW(a_counter, PDH_FMT_LARGE, &size, &count, nullptr) != static_cast<PDH_STATUS>(PDH_MORE_DATA)) {
                return;
            }
            std::vector<std::uint64_t> data(size / sizeof(std::uint64_t) + 1);
            auto* items = reinterpret_cast<PDH_FMT_COUNTERVALUE_ITEM_W*>(data.data());
            if (::PdhGetFormattedCounterArrayW(a_counter, PDH_FMT_LARGE, &size, &count, items) != ERROR_SUCCESS) {
                return;
            }
            for (DWORD i = 0; i < count; ++i) {
                if (items[i].FmtValue.CStatus == PDH_CSTATUS_VALID_DATA || items[i].FmtValue.CStatus == PDH_CSTATUS_NEW_DATA) {
                    a_take(items[i].szName, items[i].FmtValue.largeValue);
                }
            }
        }

        std::uint64_t SizeMB(const std::wstring& a_card)
        {
            const auto known = sizes.find(a_card);
            if (known != sizes.end()) {
                return known->second;
            }
            std::uint64_t  mb = 0;
            IDXGIFactory1* factory = nullptr;
            if (SUCCEEDED(::CreateDXGIFactory1(__uuidof(IDXGIFactory1), reinterpret_cast<void**>(&factory)))) {
                IDXGIAdapter1* adapter = nullptr;
                for (UINT i = 0; factory->EnumAdapters1(i, &adapter) == S_OK; ++i) {
                    DXGI_ADAPTER_DESC1 desc{};
                    if (SUCCEEDED(adapter->GetDesc1(&desc))) {
                        wchar_t luid[48];
                        ::swprintf_s(luid, L"luid_0x%08lX_0x%08lX_", static_cast<unsigned long>(desc.AdapterLuid.HighPart), desc.AdapterLuid.LowPart);
                        if (::_wcsnicmp(a_card.c_str(), luid, std::wcslen(luid)) == 0) {
                            mb = desc.DedicatedVideoMemory / (1024 * 1024);
                        }
                    }
                    adapter->Release();
                }
                factory->Release();
            }
            sizes.emplace(a_card, mb);
            return mb;
        }

        PDH_HQUERY                                      query = nullptr;
        PDH_HCOUNTER                                    processes = nullptr;
        PDH_HCOUNTER                                    cards = nullptr;
        std::wstring                                    lastCard;
        std::unordered_map<std::wstring, std::uint64_t> sizes;
    };

    std::int64_t Arg(int a_argc, wchar_t** a_argv, const wchar_t* a_name, std::int64_t a_default)
    {
        for (int i = 1; i + 1 < a_argc; ++i) {
            if (std::wcscmp(a_argv[i], a_name) == 0) {
                return _wtoi64(a_argv[i + 1]);
            }
        }
        return a_default;
    }
}

int wmain(int argc, wchar_t** argv)
{
    const auto parentPid = static_cast<DWORD>(Arg(argc, argv, L"--parent", 0));
    const auto everyMs = std::clamp<std::int64_t>(Arg(argc, argv, L"--every-ms", 5000), 250, 60000);
    const auto topN = static_cast<std::size_t>(std::clamp<std::int64_t>(Arg(argc, argv, L"--top", 5), 1, 20));
    const auto skipPid = static_cast<std::uintptr_t>(Arg(argc, argv, L"--skip", -1));

    const auto ntdll = ::GetModuleHandleW(L"ntdll.dll");
    const auto query = ntdll ? reinterpret_cast<NtQsi>(::GetProcAddress(ntdll, "NtQuerySystemInformation")) : nullptr;
    if (!query) {
        std::printf("{\"error\":\"no process list\"}\n");
        return 2;
    }
    // Ends with the app: when the parent is gone (or was never given), so is this.
    HANDLE parent = parentPid ? ::OpenProcess(SYNCHRONIZE, FALSE, parentPid) : nullptr;
    if (!parent) {
        std::printf("{\"error\":\"no parent\"}\n");
        return 2;
    }
    ::SetPriorityClass(::GetCurrentProcess(), BELOW_NORMAL_PRIORITY_CLASS);

    const auto cores = std::max<DWORD>(1, ::GetActiveProcessorCount(ALL_PROCESSOR_GROUPS));
    const auto self = static_cast<std::uintptr_t>(::GetCurrentProcessId());
    std::vector<unsigned char>                    buf(512 * 1024);
    std::unordered_map<std::uintptr_t, Seen>      before;
    std::int64_t                                  beforeFt = 0;  // system time of the last sample, as CreateTime counts
    std::int64_t                                  sysIdle0 = 0, sysTotal0 = 0;
    bool                                          first = true;
    Names                                         names(query);
    Graphics                                      graphics;
    const bool hasGame = skipPid != 0 && skipPid != static_cast<std::uintptr_t>(-1);
    const bool hasGraphics = hasGame && graphics.Open();
    readings::GpuLoad gpuLoad;
    readings::GpuHeat gpuHeat;
    const bool        hasLoad = hasGraphics && gpuLoad.Open();

    std::wstring drives;
    for (int i = 1; i + 1 < argc; ++i) {
        if (std::wcscmp(argv[i], L"--drives") == 0) drives = argv[i + 1];
    }
    std::wstring pageDrives;
    readings::PageFiles(query, &pageDrives);
    readings::Drives disk;
    disk.Open(drives + pageDrives);
    {
        std::string pc = readings::Windows();
        const auto  cards = readings::Cards([](const wchar_t* a_text) { return JsonStr(Utf8(a_text, static_cast<int>(::wcslen(a_text)))); });
        if (!cards.empty()) pc += (pc.empty() ? "" : ",") + cards;
        if (!pageDrives.empty()) pc += (pc.empty() ? "" : ",") + std::string("\"pageFileDrives\":") + JsonStr(Utf8(pageDrives.data(), static_cast<int>(pageDrives.size())));
        std::printf("{\"pc\":{%s}}\n", pc.c_str());
        std::fflush(stdout);
    }

    for (;;) {
        ULONG need = 0;
        LONG  st = query(kSystemProcessInformation, buf.data(), static_cast<ULONG>(buf.size()), &need);
        while (st == kInfoLengthMismatch) {
            buf.resize(std::max<std::size_t>(need + 64 * 1024, buf.size() * 2));
            st = query(kSystemProcessInformation, buf.data(), static_cast<ULONG>(buf.size()), &need);
        }
        FILETIME sampled;
        ::GetSystemTimeAsFileTime(&sampled);
        FILETIME   idle, kern, user;
        ::GetSystemTimes(&idle, &kern, &user);
        const auto sysIdle = Ft(idle);
        const auto sysTotal = Ft(kern) + Ft(user);  // kernel time includes idle

        std::unordered_map<std::uintptr_t, Seen>             now;
        std::unordered_map<std::string, Group>               groups;  // lowercase name (and owner) -> its processes
        std::unordered_map<std::uintptr_t, const ProcInfo*>  all;
        double                                               gameBytes = -1;
        const ProcInfo*                                      game = nullptr;
        double                                               gameCpu = -1;  // 100 ns of processor time since the last sample
        if (st >= 0) {
            now.reserve(before.size() + 16);
            for (std::size_t at = 0;;) {
                const auto* p = reinterpret_cast<const ProcInfo*>(buf.data() + at);
                all[reinterpret_cast<std::uintptr_t>(p->UniqueProcessId)] = p;
                if (p->NextEntryOffset == 0) {
                    break;
                }
                at += p->NextEntryOffset;
            }
            std::size_t at = 0;
            for (;;) {
                const auto* p = reinterpret_cast<const ProcInfo*>(buf.data() + at);
                const auto  pid = reinterpret_cast<std::uintptr_t>(p->UniqueProcessId);
                const Seen  s{ p->CreateTime.QuadPart, p->UserTime.QuadPart + p->KernelTime.QuadPart };
                if (pid != 0) {  // 0 is the idle process
                    now[pid] = s;
                    const auto it = before.find(pid);
                    if (pid == skipPid) {
                        gameBytes = static_cast<double>(p->WorkingSetSize);
                        game = p;
                        if (it != before.end() && it->second.created == s.created && s.cpu100ns >= it->second.cpu100ns) {
                            gameCpu = static_cast<double>(s.cpu100ns - it->second.cpu100ns);
                        }
                    } else if (!first && pid != self) {
                        const auto name = NameOf(p);
                        auto       key = Lower(name);
                        const auto owner = SharedEngine(key) ? OwnerOf(p, all) : 0;
                        const auto ownerName = owner ? NameOf(all.at(owner)) : std::string();
                        if (owner) {
                            key += '\x1f' + Lower(ownerName);
                        }
                        Group& group = groups[key];
                        if (group.members.empty()) {
                            group.name = name;
                            group.owner = owner;
                            group.ownerName = ownerName;
                        }
                        group.members.push_back(pid);
                        // The private figure, unless it reads as nonsense on some Windows: then the whole set.
                        const auto own = p->WorkingSetPrivateSize.QuadPart;
                        const bool sane = own > 0 && static_cast<std::uint64_t>(own) <= p->WorkingSetSize;
                        group.mem += sane ? static_cast<double>(own) : static_cast<double>(p->WorkingSetSize);
                        if (it != before.end() && it->second.created == s.created) {
                            if (s.cpu100ns > it->second.cpu100ns) {
                                group.cpu += static_cast<double>(s.cpu100ns - it->second.cpu100ns);
                            }
                        } else if (s.created >= beforeFt && s.cpu100ns > 0) {
                            // Started since the last sample: all its time is from this interval.
                            group.cpu += static_cast<double>(s.cpu100ns);
                        }
                    }
                }
                if (p->NextEntryOffset == 0) {
                    break;
                }
                at += p->NextEntryOffset;
            }
        }

        if (!first && st >= 0) {
            std::vector<const Group*> list;
            for (const auto& [key, group] : groups) {
                if (group.cpu > 0) {
                    list.push_back(&group);
                }
            }
            std::sort(list.begin(), list.end(), [](const Group* a, const Group* b) { return a->cpu > b->cpu; });
            const auto dTotal = sysTotal - sysTotal0;
            // The same clock as "cpu" (it stands still while the PC sleeps). It counts one processor group, so past 64
            // processors it is scaled up to all of them.
            const double elapsed = static_cast<double>(dTotal) * cores / std::min<DWORD>(cores, 64);
            const double busy = dTotal > 0 ? 100.0 * static_cast<double>(dTotal - (sysIdle - sysIdle0)) / dTotal : 0.0;
            MEMORYSTATUSEX mem{ sizeof(mem) };
            ::GlobalMemoryStatusEx(&mem);
            FILETIME c0, e0, k0, u0;
            ::GetProcessTimes(::GetCurrentProcess(), &c0, &e0, &k0, &u0);

            std::string line = "{\"t\":" + std::to_string(UnixMs());
            char        num[64];
            std::snprintf(num, sizeof(num), ",\"cpu\":%.1f", busy);
            line += num;
            line += ",\"memFreeMB\":" + std::to_string(mem.ullAvailPhys / (1024 * 1024));
            line += ",\"memTotalMB\":" + std::to_string(mem.ullTotalPhys / (1024 * 1024));
            line += ",\"top\":[";
            for (std::size_t i = 0; i < list.size() && i < topN; ++i) {
                const double pct = elapsed > 0 ? std::clamp(100.0 * list[i]->cpu / elapsed, 0.0, 100.0) : 0.0;
                std::snprintf(num, sizeof(num), ",\"pct\":%.1f}", pct);
                line += (i ? ",{" : "{") + Who(*list[i], names) + num;
            }
            std::vector<const Group*> heavy;
            for (const auto& [key, group] : groups) {
                heavy.push_back(&group);
            }
            const auto heavyN = std::min(topN, heavy.size());
            std::partial_sort(heavy.begin(), heavy.begin() + static_cast<std::ptrdiff_t>(heavyN), heavy.end(),
                [](const Group* a, const Group* b) { return a->mem > b->mem; });
            line += "],\"topMem\":[";
            for (std::size_t i = 0; i < heavyN; ++i) {
                line += (i ? ",{" : "{") + Who(*heavy[i], names) + ",\"mb\":" +
                        std::to_string(static_cast<std::int64_t>(heavy[i]->mem / (1024 * 1024))) + "}";
            }
            line += "]";
            // Only while the game is there: a process id can be given to another program afterwards.
            if (hasGraphics && gameBytes >= 0) {
                line += graphics.Read(skipPid);
            }
            if (gameBytes >= 0) {
                line += ",\"gameMB\":" + std::to_string(static_cast<std::int64_t>(gameBytes / (1024 * 1024)));
            }
            if (game) {
                line += ",\"game\":{\"commitMB\":" + std::to_string(game->PagefileUsage / (1024 * 1024)) + ",\"handles\":" +
                        std::to_string(game->HandleCount) + ",\"threads\":" + std::to_string(game->NumberOfThreads);
                if (gameCpu >= 0 && elapsed > 0) {
                    line += ",\"cpu\":" + readings::Num(std::clamp(100.0 * gameCpu / elapsed, 0.0, 100.0), 1);
                }
                line += "}";
                if (hasLoad) line += gpuLoad.Read(skipPid, graphics.Card());
                if (hasGraphics) line += gpuHeat.Read(graphics.Card());
            }
            line += readings::Commit() + readings::PageFiles(query) + disk.Read();
            line += ",\"selfCpuMs\":" + std::to_string((Ft(k0) + Ft(u0)) / 10000) + "}\n";
            std::fwrite(line.data(), 1, line.size(), stdout);
            std::fflush(stdout);
        }

        // A failed look keeps the last good one to compare with.
        if (st >= 0) {
            before.swap(now);
            beforeFt = Ft(sampled);
            sysIdle0 = sysIdle;
            sysTotal0 = sysTotal;
            first = false;
        }
        if (::WaitForSingleObject(parent, static_cast<DWORD>(everyMs)) != WAIT_TIMEOUT) {
            return 0;  // the app has ended
        }
    }
}
