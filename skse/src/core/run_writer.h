#pragma once

// Writes a run file: one JSON object per line, each line handed to the OS in a single write.
//
// Failure rule: the first write that fails (disk full, file gone, anything) turns the writer off
// for the rest of the run. It never throws and never stops the game; the run file simply ends
// there, and the app reads a run file that stops early as "Result unknown" evidence.

#include <atomic>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>

namespace mm
{
    // Where the bytes go. The real one is a file; tests use stand-ins (a full disk, a torn write).
    class ISink
    {
    public:
        virtual ~ISink() = default;
        // Writes all of a_data in one go. a_durable asks for it to reach the disk too (not just the
        // OS cache) — used for the few milestone lines, never for heartbeats.
        // Returns the number of bytes actually written; anything short of a_size is a failure.
        virtual std::size_t Write(const char* a_data, std::size_t a_size, bool a_durable) = 0;
    };

    // A file opened once with CREATE_NEW and shared for reading, so the app can read the run file
    // while the game is still running. No user-space buffer: each line goes straight to the OS, so a
    // game crash loses nothing that was written.
    class FileSink : public ISink
    {
    public:
        ~FileSink() override;
        // Returns null when the file cannot be created (it already exists, the folder is not
        // writable...). a_error receives GetLastError().
        static std::unique_ptr<FileSink> Create(const std::filesystem::path& a_path, unsigned long* a_error = nullptr);

        std::size_t Write(const char* a_data, std::size_t a_size, bool a_durable) override;

    private:
        explicit FileSink(void* a_handle) : _handle(a_handle) {}
        void* _handle;
    };

    enum class LineKind
    {
        kMilestone,  // run started, save made, quit... always kept while under the hard cap
        kHeartbeat   // heartbeats and stop/move lines' repeats: dropped once over the budget
    };

    class RunWriter
    {
    public:
        // a_budgetBytes: heartbeats stop being written past this size; milestone lines may use a
        // further kMilestoneReserve so the quit lines still land on a run that hit the budget.
        static constexpr std::uint64_t kMilestoneReserve = 64 * 1024;

        RunWriter(std::unique_ptr<ISink> a_sink, std::uint64_t a_budgetBytes);

        // Thread-safe. a_line is a finished JsonLine ("{...}\n"); the writer inserts "seq".
        // Returns true when the line reached the file.
        bool Write(std::string_view a_line, LineKind a_kind);

        // For the last lines, written while the process is exiting. Allocates no memory (a line
        // over kFinalLineMax is skipped); a_durable forces it, and all before it, to the disk.
        // Every other thread is
        // already gone by then, possibly killed in the middle of a write while holding the lock, so
        // this never waits for the lock. If the previous write may have been cut off, the line
        // starts with a newline so it does not get glued to the torn fragment.
        bool WriteFinal(std::string_view a_line, bool a_durable = true);
        static constexpr std::size_t kFinalLineMax = 4096;

        // While a loading screen is up the disk is busy with the game's own reads, so milestone
        // lines skip the force-to-disk step (they still reach Windows at once, so a game crash
        // loses nothing). The next milestone after the load is forced to disk and carries the
        // deferred lines with it.
        void SetDeferDiskFlush(bool a_defer) { _deferFlush = a_defer; }

        bool          Failed() const { return _failed.load(); }
        std::uint64_t BytesWritten() const { return _bytes.load(); }
        std::uint64_t DroppedHeartbeats() const { return _dropped.load(); }

    private:
        bool WriteLocked(std::string_view a_line, LineKind a_kind);
        std::string WithSeq(std::string_view a_line);

        std::unique_ptr<ISink>     _sink;
        std::uint64_t              _budget;
        std::mutex                 _lock;
        std::atomic<bool>          _failed{ false };
        std::atomic<bool>          _inWrite{ false };
        std::atomic<bool>          _deferFlush{ false };
        std::atomic<std::uint64_t> _bytes{ 0 };
        std::atomic<std::uint64_t> _dropped{ 0 };
        std::uint64_t              _seq{ 0 };
        bool                       _budgetNoted{ false };
    };

    // The reading rule the app follows, kept here so the tests prove the plugin's output obeys it:
    // a line counts only if it ends with a newline and is a complete {...} object. Anything else
    // (a torn last line from a crash, a fragment the exit line was protected from) is skipped.
    std::vector<std::string> ReadCompleteLines(std::string_view a_fileText);

    // "run-20261202T153012Z-pid1234.jsonl"
    std::wstring RunFileName(std::int64_t a_unixMs, unsigned long a_pid);
}
