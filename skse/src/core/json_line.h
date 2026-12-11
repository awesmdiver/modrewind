#pragma once

// One JSON object per line, built by hand so the core has no dependencies.
// Game-free: nothing here includes CommonLibSSE, so the unit tests build without the game.

#include <cstdint>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace mm
{
    // Escapes a string for a JSON string literal. Valid UTF-8 passes through; a byte that is not
    // part of a valid UTF-8 sequence (a save name in the old ANSI code page, say) is written as
    // \u00XX so the line always stays valid JSON.
    std::string JsonEscape(std::string_view a_text);

    // UTF-16 (Windows paths) to UTF-8. Returns an empty string on failure.
    std::string WideToUtf8(std::wstring_view a_text);

    // The wall clock now, as Unix milliseconds.
    std::int64_t UnixNowMs();

    // Unix milliseconds to "2026-12-02T15:30:12.345Z".
    std::string IsoUtc(std::int64_t a_unixMs);

    // The run's last line, "clean_quit" or "process_exit", built in the caller's buffer with no
    // memory allocation: it is written while Windows is unloading the game (DllMain). Returns its
    // length, 0 if the buffer is too small. A buffer of 96 is enough.
    std::size_t ExitLine(char* a_buffer, std::size_t a_size, bool a_cleanQuit);

    // Builds one line: {"t":"...","event":"..."  ...  }\n
    // The writer inserts "seq" itself so numbering follows the order lines reach the file.
    class JsonLine
    {
    public:
        JsonLine(std::string_view a_event, std::int64_t a_unixMs);

        JsonLine& Str(std::string_view a_key, std::string_view a_value);
        JsonLine& Int(std::string_view a_key, std::int64_t a_value);
        JsonLine& Bool(std::string_view a_key, bool a_value);
        JsonLine& Null(std::string_view a_key);
        // [["name",ms],...] from (name, microseconds) pairs.
        JsonLine& Times(std::string_view a_key, const std::vector<std::pair<std::string, std::int64_t>>& a_times);

        // Closes the object and adds the newline. Call once.
        std::string Finish();

    private:
        void Key(std::string_view a_key);

        std::string _text;
    };
}
