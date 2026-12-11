// ModRewind freeze reader: looks at a frozen game from outside it and prints what it sees as JSON lines.
//
//   modrewind-freeze-reader.exe --pid N --exe SkyrimSE.exe [--started-ms T] [--checks 12] [--every-ms 1000]
//                               [--max-ms 18000] [--max-frames 48] [--memory-mb 256]
//
// Nothing of ours runs inside the game: no code is loaded into it and nothing is written to it. Each check:
//   1. Windows' wait chain for the game's main thread (GetThreadWaitChain: which lock or object it waits on, which
//      thread owns that, and so on), and for every other thread, kept only when Windows reports a cycle (a deadlock).
//   2. The registers and stack of the main thread and of each thread that wait chain names (or, when it names none, of
//      the two busiest other threads, by GetThreadTimes since the last check): that one thread is paused
//      (SuspendThread), its registers and stack are copied (GetThreadContext, ReadProcessMemory), and it is released
//      at once. Only reads happen in between. No other game thread is touched, and no copy of the game's memory or a
//      whole-process snapshot is made (a snapshot clone would charge the game's private memory a second time).
//   3. Each copied stack is walked with Windows' own unwinder (StackWalk64) over the modules' unwind tables, read from
//      the game (code does not change), plus a scan for return addresses as a fallback.
//
// One line per check, written and flushed as soon as it is done, so a time limit keeps every earlier check.
//
// A paused thread stays paused if nobody releases it, so the release never depends on one path:
//   * a __finally around the reads, inside a handler, so a fault in them releases the thread too;
//   * a watchdog thread that releases a pause older than kPauseLimitMs (a read that never returns);
//   * a deadline of its own (--max-ms): the watchdog releases, refuses any further pause and ends the program, even
//     with the main thread stuck in a Windows call. The app's time limit is far past it, so it is not killed.
// What is left: another program ending this one inside the few milliseconds of a pause.
// Same approach as Tullius CTD Logger's helper (GPL-3.0) and The
// Watcher's (wait chains from a separate process); the code here is ModRewind's own.
//
// Part of ModRewind (GPL-3.0).

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define PSAPI_VERSION 2
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <dbghelp.h>
#include <psapi.h>
#include <tlhelp32.h>
#include <wct.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <mutex>
#include <string>
#include <vector>

namespace
{
	struct Module
	{
		std::string name;
		std::string path;
		uint64_t base = 0;
		uint64_t size = 0;
	};

	HANDLE g_process = nullptr;
	DWORD g_pid = 0;
	std::vector<Module> g_modules;  // sorted by base

	// The one thread stack being walked: a copy read right after the snapshot.
	uint64_t g_stackStart = 0;
	std::vector<uint8_t> g_stack;

	// ---------------------------------------------------------------- JSON out

	std::string Esc(const std::string& s)
	{
		std::string o;
		o.reserve(s.size() + 8);
		for (unsigned char c : s) {
			switch (c) {
			case '"': o += "\\\""; break;
			case '\\': o += "\\\\"; break;
			case '\n': o += "\\n"; break;
			case '\r': o += "\\r"; break;
			case '\t': o += "\\t"; break;
			default:
				if (c < 0x20) {
					char b[8];
					std::snprintf(b, sizeof b, "\\u%04x", c);
					o += b;
				} else {
					o += static_cast<char>(c);
				}
			}
		}
		return o;
	}

	std::string Hex(uint64_t v)
	{
		char b[32];
		std::snprintf(b, sizeof b, "0x%llX", static_cast<unsigned long long>(v));
		return b;
	}

	std::string Utf8(const wchar_t* w, size_t len)
	{
		if (!len) return {};
		int n = WideCharToMultiByte(CP_UTF8, 0, w, static_cast<int>(len), nullptr, 0, nullptr, nullptr);
		if (n <= 0) return {};
		std::string s(static_cast<size_t>(n), '\0');
		WideCharToMultiByte(CP_UTF8, 0, w, static_cast<int>(len), s.data(), n, nullptr, nullptr);
		return s;
	}

	std::timed_mutex g_out;  // the watchdog writes the last line when the deadline ends the program

	void Write(const std::string& s)
	{
		std::fwrite(s.data(), 1, s.size(), stdout);
		std::fputc('\n', stdout);
		std::fflush(stdout);
	}

	void Line(const std::string& s)
	{
		std::lock_guard<std::timed_mutex> lock(g_out);
		Write(s);
	}

	[[noreturn]] void Fail(const char* why, DWORD code = 0)
	{
		std::string s = std::string("{\"kind\":\"error\",\"format\":1,\"error\":\"") + Esc(why) + "\"";
		if (code) s += ",\"code\":" + std::to_string(code);
		Line(s + "}");
		std::exit(2);
	}

	uint64_t FileTimeToUnixMs(const FILETIME& ft)
	{
		ULARGE_INTEGER u{};
		u.LowPart = ft.dwLowDateTime;
		u.HighPart = ft.dwHighDateTime;
		return (u.QuadPart - 116444736000000000ull) / 10000ull;
	}

