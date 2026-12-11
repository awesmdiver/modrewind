'use strict';
// Runs the native dump reader (helper/dump-reader, built to helper/bin/modrewind-dump-reader.exe) on one Windows crash
// dump and returns its JSON. A time limit here and a memory limit inside the reader; the answer is kept in the app's
// data folder by the dump's name, size and time, so each dump is read once. Windows keeps only the newest few dumps:
// after it deletes one, the kept answer is all there is, and it is still used.
//
// A small dump has no unwind tables, so a walk stops at a module whose file has changed since: a runtime swapper puts
// the game's own exe back as soon as it closes, and mods get updated. So while a game runs, the reader keeps the unwind
// tables (never code) of every file the game loaded (watch), and reads a dump with them. A dump read before they
// were there is read again once they are.
// MODREWIND_DUMP_READER points at another build of the reader (tests, development).

const fs = require('fs');
const path = require('path');
const runHidden = require('../run-hidden');
const runtimeArgument = require('./runtime-argument');
const functionNames = require('./function-names');
const { dataPath, writeJsonAtomic, readJson, listStores } = require('../data-dir');

const TIME_LIMIT_MS = 60 * 1000;
const MEMORY_MB = 768;
const SAME_DUMP_MS = 5 * 60 * 1000; // further apart than this, two dumps of one name are two crashes
const FORMAT = 4;// the reader's "reader": an older answer is read again while its dump is still there
const AGAIN_MS = 90 * 1000; // a second look at a running game, for what it loaded after the first
const TABLES_KEPT_MS = 60 * 24 * 3600 * 1000; // tables of a build no game has loaded for this long are removed

function readerPath() {
    if (process.env.MODREWIND_DUMP_READER) return process.env.MODREWIND_DUMP_READER;
    return path.join(__dirname, '..', '..', 'helper', 'bin', 'modrewind-dump-reader.exe');
}

const tablesDir = () => dataPath('evidence', 'unwind');
// As helper/dump-reader/tables.h names them: the build's header timestamp and image size.
const tableFile = (m) => path.join(tablesDir(), `${(m.timestamp >>> 0).toString(16).toUpperCase().padStart(8, '0')}-${(m.size >>> 0).toString(16).toUpperCase()}.unwind`);

function cacheFile(file, st) {
    const safe = path.basename(file).replace(/[^A-Za-z0-9._-]/g, '_');
    return dataPath('evidence', 'dumps', `${safe}-${st.size}-${Math.round(st.mtimeMs)}.json`);
}

// The kept answers, one per dump read: { name (the dump's file name), time (the dump's), path (the answer) }.
function kept() {
    const names = listStores('evidence', 'dumps').map((s) => s.name);
    const out = [];
    for (const n of names) {
        const m = /^(.+)-(\d+)-(\d+)\.json$/.exec(n);
        if (m) out.push({ name: m[1], time: Number(m[3]), path: dataPath('evidence', 'dumps', n) });
    }
    return out;
}

// Runs the reader with these arguments; its JSON, or null when it gave none.
async function run(args) {
    const r = await runHidden.execFile(readerPath(), args, { timeout: TIME_LIMIT_MS, maxBuffer: 32 * 1024 * 1024 });
    try { return JSON.parse(r.stdout.trim()); } catch { return r.ok ? { ok: false, error: 'the dump reader gave no answer' } : null; }
}

