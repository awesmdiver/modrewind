'use strict';
// Crash Logger's own freeze records, read only: threaddump-*.log (its hotkey, Ctrl+Shift+F12) and freezedump-*.log
// (written by itself when the main thread stops responding, 1.28.0 and later), beside its crash reports. The shapes are
// taken from its source (alandtse/CrashLoggerSSE at 7380e4d: ThreadDump.cpp, FreezeWatchdog.cpp, CommonHeader.cpp,
// Analysis.cpp; GPL-3.0 with exceptions). None of its code is used.
//
// The main thread's stack goes through the same rules as our own freeze checks (analyse.js), one record being one
// check. After its first line a thread's list is the code addresses Crash Logger found on that thread's stack, so an
// entry can be left over from earlier: a clue, never proof.
//
// Which thread is the main one:
//   an automatic record says so ("the main thread (id N)");
//   a hotkey record does not, so the id our own look (or an automatic record) saw in the same run is used. Without
//   either it is not known (the order threads are listed in does not say), and the record gives no clues.

const fs = require('fs');
const path = require('path');
const paths = require('../paths');
const crashReport = require('../evidence/crash-report');
const kinds = require('../evidence/module-kinds');
const { analyse } = require('./analyse');

const FILE = /^(threaddump|freezedump)-.*\.log$/i;
const MAX_BYTES = 32 * 1024 * 1024;
const EARLY_MS = 2000;              // clock slack between the game plugin's times and the file's
const FIRST_AUTOMATIC = [1, 28];    // the first version that records a freeze on its own

function parse(text) {
    const out = { readable: false, trigger: null, time: null, logger: null, mainThreadId: null, context: [], threads: [] };
    if (typeof text !== 'string') return out;
    let thread = null;
    let inStack = false;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/\s+$/, '');
        const head = /^===== THREAD (\d+) \(ID: (\d+)\)/.exec(line);
        if (head) {
            thread = { index: Number(head[1]), id: Number(head[2]), frames: [] };
            out.threads.push(thread);
            inStack = false;
            continue;
        }
        if (!thread) {
            let m;
            if ((m = /^THREAD DUMP \((.*)\)$/.exec(line))) out.trigger = m[1];
            else if ((m = /^TIME:\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(line))) out.time = m[1];
            else if ((m = /^(CrashLogger\S*) v?(\d[0-9.-]*)/i.exec(line))) out.logger = `${m[1]} ${m[2]}`;
            else if ((m = /^FREEZE DUMP \(.*the main thread \(id (\d+)\)/.exec(line))) { out.mainThreadId = Number(m[1]) || null; out.context.push(line); }
            else if (/^(Game window in foreground|Loading:|Process CPU while stalled|Main thread CPU while stalled|Threshold applied):?/.test(line)) out.context.push(line);
            continue;
        }
        if (/^\tCALLSTACK:$/.test(line)) { inStack = true; continue; }
        if (!inStack) continue;
        const f = /^\t\[\s*\d+\s*\]\s*0x[0-9A-Fa-f]+(?:\s+(.+?\.(?:dll|exe|asi))\+(?:0x)?([0-9A-Fa-f]+))?/i.exec(line);
        if (!f) { if (!line) inStack = false; continue; }
        if (!f[1]) continue;
        thread.frames.push({ module: f[1].trim(), offset: `0x${f[2].replace(/^0+(?=.)/, '').toUpperCase()}`, fn: crashReport.functionName(line) });
    }
    out.readable = !!(out.trigger && out.threads.length);
    return out;
}

function mainThreadOf(record, knownId = null) {
    const byId = (id) => (id ? record.threads.find((t) => t.id === id && t.frames.length) || null : null);
    return byId(record.mainThreadId || knownId);
}

// When the picture stopped for the freeze See why is about, or null.
function frozeAt(raw) {
    const stops = ((raw && raw.stops) || []).filter((s) => !s.minimised && !s.loading);
    const stop = stops[stops.length - 1];
    return stop ? stop.at : null; // a stop's `at` is its last move (lib/run-files.js, lib/stuck-load.js)
}

// Of the reports listed for a run (other-reports.js), drops a record made before the freeze began (a hotkey press
// while the game was fine).
function duringFreeze(raw, reports) {
    const from = frozeAt(raw);
    return (reports || []).filter((r) => r.source !== 'crashlogger' || from === null || r.time >= from - EARLY_MS);
}

function readText(file) {
    try {
        if (fs.statSync(file).size > MAX_BYTES) return null;
        return fs.readFileSync(file, 'utf8');
    } catch { return null; }
}