	uint64_t NowMs()
	{
		FILETIME ft{};
		GetSystemTimeAsFileTime(&ft);
		return FileTimeToUnixMs(ft);
	}

	// ---------------------------------------------------------------- the game's modules

	// The list is only replaced by a good one: a failed read keeps the modules seen before.
	void LoadModules()
	{
		std::vector<HMODULE> list(1024);
		DWORD needed = 0;
		bool listed = false;
		for (int tries = 0; tries < 3; tries++) {
			listed = EnumProcessModulesEx(g_process, list.data(), static_cast<DWORD>(list.size() * sizeof(HMODULE)), &needed, 0x02 /* LIST_MODULES_64 */) != FALSE;
			if (!listed) continue;  // the loader list can be mid-change: try again
			if (needed <= list.size() * sizeof(HMODULE)) break;
			list.resize(needed / sizeof(HMODULE) + 64);
		}
		if (!listed) return;
		size_t count = std::min<size_t>(needed / sizeof(HMODULE), list.size());
		std::vector<Module> fresh;
		for (size_t i = 0; i < count; i++) {
			uint64_t base = reinterpret_cast<uint64_t>(list[i]);
			const Module* before = nullptr;
			for (const auto& m : g_modules)
				if (m.base == base) before = &m;
			MODULEINFO info{};
			wchar_t path[MAX_PATH * 2]{};
			DWORD len = 0;
			if (GetModuleInformation(g_process, list[i], &info, sizeof info))
				len = GetModuleFileNameExW(g_process, list[i], path, static_cast<DWORD>(std::size(path)));
			if (!len) {
				if (before) fresh.push_back(*before);
				continue;
			}
			Module m;
			m.path = Utf8(path, len);
			auto slash = m.path.find_last_of("\\/");
			m.name = slash == std::string::npos ? m.path : m.path.substr(slash + 1);
			m.base = reinterpret_cast<uint64_t>(info.lpBaseOfDll);
			m.size = info.SizeOfImage;
			fresh.push_back(std::move(m));
		}
		if (fresh.empty()) return;
		std::sort(fresh.begin(), fresh.end(), [](const Module& a, const Module& b) { return a.base < b.base; });
		g_modules.swap(fresh);
	}

	const Module* ModuleAt(uint64_t addr)
	{
		auto it = std::upper_bound(g_modules.begin(), g_modules.end(), addr,
			[](uint64_t a, const Module& m) { return a < m.base; });
		if (it == g_modules.begin()) return nullptr;
		--it;
		return addr < it->base + it->size ? &*it : nullptr;
	}

	// ---------------------------------------------------------------- memory for the unwinder

	size_t ReadMem(uint64_t addr, void* out, size_t size)
	{
		if (addr >= g_stackStart && addr < g_stackStart + g_stack.size()) {
			size_t avail = static_cast<size_t>(std::min<uint64_t>(size, g_stackStart + g_stack.size() - addr));
			std::memcpy(out, g_stack.data() + (addr - g_stackStart), avail);
			return avail;
		}
		// Code and unwind tables do not change while the game runs: read them from the game itself.
		SIZE_T got = 0;
		if (!ReadProcessMemory(g_process, reinterpret_cast<LPCVOID>(addr), out, size, &got)) return got;
		return got;
	}

	BOOL CALLBACK ReadCb(HANDLE, DWORD64 addr, PVOID buf, DWORD size, LPDWORD read)
	{
		size_t n = ReadMem(addr, buf, size);
		if (read) *read = static_cast<DWORD>(n);
		return n == size;
	}

	DWORD64 CALLBACK BaseCb(HANDLE, DWORD64 addr)
	{
		const Module* m = ModuleAt(addr);
		return m ? m->base : 0;
	}

	// Each module's exception table (.pdata), read from the game once: code does not change while it runs.
	struct UnwindTable
	{
		uint64_t size = 0;
		std::string path;
		std::vector<RUNTIME_FUNCTION> entries;
	};
	std::map<uint64_t, UnwindTable> g_unwind;  // by module base

