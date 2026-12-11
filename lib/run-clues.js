'use strict';
// Clues a run leaves in files the next launch writes over, so they are read as soon as the run ends badly and kept in
// data\run-clues.json. Clues only: nothing here reaches a mark.
//   skse       plugins SKSE's own log (skse64.log / sksevr.log) says it did not load
//   scripts    how many times Skyrim's script log (Papyrus.0.log, only when logging is on) dumped piled-up scripts
//   masters    plugins that are enabled and need one that is absent or disabled (lib/masters.js; Vortex setups only)
// A log is this run's only when it was last written between the run's start and its end. Everything is read, never
// written. MODREWIND_DOCUMENTS and MODREWIND_LOCALAPPDATA point elsewhere for tests.

const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const filesToMods = require('./evidence/files-to-mods');
const masters = require('./masters');
const { dataPath, writeJsonAtomic, readJson } = require('./data-dir');

const BEFORE_MS = 60 * 1000;
const AFTER_MS = 5 * 60 * 1000;
const MAX_LOG = 32 * 1024 * 1024;
const MAX_KEPT = 200;
const CHANGES = new Set(['installed', 'updated', 'reinstalled', 'removed', 'enabled', 'disabled', 'pluginEnabled', 'pluginDisabled']);

// ---------------------------------------------------------------- SKSE's log

// SKSE writes one line a plugin: "plugin X.dll (<version data>) <what happened> <number> (handle N)". Only the lines
// that say it was turned off or reported itself incompatible are taken; "loaded correctly" and "no version data" (every
// ordinary DLL in the folder) are not. And "couldn't load plugin X.dll" when Windows refused the file.
const SKSE_LINE = /^plugin (.+?\.dll) \(.*?\) (disabled,.+?|reported as incompatible.*?) -?\d+ \(handle \d+\)\s*$/i;
const SKSE_REFUSED = /^couldn't load plugin (.+?\.dll)(?:\s*\((?:Error )?([0-9A-Fa-f]{1,8})\))?/i;

function skseFailures(text) {
    const out = new Map();
    for (const line of String(text || '').split(/\r?\n/)) {
        let m = SKSE_LINE.exec(line);
        if (m) { out.set(m[1].toLowerCase(), { dll: m[1], reason: m[2].trim() }); continue; }
        m = SKSE_REFUSED.exec(line);
        if (!m) continue;
        const dll = m[1].slice(m[1].lastIndexOf('\\') + 1);
        out.set(dll.toLowerCase(), { dll, reason: `couldn't load plugin${m[2] ? ` (${m[2]})` : ''}` });
    }
    return [...out.values()];
}

// ---------------------------------------------------------------- Skyrim's script log

const scriptDumps = (text) => (String(text || '').match(/Suspended stack count is over our warning threshold, dumping stacks/g) || []).length;

// ---------------------------------------------------------------- missing masters

// The rule is lib/masters.js. Asked about a run only while the plugins are still as the run had them.
async function mastersFor(run, entries, picture = null) {
    if ((entries || []).some((e) => CHANGES.has(e.kind) && Date.parse(e.time) > run.start)) return [];
    return masters.forGame(run.gamePath, { entries: entries || [], picture, at: run.start });
}

// ---------------------------------------------------------------- reading and keeping

// The run's own copy of a log among the games' folders: { file, key } or null.
function logOf(run, parts) {
    const from = run.start - BEFORE_MS;
    const to = Math.max(run.end || run.start, run.lastWrite || 0) + AFTER_MS;
    const documents = paths.documentsFolder();
    for (const game of paths.GAME_FOLDERS) {
        for (const p of parts) {
            const file = path.join(documents, 'My Games', game, ...p);
            let st;
            try { st = fs.statSync(file); } catch { continue; }
            if (st.mtimeMs >= from && st.mtimeMs <= to && st.size <= MAX_LOG) return { file, key: `${st.size}:${st.mtimeMs}` };
        }
    }
    return null;
}

const read = (log) => { try { return fs.readFileSync(log.file, 'utf8'); } catch { return ''; } };
const store = () => dataPath('run-clues.json');

function forRun(runId) {
    return readJson(store(), {})[runId] || null;
}

let seen = null; // runId|log versions, so an unchanged run costs two stats a refresh

// run: the newest run, ended and not a good one (only the newest run's logs are still its own).
let busy = false;

async function remember(run, { entries = [], picture = null } = {}) {
    if (!run || !run.start || busy) return null;
    const skse = logOf(run, [['SKSE', 'skse64.log'], ['SKSE', 'sksevr.log']]);
    const papyrus = logOf(run, [['Logs', 'Script', 'Papyrus.0.log']]);
    const now = `${run.id}|${skse && skse.key}|${papyrus && papyrus.key}`;
    if (now === seen) return null;
    busy = true;
    try {
        const had = forRun(run.id) || {};
        const out = { ...had };
        if (skse) {
            const owner = filesToMods.ownersAt(run.start, { entries, picture });
            out.skse = skseFailures(read(skse)).slice(0, 5).map((f) => {
                const o = owner(f.dll);
                return { ...f, mod: o && o.mod ? o.mod.name : null };
            });
        }
        if (papyrus) out.scripts = scriptDumps(read(papyrus));
        // Asked once, soon after the run: later the plugins may have been changed.
        if (!had.masters) out.masters = await mastersFor(run, entries, picture);
        seen = now;
        if (JSON.stringify(out) === JSON.stringify(had)) return out;
        const all = readJson(store(), {});
        delete all[run.id];
        all[run.id] = out;
        for (const id of Object.keys(all).slice(0, -MAX_KEPT)) delete all[id];
        writeJsonAtomic(store(), all);
        return out;
    } finally {
        busy = false;
    }
}

// SKSE's log from this run is gone: a later game wrote over it before it was read.
function lost(run) {
    if (!run || !run.start || (forRun(run.id) || {}).skse) return false;
    const parts = [['SKSE', 'skse64.log'], ['SKSE', 'sksevr.log']];
    if (logOf(run, parts)) return false;
    const to = Math.max(run.end || run.start, run.lastWrite || 0) + AFTER_MS;
    const documents = paths.documentsFolder();
    return paths.GAME_FOLDERS.some((game) => parts.some((p) => {
        try { return fs.statSync(path.join(documents, 'My Games', game, ...p)).mtimeMs > to; } catch { return false; }
    }));
}

// Missing masters can no longer be asked about for this run (Vortex setups): never asked, or the plugins have changed
// since and nothing was found.
function mastersUnchecked(run, { entries = [], picture = null } = {}) {
    if (!run || !picture) return false;
    const kept = (forRun(run.id) || {}).masters;
    if (kept && kept.length) return false;
    return !kept || entries.some((e) => CHANGES.has(e.kind) && Date.parse(e.time) > run.start);
}

module.exports = { remember, forRun, skseFailures, scriptDumps, mastersFor, lost, mastersUnchecked };
