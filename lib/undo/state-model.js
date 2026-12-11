'use strict';
// What the mods looked like at any point in the change history: the Bridge's starting picture (USING-THE-BRIDGE.md,
// recipe 13), moved forward with each entry's `after` or back with each entry's `before`. Pure: no files, no Bridge.
//
// The undo plans from two of these (now, and the target), never by replaying the history backwards as steps.
//
//   state = {
//     mods:     { modId: { name, version, archiveId, archiveName, fileId, source, installerChoices, rules: [] } },
//     enabled:  { profileId: { modId: true } },          // every profile the picture or the history names
//     profiles: { profileId: name },
//     active:   profileId,                               // the active profile
//     plugins:  { profileId, list: [{ id, name, enabled }] } | null   // load order of one profile (the active one in
//   }                                                                 // the picture: Vortex keeps only that one)

const { isCollectionId } = require('../timeline');

const MARKERS = new Set(['recordingStarted', 'watchStarted', 'gap']);

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const pluginKey = (name) => String(name || '').toLowerCase();

// When two rules are the same rule (lib/rule-key.js).
const { ruleKey } = require('../rule-key');

// Two sets of installer choices, whatever order their keys were stored in.
const stable = (v) => (Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v);
const sameChoices = (a, b) => JSON.stringify(stable(a ?? null)) === JSON.stringify(stable(b ?? null));

// What tells two versions of a mod apart (Vortex Bridge 0.38.0, lib/same-mod.js): kept only where the history has it.
const VERSION_KEYS = ['logicalFileName', 'newestFileId', 'fileMD5', 'fileSize'];
const versionKeys = (x) => Object.fromEntries(VERSION_KEYS.filter((k) => x[k] !== undefined).map((k) => [k, x[k]]));

function modFrom(m) {
    const x = m || {};
    return {
        name: x.name || null, version: x.version || null, archiveId: x.archiveId || null, archiveName: x.archiveName || null,
        fileId: x.fileId ?? null, source: clone(x.source) ?? null, installerChoices: clone(x.installerChoices) ?? null,
        rules: Array.isArray(x.rules) ? clone(x.rules) : [],
        ...versionKeys(x),
    };
}

function fromPicture(picture) {
    const s = { mods: {}, enabled: {}, profiles: {}, active: null, plugins: null, seq: 0 };
    if (!picture) return s;
    for (const [id, m] of Object.entries(picture.mods || {})) s.mods[id] = modFrom(m);
    for (const [pid, p] of Object.entries(picture.profiles || {})) {
        s.profiles[pid] = (p && p.name) || pid;
        s.enabled[pid] = {};
        for (const [modId, on] of Object.entries((p && p.enabled) || {})) if (on) s.enabled[pid][modId] = true;
    }
    s.active = picture.activeProfileId || null;
    if (picture.plugins && picture.plugins.entries) {
        const list = Object.entries(picture.plugins.entries)
            .map(([id, e]) => ({ id: pluginKey(id || (e && e.name)), name: (e && e.name) || id, enabled: !!(e && e.enabled), loadOrder: e && Number.isFinite(e.loadOrder) ? e.loadOrder : 1e9 }))
            .sort((a, b) => a.loadOrder - b.loadOrder || a.id.localeCompare(b.id))
            .map(({ id, name, enabled }) => ({ id, name, enabled }));
        s.plugins = { profileId: picture.plugins.profileId || s.active, list };
    }
    s.seq = Number.isInteger(picture.seq) ? picture.seq : 0;
    return s;
}

// A starting picture moved on to entry `seq` by the entries after it, still in the Bridge's own shape.
function rollForward(picture, entries, seq) {
    const s = fromPicture(picture);
    for (const e of entries) apply(s, e, 'forward');
    const was = (of, key) => (of && of[key]) || {};
    const out = {
        ...picture, seq, activeProfileId: s.active,
        mods: Object.fromEntries(Object.entries(s.mods).map(([id, m]) => [id, { ...was(picture.mods, id), ...m }])),
        profiles: Object.fromEntries(Object.entries(s.profiles).map(([pid, name]) => [pid, { ...was(picture.profiles, pid), name, enabled: s.enabled[pid] || {} }])),
    };
    if (s.plugins) {
        const list = s.plugins.list.map((p, i) => [p.id, { name: p.name, enabled: p.enabled, loadOrder: i }]);
        out.plugins = { ...picture.plugins, profileId: s.plugins.profileId, entries: Object.fromEntries(list) };
    }
    return out;
}

function placeAfter(list, id, afterId) {
    const i = list.findIndex((p) => p.id === id);
    if (i === -1) return;
    const [p] = list.splice(i, 1);
    if (!afterId) { list.unshift(p); return; }
    const j = list.findIndex((x) => x.id === pluginKey(afterId));
    if (j === -1) list.splice(Math.min(i, list.length), 0, p); // its neighbour is gone: leave it where it was
    else list.splice(j + 1, 0, p);
}