	// false: the game could not be read (try again later). true with no entries: the module has no usable table.
	bool ReadUnwindTable(const Module& m, std::vector<RUNTIME_FUNCTION>& out)
	{
		IMAGE_DOS_HEADER dos{};
		if (ReadMem(m.base, &dos, sizeof dos) != sizeof dos) return false;
		IMAGE_NT_HEADERS64 nt{};
		if (dos.e_magic != IMAGE_DOS_SIGNATURE || dos.e_lfanew < static_cast<LONG>(sizeof dos) ||
		    static_cast<uint64_t>(dos.e_lfanew) + sizeof nt > m.size)
			return true;
		if (ReadMem(m.base + dos.e_lfanew, &nt, sizeof nt) != sizeof nt) return false;
		if (nt.Signature != IMAGE_NT_SIGNATURE || nt.FileHeader.Machine != IMAGE_FILE_MACHINE_AMD64 ||
		    nt.OptionalHeader.Magic != IMAGE_NT_OPTIONAL_HDR64_MAGIC ||
		    nt.OptionalHeader.NumberOfRvaAndSizes <= IMAGE_DIRECTORY_ENTRY_EXCEPTION)
			return true;
		const auto& dir = nt.OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXCEPTION];
		if (!dir.VirtualAddress || dir.Size < sizeof(RUNTIME_FUNCTION) || dir.Size > 32u * 1024 * 1024 ||
		    static_cast<uint64_t>(dir.VirtualAddress) + dir.Size > m.size)
			return true;
		out.resize(dir.Size / sizeof(RUNTIME_FUNCTION));
		size_t bytes = out.size() * sizeof(RUNTIME_FUNCTION);
		return ReadMem(m.base + dir.VirtualAddress, out.data(), bytes) == bytes;
	}

	// The unwind entry for an address.
	PVOID CALLBACK FnTableCb(HANDLE, DWORD64 addr)
	{
		const Module* m = ModuleAt(addr);
		if (!m) return nullptr;
		auto it = g_unwind.find(m->base);
		if (it == g_unwind.end() || it->second.size != m->size || it->second.path != m->path) {
			UnwindTable table{ m->size, m->path, {} };
			if (!ReadUnwindTable(*m, table.entries)) return nullptr;
			it = g_unwind.insert_or_assign(m->base, std::move(table)).first;
		}
		auto& entries = it->second.entries;
		uint32_t rel = static_cast<uint32_t>(addr - m->base);
		auto after = std::upper_bound(entries.begin(), entries.end(), rel,
			[](uint32_t a, const RUNTIME_FUNCTION& f) { return a < f.BeginAddress; });
		if (after == entries.begin()) return nullptr;
		--after;
		return rel < after->EndAddress ? &*after : nullptr;
	}

	// Is the code just before this return address a call instruction? (The dump reader's test.)
	bool LooksLikeCall(uint64_t ret)
	{
		uint8_t b[8]{};
		if (ReadMem(ret - 8, b, 8) != 8) return false;
		if (b[3] == 0xE8) return true;
		if (b[2] == 0xFF && (b[3] & 0x38) == 0x10) return true;
		if (b[6] == 0xFF && (b[7] & 0x38) == 0x10 && (b[7] & 0xC0) == 0xC0) return true;
		if (b[5] == 0xFF && (b[6] & 0x38) == 0x10) return true;
		if (b[4] == 0xFF && (b[5] & 0x38) == 0x10) return true;
		if (b[1] == 0xFF && (b[2] & 0x38) == 0x10) return true;
		if (b[5] == 0x41 && b[6] == 0xFF && (b[7] & 0x38) == 0x10) return true;
		return false;
	}

	std::string FrameJson(uint64_t addr)
	{
		const Module* m = ModuleAt(addr);
		std::string s = "{\"address\":\"" + Hex(addr) + "\"";
		if (m) s += ",\"module\":\"" + Esc(m->name) + "\",\"offset\":\"" + Hex(addr - m->base) + "\"}";
		else s += ",\"module\":null,\"offset\":null}";
		return s;
	}

	// One thread's stack: the walk, and a scan of return addresses (after a call) as a fallback.
	// Walks the stack copied by CaptureThread (g_stack, from ctx.Rsp up).
	std::string ThreadStack(const CONTEXT& ctx, size_t maxFrames, std::vector<const Module*>& used)
	{
		auto note = [&](uint64_t a) {
			const Module* m = ModuleAt(a);
			if (m && std::find(used.begin(), used.end(), m) == used.end()) used.push_back(m);
		};

		std::string out = "\"walk\":[";
		HANDLE fake = reinterpret_cast<HANDLE>(static_cast<uintptr_t>(0x4D52));
		STACKFRAME64 frame{};
		frame.AddrPC.Offset = ctx.Rip;
		frame.AddrPC.Mode = AddrModeFlat;
		frame.AddrStack.Offset = ctx.Rsp;
		frame.AddrStack.Mode = AddrModeFlat;
		frame.AddrFrame.Offset = ctx.Rbp;
		frame.AddrFrame.Mode = AddrModeFlat;
		CONTEXT walkCtx = ctx;
		size_t n = 0;
		uint64_t lastPc = 0;
		while (n < maxFrames &&
		       StackWalk64(IMAGE_FILE_MACHINE_AMD64, fake, nullptr, &frame, &walkCtx, ReadCb, FnTableCb, BaseCb, nullptr)) {
			if (!frame.AddrPC.Offset || (n && frame.AddrPC.Offset == lastPc)) break;
			out += (n ? "," : "") + FrameJson(frame.AddrPC.Offset);
			note(frame.AddrPC.Offset);
			lastPc = frame.AddrPC.Offset;
			n++;
		}
		out += "],\"scan\":[";
		n = 0;
		for (size_t off = 0; off + 8 <= std::min<size_t>(g_stack.size(), 32 * 1024) && n < maxFrames; off += 8) {
			uint64_t v = 0;
			std::memcpy(&v, g_stack.data() + off, 8);
			const Module* m = ModuleAt(v);
			if (!m || v - m->base < 0x1000 || !LooksLikeCall(v)) continue;
			out += (n ? "," : "") + FrameJson(v);
			note(v);
			n++;
		}
		out += "]";
		return out;
	}

	// ---------------------------------------------------------------- wait chains

	const char* ObjectTypeName(WCT_OBJECT_TYPE t)
	{
		switch (t) {
		case WctCriticalSectionType: return "criticalSection";
		case WctSendMessageType: return "sendMessage";
		case WctMutexType: return "mutex";
		case WctAlpcType: return "alpc";
		case WctComType: return "com";
		case WctThreadWaitType: return "threadWait";
		case WctProcessWaitType: return "processWait";
		case WctThreadType: return "thread";
		case WctComActivationType: return "comActivation";
		case WctUnknownType: return "unknown";
		case WctSocketIoType: return "socketIo";
		case WctSmbIoType: return "smbIo";
		default: return "other";
		}
	}

	const char* StatusName(WCT_OBJECT_STATUS s)
	{
		switch (s) {
		case WctStatusNoAccess: return "noAccess";
		case WctStatusRunning: return "running";
		case WctStatusBlocked: return "blocked";
		case WctStatusPidOnly: return "pidOnly";
		case WctStatusPidOnlyRpcss: return "pidOnly";
		case WctStatusOwned: return "owned";
		case WctStatusNotOwned: return "notOwned";
		case WctStatusAbandoned: return "abandoned";
		case WctStatusUnknown: return "unknown";
		case WctStatusError: return "error";
		default: return "other";
		}
	}

	struct Chain
	{
		bool ok = false;
		bool cycle = false;
		DWORD error = 0;
		std::vector<WAITCHAIN_NODE_INFO> nodes;
	};

	Chain WaitChain(HWCT session, DWORD tid)
	{
		Chain c;
		DWORD count = WCT_MAX_NODE_COUNT;
		WAITCHAIN_NODE_INFO nodes[WCT_MAX_NODE_COUNT]{};
		BOOL cycle = FALSE;
		BOOL ok = GetThreadWaitChain(session, 0, WCTP_GETINFO_ALL_FLAGS, tid, &count, nodes, &cycle);
		DWORD err = ok ? 0 : GetLastError();
		if (!ok && err != ERROR_MORE_DATA) {
			c.error = err;
			return c;
		}
		c.ok = true;
		c.cycle = cycle != FALSE;
		count = std::min<DWORD>(count, WCT_MAX_NODE_COUNT);  // with ERROR_MORE_DATA only the first ones were written
		c.nodes.assign(nodes, nodes + count);
		return c;
	}

	std::string ChainJson(const Chain& c)
	{
		if (!c.ok) return "{\"ok\":false,\"error\":" + std::to_string(c.error) + "}";
		std::string s = "{\"ok\":true,\"cycle\":" + std::string(c.cycle ? "true" : "false") + ",\"nodes\":[";
		for (size_t i = 0; i < c.nodes.size(); i++) {
			const auto& n = c.nodes[i];
			s += (i ? ",{" : "{");
			s += "\"type\":\"" + std::string(ObjectTypeName(n.ObjectType)) + "\",\"status\":\"" + StatusName(n.ObjectStatus) + "\"";
			if (n.ObjectType == WctThreadType) {
				s += ",\"pid\":" + std::to_string(n.ThreadObject.ProcessId) + ",\"tid\":" + std::to_string(n.ThreadObject.ThreadId);
			} else {
				size_t len = 0;
				while (len < WCT_OBJNAME_LENGTH && n.LockObject.ObjectName[len]) len++;
				if (len) s += ",\"name\":\"" + Esc(Utf8(n.LockObject.ObjectName, len)) + "\"";
			}
			s += "}";
		}
		return s + "]}";
	}

	// ---------------------------------------------------------------- the game's threads

	std::vector<DWORD> ThreadIds()
	{
		std::vector<DWORD> out;
		HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
		if (snap == INVALID_HANDLE_VALUE) return out;
		THREADENTRY32 te{};
		te.dwSize = sizeof te;
		for (BOOL ok = Thread32First(snap, &te); ok; ok = Thread32Next(snap, &te))
			if (te.th32OwnerProcessID == g_pid) out.push_back(te.th32ThreadID);
		CloseHandle(snap);
		return out;
	}

	// The thread among these that was created first; 0 when none can be asked.
	DWORD OldestThread(const std::vector<DWORD>& tids)
	{
		DWORD best = 0;
		uint64_t bestTime = UINT64_MAX;
		for (DWORD tid : tids) {
			HANDLE h = OpenThread(THREAD_QUERY_LIMITED_INFORMATION, FALSE, tid);
			if (!h) continue;
			FILETIME c{}, e{}, k{}, u{};
			if (GetThreadTimes(h, &c, &e, &k, &u)) {
				uint64_t t = (static_cast<uint64_t>(c.dwHighDateTime) << 32) | c.dwLowDateTime;
				if (t && t < bestTime) {
					bestTime = t;
					best = tid;
				}
			}
			CloseHandle(h);
		}
		return best;
	}

	// The threads that own one of the game's windows: visible, no owner window, not a tool window. These calls only ask
	// Windows; nothing is sent to the (frozen) window.
	BOOL CALLBACK WindowCb(HWND window, LPARAM out)
	{
		DWORD pid = 0;
		DWORD tid = GetWindowThreadProcessId(window, &pid);
		if (tid && pid == g_pid && IsWindowVisible(window) && !GetWindow(window, GW_OWNER) &&
		    !(GetWindowLongPtrW(window, GWL_EXSTYLE) & WS_EX_TOOLWINDOW))
			reinterpret_cast<std::vector<DWORD>*>(out)->push_back(tid);
		return TRUE;
	}

	// Processor time a thread has used so far (100 ns units).
	bool CpuTime(DWORD tid, uint64_t& out)
	{
		HANDLE h = OpenThread(THREAD_QUERY_LIMITED_INFORMATION, FALSE, tid);
		if (!h) return false;
		FILETIME c{}, e{}, k{}, u{};
		const bool ok = GetThreadTimes(h, &c, &e, &k, &u) != FALSE;
		CloseHandle(h);
		if (ok)
			out = ((static_cast<uint64_t>(k.dwHighDateTime) << 32) | k.dwLowDateTime) +
			      ((static_cast<uint64_t>(u.dwHighDateTime) << 32) | u.dwLowDateTime);
		return ok;
	}

	// The threads that used the most processor time since the last call, busiest first: at most two, and only those
	// that ran for a tenth of that time or more. The first call only takes the numbers.
	struct CpuWatch
	{
		std::map<DWORD, uint64_t> before;
		ULONGLONG at = 0;

		std::vector<DWORD> Busiest(const std::vector<DWORD>& tids, DWORD skip)
		{
			const ULONGLONG now = GetTickCount64();
			const uint64_t least = at ? (now - at) * 10000ull / 10 : 0;  // ms to 100 ns, then a tenth
			std::map<DWORD, uint64_t> fresh;
			std::vector<std::pair<uint64_t, DWORD>> ran;
			for (DWORD tid : tids) {
				uint64_t used = 0;
				if (!CpuTime(tid, used)) continue;
				fresh[tid] = used;
				auto was = before.find(tid);
				if (tid != skip && least && was != before.end() && used >= was->second + least)
					ran.emplace_back(used - was->second, tid);
			}
			before.swap(fresh);
			at = now;
			std::sort(ran.rbegin(), ran.rend());
			std::vector<DWORD> out;
			for (size_t i = 0; i < ran.size() && i < 2; i++) out.push_back(ran[i].second);
			return out;
		}
	};

	// Skyrim's main (drawing) thread: the one with the game's window (the oldest, when an overlay has a window too).
	// With no window to see, the oldest thread of all, which is the one Windows started the exe on.
	DWORD MainThread(const std::vector<DWORD>& tids, const char*& by)
	{
		std::vector<DWORD> windows;
		EnumWindows(WindowCb, reinterpret_cast<LPARAM>(&windows));
		by = "window";
		if (DWORD tid = OldestThread(windows)) return tid;
		by = "oldest";
		return OldestThread(tids);
	}

	// ---------------------------------------------------------------- the pause, and who releases it

	constexpr ULONGLONG kPauseLimitMs = 2000;  // a pause is a few reads: far less than this

	SRWLOCK g_gate = SRWLOCK_INIT;  // held only to pause or release, never over the reads
	HANDLE g_paused = nullptr;      // the one game thread paused now
	ULONGLONG g_pausedAt = 0;
	bool g_closing = false;   // the program is ending: no more pauses
	bool g_cutShort = false;  // the watchdog released the pause before the reads were done
	ULONGLONG g_deadline = 0;
	std::atomic<size_t> g_done{ 0 };  // checks printed

	void ReleaseLocked()
	{
		if (g_paused) ResumeThread(g_paused);
		g_paused = nullptr;
	}

	void Release()
	{
		AcquireSRWLockExclusive(&g_gate);
		ReleaseLocked();
		ReleaseSRWLockExclusive(&g_gate);
	}

	DWORD Pause(HANDLE thread)
	{
		DWORD err = ERROR_SUCCESS;
		AcquireSRWLockExclusive(&g_gate);
		if (g_closing || GetTickCount64() >= g_deadline) err = ERROR_TIMEOUT;
		else if (SuspendThread(thread) == static_cast<DWORD>(-1)) err = GetLastError();
		else {
			g_paused = thread;
			g_pausedAt = GetTickCount64();
			g_cutShort = false;
		}
		ReleaseSRWLockExclusive(&g_gate);
		return err;
	}

	// Releases and stops any later pause.
	void Close()
	{
		AcquireSRWLockExclusive(&g_gate);
		g_closing = true;
		ReleaseLocked();
		ReleaseSRWLockExclusive(&g_gate);
	}

	DWORD WINAPI Watchdog(void*)
	{
		// A little past the deadline, so the checks loop normally ends by itself.
		while (GetTickCount64() < g_deadline + 500) {
			Sleep(100);
			AcquireSRWLockExclusive(&g_gate);
			if (g_paused && GetTickCount64() - g_pausedAt > kPauseLimitMs) {
				g_cutShort = true;
				ReleaseLocked();
			}
			ReleaseSRWLockExclusive(&g_gate);
		}
		Close();
		if (g_out.try_lock_for(std::chrono::seconds(1)))
			Write("{\"kind\":\"end\",\"checks\":" + std::to_string(g_done.load()) + ",\"why\":\"out of time\"}");
		TerminateProcess(GetCurrentProcess(), 0);  // not ExitProcess: the main thread may be stuck in a Windows call
		return 0;
	}

	BOOL WINAPI OnConsoleEnd(DWORD)
	{
		Close();
		return FALSE;  // and then end as usual
	}

