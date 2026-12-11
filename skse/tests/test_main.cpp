// Unit tests for the run recorder's game-free core. No game, no SKSE: run the exe.
// Real files go under %MODREWIND_TEST_DIR%, else a modrewind-tests folder in the system temp folder.

#include "core/game_folder.h"
#include "core/json_line.h"
#include "core/load_hooks.h"
#include "core/load_times.h"
#include "core/platform.h"
#include "core/progress_monitor.h"
#include "core/quit_hook.h"
#include "core/recorder.h"
#include "core/run_writer.h"
#include "core/settings.h"

#include <atomic>
#include <cctype>
#include <chrono>
#include <thread>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <functional>
#include <sstream>
#include <string>
#include <vector>

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <Windows.h>
#include <intrin.h>

namespace fs = std::filesystem;

// ---------------------------------------------------------------- tiny test runner

static int g_failures = 0;
static int g_checks = 0;

#define CHECK(cond)                                                                     \
    do {                                                                                \
        ++g_checks;                                                                     \
        if (!(cond)) {                                                                  \
            ++g_failures;                                                               \
            std::printf("  FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);               \
        }                                                                               \
    } while (0)

struct TestCase
{
    const char*           name;
    std::function<void()> fn;
};
static std::vector<TestCase>& Tests()
{
    static std::vector<TestCase> t;
    return t;
}
struct Register
{
    Register(const char* n, std::function<void()> f) { Tests().push_back({ n, std::move(f) }); }
};
#define TEST(name)                                       \
    static void name();                                  \
    static Register reg_##name(#name, name);             \
    static void name()

// ---------------------------------------------------------------- helpers

// A strict little JSON checker: true when a_text is exactly one valid JSON value.
class JsonCheck
{
public:
    static bool Valid(std::string_view a_text)
    {
        JsonCheck c{ a_text };
        c.Ws();
        if (!c.Value()) {
            return false;
        }
        c.Ws();
        return c._i == a_text.size();
    }

private:
    explicit JsonCheck(std::string_view t) : _t(t) {}
    std::string_view _t;
    std::size_t      _i = 0;

    void Ws()
    {
        while (_i < _t.size() && (_t[_i] == ' ' || _t[_i] == '\t' || _t[_i] == '\n' || _t[_i] == '\r')) {
            ++_i;
        }
    }
    bool Lit(std::string_view w)
    {
        if (_t.substr(_i, w.size()) != w) {
            return false;
        }
        _i += w.size();
        return true;
    }
    bool String()
    {
        if (_i >= _t.size() || _t[_i] != '"') {
            return false;
        }
        ++_i;
        while (_i < _t.size()) {
            const auto c = static_cast<unsigned char>(_t[_i]);
            if (c == '"') {
                ++_i;
                return true;
            }
            if (c < 0x20) {
                return false;
            }
            if (c == '\\') {
                ++_i;
                if (_i >= _t.size()) {
                    return false;
                }
                if (_t[_i] == 'u') {
                    for (int k = 1; k <= 4; ++k) {
                        if (_i + k >= _t.size() || !std::isxdigit(static_cast<unsigned char>(_t[_i + k]))) {
                            return false;
                        }
                    }
                    _i += 5;
                    continue;
                }
                if (std::string_view("\"\\/bfnrt").find(_t[_i]) == std::string_view::npos) {
                    return false;
                }
            }
            ++_i;
        }
        return false;
    }
    bool Number()
    {
        const auto start = _i;
        if (_i < _t.size() && _t[_i] == '-') {
            ++_i;
        }
        while (_i < _t.size() && (std::isdigit(static_cast<unsigned char>(_t[_i])) || _t[_i] == '.' ||
                                     _t[_i] == 'e' || _t[_i] == 'E' || _t[_i] == '+' || _t[_i] == '-')) {
            ++_i;
        }
        return _i > start;
    }
    bool Value()
    {
        Ws();
        if (_i >= _t.size()) {
            return false;
        }
        const char c = _t[_i];
        if (c == '{') {
            ++_i;
            Ws();
            if (_i < _t.size() && _t[_i] == '}') {
                ++_i;
                return true;
            }
            for (;;) {
                Ws();
                if (!String()) {
                    return false;
                }
                Ws();
                if (_i >= _t.size() || _t[_i] != ':') {
                    return false;
                }
                ++_i;
                if (!Value()) {
                    return false;
                }
                Ws();
                if (_i < _t.size() && _t[_i] == ',') {
                    ++_i;
                    continue;
                }
                if (_i < _t.size() && _t[_i] == '}') {
                    ++_i;
                    return true;
                }
                return false;
            }
        }
        if (c == '[') {
            ++_i;
            Ws();
            if (_i < _t.size() && _t[_i] == ']') {
                ++_i;
                return true;
            }
            for (;;) {
                if (!Value()) {
                    return false;
                }
                Ws();
                if (_i < _t.size() && _t[_i] == ',') {
                    ++_i;
                    Ws();
                    continue;
                }
                if (_i < _t.size() && _t[_i] == ']') {
                    ++_i;
                    return true;
                }
                return false;
            }
        }
        if (c == '"') {
            return String();
        }
        if (c == 't') {
            return Lit("true");
        }
        if (c == 'f') {
            return Lit("false");
        }
        if (c == 'n') {
            return Lit("null");
        }
        return Number();
    }
};

static fs::path TestDir(const char* a_sub)
{
    fs::path base = fs::temp_directory_path() / L"modrewind-tests";
    wchar_t env[1024];
    if (::GetEnvironmentVariableW(L"MODREWIND_TEST_DIR", env, 1024) > 0) {
        base = env;
    }
    auto dir = base / "run-recorder" / a_sub;
    std::error_code ec;
    fs::remove_all(dir, ec);
    fs::create_directories(dir);
    return dir;
}

static std::string ReadAll(const fs::path& a_path)
{
    // Opened with full sharing, the way the app reads a run file the game still has open.
    HANDLE h = ::CreateFileW(a_path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        nullptr, OPEN_EXISTING, 0, nullptr);
    if (h == INVALID_HANDLE_VALUE) {
        return {};
    }
    std::string out;
    char        buf[65536];
    DWORD       n = 0;
    while (::ReadFile(h, buf, sizeof(buf), &n, nullptr) && n > 0) {
        out.append(buf, n);
    }
    ::CloseHandle(h);
    return out;
}

static bool Has(const std::string& a_line, std::string_view a_text)
{
    return a_line.find(a_text) != std::string::npos;
}

// A sink in memory that can be told to fail (a full disk) or cut a write short (a torn line).
class FakeSink : public mm::ISink
{
public:
    std::string* out;
    int          failAtWrite = -1;  // 0-based write number that fails outright
    int          tearAtWrite = -1;  // 0-based write number that only half lands
    int          writes = 0;
    int          durableWrites = 0;

    explicit FakeSink(std::string* a_out) : out(a_out) {}

    std::size_t Write(const char* a_data, std::size_t a_size, bool a_durable) override
    {
        const int n = writes++;
        if (n == failAtWrite) {
            ::SetLastError(ERROR_DISK_FULL);
            return 0;
        }
        if (n == tearAtWrite) {
            out->append(a_data, a_size / 2);
            return a_size / 2;
        }
        if (a_durable) {
            ++durableWrites;
        }
        out->append(a_data, a_size);
        return a_size;
    }
};

static std::string L(std::string_view a_event, std::int64_t a_ms = 1764689412345)
{
    return mm::JsonLine(a_event, a_ms).Finish();
}

// ---------------------------------------------------------------- the app's diary folder

TEST(app_diary_folder_only_when_it_is_really_there)
{
    // A key of the test's own, never the app's.
    const wchar_t* key = L"Software\\ModRewindTest\\plugin-diary";
    const auto set = [key](const std::wstring& v) {
        ::RegSetKeyValueW(HKEY_CURRENT_USER, key, L"DiaryFolder", REG_SZ, v.c_str(), static_cast<DWORD>((v.size() + 1) * sizeof(wchar_t)));
    };
    ::RegDeleteKeyW(HKEY_CURRENT_USER, key);
    CHECK(mm::AppDiaryFolder(key).empty());
    const auto here = fs::temp_directory_path();
    set(here.native());
    CHECK(mm::AppDiaryFolder(key) == here);
    set((here / "not there at all 8f2c").native());
    CHECK(mm::AppDiaryFolder(key).empty());
    set(L"relative");
    CHECK(mm::AppDiaryFolder(key).empty());
    ::RegDeleteKeyW(HKEY_CURRENT_USER, key);
}

// ---------------------------------------------------------------- JSON lines

TEST(json_line_is_valid_and_escaped)
{
    const auto line = mm::JsonLine("save_made", 1764689412345)
                          .Str("save", "Save 3 \"Whiterun\" \\ C:\\path\tx\n")
                          .Int("n", -42)
                          .Bool("b", true)
                          .Null("z")
                          .Finish();
    CHECK(line.back() == '\n');
    CHECK(JsonCheck::Valid(std::string_view(line).substr(0, line.size() - 1)));
    CHECK(Has(line, "\"t\":\"2025-12-02T15:30:12.345Z\""));
    CHECK(Has(line, "\"event\":\"save_made\""));
    CHECK(Has(line, "\\\"Whiterun\\\""));
    CHECK(Has(line, "\\t") && Has(line, "\\n"));
}

TEST(json_escape_keeps_utf8_and_rescues_stray_bytes)
{
    // "Sjöblom" in UTF-8 stays as it is.
    CHECK(mm::JsonEscape("Sj\xC3\xB6" "blom") == "Sj\xC3\xB6" "blom");
    // The same name in the old Windows code page (a lone 0xF6) becomes \u00f6: still valid JSON.
    CHECK(mm::JsonEscape("Sj\xF6" "blom") == "Sj\\u00f6blom");
    // A cut-off 3-byte sequence and a control character.
    const auto esc = mm::JsonEscape("a\xE2\x82" "b\x01");
    CHECK(JsonCheck::Valid("\"" + esc + "\""));
    CHECK(Has(esc, "\\u0001"));
}

TEST(run_file_name)
{
    CHECK(mm::RunFileName(1764689412345, 4321) == L"run-20251202T153012Z-pid4321.jsonl");
}

// ---------------------------------------------------------------- the writer

TEST(writer_numbers_lines_and_every_line_parses)
{
    std::string text;
    auto        sink = std::make_unique<FakeSink>(&text);
    auto        raw = sink.get();
    mm::RunWriter w(std::move(sink), 1 << 20);
    CHECK(w.Write(mm::JsonLine("run_started", 1).Int("schema", 1).Finish(), mm::LineKind::kMilestone));
    CHECK(w.Write(L("heartbeat"), mm::LineKind::kHeartbeat));
    CHECK(w.Write(L("save_made"), mm::LineKind::kMilestone));
    const auto lines = mm::ReadCompleteLines(text);
    CHECK(lines.size() == 3);
    for (const auto& l : lines) {
        CHECK(JsonCheck::Valid(l));
    }
    CHECK(lines[0].rfind("{\"seq\":1,", 0) == 0);
    CHECK(Has(lines[0], "\"schema\":1"));
    CHECK(lines[2].rfind("{\"seq\":3,", 0) == 0);
    // Milestones are pushed to the disk; heartbeats only to the OS (cheaper, still crash-safe).
    CHECK(raw->durableWrites == 2);
}

TEST(writer_real_file_readable_while_open)
{
    const auto dir = TestDir("real-file");
    const auto path = dir / mm::RunFileName(mm::UnixNowMs(), 7);
    unsigned long err = 0;
    auto sink = mm::FileSink::Create(path, &err);
    CHECK(sink != nullptr);
    if (!sink) {
        return;
    }
    // A second run with the same name must not overwrite the first.
    CHECK(mm::FileSink::Create(path, &err) == nullptr);
    CHECK(err == ERROR_FILE_EXISTS);

    mm::RunWriter w(std::move(sink), 1 << 20);
    w.Write(L("run_started"), mm::LineKind::kMilestone);
    w.Write(L("heartbeat"), mm::LineKind::kHeartbeat);
    // Still open for writing: the app can read every line so far, with nothing held back.
    const auto lines = mm::ReadCompleteLines(ReadAll(path));
    CHECK(lines.size() == 2);
    CHECK(Has(lines[1], "\"event\":\"heartbeat\""));
}

TEST(full_disk_stops_writing_and_never_throws)
{
    std::string text;
    auto        sink = std::make_unique<FakeSink>(&text);
    sink->failAtWrite = 2;
    mm::RunWriter w(std::move(sink), 1 << 20);
    CHECK(w.Write(L("run_started"), mm::LineKind::kMilestone));
    CHECK(w.Write(L("heartbeat"), mm::LineKind::kHeartbeat));
    CHECK(!w.Write(L("heartbeat"), mm::LineKind::kHeartbeat));  // the disk fills up here
    CHECK(w.Failed());
    // Everything after is ignored quietly, including the exit line.
    CHECK(!w.Write(L("save_made"), mm::LineKind::kMilestone));
    CHECK(!w.WriteFinal(L("clean_quit")));
    const auto lines = mm::ReadCompleteLines(text);
    CHECK(lines.size() == 2);
}

TEST(full_disk_real_file_handle_gone)
{
    // A real file whose handle cannot be written (no write access): same quiet stop.
    const auto dir = TestDir("no-write");
    const auto path = dir / "read-only.jsonl";
    { std::ofstream(path) << ""; }
    class ReadOnlySink : public mm::ISink
    {
    public:
        HANDLE h;
        explicit ReadOnlySink(const fs::path& p)
        {
            h = ::CreateFileW(p.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr);
        }
        ~ReadOnlySink() override { ::CloseHandle(h); }
        std::size_t Write(const char* d, std::size_t n, bool) override
        {
            DWORD w = 0;
            ::WriteFile(h, d, static_cast<DWORD>(n), &w, nullptr);
            return w;
        }
    };
    mm::RunWriter w(std::make_unique<ReadOnlySink>(path), 1 << 20);
    CHECK(!w.Write(L("run_started"), mm::LineKind::kMilestone));
    CHECK(w.Failed());
}

TEST(no_file_means_no_writes)
{
    mm::RunWriter w(nullptr, 1 << 20);
    CHECK(w.Failed());
    CHECK(!w.Write(L("run_started"), mm::LineKind::kMilestone));
}

TEST(torn_last_line_is_skipped_by_the_reader)
{
    const std::string good1 = "{\"seq\":1,\"event\":\"run_started\"}\n";
    const std::string good2 = "{\"seq\":2,\"event\":\"heartbeat\"}\n";
    const std::string torn = "{\"seq\":3,\"event\":\"hear";
    auto lines = mm::ReadCompleteLines(good1 + good2 + torn);
    CHECK(lines.size() == 2);
    // A torn line that did get a newline after it (see the next test) is also skipped.
    lines = mm::ReadCompleteLines(good1 + torn + "\n" + good2);
    CHECK(lines.size() == 2);
    // Windows line endings are fine too.
    lines = mm::ReadCompleteLines("{\"a\":1}\r\n");
    CHECK(lines.size() == 1);
}

TEST(torn_write_turns_the_writer_off)
{
    // Only half a line reached the disk: the writer stops, and the reader still gets every whole
    // line before it.
    std::string text;
    auto        sink = std::make_unique<FakeSink>(&text);
    sink->tearAtWrite = 1;
    mm::RunWriter w(std::move(sink), 1 << 20);
    CHECK(w.Write(L("run_started"), mm::LineKind::kMilestone));
    CHECK(!w.Write(L("heartbeat"), mm::LineKind::kHeartbeat));
    CHECK(w.Failed());
    CHECK(!w.Write(L("save_made"), mm::LineKind::kMilestone));
    const auto lines = mm::ReadCompleteLines(text);
    CHECK(lines.size() == 1 && Has(lines[0], "run_started"));
}

TEST(exit_line_never_waits_for_a_held_lock)
{
    // The real exit case: the lock is held by a thread that will never let go.
    std::string text;
    class StuckSink : public mm::ISink
    {
    public:
        std::string*      out;
        std::atomic<int>  calls{ 0 };
        std::atomic<bool> release{ false };
        explicit StuckSink(std::string* o) : out(o) {}
        std::size_t Write(const char* d, std::size_t n, bool) override
        {
            if (calls++ == 1) {
                out->append(d, 10);  // a torn fragment
                while (!release) {
                    std::this_thread::sleep_for(std::chrono::milliseconds(1));
                }
                return 10;
            }
            out->append(d, n);
            return n;
        }
    };
    auto  sink = std::make_unique<StuckSink>(&text);
    auto* raw = sink.get();
    mm::RunWriter w(std::move(sink), 1 << 20);
    w.Write(L("run_started"), mm::LineKind::kMilestone);
    std::thread stuck([&] { w.Write(L("heartbeat"), mm::LineKind::kHeartbeat); });
    while (raw->calls < 2) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    const auto t0 = std::chrono::steady_clock::now();
    CHECK(w.WriteFinal(L("clean_quit")));
    CHECK(std::chrono::steady_clock::now() - t0 < std::chrono::seconds(1));
    raw->release = true;
    stuck.join();
    const auto lines = mm::ReadCompleteLines(text);
    CHECK(lines.size() == 2);
    CHECK(Has(lines[0], "run_started"));
    CHECK(Has(lines[1], "clean_quit"));
    CHECK(JsonCheck::Valid(lines[1]));
}

TEST(budget_drops_heartbeats_but_keeps_milestones)
{
    std::string text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 2000);
    w.Write(L("run_started"), mm::LineKind::kMilestone);
    int written = 0;
    for (int i = 0; i < 100; ++i) {
        written += w.Write(L("heartbeat"), mm::LineKind::kHeartbeat) ? 1 : 0;
    }
    CHECK(written > 5 && written < 100);
    CHECK(w.DroppedHeartbeats() > 0);
    CHECK(w.Write(L("save_made"), mm::LineKind::kMilestone));
    CHECK(w.WriteFinal(L("clean_quit")));
    const auto lines = mm::ReadCompleteLines(text);
    int notes = 0;
    for (const auto& l : lines) {
        CHECK(JsonCheck::Valid(l));
        notes += Has(l, "budget_reached") ? 1 : 0;
    }
    CHECK(notes == 1);
    CHECK(Has(lines.back(), "clean_quit"));
    CHECK(w.BytesWritten() <= 2000 + mm::RunWriter::kMilestoneReserve);
}

// ---------------------------------------------------------------- heartbeat and stop logic

TEST(monitor_heartbeat_cadence)
{
    mm::ProgressMonitor m(5000, 10000);
    int beats = 0;
    for (std::int64_t t = 0; t <= 60000; t += 250) {
        for (const auto& s : m.Tick(t, t, true)) {  // always moving
            beats += s.type == mm::Signal::Type::kHeartbeat ? 1 : 0;
            CHECK(s.type == mm::Signal::Type::kHeartbeat);
        }
    }
    CHECK(beats == 13);  // at 0, 5, 10 ... 60 s
}

TEST(monitor_stop_and_moving_again)
{
    mm::ProgressMonitor m(5000, 10000);
    std::vector<mm::Signal> stops, moves;
    std::int64_t lastProgress = 0;
    for (std::int64_t t = 0; t <= 60000; t += 250) {
        if (t < 20000 || t >= 45000) {
            lastProgress = t;  // the main thread freezes from 20 s to 45 s
        }
        for (const auto& s : m.Tick(t, lastProgress, true)) {
            if (s.type == mm::Signal::Type::kStopped) {
                stops.push_back(s);
            }
            if (s.type == mm::Signal::Type::kMovingAgain) {
                moves.push_back(s);
            }
        }
    }
    CHECK(stops.size() == 1);  // one "stopped", not one per tick
    CHECK(moves.size() == 1);
    if (stops.size() == 1 && moves.size() == 1) {
        CHECK(stops[0].sinceMovedMs == 10000);
        CHECK(moves[0].stopMs == 25250);  // last move 19.75 s, next move 45 s
    }
}

TEST(monitor_short_hitch_is_not_a_stop)
{
    mm::ProgressMonitor m(5000, 10000);
    std::int64_t lastProgress = 0;
    for (std::int64_t t = 0; t <= 30000; t += 250) {
        if (t < 5000 || t >= 14000) {
            lastProgress = t;  // a 9 s hitch, under the 10 s line
        }
        for (const auto& s : m.Tick(t, lastProgress, true)) {
            CHECK(s.type == mm::Signal::Type::kHeartbeat);
        }
    }
}

TEST(monitor_not_armed_before_main_menu_or_while_quitting)
{
    mm::ProgressMonitor m(5000, 10000);
    for (std::int64_t t = 0; t <= 60000; t += 250) {
        for (const auto& s : m.Tick(t, 0, false)) {  // never moves, but not armed
            CHECK(s.type == mm::Signal::Type::kHeartbeat);
        }
    }
    // A stop under way when arming ends still reports its end.
    mm::ProgressMonitor m2(5000, 10000);
    m2.Tick(0, 0, true);
    CHECK(m2.Tick(11000, 0, true).size() >= 1 && m2.Stopped());
    bool moved = false;
    for (const auto& s : m2.Tick(20000, 19000, false)) {
        moved = moved || s.type == mm::Signal::Type::kMovingAgain;
    }
    CHECK(moved && !m2.Stopped());
}

// ---------------------------------------------------------------- the recorder (writer thread logic)

struct FakeWorld
{
    std::int64_t    steady = 0;
    int             pings = 0;
    mm::WindowState window{ true, false, false };

    mm::RecorderHooks Hooks()
    {
        mm::RecorderHooks h;
        h.steadyMs = [this] { return steady; };
        h.wallMs = [this] { return 1764689400000 + steady; };
        h.requestPing = [this] { ++pings; };
        h.window = [this] { return window; };
        return h;
    }
};

TEST(recorder_one_ping_at_a_time)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    mm::Recorder  r(w, mm::Settings{}, world.Hooks());
    r.TickOnce();
    r.TickOnce();
    r.TickOnce();
    CHECK(world.pings == 1);  // the main thread has not answered: no pile-up
    r.MarkProgress();
    r.TickOnce();
    CHECK(world.pings == 2);
}

static int CountOf(const std::string& a_text, const std::string& a_needle)
{
    int n = 0;
    for (auto at = a_text.find(a_needle); at != std::string::npos; at = a_text.find(a_needle, at + 1)) {
        ++n;
    }
    return n;
}

TEST(recorder_quit_flag_writes_quit_started_once_from_the_writer_thread)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    bool          quitting = false;
    auto          hooks = world.Hooks();
    hooks.quitRequested = [&quitting] { return quitting; };
    mm::Recorder r(w, mm::Settings{}, std::move(hooks));
    r.SetPhase(mm::Phase::kPlaying);
    r.TickOnce();
    CHECK(CountOf(text, "quit_started") == 0);
    quitting = true;
    r.TickOnce();
    r.TickOnce();
    CHECK(CountOf(text, "\"event\":\"quit_started\",\"via\":\"quit_game_flag\"") == 1);
    CHECK(r.GetPhase() == mm::Phase::kQuitting);
    CHECK(!r.NoteQuitStarted("game_shutdown"));  // once per run
}

