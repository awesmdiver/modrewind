'use strict';
// What else was busy on the PC when the game stuttered.
//
// The game plugin (1.1.0) writes a `stutter` line when Skyrim's main thread was stuck for a second or more and then moved
// on (lib/run-files.js keeps them as run.stutters). It can't see other programs, and should not try from inside the
// game. So while a run is live, this app starts its small helper (helper/pc-watch, modrewind-pc-watch.exe): every 5 s it
// prints the busiest programs (name and share of the whole processor) and the free memory, and the last minute or so is
// kept here. When a stutter line shows up, the sample that covers it is saved with the run:
//   data/stutter-busy/<run id>.json  { "<stutter end, unix ms>": { t, cpu, memFreeMB, memTotalMB, top: [{name, app, pct}] } }
//
//   * Only while a run is live; the helper is stopped when none is, and ends on its own when this app ends.
//   * Light: one system call per sample, no handles to other programs, below-normal priority (TECHNICAL.md has the
//     measured cost). It never pops a window.
//   * The app not running while playing is fine: the stutter is shown without the "busy" part, and See why says what is
//     missing (lib/watched.js).
// Each sample also has the 5 programs using the most memory (topMem: [{name, app, mb}]), the game's own memory (gameMB)
// and its graphics card's (gpu: { usedMB, totalMB, gameMB }, absent when Windows can't say). app is the application the
// file belongs to (lib/program-names.js), absent when unknown.
// Also in each sample, each left out when Windows can't say (never a zero for unknown): commit (Windows' committed
// memory and its limit), pageFile, game (processor share, committed memory, handles, threads), gpuLoad, gpuCard
// (temperature, power, why it holds back) and drives (free space, how busy). Once per game the helper says what the PC
// is: Windows' version and each graphics card's driver.
// When a live run ends badly (a crash, a freeze, anything but a good or normal close), the last two samples taken while
// the game was still there are saved for See why's "What else was running" (lib/see-why.js), with every kept sample's
// numbers (history, about the last minute, so a climb shows), what the PC is and which drive is what:
//   data/crash-busy/<run id>.json  { samples: [<the one before>, <nearest the end>], history: [...], pc, roles }
// A freeze's record gets the same, as it stood when the game was looked at (lib/freeze-clues).
// MODREWIND_PC_WATCH points at another build of the helper; MODREWIND_NO_PC_WATCH=1 turns it off (the tests set it).

const fs = require('fs');
const path = require('path');
const runHidden = require('./run-hidden');
const programNames = require('./program-names');
const { dataPath, writeJsonAtomic, readJson, readJsonCached } = require('./data-dir');

const EVERY_MS = 5000;
const KEEP = 14; // a little over a minute of samples
const TOP = 5;
const QUICK_END_MS = 30000; // a watcher that ends on its own this soon is not working
const QUICK_ENDS = 3; // that many in a row for one game: left alone until the next

let child = null;
let childFor = null; // the game's pid the helper leaves out
let partial = '';
const samples = [];
let pcInfo = null; // what the helper said the PC is
let roles = null; // { "E:": ["game", "mods"] }
let quickEnds = 0;
let quickFor = null; // the game's pid they were counted for

function helperPath() {
    if (process.env.MODREWIND_PC_WATCH) return process.env.MODREWIND_PC_WATCH;
    return path.join(__dirname, '..', 'helper', 'bin', 'modrewind-pc-watch.exe');
}

const safeId = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, '_');
const storeFile = (runId) => dataPath('stutter-busy', `${safeId(runId)}.json`);
function load(runId) { const s = readJsonCached(storeFile(runId), null); return s && typeof s === 'object' && !Array.isArray(s) ? s : null; }

