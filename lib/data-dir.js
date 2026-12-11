'use strict';
// Where ModRewind keeps its own data: <ModRewind>\data, beside server.js, installed or run from the source (an update
// leaves it alone). MODREWIND_DATA_DIR moves all of it (the tests point it at a scratch folder before any module loads,
// so no test reads or writes the real data). Never the working folder. helper/tray/main.cpp decides the same way.
//
// Most of what used to be small files is now in the database there (lib/db.js). The reading and writing functions below
// still take a path: a path that names one of those goes to the database (storeName), any other is a real file.

const path = require('path');
const fs = require('fs');
const db = require('./db');

const APP_ROOT = path.join(__dirname, '..');
const INSTALLED_MARKER = 'installed.marker';

function dataDir(appRoot = APP_ROOT) {
    return process.env.MODREWIND_DATA_DIR || path.join(appRoot, 'data');
}

function dataPath(...parts) {
    return path.join(dataDir(), ...parts);
}

function ensureDataDir() {
    fs.mkdirSync(dataDir(), { recursive: true });
}

// What lives in the database, by its path inside the data folder.
const STORES = /^((marks|run-signals|run-clues|native-plugins|plugin-version|turn-offs|freeze-notices|load-times)\.json|(undo|freeze-clues|stutter-busy|crash-busy|evidence\/dumps)\/[^/]+\.json|history\/[^/]+\.(json|jsonl)(\.before-\d+)?)$/;
const storeName = (relative) => {
    const name = String(relative).replace(/\\/g, '/');
    return STORES.test(name) ? name : null;
};
// -> the database's name for this path, or null for a real file.
function stored(file) {
    const rel = path.relative(dataDir(), file);
    return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? null : storeName(rel);
}

// Antivirus and OneDrive hold a file for a moment, and Windows then refuses the rename.
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);
const HELD_WAITS_MS = [20, 50, 100, 200, 400];

// Renames tmp over file, waiting out a short hold. When it can't, tmp is removed and the error thrown.
function replaceFile(tmp, file) {
    for (let i = 0; ; i++) {
        try {
            fs.renameSync(tmp, file);
            return;
        } catch (e) {
            if (!HELD.has(e.code) || i >= HELD_WAITS_MS.length) {
                try { fs.rmSync(tmp, { force: true }); } catch { /* held too */ }
                throw e;
            }
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, HELD_WAITS_MS[i]);
        }
    }
}

// Write a JSON file so a crash halfway never leaves half a file: write beside it, then rename over it.
function writeJsonAtomic(file, value) {
    const name = stored(file);
    if (name) {
        db.put(dataDir(), name, JSON.stringify(value));
        jsonCache.delete(file);
        return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
    replaceFile(tmp, file);
    jsonCache.delete(file);
}

// The refresh runs every few seconds while Skyrim is being played, so a file is read again only when it changed.
// A file's mark: its size, times and file id (an atomic write is a new file), or null when it is not there.
function fileMark(file) {
    const name = stored(file);
    if (name) {
        const row = db.stat(dataDir(), name);
        return row ? `db:${row.version}` : null;
    }
    try {
        const s = fs.statSync(file);
        return `${s.size}:${s.mtimeMs}:${s.ctimeMs}:${s.ino}`;
    } catch { return null; }
}

// The text of a store or a file; throws when there is none, as reading a file does.
function readText(file) {
    const name = stored(file);
    if (!name) return fs.readFileSync(file, 'utf8');
    const text = db.read(dataDir(), name);
    if (text === null) throw Object.assign(new Error(`nothing kept as ${name}`), { code: 'ENOENT' });
    return text;
}

function readJson(file, fallback) {
    try { return JSON.parse(readText(file)); } catch { return fallback; }
}

function appendText(file, text) {
    const name = stored(file);
    if (name) return db.append(dataDir(), name, text);
    return fs.appendFileSync(file, text);
}

const exists = (file) => fileMark(file) !== null;

function removeStore(file) {
    const name = stored(file);
    if (name) db.remove(dataDir(), name);
    else fs.rmSync(file, { force: true });
    jsonCache.delete(file);
}

// Keeps a store under another name; false when there is none.
function renameStore(from, to) {
    const a = stored(from);
    if (a) return db.rename(dataDir(), a, stored(to));
    try { fs.renameSync(from, to); return true; } catch { return false; }
}

// What is kept under one folder of the data folder: [{ name (the last part), mtime }].
function listStores(...parts) {
    const prefix = parts.join('/');
    return db.list(dataDir(), prefix).map((r) => ({ name: r.name.slice(prefix.length + 1), mtime: r.mtime })).filter((r) => !r.name.includes('/'));
}

// readJson, kept while the file's mark is the same. The answer is shared: copy what you are going to change.
const jsonCache = new Map(); // file -> { mark, value }
function readJsonCached(file, fallback) {
    const mark = fileMark(file);
    if (mark === null) { jsonCache.delete(file); return fallback; }
    const hit = jsonCache.get(file);
    if (hit && hit.mark === mark) return hit.value;
    let value;
    try { value = JSON.parse(readText(file)); } catch { return fallback; }
    jsonCache.set(file, { mark, value });
    return value;
}

module.exports = { INSTALLED_MARKER, dataDir, dataPath, ensureDataDir, writeJsonAtomic, replaceFile, readJson, readJsonCached, fileMark, readText, appendText, exists, removeStore, renameStore, listStores, storeName };
