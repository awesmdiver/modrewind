'use strict';
// Reads the run files the ModRewind SKSE plugin writes (TECHNICAL.md, "Run recorder"; schema 1) and sums each one up.
// The plugin judges nothing; neither does this file: it only says what the file shows. lib/run-result.js decides.
//
// Reading rule (TECHNICAL.md): a line counts only if it ends with a newline and parses as a JSON object; any other line
// is skipped, anywhere in the file. The first line must be run_started with a schema this app knows (1); a file with a
// newer schema is listed as unreadable, never guessed at.

const fs = require('fs');
const path = require('path');
const stuckLoad = require('./stuck-load');
const stages = require('./run-stage');

const KNOWN_SCHEMA = 1;
// file -> { size, mtimeMs, ino, summary, lines, offset, tail }. lines (parsed), offset (bytes read, up to a newline) and
// tail (the last of those bytes) are kept for a file being written, so each heartbeat costs only its own line: the run file of a long session is large.
const cache = new Map();
const BEING_WRITTEN_MS = 10 * 60000;
const TAIL = 64;

function completeLines(text) {
    const out = [];
    let start = 0;
    for (;;) {
        const nl = text.indexOf('\n', start);
        if (nl < 0) break; // no newline: a torn last line
        let line = text.slice(start, nl);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        start = nl + 1;
        if (!line.startsWith('{') || !line.endsWith('}')) continue;
        try {
            const obj = JSON.parse(line);
            if (obj && typeof obj === 'object' && typeof obj.event === 'string') out.push(obj);
        } catch { /* skipped */ }
    }
    return out;
}

const ms = (t) => { const v = Date.parse(t); return Number.isFinite(v) ? v : null; };

function summarise(lines, file, stat) {
    const first = lines[0];
    const id = path.basename(file).replace(/\.jsonl$/i, '');
    const s = {
        id,
        file,
        readable: !!first && first.event === 'run_started' && first.schema === KNOWN_SCHEMA,
        schema: first ? first.schema : null,
        pid: first && Number.isInteger(first.pid) ? first.pid : null,
        start: first ? ms(first.t) : null,
        end: null,
        lastWrite: stat ? stat.mtimeMs : null,
        gameVersion: first ? first.game_version || null : null,
        runtime: first ? first.runtime || null : null,
        gamePath: first ? first.game_path || null : null,
        pluginVersion: first && typeof first.plugin_version === 'string' ? first.plugin_version : null,
        heartbeatS: first && Number.isFinite(first.heartbeat_s) ? first.heartbeat_s : null,
        mainMenu: false,
        mainMenuAt: null, // when it was first reached
        newGameAt: null, // when the last new game started and the last save finished loading
        saveLoadedAt: null,
        newGame: false,
        saveLoaded: false,
        saveMade: false,
        quitStarted: false,
        cleanQuit: false,
        processExit: false,
        stops: [],
        slowLoads: 0,
        stutters: [],
        loadingOpen: false,
        loads: [], // finished loading screens: { kind: 'startup' | 'game', quietMs, ms }
        openLoad: null, // the loading screen still up: { kind, at, played, beats: [{ t, quietMs, minimised, background }] }
        stage: 'starting', // lib/run-stage.js
        doing: 'starting up',
        loadTimes: null, // plugin 1.2.0: everything timed up to the main menu, the slowest of it
        slowItems: [], // plugin files and mods that took unusually long: { kind, name, ms, message }
        gameLoads: [], // new games and save loads that finished: { kind: 'new_game' | 'save', ms }
        events: lines.length,
    };
    if (!s.readable) return s;
    const stage = stages.tracker();
    let lastStop = null;
    for (const l of lines) {
        const t = ms(l.t);
        if (t !== null) s.end = t;
        const finished = stage.line(l, t, s.loadingOpen);
        if (finished) s.gameLoads.push(finished);
        switch (l.event) {
        case 'main_menu': s.mainMenu = true; s.mainMenuAt = s.mainMenuAt || t; break;
        case 'new_game': s.newGame = true; s.newGameAt = t; break;
        case 'save_loaded':
            if (l.ok !== false) { s.saveLoaded = true; s.saveLoadedAt = t; }
            break;
        case 'save_made':
            s.saveMade = true;
            if (s.openLoad) s.openLoad.played = true;
            break;
        case 'loading_started':
            s.loadingOpen = true;
            // The plugin writes this only when no loading screen was up, so a second one means an end line was lost.
            s.openLoad = { kind: s.mainMenu ? 'game' : 'startup', at: t, played: false, beats: [] };
            break;
        case 'loading_ended':
            s.loadingOpen = false;
            if (s.openLoad) {
                const up = Number.isFinite(l.duration_ms) ? l.duration_ms : t !== null && s.openLoad.at !== null ? t - s.openLoad.at : 0;
                s.loads.push({ kind: s.openLoad.kind, quietMs: s.openLoad.beats.reduce((m, b) => Math.max(m, b.quietMs), 0), ms: up });
            }
            s.openLoad = null;
            break;
        case 'stopped':
            lastStop = { at: ms(l.stopped_at) ?? t, sinceMovedMs: l.since_moved_ms ?? null, minimised: l.minimised === true, background: l.background === true, loading: l.loading === true, endedMs: null, stage: stage.now(), busy: stages.busyOn(l) };
            if (stuckLoad.atLoadStart(lastStop.at, stage.began())) lastStop.loadStart = true;
            s.stops.push(lastStop);
            break;
        case 'moving_again':
            if (lastStop && lastStop.endedMs === null) lastStop.endedMs = l.stop_ms ?? null;
            break;
        case 'slow_load': s.slowLoads++; break;
        case 'heartbeat':
            if (s.openLoad && t !== null && Number.isFinite(l.since_moved_ms)) s.openLoad.beats.push({ t, quietMs: l.since_moved_ms, minimised: l.minimised === true, background: l.background === true, busy: stages.busyOn(l) });
            break;
        case 'stutter': {
            // Plugin 1.1.0: stuck for at least StutterMs, then moving again (never on a loading screen). `also` counts
            // the others in the same 5 s, which the plugin did not write on their own.
            const len = Number(l.stutter_ms);
            if (!Number.isFinite(len) || len <= 0) break;
            s.stutters.push({ at: ms(l.ended_at) ?? t, ms: len, also: Number.isInteger(l.also) && l.also > 0 ? l.also : 0, minimised: l.minimised === true, background: l.background === true });
            break;
        }
        case 'quit_started': s.quitStarted = true; break;
        case 'load_times': s.loadTimes = stages.loadTimes(l); break;
        case 'slow_item':
            if (typeof l.name === 'string' && Number.isFinite(l.ms)) s.slowItems.push({ kind: l.kind === 'mod' ? 'mod' : 'file', name: l.name, ms: l.ms, message: l.message || null });
            break;
        case 'clean_quit': s.cleanQuit = true; break;
        case 'process_exit': s.processExit = true; break;
        default: break;
        }
    }
    s.stage = stage.now();
    s.doing = stages.doing(s.stage, s.loadingOpen);
    return s;
}

