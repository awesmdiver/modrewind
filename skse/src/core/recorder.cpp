#include "recorder.h"

#include "json_line.h"

namespace mm
{
    namespace
    {
        const char* PhaseName(Phase a_phase)
        {
            switch (a_phase) {
            case Phase::kPlaying:
                return "playing";
            case Phase::kQuitting:
                return "quitting";
            default:
                return "starting";
            }
        }

        void AddWindow(JsonLine& a_line, const WindowState& a_window)
        {
            if (a_window.known) {
                a_line.Bool("minimised", a_window.minimised).Bool("background", a_window.background);
            } else {
                a_line.Null("minimised").Null("background");
            }
        }
    }

    Recorder::Recorder(RunWriter& a_writer, const Settings& a_settings, RecorderHooks a_hooks) :
        _writer(a_writer),
        _monitor(a_settings.heartbeatSeconds * 1000, a_settings.stopAfterSeconds * 1000,
            a_settings.slowLoadSeconds * 1000, a_settings.stutterMs),
        _stutterMs(a_settings.stutterMs),
        _hooks(std::move(a_hooks))
    {
        _lastProgressMs = _hooks.steadyMs();
    }

    Recorder::~Recorder()
    {
        Stop();
    }

    void Recorder::Milestone(std::string a_line)
    {
        try {
            {
                std::lock_guard guard(_queueLock);
                _queue.push_back(std::move(a_line));
            }
            _wake.notify_one();
        } catch (...) {
            // Out of memory: the line is lost, the game carries on.
        }
    }

    void Recorder::MarkProgress()
    {
        const auto now = _hooks.steadyMs();
        if (_pingPending.exchange(false)) {
            // How long the main thread left our question unanswered: how long it was stuck.
            const auto stuck = now - _pingAskedMs.load();
            auto       prev = _stuckMaxMs.load();
            while (stuck > prev && !_stuckMaxMs.compare_exchange_weak(prev, stuck)) {
            }
        }
        _lastProgressMs = now;
    }

    void Recorder::TickOnce()
    {
        std::vector<std::string> lines;
        {
            std::lock_guard guard(_queueLock);
            lines.swap(_queue);
        }
        for (const auto& line : lines) {
            _writer.Write(line, LineKind::kMilestone);
        }

        if (!_quitStarted.load() && _hooks.quitRequested) {
            bool asked = false;
            try {
                asked = _hooks.quitRequested();
            } catch (...) {
            }
            if (asked) {
                NoteQuitStarted("quit_game_flag");
            }
        }

        const auto now = _hooks.steadyMs();
        const bool loading = _loading.load();
        const bool pingDue = !loading || !_havePingRequest || now - _lastPingRequestMs >= kLoadingPingMs;
        // None while quitting: the game is taking itself apart. Only this thread sets _pingPending,
        // and the time asked is stored before it, so a MarkProgress on the main thread never reads
        // the time of an earlier ping.
        if (GetPhase() != Phase::kQuitting && pingDue && !_pingPending.load()) {
            _havePingRequest = true;
            _lastPingRequestMs = now;
            _pingAskedMs = now;
            _pingPending = true;
            try {
                _hooks.requestPing();
            } catch (...) {
                _pingPending = false;
            }
        }

        const auto armed = GetPhase() == Phase::kPlaying;
        const auto stuck = _stuckMaxMs.exchange(0);
        const auto seen = _stutterMs > 0 && stuck >= _stutterMs ? _hooks.window() : WindowState{};
        for (const auto& signal : _monitor.Tick(now, _lastProgressMs.load(), armed, loading, stuck, seen)) {
            WriteSignal(signal);
        }
    }

    void Recorder::SetLoading(bool a_loading)
    {
        if (_loading.exchange(a_loading) == a_loading) {
            return;  // the same state again (the menu can report twice): nothing to write
        }
        try {
            const auto steady = _hooks.steadyMs();
            if (a_loading) {
                _loadStartMs = steady;
                _writer.SetDeferDiskFlush(true);
                Milestone(JsonLine("loading_started", _hooks.wallMs()).Finish());
            } else {
                _writer.SetDeferDiskFlush(false);
                Milestone(JsonLine("loading_ended", _hooks.wallMs()).Int("duration_ms", steady - _loadStartMs.load()).Finish());
            }
        } catch (...) {
            // A lost line is fine; a broken game is not.
        }
    }

    void Recorder::AddBusy(JsonLine& a_line) const
    {
        if (!_hooks.busy) {
            return;
        }
        const auto busy = _hooks.busy();
        if (busy.known) {
            a_line.Str("busy_kind", LoadKindName(busy.kind)).Str("busy", busy.name).Int("busy_for_ms", busy.forMs);
        }
    }

