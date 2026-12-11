#pragma once

// Decides when to write a heartbeat, "stopped", "moving again" and "slow load". Pure logic on
// numbers, no threads and no clock of its own, so the tests can play out a whole freeze in
// microseconds.
//
// Loading screens are not freezes: while one is up, a quiet main thread is normal (a big save, a
// shader compile). So during loading there is never a "stopped"; a load that stays quiet for
// slowLoadMs gets one "slow load" instead, and nothing more for that loading screen. "stopped" is
// only for gameplay and menus outside loading, and its clock starts again when the load ends.

#include <cstdint>
#include <vector>

namespace mm
{
    struct WindowState
    {
        bool known = false;  // false until the game window is found
        bool minimised = false;
        bool background = false;  // another program's window has the focus
    };

    struct Signal
    {
        enum class Type
        {
            kHeartbeat,
            kStopped,
            kMovingAgain,
            kSlowLoad,
            kStutter
        };

        Type         type;
        std::int64_t sinceMovedMs = 0;  // how long since the main thread last moved, at this tick
        std::int64_t stopMs = 0;        // kMovingAgain only: how long the stop lasted
        std::int64_t loadingForMs = 0;  // kSlowLoad only: how long this loading screen has been up
        std::int64_t stutterMs = 0;     // kStutter only: how long the main thread was stuck
        std::int64_t stutterEndMs = 0;  // kStutter only: when it moved again (steady clock)
        std::int64_t also = 0;          // kStutter only: more stutters in the same 5 s, not written on their own
        WindowState  window{};          // kStutter only: the window when it happened, not when written
    };

    // Stutters: the main thread was stuck for at least stutterMs and then moved again without a
    // "stopped". Never during a loading screen, never before the main menu or while quitting, and
    // counted only from the moment of arming (start-up time before the main menu is not one). At
    // most one line per kStutterGapMs: stutters in between are held, and the longest of them is
    // written once the gap has passed, with the others counted in "also".
    class ProgressMonitor
    {
    public:
        static constexpr std::int64_t kStutterGapMs = 5000;

        ProgressMonitor(std::int64_t a_heartbeatMs, std::int64_t a_stopAfterMs, std::int64_t a_slowLoadMs = 60000,
            std::int64_t a_stutterMs = 0) :
            _heartbeatMs(a_heartbeatMs), _stopAfterMs(a_stopAfterMs), _slowLoadMs(a_slowLoadMs), _stutterMs(a_stutterMs)
        {}

        // a_nowMs and a_lastProgressMs are on the same steady clock. a_armed is false before the
        // main menu (engine start-up is not a freeze this plugin judges) and after quit started
        // (shutdown is allowed to take its time). A stop already under way still reports its end.
        // a_loading is true while a loading screen is up.
        // a_stuckMs: the longest time the main thread left a ping unanswered, among the pings it
        // answered since the last tick (the recorder measures it); -1 means "not measured", and
        // the gap between this move and the one before is used instead (the tests' simple form).
        // a_window: the game window as it is now, kept with a stutter that is held for later.
        std::vector<Signal> Tick(std::int64_t a_nowMs, std::int64_t a_lastProgressMs, bool a_armed,
            bool a_loading = false, std::int64_t a_stuckMs = -1, const WindowState& a_window = {});

        bool Stopped() const { return _stopped; }

    private:
        void NoteStutter(std::vector<Signal>& a_out, std::int64_t a_nowMs, std::int64_t a_lastProgressMs,
            std::int64_t a_stuckMs, const WindowState& a_window);

        std::int64_t _heartbeatMs;
        std::int64_t _stopAfterMs;
        std::int64_t _slowLoadMs;
        std::int64_t _stutterMs;  // 0 = stutters off

        bool         _haveProgress = false;
        std::int64_t _prevProgressMs = 0;  // the last move seen at the tick before
        bool         _haveStutterLine = false;
        std::int64_t _lastStutterLineMs = 0;
        std::int64_t _heldCount = 0;  // stutters waiting for the 5 s gap
        std::int64_t _heldLongestMs = 0;
        std::int64_t _heldEndMs = 0;
        WindowState  _heldWindow{};
        bool         _armed = false;
        std::int64_t _armedAtMs = 0;  // the first tick of the current armed stretch
        bool         _haveHeartbeat = false;
        std::int64_t _lastHeartbeatMs = 0;
        bool         _stopped = false;
        std::int64_t _stopAnchorMs = 0;  // the last progress before the stop

        bool         _loading = false;
        std::int64_t _loadStartMs = 0;
        bool         _slowLoadNoted = false;  // one "slow load" per loading screen
        bool         _haveLoadEnd = false;
        std::int64_t _loadEndMs = 0;  // the stop clock never reaches back into a loading screen
    };
}
