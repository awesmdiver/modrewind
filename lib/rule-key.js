'use strict';
// When two Vortex mod rules are the same rule, and which recorded rule changes are not changes at all. Pure.
//
// Vortex sometimes re-saves every rule of a mod with only its idHint added or dropped (idHint is a lookup shortcut
// Vortex fills in for itself; the rule still points at the same mod). The Bridge compares rules whole, so it records
// each one as "rule removed" plus "rule added" in the same batch. A real night (2026-12-03, 10:38 PM): two batches of 432
// and 436 entries on 3 mods, of which 4 were rules that were really new and the rest the same rules re-saved.

// Vortex's ruleEqual: {type, reference} with archiveId, description and instructions left out; idHint too (see above),
// and a versionMatch of "*" (any version), which says no more than none at all: the same re-save writes one where
// there was none, or drops it.
function ruleKey(rule) {
    if (!rule || typeof rule !== 'object') return '';
    const ref = { ...(rule.reference || {}) };
    delete ref.archiveId; delete ref.description; delete ref.instructions; delete ref.idHint;
    if (ref.versionMatch === '*') delete ref.versionMatch;
    const sorted = (o) => (o && typeof o === 'object' && !Array.isArray(o)
        ? Object.keys(o).sort().reduce((a, k) => { a[k] = sorted(o[k]); return a; }, {})
        : o);
    return JSON.stringify({ type: rule.type, reference: sorted(ref) });
}

const isRuleKind = (k) => k === 'ruleAdded' || k === 'ruleRemoved';

// The seqs of rule entries that change nothing: within one batch, a rule on a mod that ends the batch the way it began
// (taken off and put back the same, in either order). Returns a Set.
function unchangedRuleSeqs(entries) {
    const groups = new Map(); // batch + mod + rule -> its entries, in seq order
    for (const e of entries || []) {
        if (!e || !e.batch || !isRuleKind(e.kind) || !Number.isInteger(e.seq)) continue;
        const rule = e.kind === 'ruleAdded' ? e.after : e.before;
        const k = `${e.batch}\u0000${e.modId}\u0000${ruleKey(rule)}`;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(e);
    }
    const out = new Set();
    for (const list of groups.values()) {
        if (list.length < 2) continue;
        list.sort((a, b) => a.seq - b.seq);
        const net = list.reduce((n, e) => n + (e.kind === 'ruleAdded' ? 1 : -1), 0);
        if (net === 0) for (const e of list) out.add(e.seq);
    }
    return out;
}

// entries without the rule changes that change nothing.
function withoutUnchangedRules(entries) {
    const drop = unchangedRuleSeqs(entries);
    return drop.size ? entries.filter((e) => !(e && drop.has(e.seq))) : entries;
}

module.exports = { ruleKey, unchangedRuleSeqs, withoutUnchangedRules };
