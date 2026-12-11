'use strict';
// Game run diaries in the database. Two separate steps, so a stop anywhere loses nothing:
//   1. Import: only a diary whose game process has ended. Its own bytes are stored, in one transaction, and read back.
//   2. Remove: only when `remove` is set (the installed app), only a diary that is in a checked backup, and only while
//      the file is still byte for byte what was stored.
// A diary still being written, one this app can't read, and anything not named like a diary are never touched.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const sqlite = require('node:sqlite');
const dbs = require('./db');
const backups = require('./backups');
const { dataDir } = require('./data-dir');

const NAME = /^run-.*\.jsonl$/i;
const QUIET_MS = 2 * 60 * 1000; // written to this lately: left for later, whatever Windows says
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const folderKey = (folder) => path.resolve(folder).toLowerCase();
const breathe = () => new Promise((resolve) => setImmediate(resolve)); // the page is answered between two files
const looked = new Map(); // database + diary -> size and time of the version already stored

// Is this diary's game still running? null / true both mean "leave it".
async function exited(pid) {
    const signals = require('./run-signals');
    if (process.env.MODREWIND_ALIVE_PIDS === undefined && !signals.pidExists(pid)) return true;
    return (await signals.processState(pid)) === false;
}

// Stored diaries for these folders, the newest version of each: [{ folder, name, sha256, size, mtime }].
function stored(folders, dir = dataDir()) {
    const wanted = new Set(folders.map(folderKey));
    const rows = dbs.get(dir).prepare('SELECT id, folder, name, sha256, size, mtime FROM diaries ORDER BY id').all();
    const out = new Map();
    for (const r of rows) if (wanted.has(folderKey(r.folder))) out.set(`${folderKey(r.folder)}|${r.name.toLowerCase()}`, r);
    return [...out.values()];
}

function body(id, dir = dataDir()) {
    const row = dbs.get(dir).prepare('SELECT body, now FROM diaries WHERE id = ?').get(id);
    return row ? { text: Buffer.from(row.body).toString('utf8'), now: row.now } : null;
}

async function importOne(folder, name, { dir, now, gone }) {
    const file = path.join(folder, name);
    const st = fs.statSync(file);
    if (now - st.mtimeMs < QUIET_MS) return false;
    const mark = `${st.size}:${st.mtimeMs}`;
    if (looked.get(`${dir}|${file}`) === mark) return false;
    const bytes = fs.readFileSync(file);
    const hash = sha(bytes);
    const db = dbs.get(dir);
    if (db.prepare('SELECT id FROM diaries WHERE folder = ? AND name = ? AND sha256 = ?').get(folder, name, hash)) { looked.set(`${dir}|${file}`, mark); return false; }
    const runFiles = require('./run-files');
    const summary = runFiles.summarise(runFiles.completeLines(bytes.toString('utf8')), file, st);
    if (!summary.readable || summary.start === null) return false;
    if (!summary.pid || !(await gone(summary.pid))) return false; // no process to ask about: left alone
    let busy = null;
    try { busy = fs.readFileSync(file.replace(/\.jsonl$/i, '.now'), 'utf8'); } catch { /* none */ }
    dbs.transaction(db, () => {
        db.prepare('INSERT INTO diaries (folder, name, sha256, size, mtime, body, now, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(folder, name, hash, bytes.length, Math.round(st.mtimeMs), bytes, busy, now);
        const back = db.prepare('SELECT body FROM diaries WHERE folder = ? AND name = ? AND sha256 = ?').get(folder, name, hash);
        if (!back || sha(Buffer.from(back.body)) !== hash) throw new Error('did not read back as written');
    });
    return true;
}

// Marks the stored diaries the backup really holds.
function noteBackedUp(file, dir, now) {
    const copy = new sqlite.DatabaseSync(file, { readOnly: true });
    try {
        const db = dbs.get(dir);
        const one = copy.prepare('SELECT body FROM diaries WHERE folder = ? AND name = ? AND sha256 = ?');
        for (const r of db.prepare('SELECT id, folder, name, sha256 FROM diaries WHERE backed_up_at IS NULL').all()) {
            const held = one.get(r.folder, r.name, r.sha256);
            if (held && sha(Buffer.from(held.body)) === r.sha256) db.prepare('UPDATE diaries SET backed_up_at = ? WHERE id = ?').run(now, r.id);
        }
    } finally {
        copy.close();
    }
}

async function removeOne(row, { gone, log }) {
    const file = path.join(row.folder, row.name);
    let bytes;
    try { bytes = fs.readFileSync(file); } catch (e) { return e.code === 'ENOENT'; }
    if (sha(bytes) !== row.sha256) { log(`diary kept, it changed since it was stored: ${file}`); return false; }
    const first = bytes.toString('utf8', 0, bytes.indexOf(10) + 1 || bytes.length);
    let pid = null;
    try { pid = JSON.parse(first).pid; } catch { /* checked at import */ }
    if (!pid || !(await gone(pid))) return false;
    fs.unlinkSync(file);
    try { fs.unlinkSync(file.replace(/\.jsonl$/i, '.now')); } catch { /* none, or held: it is only the last line */ }
    return true;
}

// One pass over the folders. remove: also delete what is safely stored. step(name) is the tests' power cut.
async function sweep(folders, { dir = dataDir(), remove = false, log = () => {}, now = Date.now(), gone = exited, step = () => {} } = {}) {
    let imported = 0;
    for (const folder of folders) {
        let names = [];
        try { names = fs.readdirSync(folder).filter((n) => NAME.test(n)); } catch { continue; }
        for (const name of names) {
            try {
                if (await importOne(folder, name, { dir, now, gone })) imported++;
            } catch (e) {
                log(`diary left as it is (${path.join(folder, name)}): ${e.message}`);
            }
            step('imported');
            await breathe();
        }
    }
    const db = dbs.get(dir);
    if (db.prepare('SELECT 1 FROM diaries WHERE backed_up_at IS NULL').get()) noteBackedUp(await backups.make(dir, now), dir, now);
    step('backed-up');
    let removed = 0;
    if (remove) {
        const emptied = new Set();
        for (const row of db.prepare('SELECT id, folder, name, sha256 FROM diaries WHERE backed_up_at IS NOT NULL AND removed_at IS NULL').all()) {
            try {
                if (!(await removeOne(row, { gone, log }))) continue;
            } catch (e) {
                log(`diary kept for now (${path.join(row.folder, row.name)}): ${e.message}`);
                continue;
            }
            db.prepare('UPDATE diaries SET removed_at = ? WHERE id = ?').run(now, row.id);
            removed++;
            emptied.add(row.folder);
            step('removed');
        }
        // The old name's folders, once nothing is left in them (rmdir refuses a folder with anything in it).
        for (const folder of emptied) {
            if (path.basename(path.dirname(folder)) !== 'ModMender') continue;
            for (const f of [folder, path.dirname(folder)]) { try { fs.rmdirSync(f); } catch { break; } }
        }
    }
    if (imported || removed) log(`game diaries: ${imported} stored, ${removed} removed`);
    return { imported, removed };
}

module.exports = { sweep, stored, body, exited, QUIET_MS };