function readRunFile(file) {
    let stat;
    try { stat = fs.statSync(file); } catch { return null; }
    const hit = cache.get(file);
    if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return withBusy(hit, stat);
    // The plugin only ever adds to a run file: the same file, longer, is read from where the last whole line ended,
    // after a look that what stood before there still does.
    let grew = !!(hit && hit.lines && hit.ino === stat.ino && stat.size > hit.size);
    let from = grew ? hit.offset : 0;
    let bytes;
    try {
        if (grew) {
            const more = readFrom(file, from - hit.tail.length, stat.size - from + hit.tail.length);
            grew = more.subarray(0, hit.tail.length).equals(hit.tail);
            bytes = more.subarray(hit.tail.length);
        }
        if (!grew) { from = 0; bytes = fs.readFileSync(file); }
    } catch { return null; }
    const end = bytes.lastIndexOf(10) + 1;
    const added = completeLines(bytes.toString('utf8', 0, end));
    const lines = grew ? hit.lines.concat(added) : added;
    const summary = summarise(lines, file, stat);
    const keep = Date.now() - stat.mtimeMs < BEING_WRITTEN_MS;
    const tail = end ? Buffer.from(bytes.subarray(Math.max(0, end - TAIL), end)) : (grew ? hit.tail : Buffer.alloc(0));
    const entry = { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino, summary, lines: keep ? lines : null, offset: from + end, tail };
    cache.set(file, entry);
    return withBusy(entry, stat);
}

// What was being loaded at the last (the plugin's <run>.now file, which changes without the run file changing): read
// each time while the run may be going on, once after that.
function withBusy(entry, stat) {
    const going = Date.now() - stat.mtimeMs < BEING_WRITTEN_MS;
    if (entry.final) return entry.final;
    const s = entry.summary;
    const busy = s.readable && !s.cleanQuit && !s.processExit ? stages.nowFile(s.file.replace(/\.jsonl$/i, '.now')) : null;
    const out = { ...s, busy };
    if (!going) entry.final = out;
    return out;
}

function readFrom(file, position, length) {
    const buffer = Buffer.alloc(length);
    const fd = fs.openSync(file, 'r');
    try { return buffer.subarray(0, fs.readSync(fd, buffer, 0, length, position)); } finally { fs.closeSync(fd); }
}

// A run whose diary is only in the database now (lib/diaries.js): the same summary, from the same text.
const kept = new Map(); // stored diary id -> summary
function storedRun(row) {
    let s = kept.get(row.id);
    if (!s) {
        const got = require('./diaries').body(row.id);
        if (!got) return null;
        const summary = summarise(completeLines(got.text), path.join(row.folder, row.name), { size: row.size, mtimeMs: row.mtime });
        const busy = summary.readable && !summary.cleanQuit && !summary.processExit ? stages.nowText(got.now) : null;
        s = { ...summary, busy };
        kept.set(row.id, s);
    }
    return { ...s };
}

// Every run in the given folders, oldest first: the files there, and the stored ones whose file has gone.
function readRuns(folders) {
    const runs = [];
    const seen = new Set();
    const keyOf = (dir, name) => `${path.resolve(dir).toLowerCase()}|${name.toLowerCase()}`;
    for (const dir of folders) {
        let names;
        try { names = fs.readdirSync(dir); } catch { continue; }
        for (const n of names) {
            if (!/^run-.*\.jsonl$/i.test(n)) continue;
            const r = readRunFile(path.join(dir, n));
            if (!r) continue;
            seen.add(keyOf(dir, n));
            if (r.start !== null) runs.push(r);
        }
    }
    for (const row of require('./diaries').stored(folders)) {
        if (seen.has(keyOf(row.folder, row.name))) continue;
        const r = storedRun(row);
        if (r && r.start !== null) runs.push(r);
    }
    return stuckLoad.apply(stages.onePerGame(runs.sort((a, b) => a.start - b.start)));
}

module.exports = { readRuns, readRunFile, completeLines, summarise, KNOWN_SCHEMA };
