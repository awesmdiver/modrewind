'use strict';
// The raw signals behind each run's result, kept so the rules in lib/run-result.js can change later and old runs are
// judged again. Windows' own logs roll over, so a crash record found once is remembered here:
//   data/run-signals.json  { "<run id>": { records: [ {source, file?, time, pid, ...} ], firstChecked, lastChecked,
//                            cutOffAt? (Windows was shut down while the game ran),
//                            settledFor? (the run's last line when its records were looked for after the window closed:
//                            nothing more can turn up, so it is not looked for again),
//                            seenAliveAt? (a frozen game seen running after its file went quiet) } }

const { dataPath, writeJsonAtomic, readJsonCached } = require('./data-dir');
const runHidden = require('./run-hidden');

const file = () => dataPath('run-signals.json');
const FRESH_MS = 2 * 60 * 1000; // the plugin writes a heartbeat every few seconds; older than this, the run is over

// A copy of the list; an entry is copied before it is changed (below).
function load() {
    const s = readJsonCached(file(), {});
    return s && typeof s === 'object' && !Array.isArray(s) ? { ...s } : {};
}
const copyEntry = (e, now) => (e ? { ...e, records: (e.records || []).slice() } : { records: [], firstChecked: now });

const key = (r) => `${r.source}|${r.file || ''}|${r.time}|${r.pid ?? ''}`;

// Adds newly found records to what is kept; returns the run's full list. Changes `all` in place.
function remember(all, runId, found, now = Date.now()) {
    const entry = copyEntry(all[runId], now);
    const have = new Set(entry.records.map(key));
    for (const r of found) if (!have.has(key(r))) { entry.records.push(r); have.add(key(r)); }
    entry.lastChecked = now;
    all[runId] = entry;
    return entry.records;
}

function save(all) { writeJsonAtomic(file(), all); }

// Whether to look for this run's crash records: always until it quits cleanly. After a clean quit (a game can still
// crash while it unloads), until there has been one look after the crash-record window.
function needsRecords(run, entry, windowMs = require('./crash-records').AFTER_RUN_MS) {
    if (!run.readable) return false;
    if (!run.cleanQuit) return true;
    const last = lastSign(run);
    return !entry || !entry.lastChecked || entry.lastChecked <= last + windowMs;
}

// Windows is signing out or shutting down (lib/tray-link.js): the games still being written about are being cut off.
// Anything on record from this moment on is Windows closing them, never a crash (lib/run-result.js). -> their ids.
function markCutOff(all, runs, now = Date.now()) {
    const ids = [];
    for (const run of runs) {
        if (!run.readable || run.cleanQuit || run.processExit || !run.lastWrite) continue;
        if (now - run.lastWrite > FRESH_MS && !heldFrozen.has(run.id)) continue;
        const entry = copyEntry(all[run.id], now);
        entry.cutOffAt = now;
        all[run.id] = entry;
        ids.push(run.id);
    }
    return ids;
}

// A freeze can stop the plugin's writer too (it shares the game's memory locks), so a run with an unended stop whose
// file has gone quiet may still be on screen. Its process is checked once against the run's start time (a reused id is
// not the game), then watched by id. Only the newest run is asked about: an older one's game is long gone.
const heldFrozen = new Set(); // run ids held running this way
const gone = new Set(); // run ids found not running: never asked again while the app is open
const heldAskedAt = new Map(); // run id -> when tasklist last said a held one is still Skyrim
const HELD_ASK_MS = 60 * 1000;

const hasOpenStop = (run) => (run.stops || []).some((s) => !s.loading && (s.endedMs === null || s.endedMs === undefined));

// The same window as the freeze reader's: the run's first line is written when SKSE loads the plugin.
const startedWithRun = (createdMs, run) => createdMs <= run.start + 30 * 1000 && createdMs + 10 * 60 * 1000 >= run.start;

// Is this run's game still running? Asked for a run with no ending line whose file was written to lately, and then the
// process id must still be a Skyrim program (a reused id is not the game); or for a frozen one gone quiet (above).
async function isAlive(run, now = Date.now(), check = processIsGame, { newest = false, state = processState, startedAt = processStartMs } = {}) {
    if (!run.pid || run.cleanQuit || run.processExit || !run.lastWrite) return false;
    if (now - run.lastWrite <= FRESH_MS) return check(run.pid, run, now);
    if (!newest || gone.has(run.id) || !hasOpenStop(run)) return false;
    // Held already: its id still being there is enough for a minute (no program started).
    if (state === processState && heldFrozen.has(run.id) && now - heldAskedAt.get(run.id) < HELD_ASK_MS && pidExists(run.pid)) return true;
    const is = await state(run.pid);
    if (is === true) heldAskedAt.set(run.id, now);
    if (is === false) { gone.add(run.id); heldFrozen.delete(run.id); return false; }
    if (heldFrozen.has(run.id)) return true; // Windows could not be asked just now: still what it was
    if (is !== true) return false;
    const created = await startedAt(run.pid);
    if (created === null) return false; // could not be asked: again next time
    if (!startedWithRun(created, run)) { gone.add(run.id); return false; }
    heldFrozen.add(run.id);
    return true;
}