    void Recorder::WriteSignal(const Signal& a_signal)
    {
        const auto now = _hooks.wallMs();
        // A stutter carries its own window; the others are about now.
        const auto window = a_signal.type == Signal::Type::kStutter ? a_signal.window : _hooks.window();
        switch (a_signal.type) {
        case Signal::Type::kHeartbeat:
            {
                JsonLine line("heartbeat", now);
                line.Int("since_moved_ms", a_signal.sinceMovedMs)
                    .Str("phase", PhaseName(GetPhase()))
                    .Bool("loading", _loading.load());
                AddWindow(line, window);
                AddBusy(line);
                _writer.Write(line.Finish(), LineKind::kHeartbeat);
                break;
            }
        case Signal::Type::kStopped:
            {
                JsonLine line("stopped", now);
                line.Str("stopped_at", IsoUtc(now - a_signal.sinceMovedMs))
                    .Int("since_moved_ms", a_signal.sinceMovedMs)
                    .Bool("loading", _loading.load());
                AddWindow(line, window);
                AddBusy(line);
                _writer.Write(line.Finish(), LineKind::kMilestone);
                break;
            }
        case Signal::Type::kMovingAgain:
            {
                JsonLine line("moving_again", now);
                line.Int("stop_ms", a_signal.stopMs).Bool("loading", _loading.load());
                AddWindow(line, window);
                _writer.Write(line.Finish(), LineKind::kMilestone);
                break;
            }
        case Signal::Type::kStutter:
            {
                // When it moved again, on the wall clock (the line itself may be written up to 5 s later).
                const auto endedAt = now - (_hooks.steadyMs() - a_signal.stutterEndMs);
                JsonLine line("stutter", now);
                line.Int("stutter_ms", a_signal.stutterMs)
                    .Str("ended_at", IsoUtc(endedAt))
                    .Int("also", a_signal.also)
                    .Str("phase", PhaseName(Phase::kPlaying))
                    .Bool("loading", false);
                AddWindow(line, window);
                // Counted like heartbeats: past MaxRunFileMB they are no longer written.
                _writer.Write(line.Finish(), LineKind::kHeartbeat);
                break;
            }
        case Signal::Type::kSlowLoad:
            {
                JsonLine line("slow_load", now);
                line.Int("since_moved_ms", a_signal.sinceMovedMs).Int("loading_for_ms", a_signal.loadingForMs);
                AddWindow(line, window);
                AddBusy(line);
                _writer.Write(line.Finish(), LineKind::kMilestone);
                break;
            }
        }
    }

    void Recorder::Loop()
    {
        while (_running) {
            try {
                TickOnce();
                std::unique_lock lock(_queueLock);
                _wake.wait_for(lock, std::chrono::milliseconds(kTickMs),
                    [this] { return !_queue.empty() || !_running; });
            } catch (...) {
                // Never let the writer thread take the game down; try again next tick. Wait here
                // too, or a pass that always fails would spin a whole processor core.
                std::this_thread::sleep_for(std::chrono::milliseconds(kTickMs));
            }
        }
    }

    void Recorder::Start()
    {
        if (_running.exchange(true)) {
            return;
        }
        try {
            _thread = std::thread([this] { Loop(); });
        } catch (...) {
            _running = false;
        }
    }

    void Recorder::Stop()
    {
        if (_running.exchange(false)) {
            _wake.notify_all();
        }
        if (_thread.joinable()) {
            _thread.join();
        }
    }

    bool Recorder::NoteQuitStarted(const char* a_via)
    {
        if (_quitStarted.exchange(true)) {
            return false;
        }
        SetPhase(Phase::kQuitting);
        try {
            // Straight to disk, not through the queue: the game may be ended at any moment now
            // (SSE Engine Fixes' safe exit ends it outright once its main loop stops).
            _writer.SetDeferDiskFlush(false);
            _writer.Write(JsonLine("quit_started", _hooks.wallMs()).Str("via", a_via).Finish(), LineKind::kMilestone);
        } catch (...) {
        }
        return true;
    }

    bool Recorder::Shutdown(std::string a_line)
    {
        if (_finalWritten.exchange(true)) {
            return false;
        }
        Stop();  // every other thread is still alive here, so this is a normal join
        std::vector<std::string> lines;
        {
            std::lock_guard guard(_queueLock);
            lines.swap(_queue);
        }
        for (const auto& line : lines) {
            _writer.Write(line, LineKind::kMilestone);
        }
        _writer.SetDeferDiskFlush(false);
        _writer.Write(a_line, LineKind::kMilestone);
        return true;
    }

    void Recorder::Final(std::string_view a_line)
    {
        if (_finalWritten.exchange(true)) {
            return;  // the game's own shutdown already wrote the last line
        }
        // Every other thread is gone; if one died holding the queue lock, skip the queue.
        if (_queueLock.try_lock()) {
            // Read in place: taking the lines out would free memory while the game is unloading.
            for (const auto& line : _queue) {
                _writer.WriteFinal(line, false);
            }
            _queueLock.unlock();
        }
        _writer.WriteFinal(a_line);
    }
}
