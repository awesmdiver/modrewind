// ModRewind dump reader: reads one Windows crash dump (.dmp) and prints what it shows as JSON.
//
//   modrewind-dump-reader.exe <file.dmp> [--tables DIR] [--max-frames N] [--scan-bytes N] [--memory-mb N]
//   modrewind-dump-reader.exe --keep-process PID --tables DIR     keep the unwind tables of what a running game loaded
//   modrewind-dump-reader.exe --keep FILE [--keep FILE] --tables DIR    the same for program files lying on disk
//
// Uses Windows' own debugging library (dbghelp: MiniDumpReadDumpStream, StackWalk64). Reads only; the one thing it
// writes is the kept unwind tables (tables.h), into the folder it is given.
// It limits its own memory with a job object (--memory-mb, default 768) and the app that starts it kills it after
// a time limit. The dump is mapped read-only, never copied into memory.
//
// What it prints: the exception (code, address, module and offset, parameters, Windows' fast-fail code), the
// crashing thread's registers, every loaded module (name, path, base, size, timestamp, file version), the walked
// call stack, and a stack scan (return addresses found on the crashing thread's stack, marked when the bytes before
// them are a call instruction), and how many other threads were inside the same game functions (counts only). The walk needs each module's unwind tables: from the dump (a full dump has them), from
// the module's file when it is still the same build, or from the tables kept while the game ran. A small dump has none,
// so with the file changed or gone and nothing kept, the walk cannot get past that module ("missing" lists them). The
// scan always works but can include stale values, which is why each frame says where it came from.
//
// Part of ModRewind (GPL-3.0). Written for ModRewind; no code taken from another project.

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <dbghelp.h>

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <string>
#include <vector>

#include "tables.h"

namespace
{
	struct Range
	{
		uint64_t start;
		uint64_t size;
		const uint8_t* data;
	};

	struct Module
	{
		std::string name;
		std::string path;
		uint64_t base = 0;
		uint32_t size = 0;
		uint32_t timestamp = 0;
		std::string version;
		// The module's file on disk, mapped as an image (nothing in it runs), used for code and unwind tables a small
		// dump leaves out. Only when the file's timestamp and size match the module in the dump.
		int diskState = 0;  // 0 not tried, 1 mapped, -1 unusable
		const uint8_t* disk = nullptr;
		int keptState = 0;  // 0 not tried, 1 loaded, -1 none
		std::vector<tables::Piece> kept;
		bool missing = false;  // the walk wanted its tables and there were none
	};

	bool g_useDisk = true;
	int g_fromDisk = 0;
	std::wstring g_tables;  // the folder of kept unwind tables; empty when not given
	int g_fromKept = 0;