TEST(recorder_game_shutdown_writes_the_last_line_and_exit_adds_nothing)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    mm::Recorder  r(w, mm::Settings{}, world.Hooks());
    r.Start();
    r.Milestone(mm::JsonLine("save_made", 1).Str("save", "Save1").Finish());
    CHECK(r.NoteQuitStarted("game_shutdown"));
    CHECK(r.Shutdown(mm::JsonLine("clean_quit", 2).Str("via", "game_shutdown").Finish()));
    r.Final(mm::JsonLine("clean_quit", 3).Finish());  // DllMain, if it runs at all
    CHECK(CountOf(text, "save_made") == 1);
    CHECK(CountOf(text, "clean_quit") == 1);
    CHECK(text.find("quit_started") < text.find("clean_quit"));
    CHECK(r.FinalWritten());
}

TEST(recorder_freeze_while_minimised_is_noted)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    mm::Recorder  r(w, mm::Settings{}, world.Hooks());
    r.Milestone(L("main_menu"));
    r.SetPhase(mm::Phase::kPlaying);
    for (; world.steady <= 8000; world.steady += 250) {
        r.MarkProgress();
        r.TickOnce();
    }
    world.window = { true, true, true };  // player minimised the game; main thread pauses
    for (; world.steady <= 30000; world.steady += 250) {
        r.TickOnce();
    }
    world.window = { true, false, false };
    r.MarkProgress();
    r.TickOnce();

    const auto lines = mm::ReadCompleteLines(text);
    std::string stopped, moving;
    int         heartbeats = 0;
    for (const auto& l : lines) {
        CHECK(JsonCheck::Valid(l));
        if (Has(l, "\"event\":\"stopped\"")) {
            stopped = l;
        }
        if (Has(l, "\"event\":\"moving_again\"")) {
            moving = l;
        }
        heartbeats += Has(l, "\"event\":\"heartbeat\"") ? 1 : 0;
    }
    CHECK(Has(lines.front(), "main_menu"));
    CHECK(Has(stopped, "\"minimised\":true"));
    CHECK(Has(stopped, "\"background\":true"));
    CHECK(Has(stopped, "\"since_moved_ms\":10000"));
    CHECK(Has(stopped, "\"stopped_at\":\"2025-12-02T15:30:08.000Z\""));
    CHECK(Has(moving, "\"stop_ms\":"));
    CHECK(Has(moving, "\"minimised\":false"));
    CHECK(heartbeats >= 6);
}

