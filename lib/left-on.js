'use strict';
// See why's "a patch left on without its mod": among the changes since the last good run, a mod M that was turned off
// (or removed) while a mod P that was still on shares files with it. P overwrote some of M's files (the same paths, for
// example SKSE\Plugins\AdvancedNudityDetection.dll), so P is most likely a patch or fix for M and still needs M's
// plugin, scripts or settings. The real case (2026-12-04): Vortex turned off Advanced Nudity Detection while its menu
// crash fix (a newer DLL only) was installed; Skyrim crashed at startup inside that DLL.
//
// How "shares files" is known (Vortex only, read-only): ModRewind's own snapshots of Vortex's deployment record
// (lib/evidence/files-to-mods.js). M's files are the ones it owned in the deployments before it was turned off;
// P shares one when, in the deployment the run used, that same path came from P. Only the files those snapshots keep
// count (DLLs, exes and plugins), which is what a crash can point at. Mod Organizer 2: not yet (it has no deployment
// record; its mod folders would have to be listed).
//
// A new version of M shares those files too, and M is not missing then. M is never reported when another version of it
// is on (lib/same-mod.js), or, installed by hand, when the mod holding its files holds every one of them and the two
// names differ only by version.

const fs = require('fs');
const timeline = require('./timeline');
const filesToMods = require('./evidence/files-to-mods');
const stateModel = require('./undo/state-model');
const sameMod = require('./same-mod');

const KINDS = new Set(['disabled', 'removed']);

// The pure part. changes: history entries since the last good run (oldest first). on(id): was the mod on when the run
// started. nameOf(id, entry). filesBefore(modId, ms) -> [{ key, relPath }] (key: "<deployment kind>|<rel>").
// ownerAt(key) -> the mod id whose copy the run used, or null. modOf(id) -> the mod as the history holds it;
// onIds: every mod that was on.
// -> [{ mod: {id, name}, patch: {id, name}, kind, time, files: [relPath] }], newest change first.
function find({ changes = [], on, nameOf, filesBefore, ownerAt, modOf = () => null, onIds = [] }) {
    const seen = new Set();
    const out = [];
    for (const e of changes.slice().reverse()) {
        if (!e || !KINDS.has(e.kind) || !e.modId || seen.has(e.modId)) continue;
        seen.add(e.modId);
        if (on(e.modId)) continue; // turned back on before the run
        const gone = modOf(e.modId);
        if (onIds.some((id) => id !== e.modId && sameMod.sameLine(gone, modOf(id)))) continue; // replaced, not missing
        const at = Date.parse(e.time);
        const byPatch = new Map();
        const had = filesBefore(e.modId, at) || [];
        for (const f of had) {
            const owner = ownerAt(f.key);
            if (!owner || owner === e.modId || !on(owner) || timeline.isCollectionId(owner)) continue;
            if (!byPatch.has(owner)) byPatch.set(owner, []);
            byPatch.get(owner).push(f.relPath);
        }
        for (const [pid, files] of byPatch) {
            if (files.length === had.length && sameMod.namesDifferOnlyByVersion(gone, modOf(pid))) continue;
            out.push({ mod: { id: e.modId, name: nameOf(e.modId, e) }, patch: { id: pid, name: nameOf(pid, null) }, kind: e.kind, time: at, files });
        }
    }
    return out;
}

// How many deployments back one mod's files are gathered from.
const LOOK_BACK = 20;

// The files a mod owned in the deployments before `time` that list it, per kind, newest back to the first one without
// it. Not only the newest: a patch installed earlier had already taken over the shared file there, leaving the mod only
// its other files.
function filesBeforeFrom(dir) {
    const read = new Map();
    const load = (file) => {
        if (!read.has(file)) {
            let snap = null;
            try { snap = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* unreadable */ }
            read.set(file, snap);
        }
        return read.get(file);
    };
    return (modId, time) => {
        const snaps = filesToMods.listSnapshots(dir).filter((s) => s.deploymentTime <= time).reverse();
        const seen = new Map(); // kind -> deployments listing the mod so far; Infinity once done
        const out = new Map();
        for (const s of snaps) {
            const n = seen.get(s.kind) || 0;
            if (n >= LOOK_BACK) continue;
            const snap = load(s.file);
            if (!snap) continue;
            const mine = Object.entries(snap.files || {}).filter(([, f]) => f && f.source === modId);
            if (!mine.length) {
                if (n) seen.set(s.kind, Infinity);
                continue;
            }
            seen.set(s.kind, n + 1);
            for (const [rel, f] of mine) {
                const key = `${s.kind}|${rel}`;
                if (!out.has(key)) out.set(key, { key, relPath: f.relPath });
            }
        }
        return [...out.values()];
    };
}

// For one run of the view: the history since the last good run, the mods as they were when it started, and the
// deployment it used. entries/picture: the history (lib/history-store.js). [] when the run has no last good run.
function forRun(view, runId, { entries = [], picture = null, dir } = {}) {
    try {
        const runs = (view && view.runs) || [];
        const i = runs.findIndex((r) => r.id === runId);
        if (i === -1 || !picture) return [];
        const run = runs[i];
        const good = runs.slice(i + 1).find((r) => r.type !== 'undo' && r.result === 'good' && !r.beforeHistory);
        if (!good) return [];
        // The same window as See why's "Changed since the last good run": the history files a change under the run
        // that started after it, so a mod turned off while the good run was still open counts (the real case).
        const from = good.start || good.end;
        const to = run.start || run.end;
        if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
        const changes = entries.filter((e) => { const at = Date.parse(e.time); return at > from && at <= to; });
        if (!changes.some((e) => KINDS.has(e.kind))) return [];
        const seq = entries.reduce((m, e) => (e && Number.isInteger(e.seq) && e.seq > m && Date.parse(e.time) <= to ? e.seq : m), 0);
        const state = stateModel.stateAt(seq, { picture, entries });
        const enabled = (state.enabled && state.enabled[state.active]) || {};
        const deps = filesToMods.deploymentsAt(to, { dir });
        const names = filesToMods.modNames(entries, picture);
        // A removed mod is no longer in the state: what it was is in the entry that removed it.
        const removed = new Map(entries.filter((e) => e.kind === 'removed' && e.before).map((e) => [e.modId, e.before]));
        return find({
            changes,
            modOf: (id) => state.mods[id] || removed.get(id) || (picture.mods && picture.mods[id]) || null,
            onIds: Object.keys(enabled).filter((id) => enabled[id]),
            on: (id) => !!enabled[id],
            nameOf: (id, e) => timeline.cleanModName((e && e.modName) || (state.mods[id] && state.mods[id].name) || names.get(id) || id),
            filesBefore: filesBeforeFrom(dir),
            ownerAt: (key) => {
                const bar = key.indexOf('|');
                const d = deps.find((x) => x.kind === key.slice(0, bar));
                const f = d && d.snapshot.files[key.slice(bar + 1)];
                return f ? f.source : null;
            },
        });
    } catch {
        return [];
    }
}

module.exports = { find, forRun, filesBeforeFrom };
