'use strict';
// Adding a mod to a collection (a "requires" rule on the collection's own mod) reads as a change to the mod, not as a
// rule. Stand-in data only; every name is invented except the id shapes, which copy Vortex's.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const timeline = require('../lib/timeline');
const plans = require('../lib/undo/plan');

const OWN = 'vortex_collection_AbC123xyz';
const NEXUS = 'collection_qdurkx_118_2026-10-03T22-07-37Z';
const MEMBER = 'Lantern Glow 1234 2.0 2026-11-04T06-09Z XnIqaSZPM';
const MEMBER2 = 'Ember Sparks 5678 1.1 2026-11-05T07-10Z QwErTyUiOp';
const at = (m) => new Date(Date.parse('2026-12-03T20:00:00.000Z') + m * 60000).toISOString();

const picture = {
    format: 1, gameId: 'skyrimse', seq: 1, activeProfileId: 'default',
    profiles: { default: { name: 'Default', enabled: { [OWN]: true, [NEXUS]: true, [MEMBER]: true, smooth: true, presets: true } } },
    mods: {
        [OWN]: { name: 'My Mods', version: '1', rules: [], state: 'installed' },
        [NEXUS]: { name: 'Big Pack', version: '118', rules: [{ type: 'requires', reference: { id: MEMBER } }, { type: 'requires', reference: { id: MEMBER2 } }], state: 'installed' },
        [MEMBER]: { name: 'Lantern Glow', version: '2.0', rules: [], state: 'installed' },
        [MEMBER2]: { name: 'Ember Sparks', version: '1.1', rules: [], state: 'installed' },
        smooth: { name: 'Smooth Camera Plus', version: '1.0', rules: [], state: 'installed' },
        presets: { name: 'Camera Presets', version: '1.0', rules: [], state: 'installed' },
    },
    plugins: { profileId: 'default', entries: {} },
};

let seq = 1;
const entry = (m, kind, modId, modName, fields) => ({ seq: ++seq, time: at(m), game: 'skyrimse', profileId: 'default', profileName: 'Default', modId, modName, kind, before: null, after: null, source: 'unknown', batch: null, ...fields });
const member = { type: 'requires', reference: { id: MEMBER } };
const member2 = { type: 'requires', reference: { id: MEMBER2 } };
const entries = [
    entry(0, 'ruleAdded', OWN, 'My Mods', { after: member }),
    entry(1, 'ruleRemoved', NEXUS, 'Big Pack', { before: member }),
    entry(2, 'ruleAdded', 'presets', 'Camera Presets', { after: { type: 'after', reference: { id: 'smooth' } } }),
    entry(3, 'ruleAdded', 'presets', 'Camera Presets', { after: { type: 'requires', reference: { id: 'smooth' } } }),
    entry(4, 'ruleAdded', OWN, 'My Mods', { after: member2 }),     // a later member of the same collection
    entry(5, 'ruleRemoved', NEXUS, 'Big Pack', { before: member2 }),
];
const names = new Map(Object.entries(picture.mods).map(([id, m]) => [id, m.name]));
const row = (i) => timeline.describe(entries[i], names);

test('collection rows: adding a mod to a collection shows the mod, "Changed", "Added to <collection>"', () => {
    const r = row(0);
    assert.deepStrictEqual([r.what, r.name, r.detail], ['Changed', 'Lantern Glow', 'Added to My Mods']);
    assert.strictEqual(r.undoable, true);
    assert.strictEqual(r.cat, 'mod');
});

test('collection rows: taking a mod out of a Nexus collection reads "Removed from <collection>"', () => {
    const r = row(1);
    assert.deepStrictEqual([r.what, r.name, r.detail], ['Changed', 'Lantern Glow', 'Removed from Big Pack']);
});

test('collection rows: rules between ordinary mods stay rules', () => {
    assert.deepStrictEqual([row(2).what, row(2).name, row(2).detail], ['Rule added', 'Camera Presets', 'load after Smooth Camera Plus']);
    assert.deepStrictEqual([row(3).what, row(3).name, row(3).detail], ['Rule added', 'Camera Presets', 'requires Smooth Camera Plus']);
});

test('collection rows: a folded batch of them counts changes and says "Changed"', () => {
    const batch = Array.from({ length: timeline.FOLD_AT }, (_, i) => ({ ...row(0), seq: 100 + i, batch: 'auto-1-1' }));
    const [g] = timeline.foldBatches(batch);
    assert.deepStrictEqual([g.type, g.what, g.count], ['batch', 'Changed', timeline.FOLD_AT]);
});

test('collection rows: undo takes an added mod out again, and puts a removed one back', () => {
    const rulesStep = (p) => p.steps.find((s) => s.kind === 'rules');
    const added = plans.undoThis({ entries, picture, seqs: [entries[0].seq] });
    assert.deepStrictEqual(rulesStep(added).target[OWN], [member2], 'only Lantern Glow comes out of My Mods');
    const removed = plans.undoThis({ entries, picture, seqs: [entries[1].seq] });
    assert.deepStrictEqual(rulesStep(removed).target[NEXUS], [member], 'Big Pack gets Lantern Glow back, Ember Sparks stays out');
});