// One line from the helper, or null when it is not a usable sample.
function parseLine(text) {
    const t = String(text || '').trim();
    if (!t.startsWith('{')) return null;
    let o;
    try { o = JSON.parse(t); } catch { return null; }
    if (!o || !Number.isFinite(o.t) || !Array.isArray(o.top)) return null;
    const program = (p) => { const app = programNames.appFor(p); return app ? { name: p.name, app } : { name: p.name }; };
    const top = o.top
        .filter((p) => p && typeof p.name === 'string' && p.name && Number.isFinite(p.pct))
        .map((p) => ({ ...program(p), pct: Math.round(p.pct * 10) / 10 }));
    // An older helper sends no topMem: an empty list.
    const topMem = (Array.isArray(o.topMem) ? o.topMem : [])
        .filter((p) => p && typeof p.name === 'string' && p.name && Number.isFinite(p.mb))
        .map((p) => ({ ...program(p), mb: Math.round(p.mb) }));
    const num = (v) => (Number.isFinite(v) ? v : null);
    const out = { t: o.t, cpu: num(o.cpu), memFreeMB: num(o.memFreeMB), memTotalMB: num(o.memTotalMB), top, topMem, gameMB: num(o.gameMB), selfCpuMs: num(o.selfCpuMs) };
    const g = o.gpu;
    if (g && g.usedMB > 0 && g.totalMB > 0 && g.gameMB > 0) out.gpu = { usedMB: g.usedMB, totalMB: g.totalMB, gameMB: g.gameMB };
    Object.assign(out, readings(o));
    return out;
}

// The rest of a sample's readings, each only when its numbers are there.
function readings(o) {
    const out = {};
    const numbers = (from, keys) => {
        const kept = {};
        for (const k of keys) if (from && Number.isFinite(from[k]) && from[k] >= 0) kept[k] = from[k];
        return Object.keys(kept).length ? kept : null;
    };
    const add = (key, value) => { if (value) out[key] = value; };
    add('commit', o.commit && o.commit.limitMB > 0 ? numbers(o.commit, ['usedMB', 'limitMB']) : null);
    add('pageFile', numbers(o.pageFile, ['usedMB', 'sizeMB']));
    add('game', numbers(o.game, ['cpu', 'commitMB', 'handles', 'threads']));
    add('gpuLoad', numbers(o.gpuLoad, ['card', 'game']));
    const card = numbers(o.gpuCard, ['tempC', 'powerW', 'powerLimitW']) || {};
    if (o.gpuCard && Array.isArray(o.gpuCard.heldBackBy)) card.heldBackBy = o.gpuCard.heldBackBy.filter((x) => typeof x === 'string').slice(0, 5);
    add('gpuCard', Object.keys(card).length ? card : null);
    const drives = (Array.isArray(o.drives) ? o.drives : [])
        .filter((d) => d && /^[A-Z]:$/.test(d.drive) && d.totalMB > 0 && d.freeMB >= 0)
        .map((d) => ({ drive: d.drive, freeMB: d.freeMB, totalMB: d.totalMB, ...(Number.isFinite(d.busyPct) ? { busyPct: d.busyPct } : {}) }));
    add('drives', drives.length ? drives : null);
    return out;
}

// The helper's one line about the PC itself, or null when the line is something else.
function parsePc(text) {
    let o;
    try { o = JSON.parse(String(text || '').trim()); } catch { return null; }
    return o && o.pc && typeof o.pc === 'object' ? o.pc : null;
}

// ---------------------------------------------------------------- which drives

const letterOf = (p) => { const m = /^([A-Za-z]):/.exec(String(p || '')); return m ? `${m[1].toUpperCase()}:` : null; };

// Vortex writes where its mods are kept at the top of the deployment record in Data.
function stagingOf(gamePath) {
    let fd = null;
    try {
        fd = fs.openSync(path.join(path.dirname(gamePath), 'Data', 'vortex.deployment.json'), 'r');
        const head = Buffer.alloc(4096);
        const text = head.toString('utf8', 0, fs.readSync(fd, head, 0, head.length, 0));
        const m = /"stagingPath"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text);
        return m ? JSON.parse(m[1]) : null;
    } catch { return null; } finally { if (fd !== null) fs.closeSync(fd); }
}

// What each drive holds for this game: { "E:": ["game", "mods"] }. Mod Organizer 2's mods folder is not known here.
function driveRoles(gamePath) {
    const out = {};
    const add = (p, what) => { const d = letterOf(p); if (d) (out[d] = out[d] || []).push(what); };
    if (gamePath) { add(gamePath, 'game'); add(stagingOf(gamePath), 'mods'); }
    return out;
}

// roles, with the drives that hold a page file.
function rolesNow() {
    const out = {};
    for (const [d, list] of Object.entries(roles || {})) out[d] = [...list];
    for (const c of String((pcInfo && pcInfo.pageFileDrives) || '')) (out[`${c}:`] = out[`${c}:`] || []).push('page file');
    return out;
}

