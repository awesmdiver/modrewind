'use strict';
// "What changed on the files named in the crash, since your last good run": for each file the crash names, the change
// history's entries that touched it, newest first. Pure: the entries, the runs and the owner lookup come in.
//
// An entry touches a file when:
//   * it is about that plugin (turned on or off, moved in the load order), or
//   * it is a rule on the mod that owns the file, or a rule on another mod that points at that mod, or
//   * it installs, updates, removes, turns on or turns off the mod that owns the file.
// A mod added to or taken out of a collection never counts (it cannot affect the game), nor does a rule that was only
// re-saved the same (rule-key.js). A rule taken off and put back the other way round in one go is one "Rule changed".
// "Since your last good run" is the window before this crash's run, back to the start of the last good run before it; older
// entries are kept apart for the "Show older changes" link (OLDER_MAX of them).

const timeline = require('../timeline');
const { unchangedRuleSeqs } = require('../rule-key');
const { modNames } = require('./files-to-mods');

const OLDER_MAX = 30;
const PAIR_MS = 60 * 1000;
const RULE_KINDS = new Set(['ruleAdded', 'ruleRemoved']);
const MOD_KINDS = new Set(['installed', 'removed', 'updated', 'reinstalled', 'enabled', 'disabled']);
const PLUGIN_KINDS = new Set(['pluginEnabled', 'pluginDisabled', 'loadOrderMoved']);

const OWN = { after: 'Loads after', before: 'Loads before', requires: 'Requires', conflicts: 'Conflicts with', recommends: 'Recommends', provides: 'Provides' };
const NOW = { after: 'Now loads after', before: 'Now loads before', requires: 'Now requires', conflicts: 'Now conflicts with', recommends: 'Now recommends', provides: 'Now provides' };
const WAS = { after: 'after', before: 'before', requires: 'requires', conflicts: 'conflicts with', recommends: 'recommends', provides: 'provides' };
const BY = { after: 'Loaded after by', before: 'Loaded before by', requires: 'Required by', conflicts: 'Conflicts with', recommends: 'Recommended by', provides: 'Provided by' };

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const ms = (e) => { const v = Date.parse(e && e.time); return Number.isFinite(v) ? v : null; };
const ruleOf = (e) => (e.kind === 'ruleAdded' ? e.after : e.before) || {};
const refOf = (rule) => (rule && rule.reference) || {};
const targetKey = (rule) => { const r = refOf(rule); return String(r.id || r.logicalFileName || r.fileExpression || '').toLowerCase(); };

// The window: entries after the last good run before the crash and up to the crashed run's start.
function windowOf(unit, runs) {
    const good = (runs || []).filter((r) => r.judgement && r.judgement.result === 'good' && !r.beforeHistory && (r.end || r.start) < unit.time).pop();
    return { from: good ? (good.start || good.end) : -Infinity, to: unit.runStart || unit.time };
}

// Runs the player made between a change and the crashed run (not counting the crashed run): "1 run ago".
function runsAfter(time, unit, runs) {
    const to = unit.runStart || unit.time;
    return (runs || []).filter((r) => r.start > time && r.start < to).length;
}

function ago(n) { return n === 0 ? 'before this run' : `${n} run${n === 1 ? '' : 's'} ago`; }

// One entry (or a removed+added pair) as the card's two lines.
function lineFor(e, file, ownerId, names, pairedWith) {
    const base = { seq: e.seq, seqs: pairedWith ? [e.seq, pairedWith.seq] : [e.seq], time: ms(e), ruleChange: false };
    if (RULE_KINDS.has(e.kind)) {
        const rule = ruleOf(e);
        const ref = refOf(rule);
        const mine = e.modId === ownerId;
        const type = rule.type;
        const target = mine
            ? ((ref.id && names.get(ref.id)) || ref.logicalFileName || ref.fileExpression || ref.id || 'another mod')
            : ((e.modName && timeline.cleanModName(e.modName)) || (e.modId && names.get(e.modId)) || e.modId || 'another mod');
        if (pairedWith) {
            const was = ruleOf(pairedWith).type;
            return { ...base, ruleChange: true, pill: 'Rule changed', direction: `${mine ? NOW[type] || 'Now a rule on' : BY[type] || 'Changed rule of'} (was ${WAS[was] || was})`, other: target };
        }
        const added = e.kind === 'ruleAdded';
        const dir = mine ? (OWN[type] || 'Rule on') : (BY[type] || 'Rule from');
        return { ...base, ruleChange: true, pill: added ? 'Rule added' : 'Rule removed', direction: added ? dir : `${dir} (removed)`, other: target };
    }
    const d = timeline.describe(e, names);
    if (PLUGIN_KINDS.has(e.kind)) return { ...base, pill: d.what, direction: e.kind === 'loadOrderMoved' ? d.detail : '', other: '' };
    return { ...base, pill: d.what, direction: d.detail || '', other: '' };
}