// records: [{ file, time, parsed }]. -> analyse()'s answer over the records' main threads, plus what Technical details
// uses; null when none of them shows a main thread.
function analyseRecords(records, { owner, pid, changes = () => [], knownMainId = null } = {}) {
    const known = knownMainId || (records.map((r) => r.parsed.mainThreadId).find(Boolean) ?? null);
    const used = [];
    const checks = [];
    for (const r of records) {
        const main = mainThreadOf(r.parsed, known);
        if (!main) continue;
        const frames = main.frames.filter((f) => !kinds.isOurs(f.module));
        // A record holds no file paths, and a Windows file missing from our short list must not read as a mod's.
        const modules = [...new Set(frames.map((f) => f.module))].map((n) => ({ name: n, path: kinds.systemPath(n) })).filter((m) => m.path);
        checks.push({ i: checks.length, t: r.time, mainChain: null, cycles: [], modules, stacks: [{ tid: main.id, role: 'main', walk: [], scan: frames }] });
        used.push({ ...r, frames });
    }
    if (!checks.length) return null;
    const a = analyse({ startedAt: used[0].time, checks }, { owner, pid, changes });
    // The module each record's thread was really in (its first line), and the function names.
    const tops = used.map((u) => (u.frames[0] ? u.frames[0].module.toLowerCase() : ''));
    const fns = new Map();
    for (const f of used[0].frames) if (f.fn && !fns.has(`${f.module}+${f.offset}`)) fns.set(`${f.module}+${f.offset}`, f.fn);
    for (const s of a.suspects) s.onTop = tops.filter((m) => m === s.module.toLowerCase()).length;
    for (const e of a.mainStack) {
        const fn = fns.get(`${e.module}+${e.offsets[0]}`);
        if (fn) e.fn = fn;
    }
    a.files = used.map((u) => ({ file: u.file, time: u.time, automatic: !!u.parsed.mainThreadId }));
    a.context = (used.find((u) => u.parsed.context.length) || used[0]).parsed.context;
    return a;
}

// For one froze run. reports: duringFreeze()'s list; raw: lib/run-files.js; ctx: lib/app-state.js context().
function forRun(raw, ctx = {}, reports = []) {
    const mine = (reports || []).filter((r) => r.source === 'crashlogger');
    if (!raw || !mine.length) return null;
    const records = [];
    for (const r of mine) {
        const parsed = parse(readText(path.join(r.dir, r.file)));
        if (parsed.readable) records.push({ file: r.file, time: r.time, parsed });
    }
    if (!records.length) return null;
    const own = require('./index').load(raw.id);
    const knownMainId = ((own && own.captures) || []).map((c) => c.start && c.start.mainThread).find(Boolean) || null;
    const filesToMods = require('../evidence/files-to-mods');
    const evidence = require('../evidence');
    const time = records[0].time;
    // The files the game loaded are the ones deployed when it started.
    const owner = filesToMods.ownersAt(raw.start || time, { entries: ctx.entries || [], picture: ctx.picture || null });
    const changes = evidence.changesSinceGood({ time, runStart: raw.start }, ctx.runs || [], ctx.entries || []);
    return analyseRecords(records, { owner, pid: raw.pid, changes, knownMainId });
}

// The player's Crash Logger version, from its own CrashLogger.log (rewritten each time the game starts), or null when
// there is none written since `since`.
function loggerVersion({ since = 0, folders = paths.crashReportFolders() } = {}) {
    let newest = null;
    for (const dir of folders) {
        const file = path.join(dir, 'CrashLogger.log');
        try {
            const st = fs.statSync(file);
            if (st.mtimeMs >= since && (!newest || st.mtimeMs > newest.mtimeMs)) newest = { file, mtimeMs: st.mtimeMs };
        } catch { /* not here */ }
    }
    if (!newest) return null;
    let head = '';
    try {
        const fd = fs.openSync(newest.file, 'r');
        try {
            const buf = Buffer.alloc(4096);
            head = buf.subarray(0, fs.readSync(fd, buf, 0, 4096, 0)).toString('utf8');
        } finally { fs.closeSync(fd); }
    } catch { return null; }
    const m = /CrashLogger\S* v(\d+)[-.](\d+)[-.](\d+)/i.exec(head);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// The version as words when it is too old to record a freeze on its own, else null.
function olderVersion(raw, opts = {}) {
    const v = loggerVersion({ since: raw && Number.isFinite(raw.start) ? raw.start - 60 * 1000 : 0, ...opts });
    if (!v) return null;
    const older = v[0] < FIRST_AUTOMATIC[0] || (v[0] === FIRST_AUTOMATIC[0] && v[1] < FIRST_AUTOMATIC[1]);
    return older ? v.join('.') : null;
}

module.exports = { parse, mainThreadOf, analyseRecords, forRun, duringFreeze, frozeAt, loggerVersion, olderVersion, FILE };