TEST(recorder_unknown_window_is_null)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    world.window = {};  // game window not found yet
    mm::Recorder r(w, mm::Settings{}, world.Hooks());
    r.SetPhase(mm::Phase::kPlaying);
    for (; world.steady <= 12000; world.steady += 250) {
        r.TickOnce();
    }
    const auto lines = mm::ReadCompleteLines(text);
    bool found = false;
    for (const auto& l : lines) {
        if (Has(l, "\"event\":\"stopped\"")) {
            found = true;
            CHECK(Has(l, "\"minimised\":null"));
        }
    }
    CHECK(found);
}

// ---------------------------------------------------------------- loading screens are not freezes

TEST(monitor_long_load_is_slow_load_never_stopped)
{
    mm::ProgressMonitor m(5000, 10000, 60000);
    int slow = 0, stopped = 0;
    std::int64_t loadingFor = 0;
    // Playing until 10 s, then a 3-minute loading screen with the main thread silent throughout.
    for (std::int64_t t = 0; t <= 190000; t += 250) {
        const bool loading = t >= 10000;
        const std::int64_t last = loading ? 10000 : t;
        for (const auto& s : m.Tick(t, last, true, loading)) {
            if (s.type == mm::Signal::Type::kSlowLoad) {
                ++slow;
                loadingFor = s.loadingForMs;
                CHECK(s.sinceMovedMs == 60000);
            }
            stopped += s.type == mm::Signal::Type::kStopped ? 1 : 0;
        }
    }
    CHECK(slow == 1);  // one line per loading screen, nothing more
    CHECK(stopped == 0);
    CHECK(loadingFor == 60000);
}