// A copy of the game's exe lying beside it (a downgrade's or a swapper's backup) can be the build that crashed. Looks
// in the game folder and the folders in it, by name; the reader only ever uses one whose header matches.
function gameCopies(exe) {
    const dir = path.dirname(exe);
    const out = [];
    const look = (folder, deeper) => {
        let list = [];
        try { list = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
        for (const e of list) {
            const full = path.join(folder, e.name);
            if (e.isDirectory()) { if (deeper && e.name.toLowerCase() !== 'data') look(full, false); }
            else if (/skyrim(se|vr)/i.test(e.name) && /\.(exe|bak|old|orig|backup)$/i.test(e.name) && full.toLowerCase() !== exe.toLowerCase()) out.push(full);
        }
    };
    look(dir, true);
    return out.slice(0, 12);
}

async function walk(file) {
    const args = [file, '--memory-mb', String(MEMORY_MB), '--tables', tablesDir()];
    const out = await run(args);
    const game = ((out && out.missing) || []).find((m) => /^skyrim(se|vr)\.exe$/i.test(m.name));
    const copies = game ? gameCopies(game.path) : [];
    if (!copies.length) return out;
    await run([...copies.flatMap((c) => ['--keep', c]), '--tables', tablesDir()]);
    return fs.existsSync(tableFile(game)) ? (await run(args)) || out : out;
}

// The mod functions' own names (function-names.js): read once and kept with the answer, while the mod's file is still the
// build the dump loaded.
function named(hit, file) {
    if (!hit || !hit.ok || hit.namesVersion === functionNames.VERSION) return hit;
    hit.functions = functionNames.find(hit);
    hit.namesVersion = functionNames.VERSION;
    writeJsonAtomic(file, hit);
    return hit;
}

const better = (hit) => hit.reader !== FORMAT || (hit.missing || []).some((m) => fs.existsSync(tableFile(m)));

// time: the dump's own time. Windows can reuse a process id, so a file of this name written at another time is another
// crash's: then, as when the file is gone, only a kept answer from that time is used.
async function read(file, { useCache = true, time = null } = {}) {
    let st = null;
    try { st = fs.statSync(file); } catch { /* gone */ }
    if (!st || (time !== null && Math.abs(st.mtimeMs - time) > SAME_DUMP_MS)) {
        const name = path.basename(file).toLowerCase();
        const same = kept().filter((k) => k.name.toLowerCase() === name && (time === null || Math.abs(k.time - time) <= SAME_DUMP_MS))
            .sort((a, b) => (time === null ? b.time - a.time : Math.abs(a.time - time) - Math.abs(b.time - time)));
        const hit = useCache && same.length ? readJson(same[0].path, null) : null;
        return named(hit, same.length ? same[0].path : null) || { ok: false, error: 'the dump is gone' };
    }
    const cached = cacheFile(file, st);
    const hit = useCache ? readJson(cached, null) : null;
    const haveReader = fs.existsSync(readerPath());
    if (hit && !(haveReader && better(hit))) return named(hit, cached);
    if (!haveReader) return { ok: false, error: 'the dump reader is missing' };
    const out = (await walk(file)) || { ok: false, error: 'the dump reader stopped (time or memory limit, or a damaged dump)' };
    if (!out.ok) return hit || out;
    // Asked now, while the runtime's file is still the build that crashed (Windows updates replace it), and kept.
    out.runtimeArgument = runtimeArgument.find(out) || (hit && hit.runtimeArgument) || null;
    out.functions = { ...(hit && hit.functions), ...functionNames.find(out) };
    out.namesVersion = functionNames.VERSION;
    writeJsonAtomic(cached, out);
    return out;
}

function tidy(now = Date.now()) {
    let names = [];
    try { names = fs.readdirSync(tablesDir()); } catch { return; }
    for (const n of names) {
        const full = path.join(tablesDir(), n);
        try { if (now - fs.statSync(full).mtimeMs > TABLES_KEPT_MS) fs.unlinkSync(full); } catch { /* next time */ }
    }
}

// Keeps the tables of everything a running game loaded. The reader does it at Windows' background priority and only
// reads the game's list of loaded files.
async function keep(pid) {
    fs.mkdirSync(tablesDir(), { recursive: true });
    const out = await run(['--keep-process', String(pid), '--tables', tablesDir()]);
    tidy();
    return out || { ok: false, error: 'the dump reader stopped' };
}

// Called on every refresh (lib/app-state.js): a running game is looked at when first seen and once more a little later.
const looked = new Map(); // run id -> { first, times }
let keeping = null;
function watch(runs, { log = () => {}, now = Date.now(), keeper = keep } = {}) {
    const live = [...runs].reverse().find((r) => r.pid && r.judgement && r.judgement.result === 'running');
    if (!live || keeping || !fs.existsSync(readerPath())) return keeping;
    const seen = looked.get(live.id) || { first: now, times: 0 };
    if (seen.times >= 2 || (seen.times === 1 && now - seen.first < AGAIN_MS)) return null;
    looked.set(live.id, { first: seen.first, times: seen.times + 1 });
    keeping = keeper(live.pid)
        .then((r) => { if (!r.ok) log(`unwind tables not kept: ${r.error}`); })
        .catch((e) => log(`unwind tables not kept: ${e.message}`))
        .finally(() => { keeping = null; });
    return keeping;
}

module.exports = { read, kept, keep, watch, tablesDir, tableFile, gameCopies, readerPath, TIME_LIMIT_MS, MEMORY_MB, SAME_DUMP_MS };
