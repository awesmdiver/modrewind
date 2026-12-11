'use strict';
// Game files a crash report names (models, textures, animations and the like) and the mod whose copy won. The idea of
// matching them comes from Crash Detective's README; the code is ours.
//
// Where Crash Logger writes them: quoted values on the objects it describes ("File", "filePath", "streamName",
// "Texture[Diffuse]"...) and its MODEL LOADING section (the model being loaded and the recent requests).
//
// A named file is a clue, never proof: nothing here reaches the marks (suspects.js).
//
// A mod is named only when it is certain:
//   * the file is in Vortex's deployment record (a loose file, which wins over any archive); or there is no loose file
//     at all, exactly one archive in Data holds it, that archive is a mod's and it hasn't been written since the run
//     (fromArchives). A base game file or one copied in by hand is not listed, so nothing is said;
//   * the record kept is the one in effect at the run (never a later one), and the history shows no mod change between
//     that deployment and the run (ModRewind may have been closed for a newer one).
// A texture Crash Logger marks [MISSING] is written without quotes and is not read: nothing provides it.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const timeline = require('../timeline');
const { unchangedRuleSeqs } = require('../rule-key');
const { deploymentsAt, listSnapshots, modNames, assetFile, ASSET, ASSET_LIST } = require('./files-to-mods');
const archives = require('./archives');

const EXT = String.raw`\.(?:nif|dds|hkx|tri|btr|bto|btt|swf|wav|xwm|fuz|pex)`;
const NEWER = /\.(wav|xwm|fuz|pex)$/; // only in game file lists kept since these were added
const TOP = String.raw`(?:meshes|textures|interface|sound|music|scripts)\\`;
const AT_TOP = new RegExp(`^${TOP}`);
const UNDER_DATA = new RegExp(String.raw`(?:^|\\)data\\(?=${TOP})`);
const QUOTED = new RegExp(String.raw`"([^"\r\n]{1,260}${EXT})"`, 'gi');
const ON_STACK = new RegExp(String.raw`^\t+\[RSP\+0x[0-9A-Fa-f]+\]\s+([^"\r\n]+?${EXT})\s*$`, 'i');
const REQUEST = new RegExp(String.raw`^\t+\s*[\d.]+ ms ago\s+(.+?${EXT})(\s+\(in progress\))?\s*$`, 'i');
const MAX_NAMED = 40;
const MOD_CHANGES = new Set(['installed', 'updated', 'reinstalled', 'removed', 'enabled', 'disabled', 'ruleAdded', 'ruleRemoved']);

// A named path as the deployment record writes it (from Data, lower case), or null for a bare file name or a path
// outside Data. The game leaves out the top folder for models and textures, so it is put back by the file's type.
function dataPathOf(named) {
    let p = String(named).trim().toLowerCase().replace(/[\\/]+/g, '\\').replace(/^\\/, '');
    // A mod's own folder can be called "data", so the game's Data is the one with a top folder after it.
    const under = UNDER_DATA.exec(p);
    if (under) p = p.slice(under.index + under[0].length);
    else if (!AT_TOP.test(p)) {
        const inData = p.lastIndexOf('\\data\\');
        if (inData !== -1) p = p.slice(inData + 6);
        else if (p.startsWith('data\\')) p = p.slice(5);
    }
    if (!p.includes('\\') || p.includes(':') || !ASSET.test(p)) return null;
    if (AT_TOP.test(p)) return p;
    const top = p.endsWith('.dds') ? 'textures' : p.endsWith('.swf') ? 'interface' : p.endsWith('.pex') ? 'scripts' : /\.(wav|xwm|fuz)$/.test(p) ? 'sound' : 'meshes';
    return `${top}\\${p}`;
}

// The files a report names: what was being loaded first, then recent model requests, then the rest in report order.
function named(reportText) {
    const found = new Map(); // path -> rank
    const add = (value, rank) => {
        const p = dataPathOf(value);
        if (p && (!found.has(p) || found.get(p) > rank)) found.set(p, rank);
    };
    for (const line of String(reportText || '').split(/\r?\n/)) {
        const stack = ON_STACK.exec(line);
        const request = !stack && REQUEST.exec(line);
        if (stack) add(stack[1], 0);
        else if (request) add(request[1], request[2] ? 0 : 1);
        else if (line.includes('"')) for (const m of line.matchAll(QUOTED)) add(m[1], 2);
    }
    return [...found].sort((a, b) => a[1] - b[1]).slice(0, MAX_NAMED).map(([p]) => p);
}