TEST(monitor_short_quiet_load_writes_nothing)
{
    mm::ProgressMonitor m(5000, 10000, 60000);
    for (std::int64_t t = 0; t <= 80000; t += 250) {
        const bool loading = t >= 10000 && t < 50000;  // 40 s quiet load, under 60 s
        const std::int64_t last = (t < 10000 || t >= 50000) ? t : 10000;
        for (const auto& s : m.Tick(t, last, true, loading)) {
            CHECK(s.type == mm::Signal::Type::kHeartbeat);
        }
    }
}

TEST(monitor_stop_after_load_ends_is_still_stopped)
{
    mm::ProgressMonitor m(5000, 10000, 60000);
    std::vector<mm::Signal> stops, moves;
    int slow = 0;
    // Quiet 70 s load (10 s to 80 s), then the game freezes the moment the load ends, until 100 s.
    for (std::int64_t t = 0; t <= 110000; t += 250) {
        const bool loading = t >= 10000 && t < 80000;
        const std::int64_t last = t < 10000 ? t : (t >= 100000 ? t : 10000);
        for (const auto& s : m.Tick(t, last, true, loading)) {
            if (s.type == mm::Signal::Type::kStopped) {
                stops.push_back(s);
            }
            if (s.type == mm::Signal::Type::kMovingAgain) {
                moves.push_back(s);
            }
            slow += s.type == mm::Signal::Type::kSlowLoad ? 1 : 0;
        }
    }
    CHECK(slow == 1);
    CHECK(stops.size() == 1);
    CHECK(moves.size() == 1);
    if (stops.size() == 1 && moves.size() == 1) {
        // Counted from the load's end, not from the last move inside the load.
        CHECK(stops[0].sinceMovedMs == 10000);
        CHECK(moves[0].stopMs == 20000);
    }
}

TEST(monitor_each_loading_screen_gets_its_own_slow_load)
{
    mm::ProgressMonitor m(5000, 10000, 60000);
    int slow = 0;
    std::int64_t last = 0;
    for (std::int64_t t = 0; t <= 300000; t += 250) {
        // Two quiet 90 s loads with a minute of play between them.
        const bool loading = (t >= 10000 && t < 100000) || (t >= 160000 && t < 250000);
        if (!loading) {
            last = t;
        }
        for (const auto& s : m.Tick(t, last, true, loading)) {
            slow += s.type == mm::Signal::Type::kSlowLoad ? 1 : 0;
            CHECK(s.type != mm::Signal::Type::kStopped);
        }
    }
    CHECK(slow == 2);
}

TEST(recorder_loading_lines_and_lighter_work)
{
    std::string   text;
    auto          sink = std::make_unique<FakeSink>(&text);
    auto*         raw = sink.get();
    mm::RunWriter w(std::move(sink), 1 << 20);
    FakeWorld     world;
    mm::Recorder  r(w, mm::Settings{}, world.Hooks());
    r.SetPhase(mm::Phase::kPlaying);
    for (; world.steady < 5000; world.steady += 250) {
        r.MarkProgress();
        r.TickOnce();
    }
    const int pingsBefore = world.pings;

    r.SetLoading(true);
    r.SetLoading(true);  // reported twice: still one line
    const int durableBefore = raw->durableWrites;
    // 75 s quiet load; the main thread answers each ping (it does check in while loading).
    for (; world.steady < 80000; world.steady += 250) {
        if (world.steady < 10000) {
            r.MarkProgress();  // busy-but-moving for the first 5 s, then silent
        }
        r.TickOnce();
    }
    const int durableDuringLoad = raw->durableWrites - durableBefore;
    r.SetLoading(false);
    r.MarkProgress();
    r.TickOnce();

    const auto lines = mm::ReadCompleteLines(text);
    int started = 0, ended = 0, slow = 0, stopped = 0;
    for (const auto& l : lines) {
        CHECK(JsonCheck::Valid(l));
        started += Has(l, "\"event\":\"loading_started\"") ? 1 : 0;
        stopped += Has(l, "\"event\":\"stopped\"") ? 1 : 0;
        if (Has(l, "\"event\":\"slow_load\"")) {
            ++slow;
            CHECK(Has(l, "\"since_moved_ms\":60000"));
            CHECK(Has(l, "\"loading_for_ms\":64750"));
        }
        if (Has(l, "\"event\":\"loading_ended\"")) {
            ++ended;
            CHECK(Has(l, "\"duration_ms\":75000"));
        }
    }
    CHECK(started == 1 && ended == 1 && slow == 1 && stopped == 0);
    // Lighter while loading: nothing forced to disk during the load (loading_started and
    // slow_load still reached the file)...
    CHECK(durableDuringLoad == 0);
    // ...and the ping comes at most once a second (the first 5 s of the load answer every ping).
    CHECK(world.pings - pingsBefore <= 8);  // every 250 ms would be over 20
    CHECK(world.pings - pingsBefore >= 4);
    // loading_ended itself is forced to disk again.
    CHECK(raw->durableWrites - durableBefore >= 1);
}

