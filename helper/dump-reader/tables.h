// Unwind tables kept from program files: what walking a stack through a file needs, and nothing else. A kept file holds
// the program's headers, its exception table (.pdata) and the unwind records that table points to: no code, no data.
// It is named by the build it came from (the file header's timestamp and image size, which a crash dump records for
// every module), so a kept file only ever serves the very build that crashed.
//
//   "MRUW", u32 version (1), u32 timestamp, u32 imageSize, u32 length of the body unpacked, then the body packed with
//   Windows' own compression (XPRESS with Huffman): u32 pieces, then each: u32 rva, u32 length, bytes
//
// Part of ModRewind (GPL-3.0). Written for ModRewind; no code taken from another project.
#pragma once

#include <windows.h>
#include <compressapi.h>
#include <psapi.h>

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>

namespace tables
{
	constexpr uint32_t kMagic = 0x5755524D;  // "MRUW"
	constexpr uint64_t kMaxFile = 64ull * 1024 * 1024;
	constexpr uint64_t kMaxProgram = 1024ull * 1024 * 1024;

	struct Piece
	{
		uint32_t rva;
		std::vector<uint8_t> bytes;
	};

	inline std::wstring FileFor(const std::wstring& dir, uint32_t timestamp, uint32_t size)
	{
		wchar_t name[40];
		swprintf_s(name, L"\\%08X-%X.unwind", timestamp, size);
		return dir + name;
	}

	// ---------------------------------------------------------------- packing

	inline std::vector<uint8_t> Pack(const std::vector<uint8_t>& in)
	{
		std::vector<uint8_t> out(in.size() + 4096);
		COMPRESSOR_HANDLE h = nullptr;
		SIZE_T n = 0;
		if (!CreateCompressor(COMPRESS_ALGORITHM_XPRESS_HUFF, nullptr, &h)) return {};
		if (!Compress(h, in.data(), in.size(), out.data(), out.size(), &n)) n = 0;
		CloseCompressor(h);
		out.resize(n);
		return out;
	}

	inline std::vector<uint8_t> Unpack(const uint8_t* in, size_t size, size_t unpacked)
	{
		std::vector<uint8_t> out(unpacked);
		DECOMPRESSOR_HANDLE h = nullptr;
		SIZE_T n = 0;
		if (!CreateDecompressor(COMPRESS_ALGORITHM_XPRESS_HUFF, nullptr, &h)) return {};
		if (!Decompress(h, in, size, out.data(), out.size(), &n) || n != unpacked) out.clear();
		CloseDecompressor(h);
		return out;
	}

	// ---------------------------------------------------------------- reading a kept file

