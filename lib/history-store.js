'use strict';
// ModRewind's own copy of the Bridge's change history (USING-THE-BRIDGE.md, recipe 13). Read from the last running
// number seen, so each sync asks only for what is new, and kept in the app's data folder so the page still shows the
// history while Vortex is closed.
//
//   data/history/<game>.jsonl         the entries, oldest first, one per line, exactly as the Bridge sent them
//   data/history/<game>.state.json    { lastSeq, gaps, recordingSince, startSeq, startedAt (the last two: see below) }
//   data/history/<game>.picture.json  the newest starting picture (fetched once per app start)
//
// A game whose history ModRewind has never held starts from now: the first read notes where the Bridge's history
// stands (startSeq, startedAt) and takes only what comes after. The picture of the setup is brought up to that point.
//
// If the Bridge's history ever starts again from a lower number (its file was deleted), the old copy is kept beside
// the new one (<game>.jsonl.before-<time>) and reading starts again from 0: nothing is thrown away.

const fs = require('fs');
const path = require('path');
const { dataPath, writeJsonAtomic, readJsonCached, fileMark, readText, appendText, exists, renameStore, listStores } = require('./data-dir');
const bridge = require('./bridge-client');
const nativePlugins = require('./native-plugins');
const pluginVersion = require('./plugin-version');

const SKYRIM_GAMES = new Set(['skyrimse', 'skyrimvr']);
const MAX_PAGES_PER_SYNC = 200; // 100,000 entries; the rest come on the next sync

function files(game) {
    const dir = dataPath('history');
    return {
        dir,
        entries: path.join(dir, `${game}.jsonl`),
        state: path.join(dir, `${game}.state.json`),
        picture: path.join(dir, `${game}.picture.json`),
    };
}

function loadState(game) {
    return { ...readJsonCached(files(game).state, { lastSeq: 0, gaps: [], recordingSince: null }) };
}

// Every complete line that parses; a cut-off last line (a crash mid-write) is skipped. The on/off flips of plugins
// the game always loads (lib/native-plugins.js) are left out, as Bridge 0.36.0 leaves them out of /history; the file
// keeps them, exactly as the Bridge sent them.
// The same list is handed out until the file, or what is left out of it, changes: never change it or its entries.
const entriesCache = new Map(); // file -> { key, list }
const NO_ENTRIES = Object.freeze([]);
function readEntries(game) {
    const file = files(game).entries;
    const mark = fileMark(file);
    if (mark === null) { entriesCache.delete(file); return NO_ENTRIES; }
    const natives = nativePlugins.ids(game);
    const stamps = pluginVersion.load().stamps; // ModRewind's own version sets (lib/plugin-version.js): not a player change
    const key = `${mark}|${[...natives].join(',')}|${JSON.stringify(stamps)}`;
    const hit = entriesCache.get(file);
    if (hit && hit.key === key) return hit.list;
    let text;
    try { text = readText(file); } catch { return NO_ENTRIES; }
    const out = [];
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let e;
        try { e = JSON.parse(line); } catch { continue; /* torn line */ }
        if (!nativePlugins.isNativeOnOff(e, natives) && !pluginVersion.isOwnStamp(e, stamps)) out.push(e);
    }
    entriesCache.set(file, { key, list: out });
    return out;
}

// A plugin the game always loads reads as on, whatever Vortex's filler flag said when the picture was taken (as
// Bridge 0.36.0 writes it), so an undo never tries to turn one back on or off. Shared like readEntries.
const pictureCache = new Map(); // file -> { key, value }
function readPicture(game) {
    const file = files(game).picture;
    const mark = fileMark(file);
    if (mark === null) { pictureCache.delete(file); return null; }
    const natives = nativePlugins.ids(game);
    const key = `${mark}|${[...natives].join(',')}`;
    const hit = pictureCache.get(file);
    if (hit && hit.key === key) return hit.value;
    let p;
    try { p = JSON.parse(readText(file)); } catch { return null; }
    const entries = p && p.plugins && p.plugins.entries;
    if (entries && typeof entries === 'object') {
        for (const id of Object.keys(entries)) {
            const e = entries[id];
            if (e && typeof e === 'object' && natives.has(String(id).toLowerCase())) e.enabled = true;
        }
    }
    pictureCache.set(file, { key, value: p });
    return p;
}

// What the Bridge looks like right now, for the first-run checks:
//   { state: 'ok' | 'down' | 'busy' | 'old' | 'no-history' | 'other-game', version, gameId }
async function bridgeStatus(client = bridge) {
    const h = await client.health();
    if (!h.ok) return { state: h.timedOut ? 'busy' : 'down', version: null, gameId: null };
    const version = h.data && typeof h.data.version === 'string' ? h.data.version : null;
    const gameId = h.data && h.data.gameId ? String(h.data.gameId) : null;
    if (!client.versionAtLeast(version, client.MIN_HISTORY_VERSION)) return { state: 'old', version, gameId };
    if (gameId && !SKYRIM_GAMES.has(gameId)) return { state: 'other-game', version, gameId };
    return { state: 'ok', version, gameId };
}

