#include "load_times.h"

#include "json_line.h"

#include <cstring>

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <Windows.h>

namespace mm
{
    NowFile::NowFile(const std::filesystem::path& a_path)
    {
        const auto file = ::CreateFileW(a_path.c_str(), GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (file == INVALID_HANDLE_VALUE) {
            return;
        }
        _file = file;
        _mapping = ::CreateFileMappingW(file, nullptr, PAGE_READWRITE, 0, static_cast<DWORD>(kSize), nullptr);
        if (_mapping) {
            _view = static_cast<char*>(::MapViewOfFile(_mapping, FILE_MAP_WRITE, 0, 0, kSize));
        }
        if (_view) {
            std::memset(_view, ' ', kSize);
        }
    }

    NowFile::~NowFile()
    {
        if (_view) {
            ::UnmapViewOfFile(_view);
        }
        if (_mapping) {
            ::CloseHandle(_mapping);
        }
        if (_file) {
            ::CloseHandle(_file);
        }
    }

    void NowFile::Set(std::string_view a_text)
    {
        if (!_view || a_text.size() > kSize) {
            return;
        }
        std::memcpy(_view, a_text.data(), a_text.size());
        std::memset(_view + a_text.size(), ' ', kSize - a_text.size());
    }

    const char* LoadKindName(LoadKind a_kind)
    {
        return a_kind == LoadKind::kFile ? "file" : "mod";
    }

    LoadTimes::LoadTimes(LoadClock a_clock, NowFile* a_now, std::function<void(std::string)> a_line) :
        _clock(std::move(a_clock)),
        _now(a_now),
        _line(std::move(a_line))
    {}

    void LoadTimes::ShowTop()
    {
        if (!_now) {
            return;
        }
        if (_stack.empty()) {
            _now->Set("{}");
            return;
        }
        const auto& top = _stack.back();
        std::string text = "{\"kind\":\"";
        text += LoadKindName(top.kind);
        text += "\",\"name\":\"" + JsonEscape(std::string_view(top.name).substr(0, 260)) + "\",\"message\":\"";
        text += top.message;
        text += "\",\"since\":" + std::to_string(top.startWallMs) + "}";
        _now->Set(text);
    }

    void LoadTimes::Begin(LoadKind a_kind, std::string_view a_name, const char* a_message) noexcept
    {
        try {
            const auto us = _clock.steadyUs();
            const auto wall = _clock.wallMs();
            std::lock_guard guard(_lock);
            _stack.push_back({ a_kind, std::string(a_name), a_message ? a_message : "", us, wall });
            ShowTop();
        } catch (...) {
        }
    }

    void LoadTimes::End() noexcept
    {
        try {
            const auto  us = _clock.steadyUs();
            std::string slow;
            {
                std::lock_guard guard(_lock);
                if (_stack.empty()) {
                    return;
                }
                const auto item = std::move(_stack.back());
                _stack.pop_back();
                const auto took = us - item.startUs;
                if (_adding) {
                    auto& list = item.kind == LoadKind::kFile ? _files : _mods;
                    auto& at = item.kind == LoadKind::kFile ? _fileAt : _modAt;
                    const auto [found, added] = at.try_emplace(item.name, list.size());
                    if (added) {
                        list.emplace_back(item.name, 0);
                    }
                    list[found->second].second += took;
                }
                if (took >= kSlowMs * 1000 && _slow < kSlowLines) {
                    ++_slow;
                    JsonLine line("slow_item", _clock.wallMs());
                    line.Str("kind", LoadKindName(item.kind)).Str("name", item.name).Int("ms", took / 1000);
                    if (*item.message) {
                        line.Str("message", item.message);
                    }
                    slow = line.Finish();
                }
                ShowTop();
            }
            if (!slow.empty()) {
                _line(std::move(slow));
            }
        } catch (...) {
        }
    }

    Busy LoadTimes::Current()
    {
        std::lock_guard guard(_lock);
        Busy busy;
        if (!_stack.empty()) {
            const auto& top = _stack.back();
            busy = { true, top.kind, top.name, (_clock.steadyUs() - top.startUs) / 1000 };
        }
        return busy;
    }

    void LoadTimes::FinishStartup()
    {
        std::string text;
        {
            std::lock_guard guard(_lock);
            if (!_adding) {
                return;
            }
            _adding = false;
            JsonLine line("load_times", _clock.wallMs());
            line.Times("files", _files).Times("mods", _mods);
            text = line.Finish();
            _files = {};
            _mods = {};
            _fileAt.clear();
            _modAt.clear();
        }
        _line(std::move(text));
    }
}
