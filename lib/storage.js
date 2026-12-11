'use strict';
// What the app does about its data as it starts, before anything reads or writes it, and the diary tidy-up while it
// runs. In order: the folder can really be written; the database is whole (else set aside and restored from a backup,
// never replaced by an empty one without saying so); old files are moved in (lib/move.js); and the installed app tells
// the game plugin where to write.

const fs = require('fs');
const path = require('path');
const os = require('os');
const sqlite = require('node:sqlite');
const dbs = require('./db');
const backups = require('./backups');
const { move } = require('./move');
const { dataDir, INSTALLED_MARKER } = require('./data-dir');
const runHidden = require('./run-hidden');

const APP_ROOT = path.join(__dirname, '..');
const POINTER_KEY = 'HKCU\\Software\\ModRewind';
const SWEEP_EVERY_MS = 60 * 1000;
const BACKUP_EVERY_MS = 24 * 60 * 60 * 1000;
const NOT_STARTED = 'ModRewind did not start';

const installed = (appRoot = APP_ROOT) => fs.existsSync(path.join(appRoot, INSTALLED_MARKER));
// The installer's test build (scripts/build-installer.js --test-data) says so in its marker. It never touches the
// player's old data, diaries or pointer.
function testBuild(appRoot = APP_ROOT) {
    try { return fs.readFileSync(path.join(appRoot, INSTALLED_MARKER), 'utf8').includes('TEST BUILD'); } catch { return false; }
}

// Where the installed app kept its data before. null for a copy run from the source.
function oldDataDir(appRoot = APP_ROOT) {
    if (process.env.MODREWIND_OLD_DATA_DIR) return process.env.MODREWIND_OLD_DATA_DIR;
    if (!installed(appRoot) || testBuild(appRoot)) return null;
    const local = process.env.LOCALAPPDATA;
    return path.join(local && path.isAbsolute(local) ? local : path.join(os.homedir(), 'AppData', 'Local'), 'ModRewind');
}

// Diaries are removed, and the plugin pointed here, only by the installed app (or a test that asks): a copy run from
// the source must never take the player's diaries into its own throwaway folder.
const tidies = () => process.env.MODREWIND_TIDY === '1' || (installed() && !testBuild());