	inline std::vector<Piece> Load(const std::wstring& dir, uint32_t timestamp, uint32_t size)
	{
		std::vector<Piece> out;
		HANDLE f = CreateFileW(FileFor(dir, timestamp, size).c_str(), GENERIC_READ,
			FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
		if (f == INVALID_HANDLE_VALUE) return out;
		LARGE_INTEGER length{};
		std::vector<uint8_t> all;
		if (GetFileSizeEx(f, &length) && length.QuadPart >= 20 && static_cast<uint64_t>(length.QuadPart) <= kMaxFile) {
			all.resize(static_cast<size_t>(length.QuadPart));
			DWORD got = 0;
			if (!ReadFile(f, all.data(), static_cast<DWORD>(all.size()), &got, nullptr) || got != all.size()) all.clear();
		}
		CloseHandle(f);
		auto u32 = [](const std::vector<uint8_t>& from, size_t at) {
			uint32_t v = 0;
			std::memcpy(&v, from.data() + at, 4);
			return v;
		};
		if (all.size() < 20 || u32(all, 0) != kMagic || u32(all, 4) != 1 || u32(all, 8) != timestamp || u32(all, 12) != size ||
			u32(all, 16) > kMaxFile)
			return out;
		const auto body = Unpack(all.data() + 20, all.size() - 20, u32(all, 16));
		if (body.size() < 4) return out;
		size_t at = 4;
		for (uint32_t i = 0; i < u32(body, 0) && at + 8 <= body.size(); i++) {
			const uint32_t rva = u32(body, at), len = u32(body, at + 4);
			at += 8;
			if (len > body.size() - at || rva > size || len > size - rva) break;
			out.push_back({ rva, std::vector<uint8_t>(body.begin() + at, body.begin() + at + len) });
			at += len;
		}
		return out;  // written in rising order of rva
	}

	// Copies from the kept pieces at an rva; 0 when none holds it.
	inline size_t Read(const std::vector<Piece>& pieces, uint32_t rva, void* out, size_t size)
	{
		auto it = std::upper_bound(pieces.begin(), pieces.end(), rva, [](uint32_t a, const Piece& p) { return a < p.rva; });
		if (it == pieces.begin()) return 0;
		--it;
		if (rva - it->rva >= it->bytes.size()) return 0;
		const size_t n = std::min<size_t>(size, it->bytes.size() - (rva - it->rva));
		std::memcpy(out, it->bytes.data() + (rva - it->rva), n);
		return n;
	}

	// ---------------------------------------------------------------- keeping one program file's tables

	// A program file read by address in the loaded image, a section at a time: only what is asked for is read. The file
	// is opened so that anything else may still write, rename or delete it.
	class Program
	{
	public:
		explicit Program(const std::wstring& path)
		{
			file = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
				OPEN_EXISTING, 0, nullptr);
			if (file == INVALID_HANDLE_VALUE) return;
			LARGE_INTEGER length{};
			if (!GetFileSizeEx(file, &length) || static_cast<uint64_t>(length.QuadPart) > kMaxProgram) return;
			head.resize(4096);
			if (!At(0, head.data(), static_cast<uint32_t>(std::min<int64_t>(head.size(), length.QuadPart)))) return;
			const auto* dos = reinterpret_cast<const IMAGE_DOS_HEADER*>(head.data());
			if (dos->e_magic != IMAGE_DOS_SIGNATURE || dos->e_lfanew < static_cast<LONG>(sizeof *dos) ||
				dos->e_lfanew > static_cast<LONG>(head.size() - sizeof(IMAGE_NT_HEADERS64)))
				return;
			std::memcpy(&nt, head.data() + dos->e_lfanew, sizeof nt);
			if (nt.Signature != IMAGE_NT_SIGNATURE || nt.OptionalHeader.Magic != IMAGE_NT_OPTIONAL_HDR64_MAGIC) return;
			const size_t first = dos->e_lfanew + offsetof(IMAGE_NT_HEADERS64, OptionalHeader) + nt.FileHeader.SizeOfOptionalHeader;
			const size_t count = nt.FileHeader.NumberOfSections;
			if (first + count * sizeof(IMAGE_SECTION_HEADER) > head.size()) return;
			sections.resize(count);
			std::memcpy(sections.data(), head.data() + first, count * sizeof(IMAGE_SECTION_HEADER));
			head.resize(std::min<size_t>(head.size(), std::max<size_t>(nt.OptionalHeader.SizeOfHeaders, first + count * sizeof(IMAGE_SECTION_HEADER))));
			ok = true;
		}
		~Program()
		{
			if (file != INVALID_HANDLE_VALUE) CloseHandle(file);
		}
		Program(const Program&) = delete;
		Program& operator=(const Program&) = delete;

		bool Copy(uint32_t rva, void* out, uint32_t size)
		{
			for (size_t i = 0; i < sections.size(); i++) {
				const auto& s = sections[i];
				if (rva < s.VirtualAddress || rva - s.VirtualAddress >= s.SizeOfRawData) continue;
				if (size > s.SizeOfRawData - (rva - s.VirtualAddress) || s.SizeOfRawData > kMaxFile) return false;
				auto& data = loaded[i];
				if (data.empty()) {
					data.resize(s.SizeOfRawData);
					if (!At(s.PointerToRawData, data.data(), s.SizeOfRawData)) {
						data.clear();
						return false;
					}
				}
				std::memcpy(out, data.data() + (rva - s.VirtualAddress), size);
				return true;
			}
			return false;
		}

		bool ok = false;
		std::vector<uint8_t> head;
		IMAGE_NT_HEADERS64 nt{};

	private:
		bool At(uint64_t offset, void* out, uint32_t size)
		{
			LARGE_INTEGER to{};
			to.QuadPart = static_cast<LONGLONG>(offset);
			DWORD got = 0;
			return SetFilePointerEx(file, to, nullptr, FILE_BEGIN) && ReadFile(file, out, size, &got, nullptr) && got == size;
		}
		HANDLE file = INVALID_HANDLE_VALUE;
		std::vector<IMAGE_SECTION_HEADER> sections;
		std::map<size_t, std::vector<uint8_t>> loaded;
	};

	enum class Kept { added, had, no };

	// Keeps the tables of one program file in `dir`, unless that build is kept already (then its time is refreshed, so it
	// is not tidied away while still in use).
	inline Kept Keep(const std::wstring& dir, const std::wstring& path)
	{
		Program p(path);
		if (!p.ok) return Kept::no;
		const uint32_t timestamp = p.nt.FileHeader.TimeDateStamp, size = p.nt.OptionalHeader.SizeOfImage;
		const std::wstring target = FileFor(dir, timestamp, size);
		HANDLE have = CreateFileW(target.c_str(), FILE_WRITE_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
			nullptr, OPEN_EXISTING, 0, nullptr);
		if (have != INVALID_HANDLE_VALUE) {
			FILETIME now{};
			GetSystemTimeAsFileTime(&now);
			SetFileTime(have, nullptr, nullptr, &now);
			CloseHandle(have);
			return Kept::had;
		}
		const auto& d = p.nt.OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXCEPTION];
		const uint32_t functions = d.Size / sizeof(RUNTIME_FUNCTION);
		if (!d.VirtualAddress || !functions || d.Size > kMaxFile) return Kept::no;
		std::vector<RUNTIME_FUNCTION> table(functions);
		if (!p.Copy(d.VirtualAddress, table.data(), functions * sizeof(RUNTIME_FUNCTION))) return Kept::no;

