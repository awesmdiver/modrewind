#include "json_line.h"

#include <cstdio>
#include <ctime>

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <Windows.h>

namespace mm
{
    namespace
    {
        // Length of the valid UTF-8 sequence starting at a_text[i], or 0 when it is not valid.
        std::size_t Utf8SequenceLength(std::string_view a_text, std::size_t i)
        {
            const auto b0 = static_cast<unsigned char>(a_text[i]);
            std::size_t len = 0;
            std::uint32_t min = 0;
            std::uint32_t cp = 0;
            if (b0 < 0x80) {
                return 1;
            } else if ((b0 & 0xE0) == 0xC0) {
                len = 2;
                min = 0x80;
                cp = b0 & 0x1F;
            } else if ((b0 & 0xF0) == 0xE0) {
                len = 3;
                min = 0x800;
                cp = b0 & 0x0F;
            } else if ((b0 & 0xF8) == 0xF0) {
                len = 4;
                min = 0x10000;
                cp = b0 & 0x07;
            } else {
                return 0;
            }
            if (i + len > a_text.size()) {
                return 0;
            }
            for (std::size_t k = 1; k < len; ++k) {
                const auto b = static_cast<unsigned char>(a_text[i + k]);
                if ((b & 0xC0) != 0x80) {
                    return 0;
                }
                cp = (cp << 6) | (b & 0x3F);
            }
            if (cp < min || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) {
                return 0;
            }
            return len;
        }

        void AppendU00(std::string& a_out, unsigned char a_byte)
        {
            char buf[8];
            std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned>(a_byte));
            a_out += buf;
        }
    }

    std::string JsonEscape(std::string_view a_text)
    {
        std::string out;
        out.reserve(a_text.size() + 8);
        for (std::size_t i = 0; i < a_text.size();) {
            const auto c = static_cast<unsigned char>(a_text[i]);
            if (c < 0x80) {
                switch (c) {
                case '"':
                    out += "\\\"";
                    break;
                case '\\':
                    out += "\\\\";
                    break;
                case '\n':
                    out += "\\n";
                    break;
                case '\r':
                    out += "\\r";
                    break;
                case '\t':
                    out += "\\t";
                    break;
                default:
                    if (c < 0x20 || c == 0x7F) {
                        AppendU00(out, c);
                    } else {
                        out += static_cast<char>(c);
                    }
                }
                ++i;
                continue;
            }
            const auto len = Utf8SequenceLength(a_text, i);
            if (len == 0) {
                AppendU00(out, c);  // read the stray byte as Latin-1
                ++i;
            } else {
                out.append(a_text.substr(i, len));
                i += len;
            }
        }
        return out;
    }

    std::string WideToUtf8(std::wstring_view a_text)
    {
        if (a_text.empty()) {
            return {};
        }
        const int size = ::WideCharToMultiByte(CP_UTF8, 0, a_text.data(), static_cast<int>(a_text.size()),
            nullptr, 0, nullptr, nullptr);
        if (size <= 0) {
            return {};
        }
        std::string out(static_cast<std::size_t>(size), '\0');
        ::WideCharToMultiByte(CP_UTF8, 0, a_text.data(), static_cast<int>(a_text.size()), out.data(), size,
            nullptr, nullptr);
        return out;
    }

    std::int64_t UnixNowMs()
    {
        FILETIME ft{};
        ::GetSystemTimeAsFileTime(&ft);
        const auto ticks = (static_cast<std::uint64_t>(ft.dwHighDateTime) << 32) | ft.dwLowDateTime;
        // FILETIME counts 100 ns steps from 1601; Unix time starts 11644473600 s later.
        return static_cast<std::int64_t>(ticks / 10000ULL) - 11644473600000LL;
    }

    std::string IsoUtc(std::int64_t a_unixMs)
    {
        if (a_unixMs < 0) {
            a_unixMs = 0;
        }
        const std::time_t secs = static_cast<std::time_t>(a_unixMs / 1000);
        const int ms = static_cast<int>(a_unixMs % 1000);
        std::tm tm{};
        ::gmtime_s(&tm, &secs);
        char buf[40];
        std::snprintf(buf, sizeof(buf), "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ", tm.tm_year + 1900, tm.tm_mon + 1,
            tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_sec, ms);
        return buf;
    }

    std::size_t ExitLine(char* a_buffer, std::size_t a_size, bool a_cleanQuit)
    {
        SYSTEMTIME now{};
        ::GetSystemTime(&now);  // UTC
        const int n = std::snprintf(a_buffer, a_size, "{\"t\":\"%04u-%02u-%02uT%02u:%02u:%02u.%03uZ\",\"event\":\"%s\"}\n",
            now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond, now.wMilliseconds,
            a_cleanQuit ? "clean_quit" : "process_exit");
        return n > 0 && static_cast<std::size_t>(n) < a_size ? static_cast<std::size_t>(n) : 0;
    }

    JsonLine::JsonLine(std::string_view a_event, std::int64_t a_unixMs)
    {
        _text.reserve(256);
        _text += "{\"t\":\"";
        _text += IsoUtc(a_unixMs);
        _text += "\",\"event\":\"";
        _text += JsonEscape(a_event);
        _text += '"';
    }

    void JsonLine::Key(std::string_view a_key)
    {
        _text += ",\"";
        _text += JsonEscape(a_key);
        _text += "\":";
    }

    JsonLine& JsonLine::Str(std::string_view a_key, std::string_view a_value)
    {
        Key(a_key);
        _text += '"';
        _text += JsonEscape(a_value);
        _text += '"';
        return *this;
    }

    JsonLine& JsonLine::Int(std::string_view a_key, std::int64_t a_value)
    {
        Key(a_key);
        _text += std::to_string(a_value);
        return *this;
    }

    JsonLine& JsonLine::Bool(std::string_view a_key, bool a_value)
    {
        Key(a_key);
        _text += a_value ? "true" : "false";
        return *this;
    }

    JsonLine& JsonLine::Null(std::string_view a_key)
    {
        Key(a_key);
        _text += "null";
        return *this;
    }

    JsonLine& JsonLine::Times(std::string_view a_key, const std::vector<std::pair<std::string, std::int64_t>>& a_times)
    {
        Key(a_key);
        _text += '[';
        for (std::size_t i = 0; i < a_times.size(); ++i) {
            _text += i ? ",[\"" : "[\"";
            _text += JsonEscape(a_times[i].first);
            _text += "\"," + std::to_string((a_times[i].second + 500) / 1000) + ']';
        }
        _text += ']';
        return *this;
    }

    std::string JsonLine::Finish()
    {
        _text += "}\n";
        return std::move(_text);
    }
}
