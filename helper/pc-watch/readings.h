// The rest of what Windows can say about the PC while a game runs (main.cpp). Every reading is Windows' own or the
// graphics driver's own, needs no administrator rights, and is left out of the line when it can't be had: never a zero
// for "unknown".
#pragma once

#include <Psapi.h>
#include <SetupAPI.h>
#include <initguid.h>  // the property keys below are defined here, in this one file
#include <devguid.h>
#include <devpkey.h>
#include <winternl.h>
#include <d3dkmthk.h>

namespace readings
{
    constexpr std::uint64_t kMB = 1024 * 1024;

    inline std::string Num(double a_value, int a_places = 0)
    {
        char buf[48];
        std::snprintf(buf, sizeof(buf), "%.*f", a_places, a_value);
        return buf;
    }

    // Windows' committed memory against its limit (RAM plus page files): allocations fail at the limit with RAM to spare.
    inline std::string Commit()
    {
        PERFORMANCE_INFORMATION p{ sizeof(p) };
        if (!::K32GetPerformanceInfo(&p, sizeof(p)) || !p.CommitLimit) {
            return {};
        }
        const std::uint64_t page = p.PageSize;
        return ",\"commit\":{\"usedMB\":" + std::to_string(p.CommitTotal * page / kMB) + ",\"limitMB\":" + std::to_string(p.CommitLimit * page / kMB) + "}";
    }

    // The page files: how big they are now and how much is in use. a_drives gets their drive letters.
    template <class Query>
    std::string PageFiles(Query a_query, std::wstring* a_drives = nullptr)
    {
        struct Entry
        {
            ULONG          next;
            ULONG          total;
            ULONG          used;
            ULONG          peak;
            USHORT         length;
            USHORT         maximum;
            const wchar_t* name;
        };
        std::vector<unsigned char> buf(16 * 1024);
        ULONG                      need = 0;
        if (a_query(18 /* SystemPageFileInformation */, buf.data(), static_cast<ULONG>(buf.size()), &need) < 0) {
            return {};
        }
        SYSTEM_INFO si{};
        ::GetSystemInfo(&si);
        std::uint64_t total = 0, used = 0;
        // Nothing returned: no page file, which is itself worth knowing.
        for (std::size_t at = 0; need >= sizeof(Entry);) {
            const auto* e = reinterpret_cast<const Entry*>(buf.data() + at);
            total += e->total;
            used += e->used;
            if (a_drives && e->name) {
                const std::wstring name(e->name, e->length / 2);  // "\??\C:\pagefile.sys"
                const auto         colon = name.find(L':');
                if (colon != std::wstring::npos && colon > 0 && a_drives->find(name[colon - 1]) == std::wstring::npos) {
                    a_drives->push_back(static_cast<wchar_t>(::towupper(name[colon - 1])));
                }
            }
            if (!e->next) {
                break;
            }
            at += e->next;
        }
        return ",\"pageFile\":{\"usedMB\":" + std::to_string(used * si.dwPageSize / kMB) + ",\"sizeMB\":" + std::to_string(total * si.dwPageSize / kMB) + "}";
    }

    // Free space and how busy each drive was since the last line ("busyPct": the share of the time it had work).
    class Drives
    {
    public:
        void Open(const std::wstring& a_letters)
        {
            if (::PdhOpenQueryW(nullptr, 0, &query) != ERROR_SUCCESS) {
                query = nullptr;
            }
            for (const wchar_t c : a_letters) {
                const auto letter = static_cast<wchar_t>(::towupper(c));
                if (letter < L'A' || letter > L'Z' || std::any_of(list.begin(), list.end(), [&](const Drive& d) { return d.letter == letter; })) {
                    continue;
                }
                const wchar_t root[] = { letter, L':', L'\\', 0 };
                const auto    type = ::GetDriveTypeW(root);
                if (type != DRIVE_FIXED && type != DRIVE_REMOVABLE) {
                    continue;  // a network drive could stall the look
                }
                Drive drive{ letter, nullptr };
                const auto path = std::wstring(L"\\LogicalDisk(") + letter + L":)\\% Idle Time";
                if (query && ::PdhAddEnglishCounterW(query, path.c_str(), 0, &drive.idle) != ERROR_SUCCESS) {
                    drive.idle = nullptr;
                }
                list.push_back(drive);
            }
            if (query) {
                ::PdhCollectQueryData(query);  // a share needs two looks
            }
        }