		std::map<uint32_t, uint32_t> want;  // rva -> length
		want[d.VirtualAddress] = functions * sizeof(RUNTIME_FUNCTION);
		for (const auto& f : table) {
			uint32_t info = f.UnwindData;
			if (info & 1) continue;  // points at another entry of the table, which is kept already
			for (int depth = 0; info && depth < 32; depth++) {
				if (want.count(info)) break;
				uint8_t h[4];
				if (!p.Copy(info, h, 4)) break;
				const uint32_t codes = 4 + 2 * ((h[2] + 1u) & ~1u);
				const uint8_t flags = h[0] >> 3;
				const uint32_t length = codes + ((flags & UNW_FLAG_CHAININFO) ? sizeof(RUNTIME_FUNCTION) : flags ? 4u : 0u);
				want[info] = length;
				RUNTIME_FUNCTION next{};
				if (!(flags & UNW_FLAG_CHAININFO) || !p.Copy(info + codes, &next, sizeof next)) break;
				info = next.UnwindData & ~1u;
			}
		}

		// Neighbouring records become one piece.
		std::vector<Piece> pieces;
		pieces.push_back({ 0, p.head });
		for (const auto& [rva, length] : want) {
			std::vector<uint8_t> bytes(length);
			if (rva > size || length > size - rva || !p.Copy(rva, bytes.data(), length)) continue;
			Piece& last = pieces.back();
			const uint64_t end = static_cast<uint64_t>(last.rva) + last.bytes.size();
			if (pieces.size() > 1 && rva <= end) {
				if (rva + length > end) last.bytes.insert(last.bytes.end(), bytes.end() - static_cast<ptrdiff_t>(rva + length - end), bytes.end());
			} else if (rva >= end) {
				pieces.push_back({ rva, std::move(bytes) });
			}
		}

		auto put = [](std::vector<uint8_t>& to, uint32_t v) {
			to.insert(to.end(), reinterpret_cast<uint8_t*>(&v), reinterpret_cast<uint8_t*>(&v) + 4);
		};
		std::vector<uint8_t> body;
		put(body, static_cast<uint32_t>(pieces.size()));
		for (const auto& piece : pieces) {
			put(body, piece.rva);
			put(body, static_cast<uint32_t>(piece.bytes.size()));
			body.insert(body.end(), piece.bytes.begin(), piece.bytes.end());
		}
		if (body.size() > kMaxFile) return Kept::no;
		const auto packed = Pack(body);
		if (packed.empty()) return Kept::no;
		std::vector<uint8_t> out;
		put(out, kMagic);
		put(out, 1);
		put(out, timestamp);
		put(out, size);
		put(out, static_cast<uint32_t>(body.size()));
		out.insert(out.end(), packed.begin(), packed.end());
		// Whole or not at all: written beside, then renamed.
		const std::wstring part = target + L"." + std::to_wstring(GetCurrentProcessId()) + L".tmp";
		HANDLE f = CreateFileW(part.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, 0, nullptr);
		if (f == INVALID_HANDLE_VALUE) return Kept::no;
		DWORD wrote = 0;
		const bool whole = WriteFile(f, out.data(), static_cast<DWORD>(out.size()), &wrote, nullptr) && wrote == out.size();
		CloseHandle(f);
		if (!whole || !MoveFileExW(part.c_str(), target.c_str(), MOVEFILE_REPLACE_EXISTING)) {
			DeleteFileW(part.c_str());
			return Kept::no;
		}
		return Kept::added;
	}

	// ---------------------------------------------------------------- the files a running program really loaded

	// "\Device\HarddiskVolume3\..." can be opened as it stands under GLOBALROOT.
	inline std::wstring MappedFile(HANDLE process, HMODULE module)
	{
		std::vector<wchar_t> name(32768);
		const DWORD n = GetMappedFileNameW(process, module, name.data(), static_cast<DWORD>(name.size()));
		return n ? L"\\\\?\\GLOBALROOT" + std::wstring(name.data(), n) : std::wstring();
	}

	// The files behind everything a running process has loaded, Windows' and the drivers' too (an update replaces them).
	// The process is only read: nothing is stopped, injected or written.
	inline bool LoadedFiles(DWORD pid, std::vector<std::wstring>& out)
	{
		HANDLE process = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, FALSE, pid);
		if (!process) return false;
		std::vector<HMODULE> modules(4096);
		DWORD bytes = 0;
		const bool listed = EnumProcessModulesEx(process, modules.data(), static_cast<DWORD>(modules.size() * sizeof(HMODULE)), &bytes, LIST_MODULES_64BIT);
		if (listed) {
			modules.resize(std::min<size_t>(modules.size(), bytes / sizeof(HMODULE)));
			for (HMODULE m : modules) {
				// The mapped file first: it is the one in memory even when its name has since been given to another build.
				std::wstring file = MappedFile(process, m);
				if (file.empty()) {
					std::vector<wchar_t> path(32768);
					file.assign(path.data(), GetModuleFileNameExW(process, m, path.data(), static_cast<DWORD>(path.size())));
				}
				if (!file.empty()) out.push_back(std::move(file));
			}
		}
		CloseHandle(process);
		return listed;
	}
}