	const uint8_t* g_view = nullptr;
	uint64_t g_viewSize = 0;
	std::vector<Range> g_ranges;  // sorted by start
	std::vector<Module> g_modules;  // sorted by base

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
		std::string s(static_cast<size_t>(n), '\0');
		WideCharToMultiByte(CP_UTF8, 0, w, static_cast<int>(len), s.data(), n, nullptr, nullptr);
		return s;
	}

	[[noreturn]] void Fail(const char* why)
	{
		std::printf("{\"format\":1,\"ok\":false,\"error\":\"%s\"}\n", Esc(why).c_str());
		std::exit(2);
	}

	// ---------------------------------------------------------------- reading the dump

	bool InView(uint64_t rva, uint64_t size) { return rva <= g_viewSize && size <= g_viewSize - rva; }

	std::string DumpString(RVA rva)
	{
		if (!InView(rva, sizeof(ULONG32))) return {};
		auto* s = reinterpret_cast<const MINIDUMP_STRING*>(g_view + rva);
		if (!InView(rva + sizeof(ULONG32), s->Length)) return {};
		return Utf8(s->Buffer, s->Length / sizeof(wchar_t));
	}

	// Copies up to size bytes at a process address; returns the number copied (0 when not in the dump).
	Module* ModuleAt(uint64_t addr)
	{
		auto it = std::upper_bound(g_modules.begin(), g_modules.end(), addr,
			[](uint64_t a, const Module& m) { return a < m.base; });
		if (it == g_modules.begin()) return nullptr;
		--it;
		return addr < it->base + it->size ? &*it : nullptr;
	}

	// Where a program file says its headers are: after the first few bytes and near the start.
	bool SaneHeaderOffset(LONG at) { return at >= static_cast<LONG>(sizeof(IMAGE_DOS_HEADER)) && at < 0x100000; }

	const uint8_t* DiskImage(Module& m)
	{
		if (m.diskState) return m.diskState == 1 ? m.disk : nullptr;
		m.diskState = -1;
		if (!g_useDisk || m.path.empty()) return nullptr;
		int wn = MultiByteToWideChar(CP_UTF8, 0, m.path.c_str(), -1, nullptr, 0);
		std::wstring wpath(static_cast<size_t>(wn), L'\0');
		MultiByteToWideChar(CP_UTF8, 0, m.path.c_str(), -1, wpath.data(), wn);
		// Image layout only: with LOAD_LIBRARY_AS_DATAFILE too, Windows may hand back the file as it lies on disk, where
		// an address in the module is not at that offset.
		HMODULE h = LoadLibraryExW(wpath.c_str(), nullptr, LOAD_LIBRARY_AS_IMAGE_RESOURCE);
		if (!h) return nullptr;
		auto* base = reinterpret_cast<const uint8_t*>(reinterpret_cast<uintptr_t>(h) & ~static_cast<uintptr_t>(3));
		auto* dos = reinterpret_cast<const IMAGE_DOS_HEADER*>(base);
		if (dos->e_magic != IMAGE_DOS_SIGNATURE || !SaneHeaderOffset(dos->e_lfanew)) {
			FreeLibrary(h);
			return nullptr;
		}
		auto* nt = reinterpret_cast<const IMAGE_NT_HEADERS64*>(base + dos->e_lfanew);
		if (nt->Signature != IMAGE_NT_SIGNATURE ||
			nt->FileHeader.TimeDateStamp != m.timestamp || nt->OptionalHeader.SizeOfImage != m.size) {
			FreeLibrary(h);  // another build of the file than the one that crashed: never use it
			return nullptr;
		}
		m.disk = base;
		m.diskState = 1;
		g_fromDisk++;
		return base;
	}

	const std::vector<tables::Piece>* KeptTables(Module& m)
	{
		if (!m.keptState) {
			if (!g_tables.empty()) m.kept = tables::Load(g_tables, m.timestamp, m.size);
			m.keptState = m.kept.empty() ? -1 : 1;
			if (m.keptState == 1) g_fromKept++;
		}
		return m.keptState == 1 ? &m.kept : nullptr;
	}

	// A copy out of a mapped image that may have an unreadable page: 0 instead of a crash.
	size_t SafeCopy(void* out, const uint8_t* from, size_t size)
	{
		__try {
			std::memcpy(out, from, size);
			return size;
		} __except (EXCEPTION_EXECUTE_HANDLER) {
			return 0;
		}
	}

	// Copies the bytes at a process address from the one piece of memory that holds it; returns how many (0 when none).
	size_t ReadPiece(uint64_t addr, void* out, size_t size)
	{
		auto it = std::upper_bound(g_ranges.begin(), g_ranges.end(), addr,
			[](uint64_t a, const Range& r) { return a < r.start; });
		if (it != g_ranges.begin()) {
			--it;
			if (addr < it->start + it->size) {
				size_t avail = static_cast<size_t>(std::min<uint64_t>(size, it->start + it->size - addr));
				std::memcpy(out, it->data + (addr - it->start), avail);
				return avail;
			}
		}
		Module* m = ModuleAt(addr);
		if (!m) return 0;
		const uint8_t* img = DiskImage(*m);
		if (!img) {
			const auto* kept = KeptTables(*m);
			return kept ? tables::Read(*kept, static_cast<uint32_t>(addr - m->base), out, size) : 0;
		}
		size_t avail = static_cast<size_t>(std::min<uint64_t>(size, m->base + m->size - addr));
		return SafeCopy(out, img + (addr - m->base), avail);
	}

	// Copies up to size bytes at a process address; returns the number copied (0 when not in the dump). A dump keeps
	// memory in pieces, and a read can run from one into the next.
	size_t ReadMem(uint64_t addr, void* out, size_t size)
	{
		size_t done = 0;
		while (done < size) {
			const size_t n = ReadPiece(addr + done, static_cast<uint8_t*>(out) + done, size - done);
			if (!n) break;
			done += n;
		}
		return done;
	}

	// A stream of the dump, only when it is at least `atLeast` bytes; size gets its length.
	void* Stream(ULONG type, ULONG* size, size_t atLeast)
	{
		PMINIDUMP_DIRECTORY dir = nullptr;
		void* ptr = nullptr;
		ULONG sz = 0;
		if (!MiniDumpReadDumpStream(const_cast<uint8_t*>(g_view), type, &dir, &ptr, &sz)) return nullptr;
		if (!dir || !InView(dir->Location.Rva, dir->Location.DataSize) || sz < atLeast) return nullptr;
		if (size) *size = sz;
		return ptr;
	}

	// How many of a list's entries its stream really holds.
	uint64_t Fits(uint64_t count, ULONG streamSize, size_t head, size_t each)
	{
		return std::min<uint64_t>(count, (streamSize - head) / each);
	}

	void LoadMemory(std::string& kind)
	{
		ULONG size = 0;
		const size_t head64 = offsetof(MINIDUMP_MEMORY64_LIST, MemoryRanges);
		if (auto* m64 = static_cast<MINIDUMP_MEMORY64_LIST*>(Stream(Memory64ListStream, &size, head64))) {
			uint64_t rva = m64->BaseRva;
			const uint64_t count = Fits(m64->NumberOfMemoryRanges, size, head64, sizeof(MINIDUMP_MEMORY_DESCRIPTOR64));
			for (uint64_t i = 0; i < count; i++) {
				const auto& d = m64->MemoryRanges[i];
				if (InView(rva, d.DataSize)) g_ranges.push_back({ d.StartOfMemoryRange, d.DataSize, g_view + rva });
				rva += d.DataSize;
			}
			kind = "full";
		}
		const size_t head = offsetof(MINIDUMP_MEMORY_LIST, MemoryRanges);
		if (auto* ml = static_cast<MINIDUMP_MEMORY_LIST*>(Stream(MemoryListStream, &size, head))) {
			const uint64_t count = Fits(ml->NumberOfMemoryRanges, size, head, sizeof(MINIDUMP_MEMORY_DESCRIPTOR));
			for (uint64_t i = 0; i < count; i++) {
				const auto& d = ml->MemoryRanges[i];
				if (InView(d.Memory.Rva, d.Memory.DataSize))
					g_ranges.push_back({ d.StartOfMemoryRange, d.Memory.DataSize, g_view + d.Memory.Rva });
			}
			if (kind.empty()) kind = "partial";
		}
		if (kind.empty()) kind = "none";
		std::sort(g_ranges.begin(), g_ranges.end(), [](const Range& a, const Range& b) { return a.start < b.start; });
	}

	void LoadModules()
	{
		ULONG size = 0;
		const size_t head = offsetof(MINIDUMP_MODULE_LIST, Modules);
		auto* list = static_cast<MINIDUMP_MODULE_LIST*>(Stream(ModuleListStream, &size, head));
		if (!list) return;
		const uint64_t count = Fits(list->NumberOfModules, size, head, sizeof(MINIDUMP_MODULE));
		for (uint64_t i = 0; i < count; i++) {
			const auto& m = list->Modules[i];
			Module mod;
			mod.path = DumpString(m.ModuleNameRva);
			auto slash = mod.path.find_last_of("\\/");
			mod.name = slash == std::string::npos ? mod.path : mod.path.substr(slash + 1);
			mod.base = m.BaseOfImage;
			mod.size = m.SizeOfImage;
			mod.timestamp = m.TimeDateStamp;
			const auto& v = m.VersionInfo;
			if (v.dwSignature == 0xFEEF04BD) {
				char b[64];
				std::snprintf(b, sizeof b, "%u.%u.%u.%u", HIWORD(v.dwFileVersionMS), LOWORD(v.dwFileVersionMS),
					HIWORD(v.dwFileVersionLS), LOWORD(v.dwFileVersionLS));
				mod.version = b;
			}
			g_modules.push_back(std::move(mod));
		}
		std::sort(g_modules.begin(), g_modules.end(), [](const Module& a, const Module& b) { return a.base < b.base; });
	}

	// ---------------------------------------------------------------- stack walk callbacks (dbghelp)

	RUNTIME_FUNCTION g_fn;

	BOOL CALLBACK ReadCb(HANDLE, DWORD64 addr, PVOID buf, DWORD size, LPDWORD read)
	{
		size_t n = ReadMem(addr, buf, size);
		// Kept tables hold no code. The walker looks at the code only to tell whether a function was already leaving; zeros
		// say it was not, which is so for every caller (it is waiting on its call). The scan reads past this and says
		// "unknown".
		Module* m = n < size ? ModuleAt(addr) : nullptr;
		if (m && m->keptState == 1 && size <= m->base + m->size - addr) {
			std::memset(static_cast<uint8_t*>(buf) + n, 0, size - n);
			n = size;
		}
		if (read) *read = static_cast<DWORD>(n);
		return n == size;
	}

	DWORD64 CALLBACK BaseCb(HANDLE, DWORD64 addr)
	{
		const Module* m = ModuleAt(addr);
		return m ? m->base : 0;
	}

	// Finds the unwind entry for an address in the module's own exception table, read from the dump's memory.
	PVOID CALLBACK FnTableCb(HANDLE, DWORD64 addr)
	{
		Module* m = ModuleAt(addr);
		if (!m) return nullptr;
		IMAGE_DOS_HEADER dos{};
		if (ReadMem(m->base, &dos, sizeof dos) != sizeof dos || dos.e_magic != IMAGE_DOS_SIGNATURE || !SaneHeaderOffset(dos.e_lfanew)) {
			m->missing = true;
			return nullptr;
		}
		IMAGE_NT_HEADERS64 nt{};
		if (ReadMem(m->base + dos.e_lfanew, &nt, sizeof nt) != sizeof nt || nt.Signature != IMAGE_NT_SIGNATURE) return nullptr;
		const auto& dir = nt.OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXCEPTION];
		if (!dir.VirtualAddress || dir.Size < sizeof(RUNTIME_FUNCTION)) return nullptr;
		uint32_t rel = static_cast<uint32_t>(addr - m->base);
		size_t lo = 0, hi = dir.Size / sizeof(RUNTIME_FUNCTION);
		while (lo < hi) {
			size_t mid = (lo + hi) / 2;
			RUNTIME_FUNCTION f{};
			if (ReadMem(m->base + dir.VirtualAddress + mid * sizeof f, &f, sizeof f) != sizeof f) return nullptr;
			if (rel < f.BeginAddress) hi = mid;
			else if (rel >= f.EndAddress) lo = mid + 1;
			else {
				g_fn = f;
				return &g_fn;
			}
		}
		return nullptr;
	}

	// Is the code just before this return address a call instruction? (E8 rel32, or the FF /2 forms.)
	int LooksLikeCall(uint64_t ret)
	{
		uint8_t b[8]{};
		if (ReadMem(ret - 8, b, 8) != 8) return -1;  // code not in the dump: unknown
		if (b[3] == 0xE8) return 1;                                         // call rel32
		if (b[2] == 0xFF && (b[3] & 0x38) == 0x10) return 1;                // call [rip+disp32] / [reg+disp32]
		if (b[6] == 0xFF && (b[7] & 0x38) == 0x10 && (b[7] & 0xC0) == 0xC0) return 1;  // call reg
		if (b[5] == 0xFF && (b[6] & 0x38) == 0x10) return 1;                // call [reg+disp8]
		if (b[4] == 0xFF && (b[5] & 0x38) == 0x10) return 1;                // call [reg+disp8] with SIB
		if (b[1] == 0xFF && (b[2] & 0x38) == 0x10) return 1;                // call [reg+disp32] with SIB
		if (b[5] == 0x41 && b[6] == 0xFF && (b[7] & 0x38) == 0x10) return 1;  // call r8..r15
		if (b[6] == 0xFF && (b[7] & 0xF8) == 0x10 && (b[7] & 7) != 4 && (b[7] & 7) != 5) return 1;  // call [reg]
		return 0;
	}

	std::string FrameJson(uint64_t addr)
	{
		const Module* m = ModuleAt(addr);
		std::string s = "{\"address\":\"" + Hex(addr) + "\"";
		if (m) s += ",\"module\":\"" + Esc(m->name) + "\",\"offset\":\"" + Hex(addr - m->base) + "\"";
		else s += ",\"module\":null,\"offset\":null";
		return s;
	}

	// ---------------------------------------------------------------- the other threads

	// Where the function holding an address starts, from its module's unwind table; the address itself without one, so
	// that only the very same place then counts. (A function the table lists in several pieces counts by piece: the
	// numbers are "at least".)
	uint64_t FunctionAt(uint64_t addr)
	{
		const auto* f = static_cast<const RUNTIME_FUNCTION*>(FnTableCb(nullptr, addr));
		const Module* m = f ? ModuleAt(addr) : nullptr;
		return m ? m->base + f->BeginAddress : addr;
	}

	bool IsGame(const Module& m)
	{
		return !_stricmp(m.name.c_str(), "SkyrimSE.exe") || !_stricmp(m.name.c_str(), "SkyrimVR.exe");
	}

	// Can the walk go on from here? Not out of a module with nothing to read its unwind tables from: dbghelp would take
	// whatever lies next on the stack for the caller, and that is a search, not a walk.
	bool HasTables(uint64_t addr)
	{
		Module* m = ModuleAt(addr);
		if (!m) return true;
		IMAGE_DOS_HEADER dos{};
		if (ReadMem(m->base, &dos, sizeof dos) == sizeof dos && dos.e_magic == IMAGE_DOS_SIGNATURE) return true;
		m->missing = true;
		return false;
	}

	std::vector<uint64_t> Walk(HANDLE sym, const CONTEXT& start, size_t maxFrames)
	{
		std::vector<uint64_t> out;
		STACKFRAME64 frame{};
		frame.AddrPC.Offset = start.Rip;
		frame.AddrPC.Mode = AddrModeFlat;
		frame.AddrStack.Offset = start.Rsp;
		frame.AddrStack.Mode = AddrModeFlat;
		frame.AddrFrame.Offset = start.Rbp;
		frame.AddrFrame.Mode = AddrModeFlat;
		CONTEXT ctx = start;
		uint64_t lastPc = 0, lastSp = 0;
		while (out.size() < maxFrames &&
		       StackWalk64(IMAGE_FILE_MACHINE_AMD64, sym, nullptr, &frame, &ctx, ReadCb, FnTableCb, BaseCb, nullptr)) {
			// A function calling itself repeats the address with the stack moving on; stuck is both the same.
			if (!frame.AddrPC.Offset || (!out.empty() && frame.AddrPC.Offset == lastPc && frame.AddrStack.Offset == lastSp)) break;
			out.push_back(frame.AddrPC.Offset);
			lastPc = frame.AddrPC.Offset;
			lastSp = frame.AddrStack.Offset;
			if (!HasTables(lastPc)) break;
		}
		return out;
	}

	// For each game function on the crashing thread's walk: how many other threads were inside it at the same moment,
	// and which modules were on those threads' walks. A thread whose walk stops short is searched instead, and counted
	// apart: what a search finds can be left over from an earlier call. Only counts and module names are printed.
	std::string OtherThreads(HANDLE sym, const std::vector<uint64_t>& crashWalk, uint32_t crashingThread)
	{
		struct Target
		{
			uint64_t at, start;
			int walked = 0, scanned = 0;
			std::map<std::string, int> with;
		};
		std::vector<Target> targets;
		for (uint64_t a : crashWalk) {
			const Module* m = ModuleAt(a);
			if (!m || !IsGame(*m) || targets.size() >= 8) continue;
			const uint64_t start = FunctionAt(a);
			if (std::none_of(targets.begin(), targets.end(), [&](const Target& t) { return t.start == start; }))
				targets.push_back({ a, start });
		}
		ULONG size = 0;
		const size_t head = offsetof(MINIDUMP_THREAD_LIST, Threads);
		auto* tl = static_cast<MINIDUMP_THREAD_LIST*>(Stream(ThreadListStream, &size, head));
		if (targets.empty() || !tl) return "null";
		const uint64_t count = Fits(tl->NumberOfThreads, size, head, sizeof(MINIDUMP_THREAD));
		const ULONGLONG deadline = GetTickCount64() + 5000;
		uint64_t looked = 0;
		bool cutShort = false;
		for (uint64_t i = 0; i < count; i++) {
			const auto& t = tl->Threads[i];
			if (t.ThreadId == crashingThread) continue;
			if (GetTickCount64() > deadline) {
				cutShort = true;
				break;
			}
			if (!InView(t.ThreadContext.Rva, sizeof(CONTEXT)) || t.ThreadContext.DataSize < sizeof(CONTEXT)) continue;
			CONTEXT ctx{};
			std::memcpy(&ctx, g_view + t.ThreadContext.Rva, sizeof ctx);
			const std::vector<uint64_t> walk = Walk(sym, ctx, 64);
			looked++;

			std::vector<uint64_t> starts;
			std::map<std::string, int> names;
			for (uint64_t a : walk) {
				starts.push_back(FunctionAt(a));
				if (const Module* m = ModuleAt(a)) names[m->name] = 1;
			}
			// A walk that got to where Windows starts threads saw all of it.
			const Module* last = walk.empty() ? nullptr : ModuleAt(walk.back());
			const bool whole = last && !_stricmp(last->name.c_str(), "ntdll.dll");
			std::vector<uint64_t> found;
			if (!whole) {
				const uint64_t stackEnd = t.Stack.StartOfMemoryRange + t.Stack.Memory.DataSize;
				const uint64_t end = std::min<uint64_t>(stackEnd, ctx.Rsp + 16 * 1024);
				for (uint64_t a = (ctx.Rsp + 7) & ~7ull; a + 8 <= end; a += 8) {
					uint64_t v = 0;
					if (ReadMem(a, &v, 8) != 8) break;
					const Module* m = ModuleAt(v);
					if (m && IsGame(*m) && v - m->base >= 0x1000 && LooksLikeCall(v) == 1) found.push_back(FunctionAt(v));
				}
			}
			for (auto& target : targets) {
				if (std::find(starts.begin(), starts.end(), target.start) != starts.end()) {
					target.walked++;
					for (const auto& [name, one] : names) target.with[name] += one;
				} else if (std::find(found.begin(), found.end(), target.start) != found.end()) {
					target.scanned++;
				}
			}
		}
		std::string s = "{\"total\":" + std::to_string(count ? count - 1 : 0) + ",\"looked\":" + std::to_string(looked) +
		                ",\"cutShort\":" + (cutShort ? "true" : "false") + ",\"inGame\":[";
		for (size_t i = 0; i < targets.size(); i++) {
			const Target& t = targets[i];
			s += (i ? "," : "") + FrameJson(t.at) + ",\"walked\":" + std::to_string(t.walked) +
			     ",\"scanned\":" + std::to_string(t.scanned) + ",\"with\":{";
			bool first = true;
			for (const auto& [name, n] : t.with) {
				s += std::string(first ? "" : ",") + "\"" + Esc(name) + "\":" + std::to_string(n);
				first = false;
			}
			s += "}}";
		}
		return s + "]}";
	}

	const char* CodeName(uint32_t code)
	{
		switch (code) {
		case 0xC0000005: return "EXCEPTION_ACCESS_VIOLATION";
		case 0xC0000409: return "STATUS_STACK_BUFFER_OVERRUN";  // also Windows' fast-fail
		case 0x80000003: return "EXCEPTION_BREAKPOINT";
		case 0xC000001D: return "EXCEPTION_ILLEGAL_INSTRUCTION";
		case 0xC0000094: return "EXCEPTION_INT_DIVIDE_BY_ZERO";
		case 0xC00000FD: return "EXCEPTION_STACK_OVERFLOW";
		case 0xC0000374: return "STATUS_HEAP_CORRUPTION";
		case 0xE06D7363: return "C++ exception";
		case 0xC0000006: return "EXCEPTION_IN_PAGE_ERROR";
		case 0xC0000096: return "EXCEPTION_PRIV_INSTRUCTION";
		default: return nullptr;
		}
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
}