TEST(recorder_thread_writes_milestones_promptly)
{
    const auto dir = TestDir("thread");
    const auto path = dir / "run.jsonl";
    mm::RunWriter w(mm::FileSink::Create(path), 1 << 20);
    mm::RecorderHooks h;
    std::atomic<std::int64_t> steady{ 0 };
    h.steadyMs = [&] { return steady.load(); };
    h.wallMs = [] { return mm::UnixNowMs(); };
    h.requestPing = [] {};
    h.window = [] { return mm::WindowState{}; };
    mm::Recorder r(w, mm::Settings{}, std::move(h));
    r.Start();
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    const auto t0 = std::chrono::steady_clock::now();
    r.Milestone(L("save_made"));
    bool seen = false;
    while (!seen && std::chrono::steady_clock::now() - t0 < std::chrono::seconds(2)) {
        for (const auto& l : mm::ReadCompleteLines(ReadAll(path))) {
            seen = seen || Has(l, "save_made");
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    const auto waited = std::chrono::steady_clock::now() - t0;
    r.Stop();
    CHECK(seen);
    // Woken at once, not on the next 250 ms tick.
    CHECK(waited < std::chrono::milliseconds(200));
    r.Final(L("clean_quit"));
    const auto lines = mm::ReadCompleteLines(ReadAll(path));
    CHECK(!lines.empty() && Has(lines.back(), "clean_quit"));
}

// ---------------------------------------------------------------- settings

TEST(settings_defaults_and_clamping)
{
    const auto dir = TestDir("settings");
    const auto missing = mm::Settings::Load(dir / "nope.ini");
    CHECK(missing.enabled && missing.heartbeatSeconds == 5 && missing.stopAfterSeconds == 10 &&
          missing.maxRunFileMB == 16 && missing.slowLoadSeconds == 60);

    const auto ini = dir / "ModRewindRunRecorder.ini";
    {
        std::ofstream f(ini);
        f << "[General]\nEnabled=0\nHeartbeatSeconds=0\nStopAfterSeconds=9999\nMaxRunFileMB=64\nSlowLoadSeconds=5\n";
    }
    const auto s = mm::Settings::Load(ini);
    CHECK(!s.enabled);
    CHECK(s.heartbeatSeconds == 1);
    CHECK(s.stopAfterSeconds == 600);
    CHECK(s.maxRunFileMB == 64);
    CHECK(s.slowLoadSeconds == 10);
    CHECK(missing.stutterMs == 1000);

    {
        std::ofstream f(ini);
        f << "[General]\nStutterMs=100\n";
    }
    CHECK(mm::Settings::Load(ini).stutterMs == 500);
    {
        std::ofstream f(ini);
        f << "[General]\nStopAfterSeconds=3\nStutterMs=9000\n";
    }
    CHECK(mm::Settings::Load(ini).stutterMs == 2500);  // always under StopAfterSeconds
}

// ---------------------------------------------------------------- stutters

// Plays the main thread: answering every tick, or stuck for a while. a_stuckMs = 0 just ticks on.
struct StutterPlay
{
    FakeWorld&    world;
    mm::Recorder& r;

    void Smooth(std::int64_t a_untilMs)
    {
        for (; world.steady < a_untilMs; world.steady += 250) {
            r.MarkProgress();
            r.TickOnce();
        }
    }
    void Stuck(std::int64_t a_forMs)
    {
        const auto end = world.steady + a_forMs;
        for (; world.steady < end; world.steady += 250) {
            r.TickOnce();  // the ping asked before stays unanswered
        }
        r.MarkProgress();
        r.TickOnce();
        world.steady += 250;
    }
};

static std::vector<std::string> StutterLines(const std::string& a_text)
{
    std::vector<std::string> out;
    for (const auto& l : mm::ReadCompleteLines(a_text)) {
        if (Has(l, "\"event\":\"stutter\"")) {
            CHECK(JsonCheck::Valid(l));
            out.push_back(l);
        }
    }
    return out;
}

TEST(stutter_is_written_with_its_length_and_window)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    mm::Recorder  r(w, mm::Settings{}, world.Hooks());
    StutterPlay   play{ world, r };
    r.SetPhase(mm::Phase::kPlaying);
    play.Smooth(5000);
    play.Stuck(500);  // 750 ms with the ping before it: under StutterMs (1000), nothing
    play.Smooth(12000);
    play.Stuck(2000);  // a stutter
    play.Smooth(30000);
    const auto lines = StutterLines(text);
    CHECK(lines.size() == 1);
    if (lines.size() == 1) {
        CHECK(Has(lines[0], "\"stutter_ms\":2250"));  // asked at 11.75 s, answered at 14 s
        CHECK(Has(lines[0], "\"also\":0"));
        CHECK(Has(lines[0], "\"phase\":\"playing\""));
        CHECK(Has(lines[0], "\"loading\":false"));
        CHECK(Has(lines[0], "\"minimised\":false") && Has(lines[0], "\"background\":false"));
        CHECK(Has(lines[0], "\"ended_at\":\"2025-12-02T15:30:14.000Z\""));  // moved again at 14 s
    }
    CHECK(CountOf(text, "\"event\":\"stopped\"") == 0);
}

TEST(stutters_close_together_are_one_line_with_also)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    mm::Recorder  r(w, mm::Settings{}, world.Hooks());
    StutterPlay   play{ world, r };
    r.SetPhase(mm::Phase::kPlaying);
    play.Smooth(5000);
    play.Stuck(1500);  // written at once
    play.Stuck(3000);  // within 5 s of that line: held
    play.Stuck(1250);  // held too
    play.Smooth(20000);
    const auto lines = StutterLines(text);
    CHECK(lines.size() == 2);
    if (lines.size() == 2) {
        CHECK(Has(lines[0], "\"stutter_ms\":1750") && Has(lines[0], "\"also\":0"));
        CHECK(Has(lines[1], "\"stutter_ms\":3250") && Has(lines[1], "\"also\":1"));  // the longest, plus one more
    }
}

TEST(stutter_never_during_loading_or_before_the_main_menu)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    mm::Recorder  r(w, mm::Settings{}, world.Hooks());
    StutterPlay   play{ world, r };
    play.Smooth(2000);
    play.Stuck(3000);  // starting up: not armed
    r.SetPhase(mm::Phase::kPlaying);
    play.Smooth(10000);
    r.SetLoading(true);
    play.Stuck(4000);  // a quiet loading screen
    play.Smooth(20000);
    r.SetLoading(false);
    play.Smooth(30000);
    CHECK(StutterLines(text).empty());
    CHECK(CountOf(text, "loading_ended") == 1);
}