// The Bridge's picture is from when Vortex last started. Where our history starts later than that, the entries in
// between are applied to it (they are not our history: never listed, never undone). null when they couldn't be read.
async function upToStart(client, picture, startSeq) {
    let since = Number.isInteger(picture.seq) ? picture.seq : 0;
    if (!startSeq || since >= startSeq) return picture;
    const between = [];
    for (let page = 0; since < startSeq && page < MAX_PAGES_PER_SYNC; page++) {
        const r = await client.historyPage(since);
        if (!r.ok || !r.data || !Array.isArray(r.data.entries)) return null;
        const fresh = r.data.entries.filter((e) => e && Number.isInteger(e.seq) && e.seq > since).sort((a, b) => a.seq - b.seq);
        if (!fresh.length) break;
        between.push(...fresh.filter((e) => e.seq <= startSeq));
        since = fresh[fresh.length - 1].seq;
    }
    return require('./undo/state-model').rollForward(picture, between, startSeq);
}

// Reads what is new since the last sync. Returns { status, game, added, restarted }.
async function sync({ client = bridge, wantPicture = false, log = () => {} } = {}) {
    const status = await bridgeStatus(client);
    if (status.state !== 'ok') return { status, game: null, added: 0 };
    const game = status.gameId || 'skyrimse';
    const f = files(game);

    const info = await client.historyInfo();
    if (!info.ok) return { status: { ...status, state: 'no-history' }, game, added: 0 };

    const st = loadState(game);
    // Never held: neither file is there. A database lost with no good backup had a history, so it is read again.
    if (!exists(f.state) && !exists(f.entries) && !require('./storage').repaired()) {
        Object.assign(st, { lastSeq: info.data.lastSeq || 0, startSeq: info.data.lastSeq || 0, startedAt: Date.now(), needPicture: true });
        writeJsonAtomic(f.state, st); // first, so a stop here never brings the old history in after all
        appendText(f.entries, ''); // the game is known (knownGames) with nothing in its history yet
        log(`a new history for ${game}: it starts from change ${st.startSeq}`);
    }
    const before = JSON.stringify(st);
    let restarted = false;
    if (info.data.lastSeq !== null && info.data.lastSeq !== undefined && info.data.lastSeq < st.lastSeq) {
        restarted = true;
        renameStore(f.entries, `${f.entries}.before-${Date.now()}`);
        st.lastSeq = 0;
        delete st.startSeq; // the new numbering is read from its beginning
        st.restartedAt = Date.now(); // numbers noted before this mean other entries (lib/undo/spans.js)
        // The old picture belongs to the old numbering: set it aside, and ask until the new one is here.
        renameStore(f.picture, `${f.picture}.before-${Date.now()}`);
        st.needPicture = true;
        log(`the Bridge's history starts again from ${info.data.lastSeq}; kept the old copy`);
    }

    let added = 0;
    const nothingNew = !restarted && info.data.lastSeq === st.lastSeq;
    for (let page = 0; !nothingNew && page < MAX_PAGES_PER_SYNC; page++) {
        const r = await client.historyPage(st.lastSeq);
        if (!r.ok || !r.data || !Array.isArray(r.data.entries)) break;
        const fresh = r.data.entries.filter((e) => e && Number.isInteger(e.seq) && e.seq > st.lastSeq).sort((a, b) => a.seq - b.seq);
        if (fresh.length) {
            appendText(f.entries, fresh.map((e) => JSON.stringify(e)).join('\n') + '\n');
            st.lastSeq = fresh[fresh.length - 1].seq;
            added += fresh.length;
        }
        if (!r.data.more || !fresh.length) break;
    }
    st.gaps = Array.isArray(info.data.gaps) ? info.data.gaps : [];
    st.recordingSince = info.data.recordingSince || null;
    if (wantPicture || st.needPicture) {
        const p = await client.picture();
        const ready = p.ok && p.data ? await upToStart(client, p.data, st.startSeq) : null;
        if (ready) { writeJsonAtomic(f.picture, ready); delete st.needPicture; }
    }
    if (restarted || JSON.stringify(st) !== before || !exists(f.state)) writeJsonAtomic(f.state, st);
    if (readJsonCached(currentFile(), {}).game !== game) writeJsonAtomic(currentFile(), { game });
    return { status, game, added, restarted };
}

// The game whose history we have, newest touched first (for when Vortex is closed).
function knownGames() {
    return listStores('history').filter((s) => /\.jsonl$/.test(s.name))
        .sort((a, b) => b.mtime - a.mtime)
        .map((s) => s.name.replace(/\.jsonl$/, ''))
        .filter((g) => SKYRIM_GAMES.has(g));
}

const currentFile = () => dataPath('history', 'current.json');

// The game Vortex had open at the last sync (SE and VR each keep a history, and the newest file is not always the one
// in use). Before any sync noted it: the newest touched.
function currentGame() {
    const games = knownGames();
    const noted = readJsonCached(currentFile(), {}).game;
    return games.includes(noted) ? noted : games[0] || null;
}

module.exports = { NO_ENTRIES, sync, bridgeStatus, readEntries, readPicture, loadState, knownGames, currentGame, files };
