'use strict';
// A stuck loading screen. The game plugin never writes `stopped` while a loading screen is up (long loads are normal),
// so a load that never ends would go unsaid. The app decides it from the heartbeats: the plugin needs no change, and old
// run files are judged too. Two rules: the main thread has not moved for too long, or (an endless loading screen where it
// still moves now and then) the loading screen itself has been up far too long. The rules and the numbers behind them are
// in TECHNICAL.md, "A stuck loading screen".
//
// A stuck load becomes one more entry in run.stops (stuckLoad: true, loading: false), so the result, the freeze clues,
// the pop-up and See why treat it like any other freeze. A loading screen that ends was only slow: no entry.

const RULES = {
    // Loading screens before the first main menu (the game starting up) take far longer than any later one.
    startup: { atLeastMs: 10 * 60000, atMostMs: 20 * 60000 },
    game: { atLeastMs: 3 * 60000, atMostMs: 10 * 60000 },
};
const LONGER_THAN_SEEN = 2; // never under twice the longest quiet this player's finished loads have had

// How long the whole loading screen has been up. Far more patient than the quiet rule: a wrong "frozen" is worse than a
// late one.
const LENGTH_RULES = {
    startup: { atLeastMs: 15 * 60000, atMostMs: 30 * 60000 },
    game: { atLeastMs: 8 * 60000, atMostMs: 15 * 60000 },
};
const TIMES_LONGEST_LOAD = 2.5; // never under this many times the longest loading screen this player has had end
// The most one gap between two heartbeats counts for: a PC that slept mid-load must not read as hours of loading.
const GAP_COUNTS_MS = 60000;

// A new game or a save load can stand still for a while before its loading screen opens, and the plugin calls that a
// stop like any other. Such a stop is a freeze only after this long (this PC's longest was 28 s: TECHNICAL.md).
const LOAD_START_PAUSE_MS = 60 * 1000;
// A stop belongs to that moment when it began this close to the new game or save load.
const LOAD_START_BEFORE_MS = 5 * 1000;
const LOAD_START_AFTER_MS = 30 * 1000;

// began: when the new game or save load began, null once its loading screen has gone or the game has moved again.
const atLoadStart = (stopAt, began) => began !== null && stopAt !== null && stopAt >= began - LOAD_START_BEFORE_MS && stopAt <= began + LOAD_START_AFTER_MS;

// Not (yet) a freeze: a stop at a load's start that has not lasted LOAD_START_PAUSE_MS, as far as the run's last line
// (or, for a frozen game that stopped writing, the last time it was seen running) shows.
const stillStarting = (run, stop) => !!stop.loadStart && Math.max(run.end || run.lastWrite || 0, run.seenAliveAt || 0) - stop.at < LOAD_START_PAUSE_MS;

const limitFor = (r, factor, seenMs) => Math.min(r.atMostMs, Math.max(r.atLeastMs, factor * seenMs));
const thresholdMs = (kind, longestSeenMs = 0) => limitFor(RULES[kind], LONGER_THAN_SEEN, longestSeenMs);
const lengthThresholdMs = (kind, longestSeenMs = 0) => limitFor(LENGTH_RULES[kind], TIMES_LONGEST_LOAD, longestSeenMs);

// The first heartbeat at which the loading screen has been up past the limit with the player on it: time minimised or in
// the background (Skyrim may be paused, and the player is elsewhere) is not counted. A save made while the loading
// screen is "up" means its end was lost, so nothing is claimed.
function tooLongBeat(load, limit) {
    if (load.played || load.at === null || load.at === undefined) return null;
    let up = 0;
    let before = load.at;
    for (const b of load.beats) {
        const gap = Math.min(GAP_COUNTS_MS, Math.max(0, b.t - before));
        before = b.t;
        if (b.minimised || b.background) continue;
        up += gap;
        if (up >= limit) return b;
    }
    return null;
}

// The stop for a run's open loading screen, or null while it is not (or not yet) stuck. longest / longestUp: the longest
// quiet stretch and the longest whole load among the loading screens that did end, by kind.
function stuckStop(run, longest, longestUp = {}) {
    const load = run.openLoad;
    if (!load || run.quitStarted || run.cleanQuit || run.processExit) return null;
    const limit = thresholdMs(load.kind, longest[load.kind]);
    const quiet = load.beats.find((b) => b.quietMs >= limit && !b.minimised);
    const long = tooLongBeat(load, lengthThresholdMs(load.kind, longestUp[load.kind]));
    // Whichever rule was met first, and a heartbeat past a limit never changes: the freeze clues and the pop-up see the
    // same stop on every read.
    const beat = quiet && long ? (long.t < quiet.t ? long : quiet) : quiet || long;
    if (!beat) return null;
    const stop = { sinceMovedMs: beat.quietMs, minimised: false, background: beat.background, loading: false, stuckLoad: true, endedMs: null, stage: run.stage, busy: beat.busy || null };
    // at: the last time the main thread moved, as the plugin's stopped_at is. longLoad: the main thread had moved
    // lately, so it is dated from the start of the loading screen instead.
    return beat === quiet ? { at: beat.t - beat.quietMs, ...stop } : { at: load.at, longLoad: true, ...stop };
}

// runs: lib/run-files.js summaries, oldest first. Each run is judged only against the loads before it, so an old run's
// answer never changes. The summaries are cached by their reader, so a run with a stuck load is copied, never changed.
function apply(runs) {
    const longest = { startup: 0, game: 0 };
    const longestUp = { startup: 0, game: 0 };
    return runs.map((run) => {
        for (const l of run.loads || []) {
            longest[l.kind] = Math.max(longest[l.kind], l.quietMs);
            longestUp[l.kind] = Math.max(longestUp[l.kind], l.ms || 0);
        }
        const stop = stuckStop(run, longest, longestUp);
        return stop ? { ...run, stops: [...run.stops, stop] } : run;
    });
}

module.exports = { apply, stuckStop, atLoadStart, stillStarting, LOAD_START_PAUSE_MS, thresholdMs, lengthThresholdMs, RULES, LENGTH_RULES, LONGER_THAN_SEEN, TIMES_LONGEST_LOAD };
