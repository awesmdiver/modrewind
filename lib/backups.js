'use strict';
// A few rotating copies of the database in data\backups, made with SQLite's own method (never a plain copy of the live
// file) and checked before they count. What a diary or an old file is removed on the strength of is one of these.

const fs = require('fs');
const path = require('path');
const sqlite = require('node:sqlite');
const dbs = require('./db');

const KEPT = 5;
const NAME = /^modrewind-\d{8}-\d{9}\.db$/;

const folder = (dir) => path.join(dir, 'backups');

// Newest first.
function list(dir) {
    try { return fs.readdirSync(folder(dir)).filter((n) => NAME.test(n)).sort().reverse().map((n) => path.join(folder(dir), n)); } catch { return []; }
}

// A database file that opens, passes SQLite's own check and is no newer than this app.
function good(file) {
    let db = null;
    try {
        db = new sqlite.DatabaseSync(file, { readOnly: true });
        if (db.prepare('PRAGMA user_version').get().user_version > dbs.SCHEMA) return false;
        const rows = db.prepare('PRAGMA integrity_check').all();
        return rows.length === 1 && rows[0].integrity_check === 'ok';
    } catch {
        return false;
    } finally {
        if (db) db.close();
    }
}

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:.TZ]/g, '').replace(/^(\d{8})(\d{9})$/, '$1-$2');

// Makes one now and returns its path. Throws when it can't be made or fails its check; older ones are only let go
// after a good new one.
async function make(dir, now = Date.now()) {
    fs.mkdirSync(folder(dir), { recursive: true });
    let at = now;
    let file = path.join(folder(dir), `modrewind-${stamp(at)}.db`);
    while (fs.existsSync(file)) file = path.join(folder(dir), `modrewind-${stamp(++at)}.db`);
    const part = `${file}.part`;
    fs.rmSync(part, { force: true });
    const db = dbs.get(dir);
    try {
        if (sqlite.backup) await sqlite.backup(db, part);
        else db.prepare('VACUUM INTO ?').run(part);
        if (!good(part)) throw new Error('the new backup did not pass its check');
        fs.renameSync(part, file);
    } catch (e) {
        // Half a copy only takes up room, and a full drive is one way to get here.
        try { fs.rmSync(part, { force: true }); } catch { /* held */ }
        throw e;
    }
    for (const old of list(dir).slice(KEPT)) fs.rmSync(old, { force: true });
    return file;
}

module.exports = { make, list, good, folder, KEPT };
