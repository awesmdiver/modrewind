'use strict';
// The plugins the game always loads (its masters and DLCs, _ResourcePack.esl, the Creation Club plugins): "native" in
// Vortex. Vortex keeps a meaningless on/off flag for them that flips by itself; Bridge 0.36.0 stops recording those
// flips and leaves the old ones out of /history (USING-THE-BRIDGE.md, recipe 13). ModRewind's own copy was fetched
// before that, so it leaves them out on read too: the copy itself is never rewritten (history-store.readEntries).
//
// Decided the way the Bridge decides (vortex-bridge history.js nativePluginIds, MIT, our own project), from:
//   1. Vortex's built-in list for the game, copied from the Bridge (which copied it from Vortex's gameSupport.ts);
//   2. the lines of <game folder>\Skyrim.ccc; the game folder comes from the newest run file (its game_path);
//   3. the Bridge's own answer for one plugin, GET /plugins/:name, whose flags carry `native` (what Vortex's Plugins
//      page knows). Asked only for plugins that have on/off entries and are not settled by 1 and 2; a `null` flags
//      answer (the Plugins page has not read them yet) is asked again later, never guessed.
// What was learned is kept in data/native-plugins.json.

const fs = require('fs');
const path = require('path');
const { dataPath, writeJsonAtomic, readJsonCached } = require('./data-dir');

const BUILT_IN = {
    skyrimse: ['skyrim.esm', 'update.esm', 'dawnguard.esm', 'hearthfires.esm', 'dragonborn.esm',
        'ccbgssse002-exoticarrows.esl', 'ccbgssse003-zombies.esl', 'ccbgssse004-ruinsedge.esl',
        'ccbgssse006-stendarshammer.esl', 'ccbgssse007-chrysamere.esl', 'ccbgssse010-petdwarvenarmoredmudcrab.esl',
        'ccbgssse014-spellpack01.esl', 'ccbgssse019-staffofsheogorath.esl', 'ccbgssse021-lordsmail.esl',
        'ccmtysse001-knightsofthenine.esl', 'ccqdrsse001-survivalmode.esl', 'cctwbsse001-puzzledungeon.esm',
        'cceejsse001-hstead.esl'],
    skyrimvr: ['skyrim.esm', 'update.esm', 'dawnguard.esm', 'hearthfires.esm', 'dragonborn.esm', 'skyrimvr.esm'],
};
const CCC = { skyrimse: 'Skyrim.ccc' };
const GAME_EXE = { 'skyrimse.exe': 'skyrimse', 'skyrimvr.exe': 'skyrimvr' };
const ASK_AGAIN_MS = 10 * 60 * 1000;
const MAX_ASKS_PER_REFRESH = 40;

const file = () => dataPath('native-plugins.json');
const blank = () => ({ gameDirs: {}, bridge: {} });
const peek = () => { const d = readJsonCached(file(), null); return d && typeof d === 'object' ? { ...blank(), ...d } : blank(); }; // read only
const load = () => structuredClone(peek()); // to change and save

const cccCache = new Map(); // file -> { mtimeMs, ids }
function readCcc(f) {
    let st;
    try { st = fs.statSync(f); } catch { return []; }
    const hit = cccCache.get(f);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.ids;
    let ids;
    try { ids = fs.readFileSync(f, 'latin1').split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter(Boolean); } catch { ids = []; }
    cccCache.set(f, { mtimeMs: st.mtimeMs, ids });
    return ids;
}

const key = (id) => String(id || '').toLowerCase();

// Every plugin id (lower case) the game always loads, as far as ModRewind knows.
function ids(game) {
    const d = peek();
    const out = new Set(BUILT_IN[game] || []);
    const dir = d.gameDirs[game];
    if (typeof dir === 'string' && dir && CCC[game]) for (const id of readCcc(path.join(dir, CCC[game]))) out.add(id);
    const b = d.bridge[game];
    if (b && Array.isArray(b.native)) for (const id of b.native) out.add(key(id));
    return out;
}

const isOnOff = (e) => !!e && (e.kind === 'pluginEnabled' || e.kind === 'pluginDisabled');
// An on/off entry for a plugin the game always loads: noise, never shown or undone.
const isNativeOnOff = (e, natives) => isOnOff(e) && natives.has(key(e.pluginId || e.plugin));

// The game folder, from the newest run file that names its game (SkyrimSE.exe / SkyrimVR.exe).
function rememberGameDir(runs) {
    const d = load();
    let changed = false;
    for (const r of [...(runs || [])].reverse()) {
        if (!r || typeof r.gamePath !== 'string' || !r.gamePath) continue;
        const game = GAME_EXE[path.basename(r.gamePath).toLowerCase()];
        if (!game || d.gameDirs[game]) continue;
        d.gameDirs[game] = path.dirname(r.gamePath);
        changed = true;
    }
    if (changed) writeJsonAtomic(file(), d);
}

// Asks the Bridge about plugins with on/off entries that 1 and 2 do not settle. Call only while the Bridge is up and
// has `game` open. client.reads.plugin(name) -> { ok, data: { found, flags } }.
async function learnFromBridge(game, entries, client, now = Date.now()) {
    const known = ids(game);
    const d = load();
    const b = d.bridge[game] || (d.bridge[game] = { native: [], notNative: [], askedAt: {} });
    b.askedAt = b.askedAt || {};
    const settled = new Set([...known, ...(b.notNative || []).map(key)]);
    const ask = new Map();
    for (const e of entries || []) {
        if (!isOnOff(e)) continue;
        const id = key(e.pluginId || e.plugin);
        if (!id || settled.has(id) || ask.has(id)) continue;
        if (b.askedAt[id] && now - b.askedAt[id] < ASK_AGAIN_MS) continue;
        ask.set(id, e.plugin || e.pluginId);
        if (ask.size >= MAX_ASKS_PER_REFRESH) break;
    }
    if (!ask.size) return 0;
    let learned = 0;
    for (const [id, name] of ask) {
        const r = await client.reads.plugin(name);
        if (!r.ok && !r.status) break; // the Bridge went away: try again on the next refresh
        const flags = r.ok && r.data && r.data.found ? r.data.flags : null;
        if (!Array.isArray(flags)) { b.askedAt[id] = now; continue; } // not read by Vortex yet: ask again later
        delete b.askedAt[id];
        (flags.includes('native') ? b.native : b.notNative).push(id);
        learned++;
    }
    writeJsonAtomic(file(), d);
    return learned;
}

module.exports = { ids, isNativeOnOff, rememberGameDir, learnFromBridge, BUILT_IN };
