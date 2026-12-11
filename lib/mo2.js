'use strict';
// Mod Organizer 2, the file path (Mod Organizer 2 has no Bridge): a mod is turned on or off by its line in
// the profile's modlist.txt ("+Name" on, "-Name" off). MO2 rewrites that file from memory when it closes, so this runs
// only while MO2 is closed; with MO2 open it refuses and nothing is written.
//
// Not wired to the page yet: ModRewind doesn't yet know which manager a player uses, where their MO2 profile is, or
// keep an MO2 change history (build plan, Phase 2). A ModRewind plugin inside MO2 (which could do this with MO2 open)
// doesn't exist yet either: pluginAvailable() says so.

const fs = require('fs');
const path = require('path');
const runHidden = require('./run-hidden');
const { within } = require('./safe-input');
const { replaceFile } = require('./data-dir');

const MO2_EXES = ['modorganizer.exe'];

// true | false | null when Windows' process list couldn't be read.
async function mo2Running() {
    if (process.env.MODREWIND_MO2_RUNNING !== undefined) return process.env.MODREWIND_MO2_RUNNING === '1';
    if (process.platform !== 'win32') return false;
    const r = await runHidden.execFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { timeout: 15000 });
    if (!r.ok) return null;
    return r.stdout.split(/\r?\n/).some((l) => MO2_EXES.includes(((/^"([^"]+)"/.exec(l) || [])[1] || '').toLowerCase()));
}

// The ModRewind plugin inside MO2: none yet.
function pluginAvailable() { return false; }

// Turns the named mods on or off in one profile's modlist.txt. Refuses while MO2 runs. The file's line endings and
// every other line are kept; the new file replaces the old in one step (written beside it, then renamed).
//   -> { ok: true, changed: [names], already: [names], missing: [names] } | { ok: false, kind, line }
async function setModsEnabled(profileDir, names, enabled, { running = mo2Running } = {}) {
    const open = await running();
    if (open === null) return { ok: false, kind: 'mo2-unknown', line: "ModRewind couldn't check whether Mod Organizer 2 is open. Try again in a moment." };
    if (open) return { ok: false, kind: 'mo2-open', line: 'Close Mod Organizer 2 first. It rewrites its files when it closes, which would undo this.' };
    const file = path.join(profileDir, 'modlist.txt');
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return { ok: false, kind: 'mo2-no-profile', line: "ModRewind couldn't find this Mod Organizer 2 profile's mod list." }; }
    const eol = /\r\n/.test(text) ? '\r\n' : '\n';
    const bom = text.charCodeAt(0) === 0xfeff ? text[0] : ''; // kept, but not part of the first line's name
    const lines = text.slice(bom.length).split(/\r?\n/);
    const want = new Map(names.map((n) => [n.toLowerCase(), n]));
    const changed = [];
    const already = [];
    const seen = new Set();
    const out = lines.map((l) => {
        const m = /^([+-])(.*)$/.exec(l);
        if (!m || !want.has(m[2].toLowerCase())) return l;
        seen.add(m[2].toLowerCase());
        const on = m[1] === '+';
        if (on === enabled) { already.push(m[2]); return l; }
        changed.push(m[2]);
        return `${enabled ? '+' : '-'}${m[2]}`;
    });
    const missing = names.filter((n) => !seen.has(n.toLowerCase()));
    if (changed.length) {
        const tmp = `${file}.modrewind-${process.pid}`;
        fs.writeFileSync(tmp, bom + out.join(eol));
        replaceFile(tmp, file);
    }
    return { ok: true, changed, already, missing };
}

// One profile's mod list and load order, read only, for Ask your AI and Save a report (lib/ai-report.js):
//   modlist.txt  "+Name" on, "-Name" off, "*Name" not managed by MO2 (the game's own files); top line = highest
//                priority, so it is turned round here (lowest first, as MO2's left pane shows it). Separators are skipped.
//   plugins.txt  in load order; "*Name.esp" on, a bare name off.
//   modsDir      optional: each mod's meta.ini "version=".
// -> { manager: 'Mod Organizer 2', profile, mods: [{ name, version, enabled }], plugins: [{ name, enabled }] } or null
function readProfile(profileDir, { modsDir = null } = {}) {
    const read = (f) => { try { return fs.readFileSync(path.join(profileDir, f), 'utf8'); } catch { return null; } };
    const modlist = read('modlist.txt');
    if (modlist === null) return null;
    const lines = (t) => t.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    const mods = [];
    for (const l of lines(modlist).reverse()) {
        const m = /^([+\-*])(.+)$/.exec(l);
        if (!m || /_separator$/i.test(m[2])) continue;
        mods.push({ name: m[2], version: modsDir ? metaVersion(within(modsDir, m[2])) : null, enabled: m[1] !== '-' });
    }
    const pluginsText = read('plugins.txt');
    const plugins = pluginsText === null ? [] : lines(pluginsText).map((l) => (l.startsWith('*') ? { name: l.slice(1), enabled: true } : { name: l, enabled: false }));
    return { manager: 'Mod Organizer 2', profile: path.basename(profileDir), mods, plugins };
}

function metaVersion(modDir) {
    if (!modDir) return null;
    let text;
    try { text = fs.readFileSync(path.join(modDir, 'meta.ini'), 'utf8'); } catch { return null; }
    const m = /^version\s*=\s*(.+)$/im.exec(text);
    const v = m ? m[1].trim() : '';
    return v && v !== '0.0.0.0' ? v.replace(/^d(?=\d)/, '') : null;
}

module.exports = { mo2Running, pluginAvailable, setModsEnabled, readProfile };
