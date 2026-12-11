'use strict';
// Missing masters: a plugin that is enabled and needs a plugin that is absent from Data or disabled. Skyrim loads only
// enabled plugins, so both crash it the same way.
//
// The rule is ported from our own Vortex Collection Tools (lib/missing-masters-scan.js: readPluginsTxt, scanDataFolder,
// computeActiveSet; lib/esp-header.js: readPluginHeader), by the same author. Changed for here: nothing blocks, headers
// are kept by file and read again only when the file changed, linked files count as files (Vortex can deploy with
// symbolic links), and plugins.txt is read as Windows-1252 like the headers.
//
// Everything is read, never written. MODREWIND_LOCALAPPDATA points elsewhere for tests.

const fs = require('fs');
const os = require('os');
const path = require('path');
const filesToMods = require('./evidence/files-to-mods');
const timeline = require('./timeline');
const stateModel = require('./undo/state-model');
const sameMod = require('./same-mod');

const ansi = new TextDecoder('windows-1252');
const PLUGIN = /\.es[pml]$/i;
const FLAG_COMPRESSED = 0x00040000;
const AT_ONCE = 32;
const MAX_ROWS = 10;
const LOOK_BACK = 20; // deployments searched for the mod a file came from

// ---------------------------------------------------------------- plugins.txt, Data and the headers

function readPluginsTxt(text) {
    const starred = new Set();
    const listedNotStarred = new Set();
    for (const rawLine of String(text || '').split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        if (line.startsWith('*')) starred.add(line.slice(1).trim().toLowerCase());
        else listedNotStarred.add(line.toLowerCase());
    }
    return { starred, listedNotStarred };
}

// Map<lower case name, { name, file, ghosted }>
async function scanDataFolder(dataDir) {
    const found = new Map();
    for (const entry of await fs.promises.readdir(dataDir, { withFileTypes: true })) {
        if (entry.isDirectory()) continue;
        const ghosted = /\.ghost$/i.test(entry.name);
        const name = ghosted ? entry.name.slice(0, -'.ghost'.length) : entry.name;
        if (PLUGIN.test(name)) found.set(name.toLowerCase(), { name, file: entry.name, ghosted });
    }
    return found;
}

// Enabled: not ghosted, and not listed without a "*". The game's own files and Creation Club's are often not listed.
function computeActiveSet(files, pluginsTxt) {
    const active = new Set();
    for (const [key, info] of files) if (!info.ghosted && !pluginsTxt.listedNotStarred.has(key)) active.add(key);
    return active;
}

const headers = new Map(); // file -> { key: size and time, masters }

// A plugin's masters, from its TES4 record. null when the file can't be judged (not a plugin, a compressed header).
async function mastersOf(file) {
    let handle;
    try {
        const st = await fs.promises.stat(file);
        const key = `${st.size}:${st.mtimeMs}`;
        const had = headers.get(file);
        if (had && had.key === key) return had.masters;
        handle = await fs.promises.open(file, 'r');
        const head = Buffer.alloc(24);
        let masters = null;
        if ((await handle.read(head, 0, 24, 0)).bytesRead === 24 && head.toString('latin1', 0, 4) === 'TES4' && !(head.readUInt32LE(8) & FLAG_COMPRESSED)) {
            // Never more than the file holds: a damaged header can claim up to 4 GB.
            const body = Buffer.alloc(Math.max(0, Math.min(head.readUInt32LE(4), st.size - 24)));
            await handle.read(body, 0, body.length, 24);
            masters = [];
            for (let at = 0; at + 6 <= body.length;) {
                const len = body.readUInt16LE(at + 4);
                if (at + 6 + len > body.length) break;
                if (body.toString('latin1', at, at + 4) === 'MAST') masters.push(ansi.decode(body.subarray(at + 6, at + 6 + len)).replace(/\0+$/, ''));
                at += 6 + len;
            }
        }
        headers.set(file, { key, masters });
        return masters;
    } catch { return null; } finally { if (handle) await handle.close(); }
}

// A name with letters outside plain ASCII depends on the PC's code page: when a file there differs only in those letters,
// nothing is claimed.
const shape = (name) => name.toLowerCase().replace(/[^\x20-\x7e]+/g, '?');
const unsure = (name, files) => /[^\x20-\x7e]/.test(name) && [...files.keys()].some((k) => shape(k) === shape(name));

