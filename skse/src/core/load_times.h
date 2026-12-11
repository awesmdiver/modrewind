#pragma once

// What is loading right now, and how long each plugin file and SKSE mod took. Game-free.
//
// Nothing is written to the run file as each item goes by (a large load order has thousands). Instead:
//   - the item being worked on is kept in a small memory-mapped file beside the run file (<run>.now).
//     Putting a name there is a copy into memory, and Windows still writes it out when the game
//     crashes or is killed;
//   - an item that took unusually long gets one "slow_item" line when it finishes;
//   - at the main menu, one "load_times" line lists everything timed since the start.

#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>

namespace mm
{
    // A fixed-size file mapped into memory; Set() replaces its text (padded with spaces).
    class NowFile
    {
    public:
        static constexpr std::size_t kSize = 512;

        explicit NowFile(const std::filesystem::path& a_path);  // on any failure Set() does nothing
        ~NowFile();
        NowFile(const NowFile&) = delete;
        NowFile& operator=(const NowFile&) = delete;

        bool Open() const { return _view != nullptr; }
        void Set(std::string_view a_text);

    private:
        void* _file = nullptr;
        void* _mapping = nullptr;
        char* _view = nullptr;
    };

    enum class LoadKind
    {
        kFile,  // a plugin file (.esm, .esp, .esl) being read
        kMod    // an SKSE mod handling one of SKSE's messages
    };

    struct Busy
    {
        bool         known = false;
        LoadKind     kind = LoadKind::kFile;
        std::string  name;
        std::int64_t forMs = 0;
    };

    struct LoadClock
    {
        std::function<std::int64_t()> steadyUs;
        std::function<std::int64_t()> wallMs;
    };

    class LoadTimes
    {
    public:
        static constexpr std::int64_t kSlowMs = 2000;  // an item this long gets its own line
        static constexpr int          kSlowLines = 100;

        // a_line: where finished run-file lines go. a_now may be null.
        LoadTimes(LoadClock a_clock, NowFile* a_now, std::function<void(std::string)> a_line);

        // Around one file read or one message handler. a_message names the SKSE message, "" for a
        // file. Items may nest. Neither throws.
        void Begin(LoadKind a_kind, std::string_view a_name, const char* a_message = "") noexcept;
        void End() noexcept;

        Busy Current();

        // At the main menu, once: writes "load_times" and stops adding up (slow items are still
        // noted, for new games and save loads).
        void FinishStartup();

    private:
        struct Item
        {
            LoadKind     kind;
            std::string  name;
            const char*  message;
            std::int64_t startUs;
            std::int64_t startWallMs;
        };

        void ShowTop();  // under _lock

        LoadClock                        _clock;
        NowFile*                         _now;
        std::function<void(std::string)> _line;
        std::mutex                       _lock;
        std::vector<Item>                _stack;
        // In the order first seen; time added up in microseconds.
        std::vector<std::pair<std::string, std::int64_t>> _files, _mods;
        std::map<std::string, std::size_t>                _fileAt, _modAt;
        bool                             _adding = true;
        int                              _slow = 0;
    };

    const char* LoadKindName(LoadKind a_kind);  // "file" or "mod"
}