#ifdef MODREWIND_FREEZE_READER_TEST
	DWORD g_testHoldMs = 0;  // a read that takes this long
	bool g_testFault = false;  // a read that faults
#endif

	// Pause, read, release. Between the pause and the release there are only reads into memory that is already ours.
	// Plain data only here: __try cannot share a function with objects that need unwinding.
	DWORD ReadPaused(HANDLE h, CONTEXT* ctx, uint8_t* buffer, size_t size, size_t* got)
	{
		*got = 0;
		DWORD err = Pause(h);
		if (err != ERROR_SUCCESS) return err;
		__try {
			__try {
#ifdef MODREWIND_FREEZE_READER_TEST
				if (g_testHoldMs) Sleep(g_testHoldMs);
				if (g_testFault) *static_cast<volatile int*>(nullptr) = 0;
#endif
				ctx->ContextFlags = CONTEXT_FULL;
				if (!GetThreadContext(h, ctx)) {
					err = GetLastError();
				} else {
					// The stack's committed part: from the stack pointer to the end of its region (the stack's top).
					MEMORY_BASIC_INFORMATION mbi{};
					SIZE_T want = 0;
					if (VirtualQueryEx(g_process, reinterpret_cast<LPCVOID>(ctx->Rsp), &mbi, sizeof mbi))
						want = static_cast<SIZE_T>(std::min<uint64_t>(reinterpret_cast<uint64_t>(mbi.BaseAddress) + mbi.RegionSize - ctx->Rsp, size));
					// A read that stops part way returns FALSE but has still copied `read` bytes: keep them.
					SIZE_T read = 0;
					if (want) ReadProcessMemory(g_process, reinterpret_cast<LPCVOID>(ctx->Rsp), buffer, want, &read);
					*got = std::min<size_t>(read, want);
				}
			} __finally {
				Release();
			}
		} __except (EXCEPTION_EXECUTE_HANDLER) {
			err = ERROR_UNHANDLED_EXCEPTION;
		}
		return err;
	}

	// One thread's registers and the stack above them, taken while that one thread is paused.
	DWORD CaptureThread(DWORD tid, CONTEXT& ctx)
	{
		g_stackStart = 0;
		g_stack.resize(512 * 1024);  // before the pause: nothing is allocated during it
		HANDLE h = OpenThread(THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT | THREAD_QUERY_LIMITED_INFORMATION, FALSE, tid);
		if (!h) {
			DWORD err = GetLastError();
			g_stack.clear();
			return err;
		}
		ctx = {};
		size_t got = 0;
		DWORD err = ReadPaused(h, &ctx, g_stack.data(), g_stack.size(), &got);
		CloseHandle(h);  // after the release: the watchdog only uses the handle while the thread is paused
		if (err == ERROR_SUCCESS && g_cutShort) err = ERROR_TIMEOUT;  // part of it was read from a running thread
		g_stack.resize(err == ERROR_SUCCESS ? got : 0);
		g_stackStart = ctx.Rsp;
		return err;
	}

	void LimitMemory(uint64_t mb)
	{
		HANDLE job = CreateJobObjectW(nullptr, nullptr);
		if (!job) return;
		JOBOBJECT_EXTENDED_LIMIT_INFORMATION info{};
		info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_PROCESS_MEMORY | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
		info.ProcessMemoryLimit = static_cast<SIZE_T>(mb) * 1024 * 1024;
		SetInformationJobObject(job, JobObjectExtendedLimitInformation, &info, sizeof info);
		AssignProcessToJobObject(job, GetCurrentProcess());
	}

	std::string Lower(std::string s)
	{
		for (auto& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
		return s;
	}
}