// true: the process is Skyrim. false: it is not (or there is none). null: Windows could not be asked.
async function processState(pid) {
    if (process.env.MODREWIND_ALIVE_PIDS !== undefined) {
        return process.env.MODREWIND_ALIVE_PIDS.split(',').map(Number).includes(pid);
    }
    if (process.platform !== 'win32') return false;
    const r = await runHidden.execFile('tasklist.exe', ['/FI', `PID eq ${Number(pid)}`, '/FO', 'CSV', '/NH'], { timeout: 10000 });
    return r.ok ? /"Skyrim(SE|VR)\.exe"/i.test(r.stdout) : null;
}

// Is there a process with this id at all? Asked of Windows directly, no program started. Refused means it is there.
function pidExists(pid) {
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// tasklist is asked once per run. After that the id still being there is enough while the run file's heartbeats keep
// coming; when they stop, it is asked again (a Skyrim that ended can leave its id to another program).
const knownGames = new Set(); // "run id|pid" tasklist has said is Skyrim
async function processIsGame(pid, run = null, now = Date.now(), { exists = pidExists, ask = async (id) => (await processState(id)) === true } = {}) {
    if (process.env.MODREWIND_ALIVE_PIDS !== undefined) {
        return process.env.MODREWIND_ALIVE_PIDS.split(',').map(Number).includes(pid);
    }
    if (process.platform !== 'win32' || !exists(pid)) return false;
    const key = run ? `${run.id}|${pid}` : null;
    const beatingMs = Math.max(15000, 3000 * ((run && run.heartbeatS) || 5));
    if (key && knownGames.has(key) && now - run.lastWrite <= beatingMs) return true;
    const game = await ask(pid);
    if (key) { if (game) knownGames.add(key); else knownGames.delete(key); }
    return game;
}

// When the process with this id started (ms), or null. Asked through WMI, which answers for a game run as administrator
// too.
async function processStartMs(pid) {
    if (process.platform !== 'win32') return null;
    const r = await runHidden.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}'; if ($p) { [DateTimeOffset]::new($p.CreationDate).ToUnixTimeMilliseconds() }`], { timeout: 20000 });
    const ms = r.ok ? Number(String(r.stdout).trim()) : NaN;
    return Number.isFinite(ms) && ms > 0 ? ms : null;
}

// The last moment this run is known to have been going: its last line, or when a quiet frozen game was last seen.
const lastSign = (run) => Math.max(run.end || 0, run.lastWrite || 0, run.seenAliveAt || 0);

// Keeps when a frozen game gone quiet was last seen running, so a crash record written as it is closed, long after its
// last line, is still its own. Written at most once a minute. -> true when `all` changed.
function noteSeen(all, run, alive, now = Date.now()) {
    if (!alive || !run.lastWrite || now - run.lastWrite <= FRESH_MS) return false;
    const entry = copyEntry(all[run.id], now);
    if (entry.seenAliveAt && now - entry.seenAliveAt < 60000) return false;
    entry.seenAliveAt = now;
    all[run.id] = entry;
    return true;
}

const gaveUp = new Set(); // "run id|last line": Windows would not answer; left alone until ModRewind is started again

// Still worth looking for this run's crash records? Not once they were looked for after its window closed.
function stillLooking(all, run) {
    const last = lastSign(run);
    return !(all[run.id] && all[run.id].settledFor === last) && !gaveUp.has(`${run.id}|${last}`);
}

// Keeps what was found for a run, and notes when that was the last look worth taking. records: lib/crash-records.js
// allRecords(), whose asOf / triedAsOf say how fresh Windows' own answers in it are. True when there is something new to
// save: lastChecked on its own is not (the file would be rewritten every few seconds). Reports kept earlier are checked
// again first (lib/crash-records.js stillTheirs).
function note(all, run, found, records, now = Date.now(), windowMs = require('./crash-records').AFTER_RUN_MS) {
    const had = all[run.id] ? JSON.stringify(all[run.id].records) : null;
    if (all[run.id]) all[run.id] = { ...all[run.id], records: require('./crash-records').stillTheirs(all[run.id].records || [], run, records) };
    let changed = JSON.stringify(remember(all, run.id, found, now)) !== had;
    all[run.id].lastChecked = Math.min(now, records.asOf); // looked, with answers this fresh
    const last = lastSign(run);
    const closed = last + Math.max(windowMs, FRESH_MS);
    if (last > 0 && records.asOf > closed) {
        all[run.id].settledFor = last;
        changed = true;
    } else if (last > 0 && records.triedAsOf > closed) {
        gaveUp.add(`${run.id}|${last}`);
    }
    return changed;
}

// Has this run's game ended, and long enough ago that any crash record for it would be there by now? Its file stopped
// being written to (the plugin writes a heartbeat every few seconds, even while the game is stuck), it isn't running,
// and the crash-record window after its last line (lib/crash-records.js, 5 minutes) has passed. A run's crash records
// are looked for on every refresh until then, and kept (above), so this is safe to ask again for any old run.
function hasEnded(run, alive, now = Date.now(), windowMs = require('./crash-records').AFTER_RUN_MS) {
    if (alive || !run || !run.readable) return false;
    if (run.cleanQuit) return true;
    const last = lastSign(run);
    return last > 0 && now - last > Math.max(windowMs, FRESH_MS);
}

module.exports = { pidExists, load, remember, note, stillLooking, save, needsRecords, markCutOff, isAlive, noteSeen, hasEnded, processIsGame, processState, processStartMs, FRESH_MS };