// -> [{ missing, off, neededBy: [] }], the most needed first. off: the file is there but disabled.
async function find(dataDir, pluginsText) {
    let files;
    try { files = await scanDataFolder(dataDir); } catch { return []; }
    const active = computeActiveSet(files, readPluginsTxt(pluginsText));
    const on = [...active].map((k) => files.get(k));
    const out = new Map();
    for (let i = 0; i < on.length; i += AT_ONCE) {
        const batch = on.slice(i, i + AT_ONCE);
        const lists = await Promise.all(batch.map((p) => mastersOf(path.join(dataDir, p.file))));
        lists.forEach((masters, k) => {
            for (const master of masters || []) {
                const key = master.toLowerCase();
                if (active.has(key)) continue;
                const there = files.get(key);
                if (!there && unsure(master, files)) continue;
                if (!out.has(key)) out.set(key, { missing: there ? there.name : master, off: !!there, neededBy: [] });
                out.get(key).neededBy.push(batch[k].name);
            }
        });
    }
    const list = [...out.values()];
    for (const m of list) m.neededBy.sort((a, b) => a.localeCompare(b));
    return list.sort((a, b) => b.neededBy.length - a.neededBy.length || a.missing.localeCompare(b.missing));
}

// ---------------------------------------------------------------- which mod, and what the history knows

// Was a removed or disabled mod only replaced by another version of it (an update is not a removal)?
function replaced(id, gone, { entries, picture, at }) {
    try {
        const seq = entries.reduce((n, e) => (Number.isInteger(e.seq) && e.seq > n && Date.parse(e.time) <= at ? e.seq : n), 0);
        const state = stateModel.stateAt(seq, { picture, entries });
        const enabled = (state.enabled && state.enabled[state.active]) || {};
        const was = gone.before || state.mods[id];
        return Object.keys(enabled).some((other) => other !== id && enabled[other]
            && (sameMod.sameLine(was, state.mods[other]) || sameMod.namesDifferOnlyByVersion(was, state.mods[other])));
    } catch { return false; }
}

// Adds { mod, neededByMods, change } as of the time `at`. dir: the kept deployments (tests).
function explain(list, { entries = [], picture = null, at = Date.now(), dir } = {}) {
    if (!list.length) return list;
    const names = filesToMods.modNames(entries, picture);
    const snaps = filesToMods.listSnapshots(dir).filter((s) => s.kind === 'data' && s.deploymentTime <= at).reverse().slice(0, LOOK_BACK);
    const loaded = new Map();
    const load = (file) => {
        if (!loaded.has(file)) {
            let snap = null;
            try { snap = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* unreadable */ }
            loaded.set(file, snap);
        }
        return loaded.get(file);
    };
    const ownerOf = (plugin) => {
        const key = plugin.toLowerCase();
        for (const s of snaps) {
            const snap = load(s.file);
            const f = snap && snap.files && snap.files[key];
            if (f && f.source) return f.source;
        }
        return null;
    };
    const before = entries.filter((e) => Date.parse(e.time) <= at);
    const last = (kinds, match) => {
        for (let i = before.length - 1; i >= 0; i--) if (kinds.includes(before[i].kind) && match(before[i])) return before[i];
        return null;
    };
    return list.map((m) => {
        const id = ownerOf(m.missing);
        let change = null;
        const onMod = id && last(['removed', 'disabled', 'enabled', 'installed', 'updated', 'reinstalled'], (e) => e.modId === id);
        if (onMod && (onMod.kind === 'removed' || onMod.kind === 'disabled') && !replaced(id, onMod, { entries, picture, at })) {
            change = { what: onMod.kind, time: Date.parse(onMod.time) };
        } else if (m.off) {
            const key = m.missing.toLowerCase();
            const onPlugin = last(['pluginEnabled', 'pluginDisabled'], (e) => String(e.plugin || e.pluginId || '').toLowerCase() === key);
            if (onPlugin && onPlugin.kind === 'pluginDisabled') change = { what: 'pluginDisabled', time: Date.parse(onPlugin.time) };
        }
        return {
            ...m,
            mod: id ? { id, name: timeline.cleanModName(names.get(id) || id) } : null,
            neededByMods: [...new Set(m.neededBy.map(ownerOf).filter(Boolean))],
            change,
        };
    });
}