        std::string Read()
        {
            const bool counted = query && ::PdhCollectQueryData(query) == ERROR_SUCCESS;
            std::string out;
            for (const auto& d : list) {
                const wchar_t  root[] = { d.letter, L':', L'\\', 0 };
                ULARGE_INTEGER free{}, total{};
                if (!::GetDiskFreeSpaceExW(root, &free, &total, nullptr)) {
                    continue;
                }
                out += (out.empty() ? "{\"drive\":\"" : ",{\"drive\":\"") + std::string(1, static_cast<char>(d.letter)) + ":\",\"freeMB\":" +
                       std::to_string(free.QuadPart / kMB) + ",\"totalMB\":" + std::to_string(total.QuadPart / kMB);
                PDH_FMT_COUNTERVALUE value{};
                if (counted && d.idle && ::PdhGetFormattedCounterValue(d.idle, PDH_FMT_DOUBLE, nullptr, &value) == ERROR_SUCCESS &&
                    (value.CStatus == PDH_CSTATUS_VALID_DATA || value.CStatus == PDH_CSTATUS_NEW_DATA)) {
                    out += ",\"busyPct\":" + Num(std::clamp(100.0 - value.doubleValue, 0.0, 100.0));
                }
                out += "}";
            }
            return out.empty() ? out : ",\"drives\":[" + out + "]";
        }

    private:
        struct Drive
        {
            wchar_t      letter;
            PDH_HCOUNTER idle;
        };
        PDH_HQUERY         query = nullptr;
        std::vector<Drive> list;
    };

    // How busy the graphics card's 3D engine was since the last line, all programs and the game's share.
    class GpuLoad
    {
    public:
        bool Open()
        {
            if (::PdhOpenQueryW(nullptr, 0, &query) != ERROR_SUCCESS ||
                ::PdhAddEnglishCounterW(query, L"\\GPU Engine(*engtype_3D)\\Utilization Percentage", 0, &counter) != ERROR_SUCCESS) {
                return false;
            }
            ::PdhCollectQueryData(query);
            return true;
        }

