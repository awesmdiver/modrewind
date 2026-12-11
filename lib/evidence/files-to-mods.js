'use strict';
// Which mod a file in a crash came from, by what Vortex had deployed at the time of the run, not by what the staging
// folders hold today.
//
// Vortex writes a deployment record beside each folder it deploys to (vortex.deployment.json in Data, and
// vortex.deployment.<type>.json in the game folder for root files such as ENB or ReShade): every deployed file with
// the mod ("source", its staging folder name, which is the mod's id) whose copy won. ModRewind reads it (never writes)
// and keeps a small snapshot of the lines it needs (DLLs, exes and plugins) each time Vortex deploys, so a crash days
// later is matched against the deployment that was live when the game ran. Beside it, a compressed list of the game
// files (models, textures, animations and the like) for lib/evidence/asset-files.js: hundreds of thousands of lines,
// so it is kept apart and only opened when a crash report names a game file.
//
// For a run older than the first snapshot, the oldest snapshot is used and the answer says so (basis
// "later-deployment"); when the history shows that mod was installed or updated between the run and that snapshot, the
// owner is marked uncertain. A file that no deployment lists is "not from a mod".

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');
const { promisify } = require('util');
const { dataPath, writeJsonAtomic, readJson } = require('../data-dir');

const WANTED = /\.(dll|exe|asi|esp|esm|esl|bsa)$/i;
const ASSET = /\.(nif|dds|hkx|tri|btr|bto|btt|swf|wav|xwm|fuz|pex)$/i;
// The first line of a game file list says which kinds it holds; a list without it was kept before sounds and scripts
// (and before archives were kept in the copy itself), and is written again while its deployment is still the live one.
const ASSET_LIST = '#2';
const SNAPSHOT_DIR = () => dataPath('deployments');

// The deployment records next to a game: Data\vortex.deployment.json and <game>\vortex.deployment*.json.
// A game's Data folder can hold thousands of files, and this is asked every refresh: a folder is listed again only when
// its time says something in it was added, removed or renamed.
const listed = new Map(); // folder -> { mtimeMs, names }
function deploymentNames(dir) {
    const { mtimeMs } = fs.statSync(dir);
    const hit = listed.get(dir);
    if (hit && hit.mtimeMs === mtimeMs) return hit.names;
    const names = fs.readdirSync(dir).filter((n) => /^vortex\.deployment(?:\.[a-z0-9_-]+)?\.json$/i.test(n));
    listed.set(dir, { mtimeMs, names });
    return names;
}

function manifestFiles(gameDir) {
    if (!gameDir) return [];
    const out = [];
    const add = (dir, kind) => {
        try {
            for (const n of deploymentNames(dir)) {
                const m = /^vortex\.deployment(?:\.([a-z0-9_-]+))?\.json$/i.exec(n);
                out.push({ file: path.join(dir, n), kind: kind || (m[1] ? `root-${m[1].toLowerCase()}` : 'root') });
            }
        } catch { /* folder missing */ }
    };
    add(path.join(gameDir, 'Data'), 'data');
    add(gameDir, null);
    return out.filter((f, i, all) => all.findIndex((g) => g.file === f.file) === i);
}