// One sample's numbers, without the program lists.
function numbersOf(s) {
    const { top, topMem, selfCpuMs, ...rest } = s;
    return rest;
}

// What is known right now, to keep with a freeze's record. null when nothing has been read.
function record() {
    const history = samples.filter((s) => s.gameMB !== null).map(numbersOf);
    return history.length ? { history, pc: pcInfo, roles: rolesNow() } : null;
}

// ---------------------------------------------------------------- at a crash

const crashFile = (runId) => dataPath('crash-busy', `${safeId(runId)}.json`);
const ENDED_WELL = new Set(['running', 'good', 'closed']);
const PENDING_MS = 10 * 60000; // a run still unjudged this long after it ended is let go

const lastLive = new Set();   // run ids live at the last look
const ended = new Map();      // run id -> { at, samples }: ended, waiting for its result

// The last two samples taken while the game was still there: the ones with its memory, or for an older helper (no
// gameMB) the ones up to the run's last line plus one interval. [] when none.
function endSamples(list, run) {
    let alive = list.filter((s) => s.gameMB !== null && s.gameMB !== undefined);
    if (!alive.length) {
        const end = run && (run.end || run.lastWrite);
        alive = Number.isFinite(end) ? list.filter((s) => s.t <= end + EVERY_MS) : [];
    }
    return alive.slice(-2).map((s) => ({ t: s.t, cpu: s.cpu, memFreeMB: s.memFreeMB, memTotalMB: s.memTotalMB, top: s.top, topMem: s.topMem || [], gameMB: s.gameMB ?? null, ...(s.gpu ? { gpu: s.gpu } : {}), ...(s.game ? { game: s.game } : {}) }));
}

// Every kept sample taken while the game was there, numbers only.
function historyOf(list, run) {
    const end = run && (run.end || run.lastWrite);
    const withGame = list.filter((s) => s.gameMB !== null && s.gameMB !== undefined);
    return (withGame.length ? withGame : list.filter((s) => Number.isFinite(end) && s.t <= end + EVERY_MS)).map(numbersOf);
}

// Runs that were live at the last look and are not now: their last samples are held until their result is known.
// Runs whose result is in: saved when it ended badly, let go otherwise.
function noteEnded(runs, liveIds, now = Date.now()) {
    const byId = new Map((runs || []).filter(Boolean).map((r) => [r.id, r]));
    for (const id of lastLive) {
        if (liveIds.has(id) || ended.has(id)) continue;
        const kept = endSamples(samples, byId.get(id));
        if (kept.length) ended.set(id, { at: now, samples: kept, history: historyOf(samples, byId.get(id)), pc: pcInfo, roles: rolesNow() });
    }
    lastLive.clear();
    for (const id of liveIds) lastLive.add(id);
    for (const [id, e] of ended) {
        const r = byId.get(id);
        const result = r && r.judgement ? r.judgement.result : null;
        if (result && result !== 'running' && !ENDED_WELL.has(result)) {
            writeJsonAtomic(crashFile(id), { samples: e.samples, history: e.history, pc: e.pc, roles: e.roles });
            ended.delete(id);
        } else if ((result && ENDED_WELL.has(result) && result !== 'running') || now - e.at > PENDING_MS) {
            ended.delete(id);
        }
    }
}

// A run's saved samples at its end ({ samples }), or null when ModRewind wasn't open then.
function atCrash(runId) {
    const s = readJson(crashFile(runId), null);
    return s && Array.isArray(s.samples) && s.samples.length ? s : null;
}

// The sample that covers a stutter best. Sample i covers the time since the sample before it (EVERY_MS for the first).
// Answers the sample, 'wait' when the samples don't reach the stutter's end yet, or null when they never will.
function pickSample(list, endMs, lengthMs, everyMs = EVERY_MS) {
    if (!list.length) return 'wait';
    const from = endMs - lengthMs;
    if (list[list.length - 1].t < endMs) return 'wait';
    let best = null;
    let bestOverlap = 0;
    for (let i = 0; i < list.length; i++) {
        const start = i > 0 ? list[i - 1].t : list[i].t - everyMs;
        const overlap = Math.min(list[i].t, endMs) - Math.max(start, from);
        if (overlap > bestOverlap) { best = list[i]; bestOverlap = overlap; }
    }
    return best;
}

