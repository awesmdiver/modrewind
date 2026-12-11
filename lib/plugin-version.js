'use strict';
// Puts ModRewind's own game plugin's version on its mod in Vortex. Vortex shows no version for a mod installed from a
// plain zip (only Nexus downloads get one), so ModRewind sets `attributes.version` through the Vortex Bridge's
// POST /mods/set-attributes (Vortex's own setModAttributes; USING-THE-BRIDGE.md, section 2 and "set-attributes merges").
//
//   * Only our own mod: its id or name matches the game plugin's zip name (timeline.ourPlugin, the same match the history
//     uses) AND its staging folder holds SKSE\Plugins\ModRewindRunRecorder.dll. No staging folder known: nothing is set.
//   * The version: the one in the mod's own name (ModRewind_<version>), which scripts/package-game-plugin.js takes from
//     skse/CMakeLists.txt, the same place the DLL's own version comes from. The DLL carries no Windows file version to
//     read. An old-named mod (ModMender-Game-Plugin, no version in the name) gets the plugin version from the newest run
//     file, and only when it is our only mod in Vortex (otherwise there is no telling which copy ran). Since the rename
//     to ModRewind no old-named mod holds ModRewindRunRecorder.dll, so in practice only ModRewind_<version> mods are set.
//   * Set only when Vortex has no version or an older one; never lowered. Once per mod and version: what was sent is
//     kept in data/plugin-version.json, so a failed or reverted set is not sent again until the version changes.
//   * Vortex records a change from one real version to another as "updated"; history-store leaves out the ones that
//     are ModRewind's own sets (isOwnStamp), so they never show as a player change or get undone.

const fs = require('fs');
const path = require('path');
const { dataPath, writeJsonAtomic, readJsonCached } = require('./data-dir');
const { ourPlugin, compareVersions } = require('./timeline');
const { within } = require('./safe-input');

// 000... since 1.2.0 (loaded first, to time other mods); the plain name before that.
const DLLS = ['000ModRewindRunRecorder.dll', 'ModRewindRunRecorder.dll'].map((n) => path.join('SKSE', 'Plugins', n));
const file = () => dataPath('plugin-version.json');
const blank = () => ({ sent: {}, stamps: [] });
function load() {
    const d = readJsonCached(file(), null);
    return d && typeof d === 'object' ? { sent: { ...d.sent }, stamps: Array.isArray(d.stamps) ? d.stamps.slice() : [] } : blank();
}

// The mod ids that may be our plugin: from the history's starting picture and its entries.
function candidateIds(entries, picture) {
    const ids = new Set();
    if (picture && picture.mods) for (const [id, m] of Object.entries(picture.mods)) if (ourPlugin(id) || ourPlugin(m && m.name)) ids.add(id);
    for (const e of entries || []) {
        if (!e || !e.modId) continue;
        if (ourPlugin(e.modId) || ourPlugin(e.modName) || ourPlugin(e.after && e.after.archiveName) || ourPlugin(e.before && e.before.archiveName)) ids.add(e.modId);
    }
    return [...ids];
}

// The version a mod of ours should show, or null when it cannot be told.
function wantedVersion(modId, mod, ourCount, runs) {
    const a = (mod && mod.attributes) || {};
    for (const n of [modId, a.name, a.logicalFileName, a.customFileName]) {
        const p = ourPlugin(n);
        if (p && p.version) return p.version;
    }
    if (ourCount !== 1) return null;
    const newest = [...(runs || [])].reverse().find((r) => r && r.pluginVersion);
    return newest ? newest.pluginVersion : null;
}

// A history entry that is ModRewind's own version set, not a player change.
function isOwnStamp(e, stamps = load().stamps) {
    if (!e || e.kind !== 'updated' || !e.modId) return false;
    const b = e.before || {};
    const a = e.after || {};
    if ((b.archiveId || null) !== (a.archiveId || null) || (b.fileId || null) !== (a.fileId || null)) return false;
    return stamps.some((s) => s.modId === e.modId && s.to === a.version && (s.from || null) === (b.version || null));
}

