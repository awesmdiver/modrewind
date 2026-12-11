'use strict';
// Freeze clues: while a game run is frozen, look at it from outside and keep what was seen.
//
// The game plugin writes `stopped` when the main thread has not moved for StopAfterSeconds (10 s) outside a loading
// screen; a stuck loading screen is added to the run's stops by lib/stuck-load.js. Each refresh (lib/app-state.js, every 5 s) looks for a running run whose last stop has no `moving_again` yet;
// for each new stop it starts the freeze reader (helper/freeze-reader, a separate program: nothing runs inside the game)
// once, and keeps its answer in data/freeze-clues/<run id>.json. lib/freeze-clues/analyse.js turns that into marks.
//
// Rules (ideas from Tullius CTD Logger and The Watcher, see docs/SOURCES-GUIDE.md):
//   * Started by this app, never from inside the game (under Mod Organizer 2 a helper started by the game runs inside
//     its virtual file system and can fail silently).
//   * One capture at a time, one per stop. A minimised game, or an ordinary loading screen, is never captured.
//   * The reader checks the process is the run's own (its exe name and start time), so a reused process id is never
//     read.
//   * It pauses one game thread at a time for a moment and must not be killed in between, so it ends by its own
//     deadline (MAX_MS, under the time the app waits for it when quitting) and is not ended with the app; the time limit
//     here is only a last resort, far past that. A cut-off answer keeps every check it printed.
// MODREWIND_FREEZE_READER points at another build of the reader; MODREWIND_NO_FREEZE_CLUES=1 turns capturing off.

const fs = require('fs');
const path = require('path');
const runHidden = require('../run-hidden');
const { dataPath, writeJsonAtomic, readJson } = require('../data-dir');
const { stillStarting } = require('../stuck-load');

const CHECKS = 12;
const EVERY_MS = 1000;
const MAX_MS = CHECKS * EVERY_MS + 6000; // the reader's own deadline: under lib/tray-link.js FINISH_MS
const TIME_LIMIT_MS = CHECKS * EVERY_MS + 60 * 1000;
const MAX_CAPTURES_PER_RUN = 5;

let busy = null;
let looking = null; // the capture under way: { runId, stopAt, checked }

function readerPath() {
    if (process.env.MODREWIND_FREEZE_READER) return process.env.MODREWIND_FREEZE_READER;
    return path.join(__dirname, '..', '..', 'helper', 'bin', 'modrewind-freeze-reader.exe');
}

const safeId = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, '_');
const storeFile = (runId) => dataPath('freeze-clues', `${safeId(runId)}.json`);

function load(runId) { return readJson(storeFile(runId), null); }

// The PC's readings kept with the newest look that has any, or null.
function pcAt(runId) {
    const caps = (load(runId) || {}).captures || [];
    return [...caps].reverse().map((c) => c.pc).find(Boolean) || null;
}

// The stop that is open now: the last one, no moving_again yet, not minimised (a stuck load counts: lib/stuck-load.js).
// One at the start of a new game or save load is not looked at, or told about, until it has lasted.
function openStop(run) {
    const s = run.stops && run.stops[run.stops.length - 1];
    if (!s || s.endedMs !== null || s.minimised || s.loading || stillStarting(run, s)) return null;
    return s;
}

// Runs that need a capture now. alive: the run's game is running (run.judgement.result === 'running').
function due(runs) {
    const out = [];
    for (const run of runs || []) {
        if (!run.readable || !run.pid || !run.gamePath || !run.judgement || run.judgement.result !== 'running') continue;
        const stop = openStop(run);
        if (!stop) continue;
        const have = load(run.id);
        const caps = (have && have.captures) || [];
        if (caps.length >= MAX_CAPTURES_PER_RUN || caps.some((c) => c.stopAt === stop.at)) continue;
        out.push({ run, stop });
    }
    return out;
}

function parseLines(text) {
    const out = [];
    for (const line of String(text || '').split('\n')) {
        const t = line.trim();
        if (!t.startsWith('{')) continue;
        try { out.push(JSON.parse(t)); } catch { /* a cut-off last line */ }
    }
    return out;
}

// Only what the analysis and Technical details use, so a store stays small.
function slimCheck(c) {
    const frames = (list) => (list || []).map((f) => ({ module: f.module, offset: f.offset }));
    return {
        i: c.i, t: c.t, ms: c.ms, error: c.error || undefined,
        mainChain: c.mainChain || null,
        cycles: c.cycles || [],
        stacks: (c.stacks || []).map((s) => ({ tid: s.tid, role: s.role, error: s.error, walk: frames(s.walk), scan: frames(s.scan) })),
        modules: c.modules || [],
    };
}

// Has the reader printed a check it could really make?
const hasCheck = (text) => parseLines(text).some((l) => l.kind === 'check' && !l.error);