test('collection rows: undo of one member leaves a later member of the same collection in place, both directions', () => {
    const lines = (p) => p.lines.map((l) => `${l.name} — ${l.action}`);
    const added = plans.undoThis({ entries, picture, seqs: [entries[0].seq] });
    assert.deepStrictEqual(lines(added), ['Lantern Glow — take it out of My Mods']);
    assert.deepStrictEqual(added.later, [], 'adding Ember Sparks later is not part of this undo');
    assert.deepStrictEqual(added.undone, [entries[0].seq]);
    const removed = plans.undoThis({ entries, picture, seqs: [entries[1].seq] });
    assert.deepStrictEqual(lines(removed), ['Lantern Glow — put it back in Big Pack']);
    assert.deepStrictEqual(removed.later, []);
    assert.deepStrictEqual(removed.undone, [entries[1].seq]);
});

test('collection rows: the same mod changed again later in the same collection is undone too, named by the mod', () => {
    const again = [...entries, entry(6, 'ruleRemoved', OWN, 'My Mods', { before: member }), entry(7, 'ruleAdded', OWN, 'My Mods', { after: member })];
    const p = plans.undoThis({ entries: again, picture, seqs: [entries[0].seq] });
    assert.deepStrictEqual(p.later.map((l) => l.name), ['Lantern Glow', 'Lantern Glow']);
    assert.deepStrictEqual(p.lines.map((l) => l.action), ['take it out of My Mods']);
});

// A group's worth of history: two collection rows with an ordinary change between them.
const groupEntries = [
    entry(10, 'ruleAdded', OWN, 'My Mods', { after: member }),
    entry(12, 'enabled', 'smooth', 'Smooth Camera Plus'),
    entry(14, 'ruleRemoved', NEXUS, 'Big Pack', { before: member }),
];

test('collection rows fold into one "Collection changed" row per group, at the newest, with each one inside', () => {
    const view = timeline.build({ entries: groupEntries, picture });
    assert.deepStrictEqual(view.pending.map((r) => r.name), ['Collection changed', 'Smooth Camera Plus']);
    const f = view.pending[0];
    assert.deepStrictEqual([f.fold, f.what, f.detail, f.count, f.time, f.undoable], ['collection', 'Changed', '2 mods', 2, at(14), false]);
    assert.deepStrictEqual(f.steps.map((r) => r.detail), ['Removed from Big Pack', 'Added to My Mods'], 'newest first, as today');
    assert.ok(f.steps.every((r) => r.undoable), 'each one keeps its own Undo');
    assert.strictEqual(f.cat, 'mod', 'still under the mod-changes filter');
});

test('collection rows: one on its own still folds ("1 mod"), and each group gets its own', () => {
    const runs = [{ id: 'r1', start: Date.parse(at(13)), end: Date.parse(at(13.5)), judgement: { result: 'good' } }];
    const view = timeline.build({ entries: groupEntries, picture, runs });
    const one = view.pending.find((r) => r.fold === 'collection');
    const older = view.runs[0].rows.find((r) => r.fold === 'collection');
    assert.deepStrictEqual([one.detail, older.detail], ['1 mod', '1 mod']);
    assert.notStrictEqual(one.openKey, older.openKey);
});

test('collection rows: a folded batch made only of them joins the fold; the fold stays open across a newer one', () => {
    const batch = Array.from({ length: timeline.FOLD_AT }, (_, i) => entry(20 + i, 'ruleAdded', OWN, 'My Mods', { after: member, batch: 'b1' }));
    const first = timeline.build({ entries: batch, picture }).pending;
    assert.deepStrictEqual(first.map((r) => [r.fold, r.detail]), [['collection', `${timeline.FOLD_AT} mods`]]);
    const later = timeline.build({ entries: [...batch, entry(30, 'ruleRemoved', NEXUS, 'Big Pack', { before: member })], picture }).pending;
    assert.strictEqual(later[0].openKey, first[0].openKey, 'remembered by its oldest change');
});

test('collection rows are never crash suspects', () => {
    assert.strictEqual(timeline.isCollectionEntry(entries[0]), true);
    assert.strictEqual(timeline.isCollectionEntry(entries[2]), false);
    const evidence = require('../lib/evidence');
    const changes = evidence.changesSinceGood({ time: Date.parse(at(60)) }, [], entries);
    assert.deepStrictEqual(changes(OWN), []);
    assert.strictEqual(changes('presets').length, 2);
});

test('collection rows: only collection ids count as collections', () => {
    assert.strictEqual(timeline.isCollectionId(OWN), true);
    assert.strictEqual(timeline.isCollectionId(NEXUS), true);
    assert.strictEqual(timeline.isCollectionId('collection_12'), true);
    assert.strictEqual(timeline.isCollectionId(MEMBER), false);
    assert.strictEqual(timeline.isCollectionId('Collection Helper 1.0'), false);
});