int wmain(int argc, wchar_t** argv)
{
	uint64_t startedMs = 0, memoryMb = 256, maxMs = 0;
	const ULONGLONG begun = GetTickCount64();
	size_t checks = 12, everyMs = 1000, maxFrames = 48;
	std::string exeName;
	for (int i = 1; i + 1 < argc; i++) {
		const wchar_t* name = argv[i];
		const wchar_t* val = argv[++i];
		uint64_t v = _wcstoui64(val, nullptr, 10);
		if (!wcscmp(name, L"--pid")) g_pid = static_cast<DWORD>(v);
		else if (!wcscmp(name, L"--exe")) exeName = Lower(Utf8(val, wcslen(val)));
		else if (!wcscmp(name, L"--started-ms")) startedMs = v;
		else if (!wcscmp(name, L"--checks")) checks = static_cast<size_t>(std::clamp<uint64_t>(v, 1, 60));
		else if (!wcscmp(name, L"--every-ms")) everyMs = static_cast<size_t>(std::clamp<uint64_t>(v, 100, 10000));
		else if (!wcscmp(name, L"--max-frames")) maxFrames = static_cast<size_t>(std::clamp<uint64_t>(v, 4, 256));
		else if (!wcscmp(name, L"--memory-mb")) memoryMb = std::clamp<uint64_t>(v, 64, 2048);
		else if (!wcscmp(name, L"--max-ms")) maxMs = std::clamp<uint64_t>(v, 1000, 600000);
#ifdef MODREWIND_FREEZE_READER_TEST
		else if (!wcscmp(name, L"--test-hold-ms")) g_testHoldMs = static_cast<DWORD>(v);
		else if (!wcscmp(name, L"--test-fault")) g_testFault = v != 0;
#endif
	}
	if (!g_pid || exeName.empty()) Fail("usage: modrewind-freeze-reader --pid N --exe SkyrimSE.exe [--started-ms T] [--checks N] [--every-ms N] [--max-ms N]");
	LimitMemory(memoryMb);

	g_deadline = begun + (maxMs ? maxMs : checks * everyMs + 6000);
	HANDLE watchdog = CreateThread(nullptr, 0, Watchdog, nullptr, 0, nullptr);
	if (!watchdog) Fail("cannot start the watchdog", GetLastError());  // never pause a thread without it
	CloseHandle(watchdog);
	SetConsoleCtrlHandler(OnConsoleEnd, TRUE);

	// Read rights on the process (no write rights at all). The threads are opened one at a time in CaptureThread.
	g_process = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ | SYNCHRONIZE, FALSE, g_pid);
	if (!g_process) Fail("cannot open the game", GetLastError());

	// The right game: the exe name, and a process that started with the run (a reused process id is never the run's).
	wchar_t image[MAX_PATH * 2]{};
	DWORD imageLen = static_cast<DWORD>(std::size(image));
	if (!QueryFullProcessImageNameW(g_process, 0, image, &imageLen)) Fail("cannot read the game's name", GetLastError());
	std::string imagePath = Utf8(image, imageLen);
	auto slash = imagePath.find_last_of("\\/");
	if (Lower(slash == std::string::npos ? imagePath : imagePath.substr(slash + 1)) != exeName) Fail("that process is not the game");
	FILETIME created{}, exited{}, kernel{}, user{};
	GetProcessTimes(g_process, &created, &exited, &kernel, &user);
	uint64_t createdMs = FileTimeToUnixMs(created);
	// The run file's first line is written when SKSE loads the game plugin: seconds, at most minutes, after the start.
	if (startedMs && (createdMs > startedMs + 30 * 1000 || createdMs + 10 * 60 * 1000 < startedMs)) Fail("that process did not start with this run");

	SymSetOptions(SYMOPT_DEFERRED_LOADS | SYMOPT_NO_PROMPTS | SYMOPT_FAIL_CRITICAL_ERRORS);
	HANDLE fake = reinterpret_cast<HANDLE>(static_cast<uintptr_t>(0x4D52));
	SymInitializeW(fake, nullptr, FALSE);

	HWCT session = OpenThreadWaitChainSession(0, nullptr);  // synchronous

	std::vector<DWORD> tids = ThreadIds();
	const char* mainBy = "";
	DWORD mainTid = MainThread(tids, mainBy);
	if (!mainTid) Fail("cannot find the game's main thread");

	Line("{\"kind\":\"start\",\"format\":1,\"pid\":" + std::to_string(g_pid) + ",\"created\":" + std::to_string(createdMs) +
	     ",\"mainThread\":" + std::to_string(mainTid) + ",\"mainBy\":\"" + mainBy + "\",\"oldestThread\":" + std::to_string(OldestThread(tids)) + ",\"threads\":" + std::to_string(tids.size()) +
	     ",\"waitChains\":" + (session ? "true" : "false") + "}");

	// How long one check may spend asking about the other threads (each ask is a synchronous Windows call). The next
	// check carries on where this one stopped.
	constexpr ULONGLONG kCycleScanMs = 1000;
	size_t cursor = 0;
	std::vector<DWORD> cycleTids;  // asked first, so a deadlock stays in every check
	CpuWatch cpu;
	const char* why = nullptr;
	ULONGLONG t0 = 0, took = 0;  // when the last check began, and how long it took
	for (size_t i = 0; i < checks; i++) {
		// One check every `every-ms`, counting the time the check itself took; at least a short rest between two.
		DWORD rest = 0;
		if (i) {
			ULONGLONG now = GetTickCount64();
			ULONGLONG next = std::max<ULONGLONG>(t0 + everyMs, now + 100);
			if (next + took >= g_deadline) {  // no room for another one
				why = "out of time";
				break;
			}
			rest = static_cast<DWORD>(next - now);
		}
		if (WaitForSingleObject(g_process, rest) == WAIT_OBJECT_0) {
			why = "the game closed";
			break;
		}
		t0 = GetTickCount64();
		uint64_t at = NowMs();
		LoadModules();
		tids = ThreadIds();

		// 1. Wait chains: the main thread's always; any other thread's only when Windows sees a cycle (a deadlock).
		Chain mainChain;
		std::vector<std::pair<DWORD, Chain>> cycles;
		if (session) {
			mainChain = WaitChain(session, mainTid);
			std::vector<DWORD> asked;
			auto ask = [&](DWORD tid) {
				if (tid == mainTid || std::find(asked.begin(), asked.end(), tid) != asked.end()) return;
				asked.push_back(tid);
				Chain c = WaitChain(session, tid);
				if (c.ok && c.cycle && cycles.size() < 8) cycles.emplace_back(tid, std::move(c));
			};
			for (DWORD tid : cycleTids)
				if (std::find(tids.begin(), tids.end(), tid) != tids.end()) ask(tid);
			ULONGLONG scanFrom = GetTickCount64();
			for (size_t k = 0; k < tids.size() && GetTickCount64() - scanFrom < kCycleScanMs; k++) ask(tids[cursor++ % tids.size()]);
			cycleTids.clear();
			for (const auto& c : cycles) cycleTids.push_back(c.first);
		}

		// 2. Stacks: the main thread, the threads its wait chain names, the threads of any cycle, and, when the chain
		// names no other game thread (Windows cannot see who holds an SRWLOCK, a std::mutex, an event or the game's own
		// spin locks), the busiest others.
		std::vector<std::pair<DWORD, const char*>> wanted{ { mainTid, "main" } };
		auto want = [&](DWORD tid, const char* role) {
			if (wanted.size() >= 8) return;
			for (const auto& w : wanted) if (w.first == tid) return;
			wanted.emplace_back(tid, role);
		};
		for (const auto& n : mainChain.nodes)
			if (n.ObjectType == WctThreadType && n.ThreadObject.ProcessId == g_pid) want(n.ThreadObject.ThreadId, "inChain");
		for (const auto& c : cycles) {
			want(c.first, "cycle");
			for (const auto& n : c.second.nodes)
				if (n.ObjectType == WctThreadType && n.ThreadObject.ProcessId == g_pid) want(n.ThreadObject.ThreadId, "cycle");
		}
		const std::vector<DWORD> busiest = cpu.Busiest(tids, mainTid);  // measured every check
		const bool ownerKnown = std::any_of(mainChain.nodes.begin(), mainChain.nodes.end(), [&](const WAITCHAIN_NODE_INFO& n) {
			return n.ObjectType == WctThreadType && n.ThreadObject.ProcessId == g_pid && n.ThreadObject.ThreadId != mainTid;
		});
		if (!ownerKnown)
			for (DWORD tid : busiest) want(tid, "busy");

		std::vector<const Module*> used;
		std::string stacks;
		for (const auto& [tid, role] : wanted) {
			CONTEXT ctx{};
			DWORD err = CaptureThread(tid, ctx);
			stacks += (stacks.empty() ? "{" : ",{");
			stacks += "\"tid\":" + std::to_string(tid) + ",\"role\":\"" + role + "\"";
			if (err != ERROR_SUCCESS) stacks += ",\"error\":" + std::to_string(err) + "}";
			else stacks += "," + ThreadStack(ctx, maxFrames, used) + "}";
		}

		std::string line = "{\"kind\":\"check\",\"i\":" + std::to_string(i) + ",\"t\":" + std::to_string(at) +
		                   ",\"ms\":" + std::to_string(GetTickCount64() - t0);
		line += ",\"mainChain\":" + (session ? ChainJson(mainChain) : std::string("null"));
		line += ",\"cycles\":[";
		for (size_t k = 0; k < cycles.size(); k++)
			line += (k ? ",{" : "{") + std::string("\"tid\":") + std::to_string(cycles[k].first) + ",\"chain\":" + ChainJson(cycles[k].second) + "}";
		line += "],\"stacks\":[" + stacks + "],\"modules\":[";
		for (size_t k = 0; k < used.size(); k++)
			line += (k ? ",{" : "{") + std::string("\"name\":\"") + Esc(used[k]->name) + "\",\"path\":\"" + Esc(used[k]->path) + "\"}";
		line += "]}";
		Line(line);
		g_done++;
		took = GetTickCount64() - t0;
	}
	if (session) CloseThreadWaitChainSession(session);
	SymCleanup(fake);
	std::string end = "{\"kind\":\"end\",\"checks\":" + std::to_string(g_done.load());
	if (why) end += std::string(",\"why\":\"") + why + "\"";
	Line(end + "}");
	return 0;
}
