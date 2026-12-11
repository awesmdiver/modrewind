'use strict';
// The one database, data\modrewind.db (Node's own SQLite). Only the app writes it: the game plugin appends text, the
// helpers hand results back. What used to be a file keeps its name here (lib/data-dir.js sends those names this way):
//   docs     name -> body (a JSON document, or the start of a growing one), version (never reused), mtime
//   lines    what was appended to a growing document since (the change history)
//   diaries  each finished game run's own text as the plugin wrote it (lib/diaries.js)
//   meta     small notes of the app's own
// Settings from the storage reviews: WAL (checked), synchronous=FULL, foreign keys, a 5 s busy wait.

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = 1;
const FILE = 'modrewind.db';

class NewerDatabase extends Error {}

const TABLES = `
CREATE TABLE IF NOT EXISTS docs (name TEXT PRIMARY KEY, body TEXT, version INTEGER NOT NULL, mtime INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lines (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS lines_name ON lines (name, id);
CREATE TABLE IF NOT EXISTS diaries (id INTEGER PRIMARY KEY AUTOINCREMENT, folder TEXT NOT NULL, name TEXT NOT NULL,
    sha256 TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL, body BLOB NOT NULL, now TEXT,
    imported_at INTEGER NOT NULL, backed_up_at INTEGER, removed_at INTEGER, UNIQUE (folder, name, sha256));
CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

const open = new Map(); // database file -> connection

// A connection with the settings every one has. Throws on a newer database, before anything is written to it.
function connect(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    try {
        db.exec('PRAGMA busy_timeout = 5000');
        const version = db.prepare('PRAGMA user_version').get().user_version;
        if (version > SCHEMA) throw new NewerDatabase('the database was written by a newer ModRewind');
        if (db.prepare('PRAGMA journal_mode = WAL').get().journal_mode !== 'wal') throw new Error('the database could not use its safe write mode (WAL)');
        db.exec('PRAGMA synchronous = FULL');
        db.exec('PRAGMA foreign_keys = ON');
        db.exec(TABLES);
        if (version < SCHEMA) db.exec(`PRAGMA user_version = ${SCHEMA}`);
        return db;
    } catch (e) {
        db.close();
        throw e;
    }
}

const fileIn = (dir) => path.join(dir, FILE);

function get(dir) {
    const file = fileIn(dir);
    let db = open.get(file);
    if (!db || !fs.existsSync(file)) {
        if (db) { try { db.close(); } catch { /* gone */ } }
        db = connect(file);
        open.set(file, db);
    }
    return db;
}

function close(dir) {
    const file = fileIn(dir);
    const db = open.get(file);
    open.delete(file);
    if (db) db.close();
}

// All or nothing.
function transaction(db, work) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const out = work();
        db.exec('COMMIT');
        return out;
    } catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
        throw e;
    }
}

const nextVersion = (db) => Number(db.prepare("INSERT INTO meta (name, value) VALUES ('version', '1') ON CONFLICT (name) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value").get().value);

function touch(db, name, body, keepBody = false, now = Date.now()) {
    const version = nextVersion(db);
    db.prepare(`INSERT INTO docs (name, body, version, mtime) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET
        ${keepBody ? '' : 'body = excluded.body, '}version = excluded.version, mtime = excluded.mtime`).run(name, body, version, now);
}

// -> { version, mtime } or null.
const stat = (dir, name) => get(dir).prepare('SELECT version, mtime FROM docs WHERE name = ?').get(name) || null;

// The whole document: its body, then everything appended. null when there is none.
function read(dir, name) {
    const db = get(dir);
    const doc = db.prepare('SELECT body FROM docs WHERE name = ?').get(name);
    if (!doc) return null;
    const more = db.prepare('SELECT text FROM lines WHERE name = ? ORDER BY id').all(name);
    return (doc.body || '') + more.map((r) => r.text).join('');
}

function put(dir, name, body, now) {
    const db = get(dir);
    transaction(db, () => {
        db.prepare('DELETE FROM lines WHERE name = ?').run(name);
        touch(db, name, body, false, now);
    });
}

function append(dir, name, text) {
    const db = get(dir);
    transaction(db, () => {
        db.prepare('INSERT INTO lines (name, text) VALUES (?, ?)').run(name, text);
        touch(db, name, null, true);
    });
}

function remove(dir, name) {
    const db = get(dir);
    transaction(db, () => {
        db.prepare('DELETE FROM lines WHERE name = ?').run(name);
        db.prepare('DELETE FROM docs WHERE name = ?').run(name);
    });
}

function rename(dir, from, to) {
    const db = get(dir);
    if (!stat(dir, from)) return false;
    transaction(db, () => {
        db.prepare('UPDATE docs SET name = ? WHERE name = ?').run(to, from);
        db.prepare('UPDATE lines SET name = ? WHERE name = ?').run(to, from);
    });
    return true;
}

// Every document under "prefix/": [{ name, mtime }].
const list = (dir, prefix) => get(dir).prepare('SELECT name, mtime FROM docs WHERE name >= ? AND name < ? ORDER BY name').all(`${prefix}/`, `${prefix}0`);

function meta(dir, name) {
    const row = get(dir).prepare('SELECT value FROM meta WHERE name = ?').get(name);
    return row ? row.value : null;
}
function setMeta(dir, name, value) {
    get(dir).prepare('INSERT INTO meta (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value').run(name, String(value));
}

module.exports = { SCHEMA, FILE, NewerDatabase, fileIn, connect, get, close, transaction, stat, read, put, append, remove, rename, list, meta, setMeta };
