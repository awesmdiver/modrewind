'use strict';
// A batch of rule changes shows only the rules that really changed (lib/rule-key.js, lib/timeline.js, lib/undo).
// Stand-in data only: Vortex re-saving every rule of a mod with its idHint and versionMatch "*" added or dropped, the
// way it did on the director's PC (2026-12-03, two batches of 432 and 436 entries, 4 real changes).
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const timeline = require('../lib/timeline');
const plans = require('../lib/undo/plan');
const { ruleKey, unchangedRuleSeqs, withoutUnchangedRules } = require('../lib/rule-key');

const BASE = Date.parse('2026-12-03T22:38:00.000Z');
const at = (s) => new Date(BASE + s * 1000).toISOString();
const others = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'];
const oldRule = (id) => ({ type: 'after', reference: { id, idHint: id, archiveId: `dl-${id}` } });
const newRule = (id) => ({ type: 'after', reference: { id, versionMatch: '*' } });

function story() {
    let seq = 0;
    const entries = [];
    const add = (s, kind, fields) => {
        seq += 1;
        entries.push({ seq, time: at(s), game: 'skyrimse', profileId: 'default', profileName: 'Default', modId: 'hub', modName: 'Hub Patch', kind, before: null, after: null, source: 'unknown', batch: null, ...fields });
        return seq;
    };
    add(0, 'recordingStarted', { modId: null, modName: null });
    // Batch 1: every rule re-saved (removed, then added the same) and 6 rules really new.
    for (const id of others) add(10, 'ruleRemoved', { batch: 'auto-1', before: oldRule(id) });
    for (const id of others) add(10, 'ruleAdded', { batch: 'auto-1', after: newRule(id) });
    const real = [];
    for (const n of [1, 2, 3, 4, 5, 6]) real.push(add(10, 'ruleAdded', { batch: 'auto-1', after: { type: 'after', reference: { id: `new${n}`, versionMatch: '*' } } }));
    // Batch 2, a few seconds later: the same rules re-saved again, nothing else. Not a change at all.
    for (const id of [...others, ...[1, 2, 3, 4, 5, 6].map((n) => `new${n}`)]) add(20, 'ruleRemoved', { batch: 'auto-2', before: newRule(id) });
    for (const id of [...others, ...[1, 2, 3, 4, 5, 6].map((n) => `new${n}`)]) add(20, 'ruleAdded', { batch: 'auto-2', after: { type: 'after', reference: { id, idHint: id } } });
    const picture = {
        format: 1, gameId: 'skyrimse', takenAt: at(0), seq: 1, activeProfileId: 'default',
        profiles: { default: { name: 'Default', enabled: { hub: true } } },
        mods: { hub: { name: 'Hub Patch', version: '1.0', archiveId: 'dl-hub', archiveName: 'Hub Patch.7z', fileId: 1, source: 'unknown', installerChoices: null, rules: others.map(oldRule), state: 'installed' } },
        plugins: { profileId: 'default', entries: {} },
    };
    return { entries, picture, real };
}

const s = story();
const view = timeline.build({ entries: s.entries, picture: s.picture });
const batches = view.pending.filter((r) => r.type === 'batch');

test('the same rule re-saved (idHint, versionMatch "*", archiveId) is the same rule', () => {
    assert.strictEqual(ruleKey(oldRule('alpha')), ruleKey(newRule('alpha')));
    assert.notStrictEqual(ruleKey(newRule('alpha')), ruleKey({ type: 'before', reference: { id: 'alpha' } }), 'another type is another rule');
    assert.notStrictEqual(ruleKey(newRule('alpha')), ruleKey({ type: 'after', reference: { id: 'alpha', versionMatch: '>=2.0' } }), 'a real version match counts');
});

test('a batch with re-saved and real rule changes shows only the real ones: count, rows and label', () => {
    assert.strictEqual(batches.length, 1, 'one batch row; the all-unchanged batch is not shown');
    const b = batches[0];
    assert.strictEqual(b.id, 'auto-1');
    assert.strictEqual(b.count, 6);
    assert.strictEqual(b.countText, '6 rules added');
    assert.deepStrictEqual(b.rows.map((r) => r.seq).sort((x, y) => x - y), s.real);
    assert.ok(b.rows.every((r) => r.what === 'Rule added'));
    assert.strictEqual(view.changeCount, 6, 'the re-saves are not counted anywhere');
});

test('a batch where every rule stayed the same does not show at all', () => {
    const all = [...view.pending, ...view.runs.flatMap((r) => r.rows)].flatMap((r) => (r.type === 'batch' ? r.rows : [r]));
    assert.ok(!all.some((r) => r.batch === 'auto-2'));
    const dropped = unchangedRuleSeqs(s.entries);
    assert.ok(s.entries.filter((e) => e.batch === 'auto-2').every((e) => dropped.has(e.seq)));
});

test("the batch's Undo puts back only the real changes, and the re-saves after it are not later changes", () => {
    const seqs = withoutUnchangedRules(s.entries).filter((e) => e.batch === 'auto-1').map((e) => e.seq);
    assert.deepStrictEqual(seqs, s.real);
    const p = plans.undoThis({ entries: s.entries, picture: s.picture, seqs });
    assert.deepStrictEqual(p.undone, s.real);
    assert.deepStrictEqual(p.later, []);
    assert.deepStrictEqual(p.lines.map((l) => `${l.name} — ${l.action}`), ['Hub Patch — rules back as they were']);
    const rules = p.steps.find((x) => x.kind === 'rules').target.hub.map((r) => r.reference.id).sort();
    assert.deepStrictEqual(rules, others.slice().sort(), 'the six new rules go, the re-saved ones stay');
});

test('labels: rules only, mods only, mixed', () => {
    const row = (kind) => ({ type: 'change', kind });
    assert.strictEqual(timeline.batchCountText([row('ruleAdded')]), '1 rule added');
    assert.strictEqual(timeline.batchCountText([row('ruleAdded'), row('ruleRemoved')]), '2 rules changed');
    assert.strictEqual(timeline.batchCountText([row('enabled'), row('installed')]), '2 mods');
    assert.strictEqual(timeline.batchCountText([row('ruleAdded'), row('enabled'), row('installed')]), '3 changes');
    const folded = timeline.foldBatches([1, 2, 3, 4, 5].map((i) => ({ type: 'change', batch: 'auto-9', kind: i % 2 ? 'ruleAdded' : 'disabled', name: `m${i}` })));
    assert.strictEqual(folded[0].countText, '5 changes');
});