// Reads one deployment record line by line (the real one can be hundreds of MB), keeping only the wanted files, and
// the game files as "path<tab>mod" lines when asked.
// Vortex writes it indented, one key per line, so a line ending in { or [ opens a level and a line that is only a closing
// bracket ends one: a file's own lists (Vortex's "merged") never end the list of files. A record written any other way
// (all on one line) is parsed whole, up to 64 MB. A record that stops part way (Vortex still writing it) is an error, so
// it is read again later instead of being kept short.
async function scanManifest(file, { assets = false } = {}) {
    const stat = fs.statSync(file);
    const out = { deploymentTime: null, targetPath: null, gameId: null, files: {} };
    if (assets) out.assets = [];
    const keep = (rel, source) => {
        if (!rel || !source) return;
        if (WANTED.test(rel)) out.files[rel.toLowerCase().replace(/\//g, '\\')] = { relPath: rel, source };
        else if (assets && ASSET.test(rel)) out.assets.push(`${rel.toLowerCase().replace(/\//g, '\\')}\t${source}`);
    };
    const stream = fs.createReadStream(file, { encoding: 'utf8' });
    const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
    let rel = null;
    let source = null;
    let level = 0; // braces and brackets open
    let inFiles = false;
    let started = false;
    let whole = false;
    const str = (line) => { try { return JSON.parse(line.slice(line.indexOf(':') + 1).trim().replace(/,$/, '')); } catch { return null; } };
    for await (const line of lines) {
        const t = line.trim();
        if (!t) continue;
        if (!started) {
            started = true;
            if (t !== '{') { whole = true; break; }
        }
        if (t === '}' || t === '},' || t === ']' || t === '],') {
            level--;
            if (inFiles && level === 2 && t[0] === '}') { keep(rel, source); rel = null; source = null; }
            if (level < 2) inFiles = false;
            continue;
        }
        if (level === 1) {
            if (t.startsWith('"deploymentTime"')) out.deploymentTime = Number(str(t));
            else if (t.startsWith('"targetPath"')) out.targetPath = str(t);
            else if (t.startsWith('"gameId"')) out.gameId = str(t);
            else if (t.startsWith('"files"') && t.endsWith('[')) inFiles = true;
        } else if (inFiles && level === 3) {
            if (t.startsWith('"relPath"')) rel = str(t);
            else if (t.startsWith('"source"')) source = str(t);
        }
        const last = t[t.length - 1];
        if (last === '{' || last === '[') level++;
    }
    stream.destroy();
    if (!whole && level !== 0) throw new Error('deployment record is cut off');
    if (whole) {
        if (stat.size > 64 * 1024 * 1024) throw new Error('deployment record too large to read whole');
        const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
        out.deploymentTime = j.deploymentTime ?? null;
        out.targetPath = j.targetPath ?? null;
        out.gameId = j.gameId ?? null;
        for (const f of j.files || []) keep(f.relPath, f.source);
    }
    return out;
}

function snapshotName(kind, deploymentTime) {
    return `${kind.replace(/[^a-z0-9_-]/gi, '_')}-${deploymentTime}.json`;
}

function listSnapshots(dir = SNAPSHOT_DIR()) {
    try {
        return fs.readdirSync(dir).map((n) => /^(.+)-(\d+)\.json$/.exec(n)).filter(Boolean)
            .map((m) => ({ kind: m[1], deploymentTime: Number(m[2]), file: path.join(dir, m[0]) }))
            .sort((a, b) => a.deploymentTime - b.deploymentTime);
    } catch { return []; }
}

const assetFile = (snapshotFile) => snapshotFile.replace(/\.json$/, '.assets.gz');

// The game file list beside a snapshot: every line starts and ends with a line break, so one path can be searched for.
async function writeAssets(snapshotFile, lines) {
    const tmp = `${assetFile(snapshotFile)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, await promisify(zlib.gzip)(`\n${ASSET_LIST}\n${lines.join('\n')}\n`));
    fs.renameSync(tmp, assetFile(snapshotFile));
}

function hasCurrentList(snapshotFile) {
    try { return zlib.gunzipSync(fs.readFileSync(assetFile(snapshotFile))).subarray(0, ASSET_LIST.length + 2).toString() === `\n${ASSET_LIST}\n`; } catch { return false; }
}

// Takes a snapshot of each deployment record whose deployment time is new. Cheap when nothing changed (one stat each).
const seenStat = new Map();
const snapCache = new Map(); // snapshot file -> its contents
async function recordSnapshots(gameDir, { dir = SNAPSHOT_DIR(), log = () => {} } = {}) {
    const taken = [];
    for (const m of manifestFiles(gameDir)) {
        let st;
        try { st = fs.statSync(m.file); } catch { continue; }
        const key = `${st.size}:${st.mtimeMs}`;
        if (seenStat.get(m.file) === key) continue;
        try {
            const scan = await scanManifest(m.file, { assets: true });
            seenStat.set(m.file, key);
            if (!Number.isFinite(scan.deploymentTime)) continue;
            const target = path.join(dir, snapshotName(m.kind, scan.deploymentTime));
            const have = fs.existsSync(target);
            fs.mkdirSync(dir, { recursive: true });
            // Also for a copy of this same deployment kept before the game file list was, or by an older list: then the
            // copy itself is written again too (older copies don't keep the archives).
            const current = hasCurrentList(target);
            if (!current) await writeAssets(target, scan.assets);
            if (have && current) continue;
            snapCache.delete(target);
            writeJsonAtomic(target, { format: 1, kind: m.kind, deploymentTime: scan.deploymentTime, takenAt: Date.now(), targetPath: scan.targetPath, gameId: scan.gameId, files: scan.files });
            if (!have) taken.push(target);
        } catch (e) {
            log(`deployment record not read (${path.basename(m.file)}): ${e.message}`);
        }
    }
    return taken;
}

// The deployment in effect at a time, per kind: the newest snapshot at or before it, else the oldest after it.
const SNAPSHOTS_KEPT = 12; // the last used, so a long-running tray doesn't keep every deployment it ever read
function loadSnapshot(file) {
    let snap = snapCache.get(file);
    if (snap === undefined) snap = readJson(file, null);
    else snapCache.delete(file);
    snapCache.set(file, snap);
    if (snapCache.size > SNAPSHOTS_KEPT) snapCache.delete(snapCache.keys().next().value);
    return snap;
}

function deploymentsAt(time, { dir = SNAPSHOT_DIR() } = {}) {
    const byKind = new Map();
    for (const s of listSnapshots(dir)) {
        if (!byKind.has(s.kind)) byKind.set(s.kind, []);
        byKind.get(s.kind).push(s);
    }
    const out = [];
    for (const [kind, list] of byKind) {
        const before = list.filter((s) => s.deploymentTime <= time);
        const pick = before.length ? before[before.length - 1] : list[0];
        const snap = loadSnapshot(pick.file);
        if (snap) out.push({ kind, deploymentTime: pick.deploymentTime, later: pick.deploymentTime > time, snapshot: snap });
    }
    // Data first: an SKSE plugin there wins over a same-named file elsewhere.
    return out.sort((a, b) => (a.kind === 'data' ? -1 : b.kind === 'data' ? 1 : 0));
}

// Mod names from the history (newest name wins) and the starting picture.
function modNames(entries = [], picture = null) {
    const names = new Map();
    if (picture && picture.mods) for (const [id, m] of Object.entries(picture.mods)) if (m && m.name) names.set(id, m.name);
    for (const e of entries) if (e.modId && e.modName) names.set(e.modId, e.modName);
    return names;
}

// Did the history change this mod's files between two times (an install, update, reinstall or removal)?
function changedBetween(modId, from, to, entries) {
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    return entries.some((e) => e.modId === modId && ['installed', 'updated', 'reinstalled', 'removed'].includes(e.kind)
        && Date.parse(e.time) > lo && Date.parse(e.time) <= hi);
}

// Makes a lookup for one moment: owner(fileName, modulePath?) gives
//   { file, mod: {id, name}, basis, deploymentTime, uncertain? }   for a mod's file
//   { file, mod: null, notFromMod: true, basis }                   when no deployment lists it
//   { file, mod: null, unknown: true }                             when there is no deployment record at all
function ownersAt(time, { entries = [], picture = null, dir } = {}) {
    const deps = deploymentsAt(time, { dir });
    const names = modNames(entries, picture);
    const byBase = new Map(); // file name -> first entry, Data's SKSE\Plugins first
    for (const d of deps) {
        const rels = Object.keys(d.snapshot.files).sort((a, b) => Number(!a.startsWith('skse\\plugins\\')) - Number(!b.startsWith('skse\\plugins\\')));
        for (const rel of rels) {
            const base = rel.slice(rel.lastIndexOf('\\') + 1);
            if (!byBase.has(base)) byBase.set(base, { d, rel });
        }
    }
    const describe = (d, rel) => {
        const f = d.snapshot.files[rel];
        const id = f.source;
        const out = { file: f.relPath, mod: { id, name: names.get(id) || id }, basis: d.later ? 'later-deployment' : 'deployment-at-run', deploymentTime: d.deploymentTime };
        if (d.later && changedBetween(id, time, d.deploymentTime, entries)) out.uncertain = 'This mod was installed, updated or removed after the run, so it may not have owned this file then.';
        return out;
    };
    return function owner(fileName, modulePath = null) {
        const name = String(fileName || '');
        if (!deps.length) return { file: name, mod: null, unknown: true };
        if (modulePath) {
            for (const d of deps) {
                const target = String(d.snapshot.targetPath || '').toLowerCase().replace(/[\\/]+$/, '');
                const p = String(modulePath).toLowerCase();
                if (target && p.startsWith(`${target}\\`)) {
                    const rel = p.slice(target.length + 1);
                    if (d.snapshot.files[rel]) return describe(d, rel);
                }
            }
        }
        const hit = byBase.get(name.toLowerCase());
        if (hit) return describe(hit.d, hit.rel);
        const later = deps.some((d) => d.later);
        return { file: name, mod: null, notFromMod: true, basis: later ? 'later-deployment' : 'deployment-at-run' };
    };
}

module.exports = { manifestFiles, scanManifest, recordSnapshots, listSnapshots, deploymentsAt, ownersAt, modNames, changedBetween, assetFile, WANTED, ASSET, ASSET_LIST };
