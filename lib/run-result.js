'use strict';
// Each run's result, worked out afterwards from what was recorded. Pure: the same inputs always give the same answer,
// and the raw signals are kept beside the answer (lib/run-signals.js) so these rules can change later and every old
// run is judged again.
//
// The order (build plan and item 3):
//   1. Still running         the run's process is alive now
//   2. The player's mark     "Mark as good" counts as a good run (build plan); "Mark as a problem run" is kept as said;
//                            the run bar's Crashed button (a run ModRewind couldn't tell) reads Crashed, with no evidence
//   3. Crashed while closing quit started, then a crash record for that process, even after a clean quit (the game can
//                            still crash while it unloads)
//   4. Good run              a save was loaded or a new game started, a save was made, and the game quit cleanly
//   5. Crashed               no clean quit, and a crash record for that process id and time
//   6. Froze                 a "stopped" the plugin wrote, not while minimised, that never moved again, and no clean quit
//                            (one at the start of a new game or save load: only once it has lasted a minute)
//   7. Closed with Task Manager   only when Windows' records show it was ended that way (no source does today)
//   8. Closed normally       a clean quit that was not a good run (nothing loaded, or no save made)
//   8b. With no quit line    (older plugins, or a quit the plugin still missed: SSE Engine Fixes' safe exit ends the
//                            game outright): the game has ended (its file went quiet and the crash-record window after
//                            its last line has passed: lib/run-signals.js hasEnded), it never stopped moving, it didn't
//                            end on a loading screen, and no crash record (Crash Logger, Windows crash data, a Windows
//                            crash event) was found for it. Then it is a Good run when a save was loaded or a new game
//                            started and a save was made, else Closed normally.
//   9. Result unknown        everything else. Never a crash or a Task Manager close from a missing record alone.

const { stillStarting } = require('./stuck-load');

const RESULTS = {
    running: { label: 'Still running', dot: 'n' },
    good: { label: 'Good run', dot: 'g' },
    problem: { label: 'Problem run', dot: 'r' },
    markedCrashed: { label: 'Crashed', dot: 'r' },
    crashedClosing: { label: 'Crashed while closing', dot: 'r' },
    crashed: { label: 'Crashed', dot: 'r' },
    froze: { label: 'Froze', dot: 'a' },
    taskManager: { label: 'Closed with Task Manager', dot: 'n' },
    closed: { label: 'Closed normally', dot: 'n' },
    unknown: { label: 'Result unknown', dot: 'n' },
    unreadable: { label: 'Result unknown', dot: 'n' },
};

const CRASH_SOURCES = new Set(['crash-report', 'windows-crash-data', 'windows-crash-event']);

function isGoodByPlan(run) {
    return (run.saveLoaded || run.newGame) && run.saveMade && run.cleanQuit;
}

// signals: { alive, ended, records: [{source,time,...}], taskManager: bool, cutOffAt: time Windows was shut down }   mark: 'good' | 'problem' | 'crashed' | null
function judge(run, signals = {}, mark = null) {
    const records = Array.isArray(signals.records) ? signals.records : [];
    // A game cut off by signing out or shutting down is never called a crash: only what was on record before counts.
    const crash = records.filter((r) => CRASH_SOURCES.has(r.source) && !(signals.cutOffAt && r.time >= signals.cutOffAt));
    const pick = (key, why) => ({ result: key, ...RESULTS[key], why, crashSources: [...new Set(crash.map((r) => r.source))] });

    if (!run.readable) return pick('unreadable', 'this run file is from a newer plugin than this app');
    if (signals.alive) return pick('running', 'the game is running now');
    if (mark === 'good') return pick('good', 'marked good by you');
    if (mark === 'problem') return pick('problem', 'marked as a problem by you');
    if (mark === 'crashed') return pick('markedCrashed', 'marked as crashed by you');
    if ((run.quitStarted || run.cleanQuit) && crash.length) return pick('crashedClosing', 'quit started, then a crash record');
    if (isGoodByPlan(run)) return pick('good', 'loaded, saved and quit cleanly');
    if (!run.cleanQuit && crash.length) return pick('crashed', 'no clean quit, and a crash record');
    // A stop that ended (moving_again) was a hitch the game got over, however it closed later.
    // A stop at the start of a new game or save load counts only once it has lasted (lib/stuck-load.js).
    const open = run.stops.filter((s) => !s.minimised && !s.loading && (s.endedMs === null || s.endedMs === undefined));
    const frozen = open.some((s) => !stillStarting(run, s));
    if (frozen && !run.cleanQuit) return pick('froze', 'the game stopped moving and never quit cleanly');
    if (!run.cleanQuit && signals.taskManager === true) return pick('taskManager', "Windows' records show it was ended");
    if (run.cleanQuit) return pick('closed', 'quit cleanly, but nothing was loaded and saved');
    if (signals.ended === true && !open.length && !run.loadingOpen && !crash.length) {
        if ((run.saveLoaded || run.newGame) && run.saveMade) return pick('good', 'loaded and saved, then closed with no crash on record');
        return pick('closed', 'closed with no crash on record');
    }
    return pick('unknown', 'nothing on record settles it');
}

function isGood(judgement) {
    return judgement && judgement.result === 'good';
}

module.exports = { judge, isGood, isGoodByPlan, RESULTS };