// One entry applied in either direction. `dir` is 'forward' (use `after`) or 'back' (use `before`).
function apply(s, e, dir) {
    if (!e || MARKERS.has(e.kind)) return;
    const fwd = dir === 'forward';
    const val = fwd ? e.after : e.before;
    const id = e.modId;
    const setEnabled = (pid, modId, on) => {
        if (!pid || !modId) return;
        if (!s.enabled[pid]) s.enabled[pid] = {};
        if (on) s.enabled[pid][modId] = true; else delete s.enabled[pid][modId];
    };
    const plugins = () => (s.plugins && (!e.profileId || e.profileId === s.plugins.profileId) ? s.plugins : null);
    switch (e.kind) {
    case 'installed': case 'removed': {
        const present = (e.kind === 'installed') === fwd;
        if (present) s.mods[id] = modFrom(val || e.after || e.before);
        else {
            delete s.mods[id];
            for (const pid of Object.keys(s.enabled)) delete s.enabled[pid][id];
        }
        break;
    }
    case 'updated':
        if (s.mods[id] && val) {
            for (const k of ['version', 'archiveId', 'archiveName', 'fileId', 'installerChoices']) {
                if (Object.prototype.hasOwnProperty.call(val, k)) s.mods[id][k] = clone(val[k]) ?? null;
            }
            // They belong to one file: never left over from the version on the other side of this change.
            for (const k of VERSION_KEYS) delete s.mods[id][k];
            Object.assign(s.mods[id], versionKeys(val));
        }
        break;
    case 'enabled': case 'disabled':
        if (val && typeof val.enabled === 'boolean') setEnabled(e.profileId, id, val.enabled);
        break;
    case 'ruleAdded': case 'ruleRemoved': {
        const m = s.mods[id];
        if (!m) break;
        const rule = e.kind === 'ruleAdded' ? e.after : e.before;
        const add = (e.kind === 'ruleAdded') === fwd;
        const k = ruleKey(rule);
        m.rules = m.rules.filter((r) => ruleKey(r) !== k);
        if (add && rule) m.rules.push(clone(rule));
        break;
    }
    case 'pluginEnabled': case 'pluginDisabled': {
        const p = plugins();
        if (!p || !val) break;
        const pid = pluginKey(e.pluginId || e.plugin);
        let item = p.list.find((x) => x.id === pid);
        if (!item) { item = { id: pid, name: e.plugin || pid, enabled: false }; p.list.push(item); }
        item.enabled = !!val.enabled;
        break;
    }
    case 'loadOrderMoved': {
        const p = plugins();
        if (!p || !val) break;
        placeAfter(p.list, pluginKey(e.pluginId || e.plugin), val.after || null);
        break;
    }
    case 'profileSwitched':
        if (val && val.profileId) {
            s.active = val.profileId;
            if (val.profileName) s.profiles[val.profileId] = val.profileName;
        }
        break;
    default: break;
    }
    if (e.profileId && e.profileName && !s.profiles[e.profileId]) s.profiles[e.profileId] = e.profileName;
}

// The state just after entry `seq` (0 = before the first entry). entries: oldest first or any order.
function stateAt(seq, { picture, entries }) {
    const s = fromPicture(picture);
    const sorted = entries.filter((e) => e && Number.isInteger(e.seq)).sort((a, b) => a.seq - b.seq);
    if (seq >= s.seq) {
        for (const e of sorted) if (e.seq > s.seq && e.seq <= seq) apply(s, e, 'forward');
    } else {
        for (const e of sorted.slice().reverse()) if (e.seq > seq && e.seq <= s.seq) apply(s, e, 'back');
    }
    s.seq = seq;
    return s;
}

function lastSeq(entries) {
    return entries.reduce((m, e) => (e && Number.isInteger(e.seq) && e.seq > m ? e.seq : m), 0);
}

// A mod added to or taken out of a collection is a change to one rule of the collection's own mod: its subject is that
// one rule ("rule:<collection id>\n<rule key>"), so its undo leaves the collection's other members alone.
const RULE_SUBJECT = 'rule:';
function memberRuleOf(e) {
    if (!e || (e.kind !== 'ruleAdded' && e.kind !== 'ruleRemoved') || !isCollectionId(e.modId)) return null;
    const rule = e.kind === 'ruleAdded' ? e.after : e.before;
    return rule && typeof rule === 'object' ? rule : null;
}
const ruleSubject = (modId, rule) => `${RULE_SUBJECT}${modId}\n${ruleKey(rule)}`;
function parseRuleSubject(subject) {
    const rest = subject.slice(RULE_SUBJECT.length);
    const i = rest.indexOf('\n');
    return { modId: rest.slice(0, i), key: rest.slice(i + 1) };
}

// What an entry touched: the mod or plugin it is about (the undo of one change brings these back).
function subjectsOf(e) {
    if (!e || MARKERS.has(e.kind)) return [];
    const member = memberRuleOf(e);
    if (member) return [ruleSubject(e.modId, member)];
    if (e.kind === 'profileSwitched') return ['profile'];
    if (['pluginEnabled', 'pluginDisabled', 'loadOrderMoved'].includes(e.kind)) return [`plugin:${pluginKey(e.pluginId || e.plugin)}`];
    return e.modId ? [`mod:${e.modId}`] : [];
}

module.exports = { sameChoices, fromPicture, rollForward, apply, stateAt, lastSeq, ruleKey, subjectsOf, memberRuleOf, parseRuleSubject, RULE_SUBJECT, pluginKey, clone, MARKERS };