namespace
{
	// --keep-process / --keep: quietly (Windows' background mode lowers the processor, disk and memory priority), so a
	// game that is running never waits for it.
	int KeepTables(int argc, wchar_t** argv)
	{
		DWORD pid = 0;
		std::vector<std::wstring> files;
		for (int i = 1; i + 1 < argc; i += 2) {
			if (!wcscmp(argv[i], L"--keep-process")) pid = static_cast<DWORD>(_wcstoui64(argv[i + 1], nullptr, 10));
			else if (!wcscmp(argv[i], L"--keep")) files.push_back(argv[i + 1]);
			else if (!wcscmp(argv[i], L"--tables")) g_tables = argv[i + 1];
		}
		if (g_tables.empty()) Fail("--tables is needed");
		SetPriorityClass(GetCurrentProcess(), PROCESS_MODE_BACKGROUND_BEGIN);
		LimitMemory(512);
		if (pid && !tables::LoadedFiles(pid, files)) Fail("cannot read what the process loaded");
		CreateDirectoryW(g_tables.c_str(), nullptr);
		int added = 0, had = 0;
		for (const auto& f : files) {
			const auto k = tables::Keep(g_tables, f);
			added += k == tables::Kept::added;
			had += k == tables::Kept::had;
		}
		std::printf("{\"format\":1,\"ok\":true,\"added\":%d,\"had\":%d}\n", added, had);
		return 0;
	}
}