function writable(dir) {
    const probe = path.join(dir, `.write-check.${process.pid}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, 'x');
    fs.renameSync(probe, `${probe}.2`);
    fs.unlinkSync(`${probe}.2`);
}

// SQLite's own quick check, through a read that changes nothing.
function whole(file) {
    let db = null;
    try {
        db = new sqlite.DatabaseSync(file);
        db.exec('PRAGMA busy_timeout = 5000');
        const rows = db.prepare('PRAGMA quick_check').all();
        return rows.length === 1 && rows[0].quick_check === 'ok';
    } catch (e) {
        // 11: damaged. 26: not a database. Anything else (busy, refused, a disk error) is not for us to judge.
        if (e.errcode !== 11 && e.errcode !== 26) throw e;
        return false;
    } finally {
        if (db) db.close();
    }
}

// A damaged database is set aside, never deleted, and the newest good backup put in its place.
// -> null (nothing wrong) or { at: when that backup was made | null (none: a new database), kept: the folder }
function repair(dir, { log = () => {}, now = Date.now() } = {}) {
    const file = dbs.fileIn(dir);
    const there = fs.existsSync(file);
    if (there && whole(file)) return null;
    const good = backups.list(dir).find((b) => backups.good(b)) || null;
    if (!there && !good) return null; // a first start
    dbs.close(dir);
    const kept = path.join(dir, `damaged-${now}`);
    for (const f of [file, `${file}-wal`, `${file}-shm`]) {
        if (!fs.existsSync(f)) continue;
        fs.mkdirSync(kept, { recursive: true });
        fs.renameSync(f, path.join(kept, path.basename(f)));
    }
    if (good) {
        fs.copyFileSync(good, `${file}.part`);
        fs.renameSync(`${file}.part`, file);
    }
    const at = good ? fs.statSync(good).mtimeMs : null;
    log(`the database was ${there ? 'damaged' : 'missing'}: ${good ? `restored from ${path.basename(good)}` : 'no good backup, started a new one'}${there ? `; the old files are in ${kept}` : ''}`);
    return { at, kept: there ? kept : null };
}

let notice = null; // what the page says about a repair, until ModRewind is started again
let ready = false;

async function start({ log = () => {} } = {}) {
    const dir = dataDir();
    writable(dir);
    notice = repair(dir, { log });
    dbs.get(dir);
    const from = [...new Set([dir, oldDataDir()].filter(Boolean).map((d) => path.resolve(d)))];
    for (const old of from) await move(old, dir, { log });
    const last = backups.list(dir)[0];
    if (!last || Date.now() - fs.statSync(last).mtimeMs > BACKUP_EVERY_MS) await backups.make(dir).catch((e) => log(`backup: ${e.message}`));
    ready = true;
    if (tidies()) await point(path.join(dir, 'runs'), { log }).catch((e) => log(`the game plugin couldn't be told where to write: ${e.message}`));
}

// Why a start failed, as the tray words it (helper/tray/main.cpp, "cannot-start").
function whyNot(e) {
    // 13: SQLite's "database or disk is full". 8: it can only be read.
    if (e.code === 'ENOSPC' || e.errcode === 13) return 'full';
    if (['EACCES', 'EPERM', 'EROFS'].includes(e.code) || (e.errcode & 255) === 8) return 'refused';
    return 'other';
}

// Tells the game plugin where to write its diary: a value of the signed-in user's own.
async function point(folder, { log = () => {}, key = process.env.MODREWIND_POINTER_KEY || POINTER_KEY } = {}) {
    if (process.platform !== 'win32') return false;
    fs.mkdirSync(folder, { recursive: true });
    const r = await runHidden.execFile('reg.exe', ['add', key, '/v', 'DiaryFolder', '/t', 'REG_SZ', '/d', folder, '/f'], { timeout: 10000 });
    if (!r.ok) { log("the game plugin couldn't be told where to write; it keeps writing in Documents"); return false; }
    if (!dbs.meta(dataDir(), 'pointedAt')) dbs.setMeta(dataDir(), 'pointedAt', Date.now());
    return true;
}

// The first plugin version that looks for the pointer.
const POINTER_PLUGIN = '1.0.0';
// The newest run when a plugin that should have written here wrote somewhere else, else null.
function diaryElsewhere(runs) {
    if (!ready || !tidies()) return null;
    const newest = runs[runs.length - 1];
    const since = Number(dbs.meta(dataDir(), 'pointedAt'));
    if (!newest || !since || newest.start < since || !newest.pluginVersion) return null;
    if (newest.pluginVersion.localeCompare(POINTER_PLUGIN, undefined, { numeric: true }) < 0) return null;
    return path.dirname(newest.file).toLowerCase() === path.join(dataDir(), 'runs').toLowerCase() ? null : path.dirname(newest.file);
}

let sweptAt = 0;
let sweeping = null;
async function tidyUp(log) {
    await require('./diaries').sweep(require('./paths').runsFolders(), { remove: tidies(), log });
    const last = backups.list(dataDir())[0];
    if (!last || Date.now() - fs.statSync(last).mtimeMs > BACKUP_EVERY_MS) await backups.make(dataDir());
}

// From each refresh: at most once a minute, never while a game is running, in the background.
function sweepSoon(runs, { log = () => {}, now = Date.now() } = {}) {
    if (!ready || sweeping || now - sweptAt < SWEEP_EVERY_MS) return null;
    if (runs.some((r) => r.judgement && r.judgement.result === 'running')) return null;
    sweptAt = now;
    sweeping = tidyUp(log)
        .catch((e) => log(`game diaries: ${e.message}`))
        .finally(() => { sweeping = null; });
    return sweeping;
}

module.exports = { start, repair, writable, point, sweepSoon, diaryElsewhere, oldDataDir, repaired: () => notice, whyNot, NOT_STARTED };