TEST(stutter_lines_count_towards_the_run_file_budget)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 3000);
    FakeWorld     world;
    mm::Recorder  r(w, mm::Settings{}, world.Hooks());
    StutterPlay   play{ world, r };
    r.SetPhase(mm::Phase::kPlaying);
    for (int i = 0; i < 40; ++i) {
        play.Smooth(world.steady + 5000);
        play.Stuck(1500);
    }
    const auto n = StutterLines(text).size();
    CHECK(n > 0 && n < 40);  // stopped at the budget, like heartbeats
    CHECK(CountOf(text, "budget_reached") == 1);
    CHECK(w.BytesWritten() <= 3000 + mm::RunWriter::kMilestoneReserve);
}

TEST(monitor_stutter_after_a_load_counts_only_from_its_end)
{
    // The simple form: no measured wait, the gap between moves is used.
    mm::ProgressMonitor m(5000, 10000, 60000, 1000);
    std::vector<mm::Signal> stutters;
    std::int64_t last = 0;
    for (std::int64_t t = 0; t <= 30000; t += 250) {
        const bool loading = t >= 5000 && t < 10000;
        if (t < 4000 || t >= 10500) {
            last = t;  // quiet from 4 s (loading 5 to 10 s) to 10.5 s
        }
        for (const auto& s : m.Tick(t, last, true, loading)) {
            if (s.type == mm::Signal::Type::kStutter) {
                stutters.push_back(s);
            }
        }
    }
    CHECK(stutters.empty());  // 0.5 s after the load: under the line
}

// ---------------------------------------------------------------- budget: time and size

TEST(budget_time_per_heartbeat_and_size_per_hour)
{
    const auto dir = TestDir("budget");
    const auto path = dir / "run.jsonl";
    mm::RunWriter w(mm::FileSink::Create(path), 1ULL << 30);
    const int   n = 5000;
    std::size_t lineSize = 0;
    const auto  t0 = std::chrono::steady_clock::now();
    for (int i = 0; i < n; ++i) {
        auto line = mm::JsonLine("heartbeat", mm::UnixNowMs())
                        .Int("since_moved_ms", 123)
                        .Str("phase", "playing")
                        .Bool("loading", false)
                        .Bool("minimised", false)
                        .Bool("background", false)
                        .Finish();
        lineSize = line.size();
        w.Write(line, mm::LineKind::kHeartbeat);
    }
    const double usEach =
        std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - t0).count() / n;
    const double kbPerHour = (lineSize + 12) * (3600.0 / 5.0) / 1024.0;  // + "seq", one every 5 s
    std::printf("  heartbeat: %.1f us each (budget 1000 us), %zu bytes, %.0f KB per hour at 5 s\n", usEach,
        lineSize + 12, kbPerHour);
    CHECK(usEach < 1000.0);
    CHECK(kbPerHour < 256.0);
}

// ---------------------------------------------------------------- where the files go

TEST(game_folder_names_match_skse)
{
    // SE and AE share one folder; GOG and VR have their own, as skse64.log uses.
    CHECK(mm::GameFolderName(mm::GameEdition::kSteam) == L"Skyrim Special Edition");
    CHECK(mm::GameFolderName(mm::GameEdition::kGog) == L"Skyrim Special Edition GOG");
    CHECK(mm::GameFolderName(mm::GameEdition::kVr) == L"Skyrim VR");
    for (auto e : { mm::GameEdition::kSteam, mm::GameEdition::kGog, mm::GameEdition::kVr }) {
        CHECK(mm::GameFolderName(e).find(L"INI") == std::wstring_view::npos);
    }
}

TEST(game_folder_follows_a_redirected_documents_folder)
{
    const fs::path onedrive = L"D:\\OneDrive\\Documents"; // public-tree-ok: a made-up redirected folder
    CHECK(mm::MyGamesFolder(onedrive, mm::GameEdition::kSteam) ==
          fs::path(L"D:\\OneDrive\\Documents\\My Games\\Skyrim Special Edition")); // public-tree-ok
    CHECK(mm::MyGamesFolder(onedrive, mm::GameEdition::kVr) ==
          fs::path(L"D:\\OneDrive\\Documents\\My Games\\Skyrim VR")); // public-tree-ok
    // The real Documents folder comes from Windows, whatever it is on this PC.
    const auto docs = mm::DocumentsFolder();
    CHECK(!docs.empty());
    CHECK(docs.is_absolute());
}

TEST(gog_install_is_told_apart_from_steam)
{
    const auto dir = TestDir("gog");
    const auto steam = dir / "steam";
    const auto gog = dir / "gog";
    fs::create_directories(steam);
    fs::create_directories(gog);
    std::ofstream(steam / "steam_api64.dll") << "x";
    std::ofstream(gog / "Galaxy64.dll") << "x";
    CHECK(!mm::LooksLikeGogInstall(steam));
    CHECK(mm::LooksLikeGogInstall(gog));
    CHECK(!mm::LooksLikeGogInstall(dir / "missing"));
}

// ---------------------------------------------------------------- the game is never troubled

TEST(quit_hook_only_on_versions_with_a_source)
{
    CHECK(mm::QuitHookOffset(1, 5, 97, false) == 0x35u);
    for (const unsigned build : { 317u, 318u, 323u, 342u, 353u, 629u, 640u, 659u, 1130u, 1170u, 1179u }) {
        CHECK(mm::QuitHookOffset(1, 6, build, false) == 0x1AEu);
    }
    CHECK(!mm::QuitHookOffset(1, 5, 80, false));   // an older SE
    CHECK(!mm::QuitHookOffset(1, 6, 678, false));  // Epic: no SKSE, not listed
    CHECK(!mm::QuitHookOffset(1, 6, 9999, false));
    CHECK(!mm::QuitHookOffset(1, 7, 104, false));  // a newer game than we have checked
    CHECK(!mm::QuitHookOffset(1, 4, 15, true));    // VR
    CHECK(!mm::QuitHookOffset(1, 6, 1170, true));
}

TEST(quit_hook_writes_only_over_a_call_into_code)
{
    auto* page = static_cast<std::uint8_t*>(::VirtualAlloc(nullptr, 4096, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE));
    auto* data = static_cast<std::uint8_t*>(::VirtualAlloc(nullptr, 4096, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE));
    CHECK(page && data);
    if (!page || !data) {
        return;
    }
    const auto call = [](std::uint8_t* at, const std::uint8_t* to) {
        const auto rel = static_cast<std::int32_t>(to - (at + 5));
        at[0] = 0xE8;
        std::memcpy(at + 1, &rel, sizeof(rel));
    };
    call(page, page + 256);
    CHECK(mm::IsCallToCode(page));
    page[0] = 0xE9;  // a jump, not a call
    CHECK(!mm::IsCallToCode(page));
    call(page, data);  // a call into something that is not code
    CHECK(!mm::IsCallToCode(page));
    call(data, page);  // not code itself
    CHECK(!mm::IsCallToCode(data));
    CHECK(!mm::IsCallToCode(nullptr));
    ::VirtualFree(page, 0, MEM_RELEASE);
    ::VirtualFree(data, 0, MEM_RELEASE);
}

TEST(a_path_outside_the_code_page_is_written_and_named)
{
    // Cyrillic, Japanese and an emoji: no single Windows code page holds all three.
    const auto dir = TestDir("unicode") / L"\x0416\x65E5\xD83D\xDC09";
    fs::create_directories(dir);
    const auto path = dir / mm::RunFileName(mm::UnixNowMs(), 9);
    mm::RunWriter w(mm::FileSink::Create(path), 1 << 20);
    CHECK(w.Write(L("run_started"), mm::LineKind::kMilestone));
    CHECK(mm::ReadCompleteLines(ReadAll(path)).size() == 1);
    CHECK(Has(mm::WideToUtf8(path.native()), "\xD0\x96\xE6\x97\xA5\xF0\x9F\x90\x89"));
}

