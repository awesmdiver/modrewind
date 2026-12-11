#include "run_writer.h"
#include "json_line.h"

#include <cstdio>
#include <cstring>
#include <ctime>

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <Windows.h>

namespace mm
{
    // ---------------------------------------------------------------- FileSink

    FileSink::~FileSink()
    {
        if (_handle && _handle != INVALID_HANDLE_VALUE) {
            ::CloseHandle(_handle);
        }
    }

    std::unique_ptr<FileSink> FileSink::Create(const std::filesystem::path& a_path, unsigned long* a_error)
    {
        HANDLE h = ::CreateFileW(a_path.c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_DELETE, nullptr,
            CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h == INVALID_HANDLE_VALUE) {
            if (a_error) {
                *a_error = ::GetLastError();
            }
            return nullptr;
        }
        if (a_error) {
            *a_error = 0;
        }
        return std::unique_ptr<FileSink>(new FileSink(h));
    }

    std::size_t FileSink::Write(const char* a_data, std::size_t a_size, bool a_durable)
    {
        DWORD written = 0;
        if (!::WriteFile(_handle, a_data, static_cast<DWORD>(a_size), &written, nullptr)) {
            return written;
        }
        if (a_durable) {
            ::FlushFileBuffers(_handle);  // best effort; the bytes are already safe from a game crash
        }
        return written;
    }

    // ---------------------------------------------------------------- RunWriter

    RunWriter::RunWriter(std::unique_ptr<ISink> a_sink, std::uint64_t a_budgetBytes) :
        _sink(std::move(a_sink)), _budget(a_budgetBytes)
    {
        if (!_sink) {
            _failed = true;
        }
    }

    std::string RunWriter::WithSeq(std::string_view a_line)
    {
        // a_line starts with '{'; put "seq" first so a reader sees the order at a glance.
        std::string out;
        out.reserve(a_line.size() + 16);
        out += "{\"seq\":";
        out += std::to_string(++_seq);
        out += ',';
        out.append(a_line.substr(1));
        return out;
    }

    bool RunWriter::Write(std::string_view a_line, LineKind a_kind)
    {
        if (_failed || a_line.size() < 3 || a_line.front() != '{') {
            return false;
        }
        try {
            std::lock_guard guard(_lock);
            return WriteLocked(a_line, a_kind);
        } catch (...) {
            _failed = true;  // out of memory or similar: give up quietly, never take the game down
            return false;
        }
    }

    bool RunWriter::WriteLocked(std::string_view a_line, LineKind a_kind)
    {
        if (_failed) {
            return false;
        }
        const auto used = _bytes.load();
        if (a_kind == LineKind::kHeartbeat && used + a_line.size() > _budget) {
            ++_dropped;
            if (!_budgetNoted) {
                _budgetNoted = true;
                // One note so the app knows why heartbeats stop; it counts as a milestone.
                const std::string note = JsonLine("budget_reached", UnixNowMs())
                                             .Int("budget_bytes", static_cast<std::int64_t>(_budget))
                                             .Finish();
                WriteLocked(note, LineKind::kMilestone);
            }
            return false;
        }
        if (used + a_line.size() > _budget + kMilestoneReserve) {
            ++_dropped;
            return false;
        }

        const std::string line = WithSeq(a_line);
        _inWrite = true;
        const bool durable = a_kind == LineKind::kMilestone && !_deferFlush.load();
        const auto written = _sink->Write(line.data(), line.size(), durable);
        _inWrite = false;
        _bytes += written;
        if (written != line.size()) {
            _failed = true;  // disk full, file removed, anything: stop writing for this run
            return false;
        }
        return true;
    }

    bool RunWriter::WriteFinal(std::string_view a_line, bool a_durable)
    {
        if (_failed || a_line.size() < 3 || a_line.front() != '{') {
            return false;
        }
        try {
            // At process exit the other threads are already dead. If one died holding the lock,
            // waiting would hang the exit forever, so take the lock only if it is free.
            const bool locked = _lock.try_lock();
            const bool mayBeTorn = !locked || _inWrite.load();
            // Put together on the stack: this runs while Windows is unloading the game.
            char      line[kFinalLineMax];
            const int head = std::snprintf(line, sizeof(line), "%s{\"seq\":%llu,", mayBeTorn ? "\n" : "",
                static_cast<unsigned long long>(_seq + 1));
            const auto rest = a_line.substr(1);
            const bool fits = head > 0 && static_cast<std::size_t>(head) + rest.size() <= sizeof(line);
            std::size_t size = 0;
            std::size_t written = 0;
            if (fits) {
                ++_seq;
                std::memcpy(line + head, rest.data(), rest.size());
                size = static_cast<std::size_t>(head) + rest.size();
                written = _sink->Write(line, size, a_durable);
                _bytes += written;
            }
            if (locked) {
                _lock.unlock();
            }
            if (!fits) {
                return false;
            }
            if (written != size) {
                _failed = true;
                return false;
            }
            return true;
        } catch (...) {
            _failed = true;
            return false;
        }
    }

    // ---------------------------------------------------------------- helpers

    std::vector<std::string> ReadCompleteLines(std::string_view a_fileText)
    {
        std::vector<std::string> lines;
        std::size_t start = 0;
        while (start < a_fileText.size()) {
            const auto nl = a_fileText.find('\n', start);
            if (nl == std::string_view::npos) {
                break;  // no newline: a torn last line, skipped
            }
            auto line = a_fileText.substr(start, nl - start);
            if (!line.empty() && line.back() == '\r') {
                line.remove_suffix(1);
            }
            if (line.size() >= 2 && line.front() == '{' && line.back() == '}') {
                lines.emplace_back(line);
            }
            start = nl + 1;
        }
        return lines;
    }

    std::wstring RunFileName(std::int64_t a_unixMs, unsigned long a_pid)
    {
        const std::time_t secs = static_cast<std::time_t>(a_unixMs / 1000);
        std::tm tm{};
        ::gmtime_s(&tm, &secs);
        wchar_t buf[96];
        std::swprintf(buf, 96, L"run-%04d%02d%02dT%02d%02d%02dZ-pid%lu.jsonl", tm.tm_year + 1900, tm.tm_mon + 1,
            tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_sec, a_pid);
        return buf;
    }
}
