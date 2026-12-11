'use strict';
// How long this PC's game takes to load, one record per finished run, kept for good in the database (load-times.json,
// keyed by run id; TECHNICAL.md, "Load times kept"). Three times, never added together: start to main menu, a new game,
// loading a save. The usual time of each comes from runs that ended well; the others keep their own times beside it.

const path = require('path');
const { dataPath, readJsonCached, writeJsonAtomic } = require('./data-dir');

const COUNTED = new Set(['good', 'closed']); // a good run, a normal close
const FEW = 5;
const KINDS = ['startup', 'new_game', 'save'];

const file = () => dataPath('load-times.json');
const load = () => readJsonCached(file(), null) || {};

// SkyrimSE.exe and SkyrimVR.exe are different games with different load orders: never compared.
const exeOf = (run) => (run.gamePath ? path.win32.basename(run.gamePath).toLowerCase() : null);

const few = (list) => [...(list || [])].sort((a, b) => b.ms - a.ms).slice(0, FEW);

// A run's summary (lib/run-files.js) as the record kept.
function entryOf(run) {
    const t = run.loadTimes;
    return {
        at: run.start,
        result: (run.judgement && run.judgement.result) || null,
        exe: exeOf(run),
        gameVersion: run.gameVersion,
        startMs: run.mainMenuAt ? run.mainMenuAt - run.start : null,
        loads: (run.gameLoads || []).map((l) => ({ kind: l.kind, ms: l.ms })),
        // What the game plugin timed up to the main menu (1.2.0); null from an older one.
        filesTimed: t ? t.files.count : null,
        modsTimed: t ? t.mods.count : null,
        slowFiles: t ? few(t.files.slowest) : [],
        slowMods: t ? few(t.mods.slowest) : [],
        slowItems: few(run.slowItems).map((i) => ({ kind: i.kind, name: i.name, ms: i.ms })),
    };
}

// Plugins and mods turned on when the run started, from the Vortex history; null when the history does not reach back
// that far (or there is none). from: when a new history began, so a run after that counts with no change before it.
function countsAt(start, { entries = [], picture, from = null }) {
    if (!picture) return null;
    let seq = 0;
    for (const e of entries) {
        if (e && Number.isInteger(e.seq) && e.seq > seq && Date.parse(e.time) <= start) seq = e.seq;
    }
    if (!seq && !(from && start >= from)) return null;
    const list = require('./ai-report').modListFromVortex(require('./undo/state-model').stateAt(seq, { picture, entries }));
    if (!list) return null;
    const on = (rows) => rows.filter((r) => r.enabled).length;
    return { plugins: list.plugins.length ? on(list.plugins) : null, mods: on(list.mods) };
}

// Adds or updates the record of every finished run given. Called each refresh: the first call takes in all the runs
// already on the PC. Nothing is ever removed.
function record(runs, history = {}) {
    const stored = load();
    let next = null;
    for (const run of runs) {
        const result = run.judgement && run.judgement.result;
        if (!run.readable || !result || result === 'running' || result === 'unreadable') continue;
        const had = stored[run.id];
        const entry = { ...entryOf(run), on: (had && had.on) || countsAt(run.start, history) };
        if (had && JSON.stringify(had) === JSON.stringify(entry)) continue;
        if (!next) next = { ...stored };
        next[run.id] = entry;
    }
    if (next) writeJsonAtomic(file(), next);
}

function median(values) {
    if (!values.length) return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

// This run's time of one kind: the start, or the median of its loads of that kind.
const timeIn = (entry, kind) => (kind === 'startup' ? entry.startMs : median(entry.loads.filter((l) => l.kind === kind).map((l) => l.ms)));

// -> { startup, new_game, save }, each { ms, runs } or null. Each run counts once, however many loads it had.
function usual(stored, { except = null, exe = null } = {}) {
    const good = Object.entries(stored).filter(([id, e]) => id !== except && COUNTED.has(e.result) && (!exe || e.exe === exe)).map(([, e]) => e);
    const out = {};
    for (const kind of KINDS) {
        const times = good.map((e) => timeIn(e, kind)).filter((v) => Number.isFinite(v));
        out[kind] = times.length ? { ms: median(times), runs: times.length } : null;
    }
    return out;
}

function words(ms) {
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s} s`;
    return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
}

const usually = (u) => (u ? ` (usually ${words(u.ms)}; ${u.runs} good run${u.runs === 1 ? '' : 's'})` : '');

// The lines Copy summary and Ask your AI add: this run's times, each beside the usual one from the other runs.
function linesFor(run, stored = load()) {
    if (!run || !run.readable) return [];
    const entry = entryOf(run);
    const u = usual(stored, { except: run.id, exe: entry.exe });
    const out = [];
    if (entry.startMs !== null) out.push(`Start to main menu: ${words(entry.startMs)}${usually(u.startup)}`);
    else if (u.startup) out.push(`Start to main menu: not reached${usually(u.startup)}`);
    for (const [kind, label, stage] of [['new_game', 'New game', 'new_game'], ['save', 'Loading a save', 'loading_save']]) {
        const mine = entry.loads.filter((l) => l.kind === kind);
        if (run.stage === stage) out.push(`${label}: did not finish${usually(u[kind])}`);
        else if (mine.length) out.push(`${label}: ${words(mine[mine.length - 1].ms)}${mine.length > 1 ? `, last of ${mine.length}` : ''}${usually(u[kind])}`);
    }
    return out;
}

module.exports = { record, load, usual, entryOf, countsAt, linesFor, median, words, COUNTED };