TEST(exit_line_is_built_without_the_heap)
{
    char       buffer[96];
    const auto n = mm::ExitLine(buffer, sizeof(buffer), true);
    const std::string line(buffer, n);
    CHECK(n > 0 && line.back() == '\n');
    CHECK(JsonCheck::Valid(std::string_view(line).substr(0, n - 1)));
    CHECK(line.size() == L("clean_quit").size());  // the same shape as every other line
    CHECK(line.rfind("{\"t\":\"20", 0) == 0 && Has(line, "Z\",\"event\":\"clean_quit\"}"));
    CHECK(std::string(buffer, mm::ExitLine(buffer, sizeof(buffer), false)).find("process_exit") != std::string::npos);
    CHECK(mm::ExitLine(buffer, 10, true) == 0);
}

TEST(exit_writes_queued_lines_and_forces_the_disk_once)
{
    std::string text;
    auto        sink = std::make_unique<FakeSink>(&text);
    auto*       raw = sink.get();
    mm::RunWriter w(std::move(sink), 1 << 20);
    FakeWorld     world;
    mm::Recorder  r(w, mm::Settings{}, world.Hooks());
    r.Milestone(L("save_made"));
    r.Milestone(L("new_game"));
    r.Final(L("process_exit"));
    const auto lines = mm::ReadCompleteLines(text);
    CHECK(lines.size() == 3);
    CHECK(lines.size() == 3 && lines[2].rfind("{\"seq\":3,", 0) == 0 && Has(lines[2], "process_exit"));
    CHECK(raw->durableWrites == 1);
    // A line too long for the stack buffer is left out; the next one still lands.
    CHECK(!w.WriteFinal("{\"x\":\"" + std::string(mm::RunWriter::kFinalLineMax, 'a') + "\"}\n"));
    CHECK(!w.Failed());
    CHECK(w.WriteFinal(L("clean_quit")));
}

TEST(a_ping_answered_at_once_is_never_a_stutter)
{
    // The main thread answers (from a menu event) the instant the question is asked: it must read
    // this question's time, not the one before, nor 0 on the very first.
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    world.steady = 500000;
    mm::Recorder* self = nullptr;
    auto          hooks = world.Hooks();
    hooks.requestPing = [&] { self->MarkProgress(); };
    mm::Recorder r(w, mm::Settings{}, std::move(hooks));
    self = &r;
    r.SetPhase(mm::Phase::kPlaying);
    for (int i = 0; i < 100; ++i, world.steady += 3000) {
        r.TickOnce();
    }
    CHECK(StutterLines(text).empty());
}

TEST(start_up_wait_is_not_a_stutter_at_the_main_menu)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    mm::Recorder  r(w, mm::Settings{}, world.Hooks());
    for (; world.steady < 40000; world.steady += 250) {
        r.TickOnce();  // starting up: the first question waits 40 s
    }
    r.MarkProgress();  // the Main Menu opens: the event arrives, then the phase changes
    r.SetPhase(mm::Phase::kPlaying);
    StutterPlay play{ world, r };
    play.Smooth(50000);
    CHECK(StutterLines(text).empty());
    play.Stuck(2000);  // a real one afterwards still counts
    CHECK(StutterLines(text).size() == 1);
}

TEST(a_held_stutter_keeps_what_was_true_when_it_happened)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    mm::Recorder  r(w, mm::Settings{}, world.Hooks());
    StutterPlay   play{ world, r };
    r.SetPhase(mm::Phase::kPlaying);
    play.Smooth(5000);
    play.Stuck(1500);  // written at once
    play.Stuck(1500);  // held
    world.window = { true, true, true };  // then the player minimises and a load starts
    r.SetLoading(true);
    play.Smooth(20000);
    const auto lines = StutterLines(text);
    CHECK(lines.size() == 2);
    if (lines.size() == 2) {
        CHECK(Has(lines[1], "\"phase\":\"playing\"") && Has(lines[1], "\"loading\":false"));
        CHECK(Has(lines[1], "\"minimised\":false") && Has(lines[1], "\"background\":false"));
    }
}

TEST(no_pings_once_the_game_is_quitting)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    bool          quitting = false;
    auto          hooks = world.Hooks();
    hooks.quitRequested = [&quitting] { return quitting; };
    mm::Recorder r(w, mm::Settings{}, std::move(hooks));
    r.TickOnce();
    r.MarkProgress();
    quitting = true;
    for (int i = 0; i < 20; ++i, world.steady += 250) {
        r.TickOnce();
        r.MarkProgress();
    }
    CHECK(world.pings == 1);
}

TEST(a_failing_pass_waits_instead_of_spinning)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    std::atomic<bool> fail{ false };
    std::atomic<int>  passes{ 0 };
    auto              hooks = world.Hooks();
    hooks.steadyMs = [&]() -> std::int64_t {
        if (fail) {
            ++passes;
            throw 1;
        }
        return 0;
    };
    hooks.requestPing = [] {};
    mm::Recorder r(w, mm::Settings{}, std::move(hooks));
    fail = true;
    r.Start();
    std::this_thread::sleep_for(std::chrono::milliseconds(700));
    r.Stop();
    CHECK(passes >= 1 && passes <= 6);
}

// ---------------------------------------------------------------- what is loading

namespace
{
    struct LoadWorld
    {
        std::int64_t             us = 0;
        std::vector<std::string> lines;
        mm::LoadClock Clock() { return { [this] { return us; }, [this] { return 1764689412000 + us / 1000; } }; }
        std::function<void(std::string)> Sink() { return [this](std::string a) { lines.push_back(std::move(a)); }; }
    };

    std::string Valid(const std::string& a_line)
    {
        return a_line.substr(0, a_line.find_last_not_of("\n ") + 1);
    }
}

TEST(what_is_loading_is_in_the_now_file_while_the_game_still_holds_it)
{
    const auto   path = TestDir("now") / "run.now";
    mm::NowFile  now(path);
    LoadWorld    world;
    mm::LoadTimes loads(world.Clock(), &now, world.Sink());
    CHECK(now.Open());

    loads.Begin(mm::LoadKind::kMod, "SomeMod", "DataLoaded");
    world.us += 1000;
    loads.Begin(mm::LoadKind::kFile, "A \"quoted\" name.esp");
    // Read the way the app does, with no flush: what a crash leaves behind.
    auto text = ReadAll(path);
    CHECK(text.size() == mm::NowFile::kSize);
    CHECK(JsonCheck::Valid(Valid(text)));
    CHECK(Has(text, "\"kind\":\"file\"") && Has(text, "A \\\"quoted\\\" name.esp"));
    CHECK(loads.Current().known && loads.Current().name == "A \"quoted\" name.esp");

    loads.End();  // back inside the mod's handler
    text = ReadAll(path);
    CHECK(Has(text, "\"name\":\"SomeMod\"") && Has(text, "\"message\":\"DataLoaded\""));
    loads.End();
    CHECK(Valid(ReadAll(path)) == "{}");
    CHECK(!loads.Current().known);
    CHECK(world.lines.empty());  // nothing was slow: not one line while loading
}