async function capture(run, stop, { log = () => {}, exe = readerPath(), onCheck = null } = {}) {
    const startedAt = Date.now();
    // How the PC stood as the freeze was noticed, with the minute before it.
    const pc = require('../pc-watch').record();
    const args = ['--pid', String(run.pid), '--exe', path.basename(run.gamePath), '--started-ms', String(run.start),
        '--checks', String(CHECKS), '--every-ms', String(EVERY_MS), '--max-ms', String(MAX_MS)];
    let heard = '';
    let told = false;
    const onStdout = onCheck ? (d) => {
        if (told) return;
        heard += d;
        if (hasCheck(heard)) { told = true; heard = ''; onCheck(); }
    } : undefined;
    const r = await runHidden.execOutliving(exe, args, { timeout: TIME_LIMIT_MS, onStdout });
    const lines = parseLines(r.stdout);
    const start = lines.find((l) => l.kind === 'start') || null;
    const end = lines.find((l) => l.kind === 'end') || null;
    const failed = lines.find((l) => l.kind === 'error') || null;
    const checks = lines.filter((l) => l.kind === 'check').map(slimCheck);
    const rec = {
        stopAt: stop.at, startedAt, endedAt: Date.now(),
        // mainBy, oldestThread: how the main thread was picked, to check against a real game's freeze.
        start: start ? { mainThread: start.mainThread, mainBy: start.mainBy, oldestThread: start.oldestThread, threads: start.threads, waitChains: start.waitChains } : null,
        checks,
        end: end ? { checks: end.checks, why: end.why || null } : null,
        error: failed ? failed.error : (!r.ok && !end ? 'the freeze reader stopped early' : null),
        // Windows said "access denied" (5): what happens when Skyrim runs as administrator and ModRewind does not.
        refused: !!(failed && failed.code === 5) || undefined,
        pc: pc || undefined,
    };
    const have = load(run.id) || { runId: run.id, captures: [] };
    have.captures.push(rec);
    writeJsonAtomic(storeFile(run.id), have);
    log(`freeze clues: ${run.id}: ${checks.length} checks${rec.error ? ` (${rec.error})` : ''}`);
    return rec;
}

// Called by each refresh: starts at most one capture, in the background.
function watch(runs, { log = () => {} } = {}) {
    if (busy || process.env.MODREWIND_NO_FREEZE_CLUES === '1') return null;
    if (!fs.existsSync(readerPath())) return null;
    const next = due(runs)[0];
    if (!next) return null;
    const now = { runId: next.run.id, stopAt: next.stop.at, checked: false };
    looking = now;
    busy = capture(next.run, next.stop, { log, onCheck: () => { now.checked = true; } })
        .catch((e) => log(`freeze clues: ${e.message}`))
        .finally(() => { busy = null; looking = null; });
    return busy;
}

function idle() { return busy || Promise.resolve(); }

// Is this stop being checked right now? 'yes' once a check has really been made, 'starting' before that, else 'no'.
function checking(runId, stopAt) {
    if (!looking || looking.runId !== runId || looking.stopAt !== stopAt) return 'no';
    return looking.checked ? 'yes' : 'starting';
}

// Was the look at this run refused by Windows, with nothing seen at all? See why then says so.
function refused(raw) {
    const caps = ((raw && load(raw.id)) || {}).captures || [];
    return caps.some((c) => c.refused) && !caps.some((c) => c.checks && c.checks.length);
}

// The clues for a froze run (lib/freeze-clues/analyse.js), or null when nothing was captured. raw: the run as read from
// its file (lib/run-files.js); ctx: lib/app-state.js context(). The capture of the run's last real stop wins; else a
// later one; never an earlier stop's, which the game got over.
function forRun(raw, ctx = {}) {
    if (!raw) return null;
    const store = load(raw.id);
    if (!store || !store.captures || !store.captures.length) return null;
    const stops = (raw.stops || []).filter((s) => !s.minimised && !s.loading);
    const stop = stops[stops.length - 1] || null;
    const withChecks = store.captures.filter((c) => c.checks && c.checks.length);
    const cap = stop
        ? withChecks.find((c) => c.stopAt === stop.at) || withChecks.filter((c) => c.stopAt > stop.at).pop()
        : withChecks[withChecks.length - 1];
    if (!cap) return null;
    const capStop = (raw.stops || []).find((s) => s.at === cap.stopAt) || null;
    const time = cap.startedAt || (stop ? stop.at : raw.start);
    const filesToMods = require('../evidence/files-to-mods');
    const evidence = require('../evidence');
    const owner = filesToMods.ownersAt(raw.start || time, { entries: ctx.entries || [], picture: ctx.picture || null });
    const changes = evidence.changesSinceGood({ time, runStart: raw.start }, ctx.runs || [], ctx.entries || []);
    return require('./analyse').analyse(cap, { owner, stop: capStop, pid: raw.pid, changes });
}

module.exports = { watch, pcAt, refused, checking, due, capture, load, forRun, openStop, parseLines, readerPath, idle, CHECKS, EVERY_MS, MAX_MS, TIME_LIMIT_MS };
