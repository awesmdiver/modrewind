#pragma once

// The writer thread: everything that touches the disk happens here, never on the game's main
// thread. The main thread only flips a few atomics and queues finished lines.
//
// How "the main thread moved" is measured: every tick (kTickMs) the writer asks the main thread to
// run a tiny task (requestPing). When the main thread gets to it, it calls MarkProgress(). A main
// thread that is stuck never runs the task, so the time since its last MarkProgress() grows. Only
// one ping is ever outstanding, so a long stop does not pile up tasks.

#include "load_times.h"
#include "progress_monitor.h"
#include "run_writer.h"
#include "settings.h"

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <mutex>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

namespace mm
{
    enum class Phase : int
    {
        kStarting = 0,  // before the main menu: no stop detection
        kPlaying = 1,   // main menu reached: stop detection on
        kQuitting = 2   // quit started: shutdown may take its time, no new stops
    };

    struct RecorderHooks
    {
        std::function<std::int64_t()> steadyMs;  // a clock that does not count PC sleep
        std::function<std::int64_t()> wallMs;    // Unix ms, for the "t" field
        std::function<void()>         requestPing;
        std::function<WindowState()>  window;
        // Has the game been asked to quit (Main's quit flag: Quit to desktop, the console's qqq)?
        // Read from the writer thread every tick, because the main thread may never run another
        // task once it has started to quit. Optional.
        std::function<bool()>         quitRequested;
        // What is loading right now (load_times.h), added to heartbeats and stop lines. Optional.
        std::function<Busy()>         busy;
    };

    class Recorder
    {
    public:
        static constexpr std::int64_t kTickMs = 250;
        // While a loading screen is up the main thread is asked to check in only once a second
        // (one small task, instead of four): it is busy loading, and a slow-load call does not
        // need quarter-second precision.
        static constexpr std::int64_t kLoadingPingMs = 1000;

        Recorder(RunWriter& a_writer, const Settings& a_settings, RecorderHooks a_hooks);
        ~Recorder();

        // Any thread. a_line is a finished JsonLine. Queued; the writer thread wakes at once.
        void Milestone(std::string a_line);

        // Main thread: "I am still moving."
        void MarkProgress();

        void SetPhase(Phase a_phase) { _phase = static_cast<int>(a_phase); }
        Phase GetPhase() const { return static_cast<Phase>(_phase.load()); }
        // Main thread, from the Loading Menu's open and close events. Writes "loading_started" and
        // "loading_ended" (with how long it took) and lightens the plugin's work while loading.
        void SetLoading(bool a_loading);
        bool Loading() const { return _loading.load(); }

        // One pass of the writer loop: write queued milestones, ask for a ping, check for a stop.
        void TickOnce();

        void Start();  // starts the writer thread
        void Stop();   // tests only; the game never stops it (the process exit does)

        // Process exit: the last line. Writes any queued lines first if that is safe. Allocates and
        // frees no memory, and forces the disk once.
        void Final(std::string_view a_line);

        // Any thread, once per run: writes "quit_started" (with how it was seen) at once, straight
        // to disk, and moves to the quitting phase. Later calls do nothing. Returns true the first time.
        bool NoteQuitStarted(const char* a_via);
        bool QuitStarted() const { return _quitStarted.load(); }

        // The game's own shutdown, on the main thread with every other thread still alive: stops
        // the writer thread, then writes the last line. Nothing is written after it, and the process
        // exit (DllMain) writes nothing more. Returns false when a last line was already written.
        bool Shutdown(std::string a_line);
        bool FinalWritten() const { return _finalWritten.load(); }

    private:
        void WriteSignal(const Signal& a_signal);
        void AddBusy(class JsonLine& a_line) const;
        void Loop();

        RunWriter&       _writer;
        ProgressMonitor  _monitor;
        std::int64_t     _stutterMs;
        RecorderHooks    _hooks;

        std::mutex               _queueLock;
        std::condition_variable  _wake;
        std::vector<std::string> _queue;

        std::atomic<std::int64_t> _lastProgressMs{ 0 };
        std::atomic<bool>         _pingPending{ false };
        std::atomic<std::int64_t> _pingAskedMs{ 0 };  // when the outstanding ping was asked for
        std::atomic<std::int64_t> _stuckMaxMs{ 0 };   // longest unanswered ping since the last tick
        std::int64_t              _lastPingRequestMs{ 0 };  // writer thread only
        bool                      _havePingRequest{ false };  // writer thread only
        std::atomic<std::int64_t> _loadStartMs{ 0 };
        std::atomic<int>          _phase{ static_cast<int>(Phase::kStarting) };
        std::atomic<bool>         _loading{ false };
        std::atomic<bool>         _running{ false };
        std::atomic<bool>         _quitStarted{ false };
        std::atomic<bool>         _finalWritten{ false };
        std::thread               _thread;
    };
}