TEST(only_slow_items_get_a_line_and_the_rest_one_summary)
{
    LoadWorld     world;
    mm::LoadTimes loads(world.Clock(), nullptr, world.Sink());
    for (int i = 0; i < 3000; ++i) {
        loads.Begin(mm::LoadKind::kFile, "Plugin" + std::to_string(i) + ".esp");
        world.us += i == 7 ? 4200000 : 1500;
        loads.End();
    }
    for (const char* message : { "PostLoad", "DataLoaded" }) {
        loads.Begin(mm::LoadKind::kMod, "SomeMod", message);
        world.us += 300000;
        loads.End();
    }
    CHECK(world.lines.size() == 1);
    CHECK(world.lines.size() == 1 && Has(world.lines[0], "\"event\":\"slow_item\"") &&
          Has(world.lines[0], "\"name\":\"Plugin7.esp\"") && Has(world.lines[0], "\"ms\":4200"));

    loads.FinishStartup();
    loads.FinishStartup();  // the main menu again: no second summary
    CHECK(world.lines.size() == 2);
    const auto& summary = world.lines.back();
    CHECK(JsonCheck::Valid(Valid(summary)));
    CHECK(Has(summary, "[\"Plugin0.esp\",2]") && Has(summary, "[\"Plugin7.esp\",4200]") && Has(summary, "[\"Plugin2999.esp\",2]"));
    CHECK(Has(summary, "\"mods\":[[\"SomeMod\",600]]"));  // both messages added up

    // Later (a save load): slow ones are still noted.
    loads.Begin(mm::LoadKind::kMod, "SomeMod", "PostLoadGame");
    world.us += 2500000;
    loads.End();
    CHECK(world.lines.size() == 3 && Has(world.lines.back(), "\"message\":\"PostLoadGame\""));
    loads.End();  // one too many does nothing
}

TEST(a_stop_during_loading_names_what_was_busy)
{
    std::string   text;
    mm::RunWriter w(std::make_unique<FakeSink>(&text), 1 << 20);
    FakeWorld     world;
    auto          hooks = world.Hooks();
    hooks.busy = [] { return mm::Busy{ true, mm::LoadKind::kFile, "Big.esm", 42000 }; };
    mm::Recorder r(w, mm::Settings{}, std::move(hooks));
    for (; world.steady < 12000; world.steady += 250) {
        r.TickOnce();
    }
    CHECK(Has(text, "\"event\":\"heartbeat\""));
    CHECK(Has(text, "\"busy_kind\":\"file\",\"busy\":\"Big.esm\",\"busy_for_ms\":42000"));
}

TEST(file_load_call_is_found_only_when_there_is_exactly_one)
{
    std::vector<std::uint8_t> code(200, 0x90);
    const std::uint8_t        site[] = { 0x44, 0x0F, 0xB6, 0xC7, 0x48, 0x8B, 0xD3, 0x48, 0x8B, 0xCE, 0xE8, 0xB8, 0x1C, 0, 0, 0x40, 0x32, 0xFF };
    CHECK(!mm::FindFileLoadCall(code.data(), code.size()));
    std::memcpy(code.data() + 50, site, sizeof(site));
    CHECK(mm::FindFileLoadCall(code.data(), code.size()) == std::size_t{ 60 });
    code[61] = 0x11;  // another mod's hook on the call: its target differs, the place is the same
    CHECK(mm::FindFileLoadCall(code.data(), code.size()) == std::size_t{ 60 });
    code[60] = 0xE9;  // not a call any more
    CHECK(!mm::FindFileLoadCall(code.data(), code.size()));
    code[60] = 0xE8;
    std::memcpy(code.data() + code.size() - sizeof(site), site, sizeof(site));
    CHECK(!mm::FindFileLoadCall(code.data(), code.size()));  // two places: neither
    CHECK(!mm::FindFileLoadCall(code.data(), 5));
    CHECK(mm::FileLoadHookKnown(1, 6, 1170, false) && mm::FileLoadHookKnown(1, 7, 104, false));
    CHECK(!mm::FileLoadHookKnown(1, 6, 640, false) && !mm::FileLoadHookKnown(1, 6, 1170, true) && !mm::FileLoadHookKnown(1, 5, 97, false));
}

namespace
{
    struct Seen
    {
        std::vector<void*>            callbacks;
        std::vector<const void*>      callers;
        std::vector<std::string>      timed;
        int                           handled = 0;
        std::uint32_t                 handle = 0;
    } g_seen;

    // SKSE's register function, or another timer already wrapped around it: it notes its caller.
    __declspec(noinline) bool StandInRegister(std::uint32_t a_handle, const char*, void* a_callback)
    {
        g_seen.handle = a_handle;
        g_seen.callbacks.push_back(a_callback);
        g_seen.callers.push_back(_ReturnAddress());
        return true;
    }

    struct StandInMessage
    {
        const char*   sender;
        std::uint32_t type;
    };
    void StandInHandler(void* a_message)
    {
        g_seen.handled += static_cast<StandInMessage*>(a_message)->type == 8 ? 1 : 100;
    }

    __declspec(noinline) bool AsAMod(mm::MessagingTable& a_table, const char* a_sender)
    {
        volatile bool ok = a_table.registerListener(77, a_sender, reinterpret_cast<void*>(&StandInHandler));
        return ok;
    }
}

TEST(listeners_are_timed_and_whoever_is_next_sees_the_same_caller)
{
    static mm::MessagingTable table{ 2, &StandInRegister };
    AsAMod(table, "SKSE");  // before us: what the next one in line sees without ModRewind

    mm::ListenerTimer timer;
    timer.begin = [](const char* a_module, std::uint32_t a_message) { g_seen.timed.push_back(std::string(a_module) + " " + std::to_string(a_message)); };
    timer.end = [] { g_seen.timed.push_back("end"); };
    CHECK(mm::WrapListeners(&table, timer));
    CHECK(!mm::WrapListeners(&table, timer));  // once
    CHECK(table.registerListener != &StandInRegister);

    CHECK(AsAMod(table, "SKSE"));
    CHECK(g_seen.handle == 77);
    CHECK(g_seen.callers.size() == 2 && g_seen.callers[0] == g_seen.callers[1]);
    CHECK(g_seen.callbacks.size() == 2 && g_seen.callbacks[1] != g_seen.callbacks[0]);

    StandInMessage message{ "SKSE", 8 };
    reinterpret_cast<void (*)(void*)>(g_seen.callbacks[1])(&message);
    CHECK(g_seen.handled == 1);
    CHECK(g_seen.timed.size() == 2 && g_seen.timed[0] == "ModRewindRunRecorderTests 8" && g_seen.timed[1] == "end");

    CHECK(AsAMod(table, "SomeOtherMod"));  // a mod's own messages are left alone
    CHECK(g_seen.callbacks.back() == reinterpret_cast<void*>(&StandInHandler));
}

TEST(budget_time_per_item_timed)
{
    mm::NowFile   now(TestDir("budget-load") / "run.now");
    LARGE_INTEGER frequency, from, to;
    ::QueryPerformanceFrequency(&frequency);
    mm::LoadTimes loads({ [&] { LARGE_INTEGER t; ::QueryPerformanceCounter(&t); return t.QuadPart * 1000000 / frequency.QuadPart; },
                            [] { return mm::UnixNowMs(); } },
        &now, [](std::string) {});
    constexpr int kItems = 10000;
    ::QueryPerformanceCounter(&from);
    for (int i = 0; i < kItems; ++i) {
        loads.Begin(mm::LoadKind::kFile, "SomeRatherLongPluginName - Patch Collection " + std::to_string(i) + ".esp");
        loads.End();
    }
    ::QueryPerformanceCounter(&to);
    const auto total = (to.QuadPart - from.QuadPart) * 1000.0 / frequency.QuadPart;
    std::printf("  timing %d items cost %.1f ms in all (%.2f us each)\n", kItems, total, total * 1000 / kItems);
    CHECK(total < 500);
    ::QueryPerformanceCounter(&from);
    loads.FinishStartup();
    ::QueryPerformanceCounter(&to);
    std::printf("  the summary of %d items: %.1f ms\n", kItems, (to.QuadPart - from.QuadPart) * 1000.0 / frequency.QuadPart);
}

// ---------------------------------------------------------------- main

int main()
{
    for (const auto& t : Tests()) {
        const int before = g_failures;
        t.fn();
        std::printf("%s %s\n", g_failures == before ? "ok  " : "FAIL", t.name);
    }
    std::printf("\n%d checks, %d failed\n", g_checks, g_failures);
    return g_failures == 0 ? 0 : 1;
}
