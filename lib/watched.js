'use strict';
// Was ModRewind running while a game ran? Some things only exist if it was (the PC's readings, a look at a frozen game,
// logs the next game writes over), so See why says when it was not (lib/see-why.js notWatchedNote).
//   data/watched.json  [[from, to], ...]  when ModRewind was running, unix ms, oldest first
// A game from before that record is judged by when ModRewind first looked into how it ended (run-signals' firstChecked):
// running, that is within moments of the end. Whenever it can't be told, nothing is said.

const { dataPath, writeJsonAtomic, readJson } = require('./data-dir');

const GAP_MS = 90 * 1000;      // a longer silence means ModRewind was not running (or the PC slept)
const SAVE_MS = 30 * 1000;
const KEEP = 500;
const EDGE_MS = 90 * 1000;     // started this soon after the game, or gone this soon before its end: all of it
const LATE_MS = 4 * 60 * 1000; // a quiet frozen game is first noted after 2 minutes (lib/run-signals.js)

const file = () => dataPath('watched.json');
function load() {
    const list = readJson(file(), []);
    return Array.isArray(list) ? list.filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1])) : [];
}

// Called on every refresh (lib/app-state.js).
function beat(now = Date.now()) {
    const list = load();
    const last = list[list.length - 1];
    if (last && now >= last[1] && now - last[1] <= GAP_MS) {
        if (now - last[1] < SAVE_MS) return;
        last[1] = now;
    } else {
        list.push([now, now]);
    }
    writeJsonAtomic(file(), list.slice(-KEEP));
}

// -> 'none' (not running during this game), 'part', or null (all of it, or it can't be told).
// run: lib/run-files.js's. entry: its run-signals entry. seen: something was recorded that only a running ModRewind
// records, so "none" would be wrong.
function coverage(run, { entry = null, seen = false, list = load() } = {}) {
    if (!run || !run.start) return null;
    // The game's own last line, not the file's date, which a copy of the file would change.
    const end = Math.max(run.start, run.end || run.lastWrite || 0, run.seenAliveAt || 0, (entry && entry.seenAliveAt) || 0);
    if (list.length && run.start >= list[0][0]) {
        const during = list.filter(([from, to]) => to >= run.start && from <= end);
        if (!during.length) return seen ? null : 'none';
        return during.some(([from, to]) => from <= run.start + EDGE_MS && to >= end - EDGE_MS) ? null : 'part';
    }
    if (seen) return null;
    return entry && entry.firstChecked > end + LATE_MS ? 'none' : null;
}

// What See why needs for one run, or null when ModRewind watched it (or it can't be told). raw: the run as read; ctx:
// lib/app-state.js context().
function forRun(raw, ctx) {
    if (!raw) return null;
    const pcWatch = require('./pc-watch');
    const captures = (require('./freeze-clues').load(raw.id) || {}).captures || [];
    const seen = !!pcWatch.atCrash(raw.id) || !!pcWatch.load(raw.id) || captures.length > 0;
    const state = coverage(raw, { entry: (ctx.signals || {})[raw.id], seen });
    if (!state) return null;
    const runClues = require('./run-clues');
    return {
        state,
        logsLost: runClues.lost(raw),
        mastersUnchecked: runClues.mastersUnchecked(raw, ctx),
        laterFiles: require('./evidence/files-to-mods').deploymentsAt(raw.start).some((d) => d.later),
    };
}

module.exports = { beat, coverage, forRun, load };