// ---------------------------------------------------------------- the words

const andWords = (list) => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);
const needers = (list) => andWords(list.length > 4 ? [...list.slice(0, 3), `${list.length - 3} more`] : list);
const clockOf = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

// -> { name: "Missing master: X.esm", detail }
function words(m) {
    const many = m.neededBy.length > 1;
    const needs = `${needers(m.neededBy)} ${many ? 'need' : 'needs'} it`;
    const them = many ? 'them' : m.neededBy[0];
    const mod = m.mod && m.mod.name;
    const c = m.change;
    let detail;
    if (m.off) {
        detail = `${needs}, and it's disabled. Enable ${m.missing} on Vortex's Plugins page, then deploy.`;
        if (c && c.what === 'pluginDisabled') detail += ` ${mod ? `It's from ${mod}. ` : ''}It was disabled at ${clockOf(c.time)}.`;
    } else if (mod && c && c.what === 'removed') {
        detail = `${needs}, and ${mod} was removed at ${clockOf(c.time)}. Reinstall ${mod}, or disable ${them}.`;
    } else if (mod && c && c.what === 'disabled') {
        detail = `${needs}, and ${mod} was disabled at ${clockOf(c.time)}. Enable ${mod} in Vortex, then deploy, or disable ${them}.`;
    } else {
        detail = `${needs}, and it isn't installed. Install the mod that has ${m.missing}, or disable ${them}.`;
    }
    return { name: `Missing master: ${m.missing}`, detail };
}

// ---------------------------------------------------------------- this PC's files

function pluginsFile(gamePath) {
    const local = process.env.MODREWIND_LOCALAPPDATA || process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const games = /SkyrimVR\.exe$/i.test(gamePath || '') ? ['Skyrim VR'] : ['Skyrim Special Edition', 'Skyrim Special Edition GOG'];
    return games.map((g) => path.join(local, g, 'plugins.txt'))
        .map((f) => { try { return { f, at: fs.statSync(f).mtimeMs }; } catch { return null; } })
        .filter(Boolean).sort((a, b) => b.at - a.at).map((x) => x.f)[0] || null;
}

// Only where Vortex deploys into Data: a Mod Organizer 2 setup's Data folder doesn't hold its mods.
async function forGame(gamePath, opts = {}) {
    if (!gamePath) return [];
    const dataDir = path.join(path.dirname(gamePath), 'Data');
    if (!fs.existsSync(path.join(dataDir, 'vortex.deployment.json'))) return [];
    const file = pluginsFile(gamePath);
    if (!file) return [];
    try {
        const list = await find(dataDir, ansi.decode(fs.readFileSync(file)));
        return explain(list.slice(0, MAX_ROWS), opts);
    } catch { return []; }
}

// As things are now, for the front page. Answers at once with the last look and looks again in the background when
// Data, the deployment, plugins.txt or the history changed.
let looked = { sig: null, list: [] };
let looking = null;

function now(runs, { entries = [], picture = null } = {}) {
    const run = [...(runs || [])].reverse().find((r) => r && r.gamePath);
    if (!run) return [];
    const dataDir = path.join(path.dirname(run.gamePath), 'Data');
    const at = (f) => { try { const s = fs.statSync(f); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } };
    const plugins = pluginsFile(run.gamePath);
    const newest = entries.length ? entries[entries.length - 1].seq : 0;
    const sig = [dataDir, at(dataDir), at(path.join(dataDir, 'vortex.deployment.json')), plugins, plugins && at(plugins), newest].join('|');
    if (sig !== looked.sig && !looking) {
        looking = forGame(run.gamePath, { entries, picture })
            .then((list) => { looked = { sig, list }; })
            .finally(() => { looking = null; });
    }
    return looked.list.map((m) => ({ ...words(m), files: [m.missing, ...m.neededBy] }));
}

const settled = () => looking || Promise.resolve(); // tests

module.exports = { find, forGame, explain, words, andWords, mastersOf, readPluginsTxt, computeActiveSet, now, settled };