// files: [{ file, what }]; ctx: { entries, runs, unit: { time, runStart }, owner(fileName) -> { mod: { id, name } } }.
// Returns [{ file, what, modName, changes: [...], older: [...], olderCount }], one per file, in the crash's order.
function forFiles(files, { entries = [], runs = [], unit, owner = null, picture = null } = {}) {
    if (!files || !files.length || !unit) return [];
    const names = modNames(entries, picture);
    const win = windowOf(unit, runs);
    const noop = unchangedRuleSeqs(entries);
    const usable = entries.filter((e) => e && e.kind !== 'gap' && !timeline.isCollectionEntry(e) && !noop.has(e.seq) && ms(e) !== null && ms(e) <= win.to);
    return files.map((f) => {
        const o = owner ? owner(f.file) : null;
        const ownerId = o && o.mod ? o.mod.id : null;
        const mine = [];
        for (const e of usable) {
            if (PLUGIN_KINDS.has(e.kind)) { if (same(e.plugin || e.pluginId, f.file)) mine.push(e); continue; }
            if (RULE_KINDS.has(e.kind)) {
                const ref = refOf(ruleOf(e));
                if ((ownerId && (e.modId === ownerId || ref.id === ownerId)) || same(ref.logicalFileName, f.file) || same(ref.fileExpression, f.file)) mine.push(e);
                continue;
            }
            if (MOD_KINDS.has(e.kind) && ownerId && e.modId === ownerId) mine.push(e);
        }
        // Pair a rule taken off and a rule put on the same mod's same target, close together: one "Rule changed".
        const used = new Set();
        const lines = [];
        const sorted = mine.slice().sort((a, b) => ms(b) - ms(a) || b.seq - a.seq);
        for (const e of sorted) {
            if (used.has(e.seq)) continue;
            let mate = null;
            if (RULE_KINDS.has(e.kind)) {
                mate = sorted.find((x) => x !== e && !used.has(x.seq) && RULE_KINDS.has(x.kind) && x.kind !== e.kind && x.modId === e.modId
                    && targetKey(ruleOf(x)) === targetKey(ruleOf(e)) && ruleOf(x).type !== ruleOf(e).type && Math.abs(ms(x) - ms(e)) <= PAIR_MS) || null;
            }
            used.add(e.seq);
            if (mate) used.add(mate.seq);
            const added = mate ? (e.kind === 'ruleAdded' ? e : mate) : e;
            const removed = mate ? (e.kind === 'ruleAdded' ? mate : e) : null;
            const line = lineFor(added, f.file, ownerId, names, removed);
            line.time = Math.max(ms(e), mate ? ms(mate) : 0);
            line.runsAgo = runsAfter(line.time, unit, runs);
            line.ago = ago(line.runsAgo);
            lines.push(line);
        }
        const inWindow = (l) => l.time > win.from;
        return {
            file: f.file, what: f.what || [], modName: o && o.mod ? timeline.cleanModName(o.mod.name) : null,
            changes: lines.filter(inWindow),
            older: lines.filter((l) => !inWindow(l)).slice(0, OLDER_MAX),
        };
    });
}

// The count of rule changes on the first named file in the window (the main page's amber part).
function ruleChangeCount(perFile) {
    const first = perFile && perFile[0];
    return first ? first.changes.filter((c) => c.ruleChange).length : 0;
}

module.exports = { forFiles, ruleChangeCount, windowOf, ago };