// What stamp() would decide from: our mods, their newest history entry, the plugin version that last ran, what was sent.
function decidedFrom(entries, picture, runs) {
    const ids = candidateIds(entries, picture);
    const mine = new Set(ids);
    const newest = (entries || []).reduce((m, e) => (e && mine.has(e.modId) && e.seq > m ? e.seq : m), 0);
    const ran = [...(runs || [])].reverse().find((r) => r && r.pluginVersion);
    return JSON.stringify([ids, newest, ran ? ran.pluginVersion : null, load().sent]);
}

// stamp(), but Vortex is asked again only when something it decides from has changed since the last full look. forget()
// when the Bridge stops answering: Vortex may have changed by the time it is back.
let looked = null;
function forget() { looked = null; }
async function stampIfChanged(args) {
    const key = decidedFrom(args.entries, args.picture, args.runs);
    if (key === looked) return [];
    const progress = { finished: false };
    const done = await stamp({ ...args, progress });
    // After a set, `sent` and the history have moved: the next refresh looks once more, then rests.
    looked = progress.finished && !done.length ? key : null;
    return done;
}

// client: bridge-client ({ reads, bridgePost }). Call only while the Bridge answers. Returns what was set: [{modId, from, to, ok}].
// progress.finished is set when Vortex answered everything asked of it.
async function stamp({ client, entries, picture, runs, log = () => {}, now = Date.now(), progress = {} }) {
    const ids = candidateIds(entries, picture);
    const finished = (out) => { progress.finished = true; return out; };
    if (!ids.length) return finished([]);
    const found = [];
    for (const id of ids) {
        const r = await client.reads.mod(id);
        if (!r.ok && !r.status) return []; // the Bridge went away: try again on the next refresh
        if (r.ok && r.data && r.data.mod) found.push({ id, mod: r.data.mod });
    }
    if (!found.length) return finished([]);
    const p = await client.reads.paths();
    const staging = p.ok && p.data ? p.data.stagingFolder : null;
    if (!staging) return [];
    const ours = found.filter(({ id, mod }) => {
        const dir = within(staging, mod.installationPath || id);
        return !!dir && DLLS.some((dll) => { try { return fs.statSync(path.join(dir, dll)).isFile(); } catch { return false; } });
    });
    const d = load();
    const done = [];
    let cut = false;
    for (const { id, mod } of ours) {
        const want = wantedVersion(id, mod, ours.length, runs);
        if (!want) continue;
        const have = (mod.attributes && mod.attributes.version) || null;
        if (have && compareVersions(have, want) !== -1) continue; // the same, newer, or not comparable: leave it
        if (d.sent[id] === want) continue; // sent once already
        const res = await client.bridgePost('/mods/set-attributes', { modId: id, attributes: { version: want } }, 15000);
        if (!res.ok && !res.status && !res.timedOut) { log(`plugin version: the Bridge went away before ${id} got ${want}`); cut = true; break; }
        const back = await client.reads.mod(id);
        const shown = back.ok && back.data && back.data.mod && back.data.mod.attributes ? back.data.mod.attributes.version : undefined;
        if (!res.ok && back.ok && shown !== want) { log(`plugin version: could not set ${id} to ${want} (${res.error || res.status || 'no answer'})`); }
        if (!res.ok && !back.ok) { cut = true; break; } // unknown: read again on the next refresh
        d.sent[id] = want;
        d.stamps.push({ modId: id, from: have, to: want, at: new Date(now).toISOString() });
        d.stamps = d.stamps.slice(-50);
        writeJsonAtomic(file(), d);
        const ok = shown === want;
        log(`plugin version: ${id} ${have || '(none)'} -> ${want}${ok ? '' : ' (Vortex does not show it yet)'}`);
        done.push({ modId: id, from: have, to: want, ok });
    }
    return cut ? done : finished(done);
}

module.exports = { stamp, stampIfChanged, forget, isOwnStamp, candidateIds, wantedVersion, load, DLLS, DLL: DLLS[0] };