function onData(chunk) {
    partial += chunk;
    let i;
    while ((i = partial.indexOf('\n')) >= 0) {
        const line = partial.slice(0, i);
        const s = parseLine(line);
        if (!s) pcInfo = parsePc(line) || pcInfo;
        partial = partial.slice(i + 1);
        if (s) { samples.push(s); while (samples.length > KEEP) samples.shift(); }
    }
}

function start(gamePid, log, gamePath = null) {
    const exe = helperPath();
    if (!fs.existsSync(exe)) return;
    if (quickFor !== (gamePid || 0)) { quickFor = gamePid || 0; quickEnds = 0; }
    if (quickEnds >= QUICK_ENDS) return;
    try {
        roles = driveRoles(gamePath);
        const drives = Object.keys(roles).map((d) => d[0]).join('');
        child = runHidden.spawn(exe, ['--parent', String(process.pid), '--every-ms', String(EVERY_MS), '--top', String(TOP), '--skip', String(gamePid || 0), ...(drives ? ['--drives', drives] : [])], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) {
        if (log) log(`pc watch: ${e.message}`);
        child = null;
        return;
    }
    childFor = gamePid || 0;
    partial = '';
    samples.length = 0;
    pcInfo = null;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', onData);
    const me = child;
    const startedAt = Date.now();
    const gone = () => {
        if (child !== me) return; // stop() ended it
        child = null;
        quickEnds = Date.now() - startedAt < QUICK_END_MS ? quickEnds + 1 : 0;
        if (quickEnds === QUICK_ENDS && log) log('pc watch: the watcher keeps stopping, so it is left alone until the next game');
    };
    child.on('exit', gone);
    child.on('error', gone);
}

function stop() {
    if (child) { try { child.kill(); } catch { /* already gone */ } }
    child = null;
    childFor = null;
    samples.length = 0;
}

// Saves the busy programs for each of a live run's stutters that has none yet.
function attach(run) {
    const list = (run.stutters || []).filter((s) => !s.minimised);
    if (!list.length) return;
    const have = { ...load(run.id) };
    let changed = false;
    for (const s of list) {
        const key = String(s.at);
        if (Object.prototype.hasOwnProperty.call(have, key)) continue;
        const pick = pickSample(samples, s.at, s.ms);
        if (pick === 'wait') continue;
        // null: older than what was kept (the app was opened mid-run). Noted, so it is not looked for again.
        have[key] = pick ? { t: pick.t, cpu: pick.cpu, memFreeMB: pick.memFreeMB, memTotalMB: pick.memTotalMB, top: pick.top } : null;
        changed = true;
    }
    if (changed) writeJsonAtomic(storeFile(run.id), have);
}

// From lib/app-state.js each refresh (5 s). runs carry .judgement (lib/run-result.js).
function watch(runs, { log } = {}) {
    if (process.env.MODREWIND_NO_PC_WATCH === '1') return;
    const live = (runs || []).filter((r) => r && r.judgement && r.judgement.result === 'running');
    const liveIds = new Set(live.map((r) => r.id));
    // Before stop() lets the samples go: a run that just ended gets its last stutters' samples, and keeps its last ones.
    for (const run of runs || []) {
        if (!run || !lastLive.has(run.id) || liveIds.has(run.id)) continue;
        try { attach(run); } catch (e) { if (log) log(`pc watch: ${e.message}`); }
    }
    try { noteEnded(runs, liveIds); } catch (e) { if (log) log(`pc watch: ${e.message}`); }
    if (!live.length) { stop(); return; }
    const pid = live[live.length - 1].pid || 0;
    if (child && childFor !== pid) stop();
    if (!child) start(pid, log, live[live.length - 1].gamePath);
    for (const run of live) {
        try { attach(run); } catch (e) { if (log) log(`pc watch: ${e.message}`); }
    }
}

// Every run's saved busy programs: { run id: store }. Only runs that have stutters are read.
function busyFor(runs) {
    const out = {};
    for (const r of runs || []) if (r && r.stutters && r.stutters.length) { const s = load(r.id); if (s) out[r.id] = s; }
    return out;
}

module.exports = { watch, stop, attach, busyFor, load, parseLine, parsePc, driveRoles, record, onData, pickSample, helperPath, samples, EVERY_MS, noteEnded, endSamples, atCrash };