int wmain(int argc, wchar_t** argv)
{
	if (argc >= 2 && (!wcscmp(argv[1], L"--keep-process") || !wcscmp(argv[1], L"--keep"))) return KeepTables(argc, argv);
	if (argc < 2) Fail("usage: modrewind-dump-reader <file.dmp> [--max-frames N] [--scan-bytes N] [--memory-mb N]");
	size_t maxFrames = 64, scanBytes = 64 * 1024;
	uint64_t memoryMb = 768;
	for (int i = 2; i < argc; i++) {
		if (!wcscmp(argv[i], L"--no-disk")) {
			g_useDisk = false;
			continue;
		}
		if (i + 1 >= argc) break;
		if (!wcscmp(argv[i], L"--tables")) {
			g_tables = argv[++i];
			continue;
		}
		const wchar_t* name = argv[i];
		uint64_t v = _wcstoui64(argv[++i], nullptr, 10);
		if (!wcscmp(name, L"--max-frames")) maxFrames = static_cast<size_t>(std::clamp<uint64_t>(v, 1, 1024));
		else if (!wcscmp(name, L"--scan-bytes")) scanBytes = static_cast<size_t>(std::clamp<uint64_t>(v, 256, 1024 * 1024));
		else if (!wcscmp(name, L"--memory-mb")) memoryMb = std::clamp<uint64_t>(v, 64, 4096);
	}
	LimitMemory(memoryMb);

	HANDLE file = CreateFileW(argv[1], GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
	if (file == INVALID_HANDLE_VALUE) Fail("cannot open the dump");
	LARGE_INTEGER fsize{};
	GetFileSizeEx(file, &fsize);
	HANDLE map = CreateFileMappingW(file, nullptr, PAGE_READONLY, 0, 0, nullptr);
	if (!map) Fail("cannot map the dump");
	g_view = static_cast<const uint8_t*>(MapViewOfFile(map, FILE_MAP_READ, 0, 0, 0));
	if (!g_view) Fail("cannot map the dump");
	g_viewSize = static_cast<uint64_t>(fsize.QuadPart);
	if (g_viewSize < sizeof(MINIDUMP_HEADER) || reinterpret_cast<const MINIDUMP_HEADER*>(g_view)->Signature != MINIDUMP_SIGNATURE)
		Fail("not a Windows crash dump");

	__try {
		// Everything below reads a file that may be damaged: a bad offset must end in an error line, not a crash.
		[&] {
			const auto* header = reinterpret_cast<const MINIDUMP_HEADER*>(g_view);
			std::string kind;
			LoadMemory(kind);
			LoadModules();

			std::string out = "{\"format\":1,\"ok\":true";
			out += ",\"dumpTime\":" + std::to_string(header->TimeDateStamp);
			out += ",\"memory\":\"" + kind + "\"";

			if (auto* misc = static_cast<MINIDUMP_MISC_INFO*>(Stream(MiscInfoStream, nullptr, sizeof(MINIDUMP_MISC_INFO)))) {
				if (misc->Flags1 & MINIDUMP_MISC1_PROCESS_ID) out += ",\"processId\":" + std::to_string(misc->ProcessId);
				if (misc->Flags1 & MINIDUMP_MISC1_PROCESS_TIMES) out += ",\"processCreateTime\":" + std::to_string(misc->ProcessCreateTime);
			}

			CONTEXT ctx{};
			bool haveCtx = false;
			uint32_t threadId = 0;
			if (auto* ex = static_cast<MINIDUMP_EXCEPTION_STREAM*>(Stream(ExceptionStream, nullptr, sizeof(MINIDUMP_EXCEPTION_STREAM)))) {
				const auto& r = ex->ExceptionRecord;
				threadId = ex->ThreadId;
				out += ",\"exception\":{\"code\":\"" + Hex(r.ExceptionCode) + "\"";
				const char* name = CodeName(r.ExceptionCode);
				out += std::string(",\"codeName\":") + (name ? "\"" + std::string(name) + "\"" : "null");
				out += ",\"threadId\":" + std::to_string(threadId);
				out += ",\"at\":" + FrameJson(r.ExceptionAddress) + "}";
				out += ",\"params\":[";
				for (ULONG i = 0; i < std::min<ULONG>(r.NumberParameters, EXCEPTION_MAXIMUM_PARAMETERS); i++)
					out += (i ? ",\"" : "\"") + Hex(r.ExceptionInformation[i]) + "\"";
				out += "]";
				if (r.ExceptionCode == 0xC0000409 && r.NumberParameters >= 1)
					out += ",\"fastFail\":" + std::to_string(r.ExceptionInformation[0]);
				out += "}";
				if (InView(ex->ThreadContext.Rva, sizeof(CONTEXT)) && ex->ThreadContext.DataSize >= sizeof(CONTEXT)) {
					std::memcpy(&ctx, g_view + ex->ThreadContext.Rva, sizeof ctx);
					haveCtx = true;
				}
			} else {
				out += ",\"exception\":null";
			}

			if (haveCtx) {
				const std::pair<const char*, DWORD64> regs[] = { { "RAX", ctx.Rax }, { "RBX", ctx.Rbx }, { "RCX", ctx.Rcx },
					{ "RDX", ctx.Rdx }, { "RSI", ctx.Rsi }, { "RDI", ctx.Rdi }, { "RBP", ctx.Rbp }, { "RSP", ctx.Rsp },
					{ "R8", ctx.R8 }, { "R9", ctx.R9 }, { "R10", ctx.R10 }, { "R11", ctx.R11 }, { "R12", ctx.R12 },
					{ "R13", ctx.R13 }, { "R14", ctx.R14 }, { "R15", ctx.R15 }, { "RIP", ctx.Rip } };
				out += ",\"registers\":{";
				bool first = true;
				for (const auto& [n, v] : regs) {
					out += std::string(first ? "" : ",") + "\"" + n + "\":\"" + Hex(v) + "\"";
					first = false;
				}
				out += "}";
			}

			out += ",\"modules\":[";
			for (size_t i = 0; i < g_modules.size(); i++) {
				const auto& m = g_modules[i];
				out += (i ? ",{" : "{");
				out += "\"name\":\"" + Esc(m.name) + "\",\"path\":\"" + Esc(m.path) + "\",\"base\":\"" + Hex(m.base) +
				       "\",\"size\":" + std::to_string(m.size) + ",\"timestamp\":" + std::to_string(m.timestamp) +
				       ",\"version\":" + (m.version.empty() ? "null" : "\"" + m.version + "\"") + "}";
			}
			out += "]";

			// The walk: Windows' own unwinder over the dump's memory.
			HANDLE sym = reinterpret_cast<HANDLE>(static_cast<uintptr_t>(0x4D4D));
			SymSetOptions(SYMOPT_DEFERRED_LOADS | SYMOPT_NO_PROMPTS | SYMOPT_FAIL_CRITICAL_ERRORS);
			SymInitializeW(sym, nullptr, FALSE);
			std::vector<uint64_t> walk;
			if (haveCtx) walk = Walk(sym, ctx, maxFrames);
			out += ",\"walk\":[";
			for (size_t n = 0; n < walk.size(); n++) out += (n ? "," : "") + FrameJson(walk[n]) + "}";
			out += "]";

			// The scan: values on the crashing thread's stack that point into a module's code.
			out += ",\"scan\":[";
			if (haveCtx) {
				uint64_t stackEnd = 0;
				ULONG size = 0;
				const size_t head = offsetof(MINIDUMP_THREAD_LIST, Threads);
				if (auto* tl = static_cast<MINIDUMP_THREAD_LIST*>(Stream(ThreadListStream, &size, head))) {
					const uint64_t count = Fits(tl->NumberOfThreads, size, head, sizeof(MINIDUMP_THREAD));
					for (uint64_t i = 0; i < count; i++) {
						const auto& t = tl->Threads[i];
						if (t.ThreadId == threadId) stackEnd = t.Stack.StartOfMemoryRange + t.Stack.Memory.DataSize;
					}
				}
				uint64_t end = std::min<uint64_t>(stackEnd ? stackEnd : ctx.Rsp + scanBytes, ctx.Rsp + scanBytes);
				size_t n = 0;
				// From the first whole slot at or above the stack pointer, so a find's distance from it is never negative.
				for (uint64_t a = (ctx.Rsp + 7) & ~7ull; a + 8 <= end && n < maxFrames * 2; a += 8) {
					uint64_t v = 0;
					if (ReadMem(a, &v, 8) != 8) break;
					const Module* m = ModuleAt(v);
					if (!m || v - m->base < 0x1000) continue;  // the headers are never a return address
					int call = LooksLikeCall(v);
					if (call == 0) continue;  // the bytes are there and are not a call: not a return address
					out += (n ? "," : "") + FrameJson(v) + ",\"stackOffset\":\"" + Hex(a - ctx.Rsp) +
					       "\",\"afterCall\":" + (call == 1 ? "true" : "null") + "}";
					n++;
				}
			}
			out += "],\"codeFromDisk\":" + std::to_string(g_fromDisk) + ",\"tablesKept\":" + std::to_string(g_fromKept);
			out += ",\"missing\":[";
			bool firstMissing = true;
			for (const auto& m : g_modules) {
				if (!m.missing) continue;
				out += std::string(firstMissing ? "" : ",") + "{\"name\":\"" + Esc(m.name) + "\",\"path\":\"" + Esc(m.path) +
				       "\",\"timestamp\":" + std::to_string(m.timestamp) + ",\"size\":" + std::to_string(m.size) + "}";
				firstMissing = false;
			}
			out += "]";
			// After "missing": that list is about the crashing thread's walk only.
			out += ",\"threads\":" + OtherThreads(sym, walk, threadId);
			SymCleanup(sym);
			out += ",\"reader\":4}";
			std::fwrite(out.data(), 1, out.size(), stdout);
			std::fputc('\n', stdout);
		}();
	} __except (EXCEPTION_EXECUTE_HANDLER) {
		Fail("the dump is damaged or cut off");
	}
	return 0;
}
