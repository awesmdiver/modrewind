'use strict';
// The one-time move into <ModRewind>\data and its database: from %LOCALAPPDATA%\ModRewind (the installed app's old
// place) and from files an older version left in the data folder itself. Safe to run again after a stop anywhere:
//   1. Every file ModRewind is known to make is stored (database) or copied (large files), and read back.
//   2. The database is backed up, and the backup checked to hold each stored document.
//   3. Only then is an old file removed, and only while it is still what was stored. Any doubt keeps it, with a line in
//      the log. Files not on the list are never touched.
// A backup that fails keeps every old file and lets ModRewind start: step 1 already put everything where it is read
// from. It stops the start (throws) only when Windows or the database would not let something be brought in, because
// ModRewind would carry on without it and write a new one over its name.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const sqlite = require('node:sqlite');
const dbs = require('./db');
const backups = require('./backups');
const { storeName } = require('./data-dir');
const { LAYOUT } = require('./data-layout');

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

// Kept as files beside the database.
const FILES = /^(deployments\/[^/]+\.(json|assets\.gz)|evidence\/unwind\/[0-9A-Fa-f]+-[0-9A-Fa-f]+\.unwind|logs\/[^/]+\.log(\.1)?|reports\/[^/]+\.(txt|md))$/;
// The player may have written it by hand: copied, never removed.
const PLAYERS = /^settings\.json$/;
// Our folders in the old place, removed once empty (rmdir refuses a folder with anything in it).
const FOLDERS = ['crash-busy', 'stutter-busy', 'freeze-clues', 'undo', 'history', 'deployments', 'evidence/unwind', 'evidence/dumps', 'evidence', 'logs', 'reports', ''];
const breathe = () => new Promise((resolve) => setImmediate(resolve));
const sameFolder = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const layoutOf = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'layout.json'), 'utf8')).layout || 0; } catch { return 0; } };

function walk(root, under = '') {
    let list = [];
    try { list = fs.readdirSync(path.join(root, under), { withFileTypes: true }); } catch { return []; }
    return list.flatMap((e) => {
        const rel = under ? `${under}/${e.name}` : e.name;
        if (e.isDirectory()) return rel === 'backups' || rel === 'runs' ? [] : walk(root, rel);
        return e.isFile() ? [rel] : [];
    });
}

function copyChecked(from, to, bytes) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const part = `${to}.${process.pid}.tmp`;
    fs.writeFileSync(part, bytes);
    if (sha(fs.readFileSync(part)) !== sha(bytes)) throw new Error('the copy did not read back as written');
    fs.renameSync(part, to);
}

// -> { rel, from, hash, doc: name | null } when the file is safely in its new place, null when it is not ours to move.
function take(oldDir, dir, rel) {
    const from = path.join(oldDir, rel);
    const doc = storeName(rel);
    const same = sameFolder(oldDir, dir);
    // The old place's note of its own layout: the new folder has one already.
    if (!same && rel === 'layout.json') return { rel, from, hash: sha(fs.readFileSync(from)), doc: null };
    if (!doc && (same || !(FILES.test(rel) || PLAYERS.test(rel)))) return null;
    const bytes = fs.readFileSync(from);
    const hash = sha(bytes);
    if (doc) {
        const text = bytes.toString('utf8');
        if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Error('it is not readable text');
        if (rel.endsWith('.json')) JSON.parse(text);
        const have = dbs.read(dir, doc);
        if (have === null) dbs.put(dir, doc, text, Math.round(fs.statSync(from).mtimeMs));
        else if (have !== text) throw new Error('the database already holds something else under this name');
        if (dbs.read(dir, doc) !== text) throw new Error('it did not read back as written');
        return { rel, from, hash, doc };
    }
    let to = path.join(dir, rel);
    // A log the new copy already started: the old one is kept beside it.
    if (rel.startsWith('logs/') && fs.existsSync(to) && sha(fs.readFileSync(to)) !== hash) to = `${to}.moved`;
    if (!fs.existsSync(to)) copyChecked(from, to, bytes);
    else if (sha(fs.readFileSync(to)) !== hash) throw new Error('a different file of this name is already there');
    return PLAYERS.test(rel) ? null : { rel, from, hash, doc: null };
}

function tidyFolders(oldDir, dir) {
    if (sameFolder(oldDir, dir)) return;
    for (const d of FOLDERS) { try { fs.rmdirSync(path.join(oldDir, d)); } catch { /* not there, or not empty */ } }
}

// A file ModRewind reads that has nothing in its new place.
function absent(dir, rel) {
    const doc = storeName(rel);
    try {
        if (doc) return dbs.read(dir, doc) === null;
        return PLAYERS.test(rel) && !fs.existsSync(path.join(dir, rel));
    } catch {
        return true;
    }
}

// -> Map of each stored document's name to the hash of what the backup holds.
function heldBy(backup, taken) {
    const copy = new sqlite.DatabaseSync(backup, { readOnly: true });
    try {
        const body = copy.prepare('SELECT body FROM docs WHERE name = ?');
        return new Map(taken.filter((t) => t.doc).map((t) => { const r = body.get(t.doc); return [t.doc, r ? sha(Buffer.from(r.body || '', 'utf8')) : null]; }));
    } finally {
        copy.close();
    }
}

// step(name) is the tests' power cut. -> { moved, kept }
async function move(oldDir, dir, { log = () => {}, step = () => {}, now = Date.now() } = {}) {
    if (layoutOf(oldDir) > LAYOUT) { log(`nothing moved from ${oldDir}: a newer ModRewind wrote it`); return { moved: 0, kept: 0 }; }
    const rels = walk(oldDir);
    const taken = [];
    let kept = 0;
    let lost = null;
    for (const rel of rels) {
        try {
            const t = take(oldDir, dir, rel);
            if (t) taken.push(t);
        } catch (e) {
            kept++;
            log(`not moved, left where it is (${path.join(oldDir, rel)}): ${e.message}`);
            // e.code: Windows or the database refused. Our own checks of what a file holds have none.
            if (!lost && e.code && e.code !== 'ENOENT' && absent(dir, rel)) lost = Object.assign(e, { message: `couldn't bring in ${path.join(oldDir, rel)}: ${e.message}` });
        }
        step('copied');
        await breathe();
    }
    if (lost) throw lost;
    if (!taken.length) { tidyFolders(oldDir, dir); return { moved: 0, kept }; }
    let held;
    try {
        held = heldBy(await backups.make(dir, now), taken);
    } catch (e) {
        log(`the database couldn't be backed up, so the old files in ${oldDir} are kept: ${e.message}`);
        return { moved: 0, kept: kept + taken.length };
    }
    step('backed-up');
    const removed = [];
    for (const t of taken) {
        try {
            if (t.doc && held.get(t.doc) !== t.hash) throw new Error('the backup does not hold it');
            if (sha(fs.readFileSync(t.from)) !== t.hash) throw new Error('it changed while being moved');
            fs.unlinkSync(t.from);
            removed.push(t.rel);
        } catch (e) {
            kept++;
            log(`moved, but the old file is kept (${t.from}): ${e.message}`);
        }
        step('removed');
    }
    tidyFolders(oldDir, dir);
    log(`moved ${removed.length} of ModRewind's files from ${oldDir}${kept ? `; ${kept} kept where they were` : ''}`);
    return { moved: removed.length, kept };
}

module.exports = { move, FILES };