// The last two game file lists opened (about 30 MB of text each on a large setup).
const cache = new Map();
function readAssets(file) {
    if (!cache.has(file)) {
        let text = null;
        try { text = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'); } catch { return null; }
        cache.set(file, text);
        if (cache.size > 2) cache.delete(cache.keys().next().value);
    }
    return cache.get(file);
}

function sourceIn(text, rel) {
    const key = `\n${rel}\t`;
    const i = text.indexOf(key);
    if (i === -1) return null;
    return text.slice(i + key.length, text.indexOf('\n', i + key.length));
}

// paths: named()'s; time: when the run started. -> [{ file, mod: { id, name } }], only those whose mod is certain.
function ownersOf(paths, time, { entries = [], picture = null, dir } = {}) {
    if (!paths.length) return [];
    const deps = deploymentsAt(time, { dir }).filter((d) => !d.later);
    const data = deps.find((d) => d.kind === 'data');
    if (!data) return [];
    const noop = unchangedRuleSeqs(entries);
    const changedSince = entries.some((e) => MOD_CHANGES.has(e.kind) && !noop.has(e.seq) && !timeline.isCollectionEntry(e)
        && Date.parse(e.time) > data.deploymentTime && Date.parse(e.time) <= time);
    if (changedSince) return [];
    const lists = [];
    for (const s of listSnapshots(dir)) {
        const d = deps.find((x) => x.kind === s.kind && x.deploymentTime === s.deploymentTime);
        if (!d) continue;
        const text = readAssets(assetFile(s.file));
        // Without Data's own list (a copy kept before there was one) nothing is certain.
        if (text === null && d.kind === 'data') return [];
        // A deployment into the game folder lists Data's files with "data\" in front.
        if (text !== null) lists.push({ text, prefix: d.kind === 'data' ? '' : 'data\\' });
    }
    const names = modNames(entries, picture);
    const out = [];
    const complete = lists.every((l) => l.text.startsWith(`\n${ASSET_LIST}\n`));
    for (const p of paths) {
        if (NEWER.test(p) && !complete) continue;
        const ids = new Set(lists.map((l) => sourceIn(l.text, l.prefix + p)).filter(Boolean));
        if (ids.size !== 1) continue; // not from a mod, or two records disagree
        const [id] = ids;
        out.push({ file: p, mod: { id, name: names.get(id) || id } });
    }
    return out;
}

// The named files that only an archive holds. loose: ownersOf's answer for the same paths; gameDir: the game's folder.
// -> the same shape as ownersOf, for those it can be sure of.
async function fromArchives(paths, loose, time, { gameDir = null, entries = [], picture = null, dir } = {}) {
    if (!gameDir) return [];
    const data = path.join(gameDir, 'Data');
    const known = new Set(loose.map((a) => a.file));
    const wanted = paths.filter((p) => !known.has(p) && !fs.existsSync(path.join(data, p)));
    if (!wanted.length) return [];
    const dep = deploymentsAt(time, { dir }).find((d) => d.kind === 'data' && !d.later);
    if (!dep) return [];
    const mods = new Map(Object.entries(dep.snapshot.files).filter(([rel]) => rel.endsWith('.bsa') && !rel.includes('\\')).map(([rel, f]) => [rel, f.source]));
    if (!mods.size) return [];
    let list;
    try { list = fs.readdirSync(data).filter((n) => /\.bsa$/i.test(n)); } catch { return []; }
    const holders = new Map(); // path -> archive names
    for (const n of list) {
        const found = await archives.holds(path.join(data, n), wanted);
        if (found === null) return []; // one unread archive could hold any of them
        for (const p of found) holders.set(p, [...(holders.get(p) || []), n]);
    }
    const names = modNames(entries, picture);
    const out = [];
    for (const p of wanted) {
        const at = holders.get(p) || [];
        const id = at.length === 1 ? mods.get(at[0].toLowerCase()) : null;
        if (!id) continue;
        try { if (fs.statSync(path.join(data, at[0])).mtimeMs > time) continue; } catch { continue; }
        out.push({ file: p, mod: { id, name: names.get(id) || id } });
    }
    return out;
}

module.exports = { named, dataPathOf, ownersOf, fromArchives };
