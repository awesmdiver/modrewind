'use strict';
// A run's stutters as one history row (lib/timeline.js puts it on the run). Pure.
//
//   * Each stutter: when the game moved again, how long it was stuck (what the game plugin measured on this PC), and the
//     3 busiest other programs then (lib/pc-watch.js), when ModRewind was open to see them.
//   * The row: how many, the longest, and the program that was busiest at most of them ("often busy"), when one was.
//   * No row when there were none. A minimised game's stutters are left out: nobody was watching it.
//   * A clue, not a verdict: a run with stutters is judged the same as without.

const SHOW_BUSY = 3;

const seconds = (ms) => `${(Math.round(ms / 100) / 10).toFixed(1)} s`;

// stutters: run.stutters (lib/run-files.js). busy: the run's lib/pc-watch.js store, or null.
function summarize(stutters, busy) {
    const list = (stutters || []).filter((s) => s && !s.minimised && Number.isFinite(s.ms));
    if (!list.length) return null;
    const lines = list.map((s) => {
        const b = busy && busy[String(s.at)];
        return { at: s.at, ms: s.ms, also: s.also || 0, busy: b && Array.isArray(b.top) ? b.top.slice(0, SHOW_BUSY) : null };
    });
    const count = lines.reduce((n, l) => n + 1 + l.also, 0);
    const longestMs = Math.max(...lines.map((l) => l.ms));

    // Often busy: the same program on top at more than half of the stutters that have a sample, and at least two.
    // The same file for two applications (a shared web engine) is two programs.
    const tops = lines.filter((l) => l.busy && l.busy.length).map((l) => l.busy[0]);
    const tally = new Map();
    for (const p of tops) {
        const k = `${p.name}\n${p.app || ''}`.toLowerCase();
        const v = tally.get(k) || { name: p.name, app: p.app || null, n: 0 }; // the first stutter's spelling of the name
        v.n++;
        tally.set(k, v);
    }
    let often = null;
    for (const v of tally.values()) if (v.n >= 2 && v.n > tops.length / 2) often = v;

    return {
        count,
        longestMs,
        often: often ? often.name : null,
        oftenApp: often ? often.app : null,
        label: `${count}, longest ${seconds(longestMs)}`,
        lines: lines.slice().sort((a, b) => b.at - a.at), // newest first, like the rest of the history
    };
}

module.exports = { summarize, seconds, SHOW_BUSY };