        // a_card: "luid_0x..._0x..._phys_0", the card the game is on.
        std::string Read(std::uintptr_t a_game, const std::wstring& a_card)
        {
            if (::PdhCollectQueryData(query) != ERROR_SUCCESS || a_card.empty()) {
                return {};
            }
            DWORD size = 0, count = 0;
            if (::PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &size, &count, nullptr) != static_cast<PDH_STATUS>(PDH_MORE_DATA)) {
                return {};
            }
            std::vector<std::uint64_t> data(size / sizeof(std::uint64_t) + 1);
            auto* items = reinterpret_cast<PDH_FMT_COUNTERVALUE_ITEM_W*>(data.data());
            if (::PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &size, &count, items) != ERROR_SUCCESS) {
                return {};
            }
            // "pid_<n>_<card>_eng_<n>_engtype_3D": added up per engine, and the busiest engine is the card's load.
            const auto                                              mine = L"pid_" + std::to_wstring(a_game) + L"_";
            std::unordered_map<std::wstring, std::pair<double, double>> engines;
            for (DWORD i = 0; i < count; ++i) {
                if (items[i].FmtValue.CStatus != PDH_CSTATUS_VALID_DATA && items[i].FmtValue.CStatus != PDH_CSTATUS_NEW_DATA) {
                    continue;
                }
                const std::wstring name = items[i].szName;
                const auto         at = name.find(a_card);
                if (at == std::wstring::npos) {
                    continue;
                }
                auto& e = engines[name.substr(at)];
                e.first += items[i].FmtValue.doubleValue;
                if (name.rfind(mine, 0) == 0) {
                    e.second += items[i].FmtValue.doubleValue;
                }
            }
            if (engines.empty()) {
                return {};
            }
            double card = 0, game = 0;
            for (const auto& [name, e] : engines) {
                card = std::max(card, e.first);
                game = std::max(game, e.second);
            }
            return ",\"gpuLoad\":{\"card\":" + Num(std::min(card, 100.0)) + ",\"game\":" + Num(std::min(game, 100.0)) + "}";
        }

    private:
        PDH_HQUERY   query = nullptr;
        PDH_HCOUNTER counter = nullptr;
    };

    // The card's temperature, and on NVIDIA its power use and why it is holding itself back. Temperature: Windows' own
    // adapter figure (what Task Manager shows). The rest: nvml.dll, which comes with NVIDIA's driver.
    class GpuHeat
    {
    public:
        std::string Read(const std::wstring& a_card)
        {
            unsigned long high = 0, low = 0;
            if (a_card.empty() || ::swscanf_s(a_card.c_str(), L"luid_0x%lx_0x%lx", &high, &low) != 2) {
                return {};
            }
            std::string out = Temperature({ low, static_cast<LONG>(high) });
            if (Vendor({ low, static_cast<LONG>(high) }) == 0x10DE) {
                out += Nvidia(out.empty());
            }
            return out.empty() ? out : ",\"gpuCard\":{" + out.substr(1) + "}";
        }

    private:
        static UINT Vendor(LUID a_luid)
        {
            UINT           vendor = 0;
            IDXGIFactory1* factory = nullptr;
            if (SUCCEEDED(::CreateDXGIFactory1(__uuidof(IDXGIFactory1), reinterpret_cast<void**>(&factory)))) {
                IDXGIAdapter1* adapter = nullptr;
                for (UINT i = 0; factory->EnumAdapters1(i, &adapter) == S_OK; ++i) {
                    DXGI_ADAPTER_DESC1 desc{};
                    if (SUCCEEDED(adapter->GetDesc1(&desc)) && desc.AdapterLuid.LowPart == a_luid.LowPart && desc.AdapterLuid.HighPart == a_luid.HighPart) {
                        vendor = desc.VendorId;
                    }
                    adapter->Release();
                }
                factory->Release();
            }
            return vendor;
        }

        static std::string Temperature(LUID a_luid)
        {
            const auto gdi = ::GetModuleHandleW(L"gdi32.dll");
            const auto open = gdi ? reinterpret_cast<NTSTATUS(APIENTRY*)(D3DKMT_OPENADAPTERFROMLUID*)>(::GetProcAddress(gdi, "D3DKMTOpenAdapterFromLuid")) : nullptr;
            const auto ask = gdi ? reinterpret_cast<NTSTATUS(APIENTRY*)(const D3DKMT_QUERYADAPTERINFO*)>(::GetProcAddress(gdi, "D3DKMTQueryAdapterInfo")) : nullptr;
            const auto close = gdi ? reinterpret_cast<NTSTATUS(APIENTRY*)(const D3DKMT_CLOSEADAPTER*)>(::GetProcAddress(gdi, "D3DKMTCloseAdapter")) : nullptr;
            D3DKMT_OPENADAPTERFROMLUID adapter{};
            adapter.AdapterLuid = a_luid;
            if (!open || !ask || !close || open(&adapter) < 0) {
                return {};
            }
            D3DKMT_ADAPTER_PERFDATA data{};
            D3DKMT_QUERYADAPTERINFO info{};
            info.hAdapter = adapter.hAdapter;
            info.Type = KMTQAITYPE_ADAPTERPERFDATA;
            info.pPrivateDriverData = &data;
            info.PrivateDriverDataSize = sizeof(data);
            const bool ok = ask(&info) >= 0;
            D3DKMT_CLOSEADAPTER done{ adapter.hAdapter };
            close(&done);
            // Tenths of a degree; 0 is a driver that doesn't say.
            return ok && data.Temperature > 0 && data.Temperature < 2000 ? ",\"tempC\":" + Num(data.Temperature / 10.0) : std::string();
        }

        std::string Nvidia(bool a_needTemperature)
        {
            using Device = void*;
            if (!tried) {
                tried = true;
                const auto dll = ::LoadLibraryExW(L"nvml.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
                if (dll) {
                    const auto init = reinterpret_cast<int (*)()>(::GetProcAddress(dll, "nvmlInit_v2"));
                    const auto count = reinterpret_cast<int (*)(unsigned*)>(::GetProcAddress(dll, "nvmlDeviceGetCount_v2"));
                    const auto at = reinterpret_cast<int (*)(unsigned, Device*)>(::GetProcAddress(dll, "nvmlDeviceGetHandleByIndex_v2"));
                    unsigned   n = 0;
                    // With two NVIDIA cards there is no telling here which one the game is on: nothing is said.
                    if (init && count && at && init() == 0 && count(&n) == 0 && n == 1 && at(0, &device) == 0) {
                        temperature = reinterpret_cast<int (*)(Device, int, unsigned*)>(::GetProcAddress(dll, "nvmlDeviceGetTemperature"));
                        power = reinterpret_cast<int (*)(Device, unsigned*)>(::GetProcAddress(dll, "nvmlDeviceGetPowerUsage"));
                        limit = reinterpret_cast<int (*)(Device, unsigned*)>(::GetProcAddress(dll, "nvmlDeviceGetEnforcedPowerLimit"));
                        reasons = reinterpret_cast<int (*)(Device, unsigned long long*)>(::GetProcAddress(dll, "nvmlDeviceGetCurrentClocksThrottleReasons"));
                    } else {
                        device = nullptr;
                    }
                }
            }
            if (!device) {
                return {};
            }
            std::string out;
            unsigned    value = 0;
            if (a_needTemperature && temperature && temperature(device, 0, &value) == 0 && value > 0) {
                out += ",\"tempC\":" + std::to_string(value);
            }
            if (power && power(device, &value) == 0 && value > 0) {
                out += ",\"powerW\":" + Num(value / 1000.0);
            }
            if (limit && limit(device, &value) == 0 && value > 0) {
                out += ",\"powerLimitW\":" + Num(value / 1000.0);
            }
            unsigned long long bits = 0;
            if (reasons && reasons(device, &bits) == 0) {
                // NVML's nvmlClocksThrottleReason* bits: software and hardware heat, then the power ones.
                std::string held;
                if (bits & (0x20ull | 0x40ull)) held += "\"heat\"";
                if (bits & (0x04ull | 0x80ull)) held += std::string(held.empty() ? "" : ",") + "\"power\"";
                if ((bits & 0x08ull) && !(bits & (0x40ull | 0x80ull))) held += std::string(held.empty() ? "" : ",") + "\"hardware\"";
                out += ",\"heldBackBy\":[" + held + "]";
            }
            return out;
        }

        bool  tried = false;
        void* device = nullptr;
        int (*temperature)(void*, int, unsigned*) = nullptr;
        int (*power)(void*, unsigned*) = nullptr;
        int (*limit)(void*, unsigned*) = nullptr;
        int (*reasons)(void*, unsigned long long*) = nullptr;
    };

    // Said once: Windows' version and each graphics card's driver.
    inline std::string Registry(const wchar_t* a_value)
    {
        wchar_t text[64];
        DWORD   size = sizeof(text);
        if (::RegGetValueW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", a_value, RRF_RT_REG_SZ, nullptr, text, &size) != ERROR_SUCCESS) {
            return {};
        }
        std::string out;
        for (const wchar_t* c = text; *c; ++c) {
            if (*c >= 32 && *c < 127 && *c != L'"' && *c != L'\\') out += static_cast<char>(*c);
        }
        return out;
    }

    inline std::string Windows()
    {
        const auto build = Registry(L"CurrentBuildNumber");
        if (build.empty()) {
            return {};
        }
        std::string out = "\"build\":\"" + build;
        DWORD       ubr = 0, size = sizeof(ubr);
        if (::RegGetValueW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", L"UBR", RRF_RT_REG_DWORD, nullptr, &ubr, &size) == ERROR_SUCCESS) {
            out += "." + std::to_string(ubr);
        }
        out += "\"";
        const auto release = Registry(L"DisplayVersion");
        if (!release.empty()) {
            out += ",\"release\":\"" + release + "\"";
        }
        return "\"windows\":{" + out + "}";
    }

    template <class Escape>
    std::string Cards(Escape a_json)
    {
        const auto set = ::SetupDiGetClassDevsW(&GUID_DEVCLASS_DISPLAY, nullptr, nullptr, DIGCF_PRESENT);
        if (set == INVALID_HANDLE_VALUE) {
            return {};
        }
        std::string     out;
        SP_DEVINFO_DATA device{ sizeof(device) };
        for (DWORD i = 0; i < 8 && ::SetupDiEnumDeviceInfo(set, i, &device); ++i) {
            const auto read = [&](const DEVPROPKEY& a_key, DEVPROPTYPE a_type, void* a_into, DWORD a_size) {
                DEVPROPTYPE type = 0;
                return ::SetupDiGetDevicePropertyW(set, &device, &a_key, &type, static_cast<BYTE*>(a_into), a_size, nullptr, 0) && type == a_type;
            };
            wchar_t name[128]{}, version[64]{};
            if (!read(DEVPKEY_Device_DeviceDesc, DEVPROP_TYPE_STRING, name, sizeof(name) - 2) ||
                !read(DEVPKEY_Device_DriverVersion, DEVPROP_TYPE_STRING, version, sizeof(version) - 2)) {
                continue;
            }
            out += (out.empty() ? "{\"name\":" : ",{\"name\":") + a_json(name) + ",\"driver\":" + a_json(version);
            const auto date = [&](const DEVPROPKEY& a_key, const char* a_as) {
                FILETIME   when{};
                SYSTEMTIME at{};
                if (read(a_key, DEVPROP_TYPE_FILETIME, &when, sizeof(when)) && ::FileTimeToSystemTime(&when, &at) && at.wYear > 2000) {
                    char buf[32];
                    std::snprintf(buf, sizeof(buf), ",\"%s\":\"%04u-%02u-%02u\"", a_as, at.wYear, at.wMonth, at.wDay);
                    out += buf;
                }
            };
            date(DEVPKEY_Device_DriverDate, "driverDate");
            date(DEVPKEY_Device_InstallDate, "installed");
            out += "}";
        }
        ::SetupDiDestroyDeviceInfoList(set);
        return out.empty() ? out : "\"cards\":[" + out + "]";
    }
}
