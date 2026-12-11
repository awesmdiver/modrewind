#include "progress_monitor.h"

#include <algorithm>

namespace mm
{
    void ProgressMonitor::NoteStutter(std::vector<Signal>& a_out, std::int64_t a_nowMs, std::int64_t a_lastProgressMs,
        std::int64_t a_stuckMs, const WindowState& a_window)
    {
        // Held stutters go out once the gap since the last stutter line has passed.
        if (_heldCount > 0 && a_nowMs - _lastStutterLineMs >= kStutterGapMs) {
            Signal s{ Signal::Type::kStutter };
            s.stutterMs = _heldLongestMs;
            s.stutterEndMs = _heldEndMs;
            s.also = _heldCount - 1;
            s.window = _heldWindow;
            a_out.push_back(s);
            _lastStutterLineMs = a_nowMs;
            _heldCount = 0;
            _heldLongestMs = 0;
        }

        if (a_stuckMs <= 0) {
            return;
        }
        // Time on a loading screen is never a stutter: count only from the load's end.
        std::int64_t from = a_lastProgressMs - a_stuckMs;
        if (_haveLoadEnd && _loadEndMs > from) {
            from = _loadEndMs;
        }
        // Nor is anything before arming (the wait for the first main menu).
        from = std::max(from, _armedAtMs);
        const std::int64_t length = a_lastProgressMs - from;
        if (length < _stutterMs) {
            return;
        }
        if (!_haveStutterLine || a_nowMs - _lastStutterLineMs >= kStutterGapMs) {
            Signal s{ Signal::Type::kStutter };
            s.stutterMs = length;
            s.stutterEndMs = a_lastProgressMs;
            s.window = a_window;
            a_out.push_back(s);
            _haveStutterLine = true;
            _lastStutterLineMs = a_nowMs;
            return;
        }
        ++_heldCount;
        if (length > _heldLongestMs) {
            _heldLongestMs = length;
            _heldEndMs = a_lastProgressMs;
            _heldWindow = a_window;
        }
    }

    std::vector<Signal> ProgressMonitor::Tick(std::int64_t a_nowMs, std::int64_t a_lastProgressMs, bool a_armed,
        bool a_loading, std::int64_t a_stuckMs, const WindowState& a_window)
    {
        std::vector<Signal> out;
        const std::int64_t since = std::max<std::int64_t>(0, a_nowMs - a_lastProgressMs);

        // Did the main thread move since the last tick, and how long was it stuck before that?
        const bool moved = _haveProgress && a_lastProgressMs > _prevProgressMs;
        if (a_stuckMs < 0) {
            a_stuckMs = moved ? a_lastProgressMs - _prevProgressMs : 0;
        }
        _haveProgress = true;
        _prevProgressMs = a_lastProgressMs;

        // Loading screen came up or went away since the last tick.
        if (a_loading && !_loading) {
            _loadStartMs = a_nowMs;
            _slowLoadNoted = false;
        } else if (!a_loading && _loading) {
            _haveLoadEnd = true;
            _loadEndMs = a_nowMs;
        }
        _loading = a_loading;

        if (a_armed && !_armed) {
            _armedAtMs = a_nowMs;
        }
        _armed = a_armed;

        bool stopEnded = false;
        if (_stopped && a_lastProgressMs > _stopAnchorMs) {
            // The stop lasted from the last move before it to the first move after it.
            out.push_back({ Signal::Type::kMovingAgain, since, a_lastProgressMs - _stopAnchorMs, 0 });
            _stopped = false;
            stopEnded = true;
        }

        // A stutter: stuck, then moving again, with no "stopped" in between. Not while loading or unarmed.
        if (_stutterMs > 0) {
            const bool counts = a_armed && !_loading && !stopEnded && !_stopped;
            NoteStutter(out, a_nowMs, a_lastProgressMs, counts ? a_stuckMs : 0, a_window);
        }

        if (_loading) {
            // Quiet while loading is a slow load, never a stop. Once per loading screen.
            if (a_armed && !_slowLoadNoted && since >= _slowLoadMs) {
                out.push_back({ Signal::Type::kSlowLoad, since, 0, a_nowMs - _loadStartMs });
                _slowLoadNoted = true;
            }
        } else if (!_stopped && a_armed) {
            // Outside loading, quiet time counts from the later of the last move and the load's end.
            const std::int64_t from = _haveLoadEnd ? std::max(a_lastProgressMs, _loadEndMs) : a_lastProgressMs;
            if (a_nowMs - from >= _stopAfterMs) {
                // Reported from that same point, so "stopped_at" and the stop's length never
                // include loading-screen time.
                out.push_back({ Signal::Type::kStopped, a_nowMs - from, 0, 0 });
                _stopped = true;
                _stopAnchorMs = from;
            }
        }

        if (!_haveHeartbeat || a_nowMs - _lastHeartbeatMs >= _heartbeatMs) {
            out.push_back({ Signal::Type::kHeartbeat, since, 0, 0 });
            _haveHeartbeat = true;
            _lastHeartbeatMs = a_nowMs;
        }
        return out;
    }
}
