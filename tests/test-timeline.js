'use strict';
const { dirs, writeStory } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const runFiles = require('../lib/run-files');
const timeline = require('../lib/timeline');

const s = writeStory();
const runs = runFiles.readRuns([dirs.runs]);
for (const r of runs) r.judgement = { result: 'unknown', label: 'Result unknown', dot: 'n' };
runs.find((r) => r.pid === 1001).judgement = { result: 'good', label: 'Good run', dot: 'g' };
runs.find((r) => r.pid === 1003).judgement = { result: 'crashed', label: 'Crashed', dot: 'r' };
const view = timeline.build({ entries: s.entries, picture: s.picture, runs, marks: { 'run-5-pid1005': { mark: null, note: 'Whiterun, all fine' } } });
const run = (pid) => view.runs.find((r) => r.pid === pid);

test('merge: runs are headers, newest first, and each holds the changes made before it, newest first', () => {
    assert.deepStrictEqual(view.runs.map((r) => r.pid), [1008, 1007, 1006, 1005, 1004, 1003, 1002, 1001]);
    const r2 = run(1002);
    assert.deepStrictEqual(r2.rows.map((x) => x.name), ['Camera Presets Pack (2)', 'Smooth Camera Plus', 'Camera Presets Pack (2)', 'Narrative Weaver', 'Glimmer Render Pipeline']);
    assert.deepStrictEqual(r2.rows.map((x) => x.what), ['Rule added', 'Disabled', 'Installed', 'Updated', 'Removed']);
    assert.strictEqual(r2.rows[0].detail, 'load after Smooth Camera Plus', 'a rule names the other mod');
    assert.strictEqual(r2.rows[3].detail, '0.10.0 → 0.11.0');
});

test('merge: a change made after the newest run started sits under "Not played yet"', () => {
    assert.deepStrictEqual(view.pending.map((x) => x.name), ['Lantern Glow']);
});

test('merge: a profile switch is its own row; markers are not shown', () => {
    const r3 = run(1003);
    assert.deepStrictEqual(r3.rows.map((x) => x.type), ['change', 'profile']);
    assert.strictEqual(r3.rows[1].name, 'Default → Survival');
    const all = view.runs.flatMap((r) => r.rows).concat(view.pending);
    assert.ok(!all.some((x) => x.kind === 'recordingStarted' || x.kind === 'watchStarted'));
});

test('merge: a batch of 48 folds into one row with every mod inside; small batches do not fold', () => {
    const r1 = run(1001);
    assert.strictEqual(r1.rows.length, 1);
    const b = r1.rows[0];
    assert.strictEqual(b.type, 'batch');
    assert.strictEqual(b.count, 48);
    assert.strictEqual(b.what, 'Updated');
    assert.strictEqual(b.label, 'from a collection update');
    assert.strictEqual(b.rows[0].name, 'Sample Mod 48', 'newest first inside the batch too');
    const folded = timeline.foldBatches([1, 2, 3, 4].map((i) => ({ type: 'change', batch: 'auto-1', kind: 'enabled', name: `m${i}` })));
    assert.strictEqual(folded.length, 4);
});

test('merge: "changed while ModRewind wasn\'t watching" rows say so', () => {
    const row = run(1004).rows.find((x) => x.name === 'Smooth Camera Plus');
    assert.ok(row.whileNotWatching);
    assert.strictEqual(row.detail, "Changed while ModRewind wasn't watching");
    const rows = [1, 2, 3, 4, 5].map((i) => ({ type: 'change', batch: 'startup-1', kind: 'pluginDisabled', name: `p${i}`, whileNotWatching: true }));
    assert.strictEqual(timeline.foldBatches(rows)[0].label, "changed while ModRewind wasn't watching", 'a folded batch keeps the capital M');
});

test('run-to-state link: each run knows the newest change before it started and the profile then', () => {
    const seqOf = (name) => s.entries.find((e) => e.modName === name && e.kind !== 'ruleAdded').seq;
    assert.strictEqual(run(1001).stateSeq, s.entries.find((e) => e.modName === 'Sample Mod 48').seq);
    assert.strictEqual(run(1001).profileName, 'Default');
    assert.strictEqual(run(1002).stateSeq, s.entries.find((e) => e.kind === 'ruleAdded').seq);
    assert.strictEqual(run(1003).stateSeq, seqOf('Bright Shaders'));
    assert.strictEqual(run(1003).profileId, 'prof-survival', 'the switch before run 3 counts');
    assert.strictEqual(run(1004).profileName, 'Survival');
    assert.strictEqual(run(1008).stateSeq, s.entries.find((e) => e.kind === 'enabled').seq, 'Lantern Glow came after run 8 started');
});

test('run-to-state link: with no profile on record, the starting picture names the profile', () => {
    const r = timeline.stateAt(Date.parse('2030-01-01T00:00:00Z'), [], s.picture);
    assert.deepStrictEqual(r, { stateSeq: null, profileId: 'prof-survival', profileName: 'Survival' });
});

test('view: the last good run, See why only where it applies, and the player\'s notes', () => {
    assert.strictEqual(view.lastGoodRunId, 'run-1-pid1001');
    assert.strictEqual(run(1003).seeWhy, true);
    assert.strictEqual(run(1001).seeWhy, false);
    assert.strictEqual(run(1005).note, 'Whiterun, all fine');
    const none = timeline.build({ entries: s.entries, runs: [] });
    assert.strictEqual(none.lastGoodRunId, null);
    assert.strictEqual(none.pending.length, s.entries.filter((e) => !['recordingStarted', 'watchStarted'].includes(e.kind)).length - 47, 'the 48-mod batch is one row');
});

// Rules added together fold into one row (foldRules). Stand-in entries, like the director's 18 rules at 10:51 AM:
// each saved on its own (no batch id), about 40 ms apart.
const RULES_AT = Date.parse('2026-12-04T18:51:54.000Z');
const ruleEntry = (seq, kind, ms, fields = {}) => ({
    seq, time: new Date(RULES_AT + ms).toISOString(), game: 'skyrimse', modId: `mod${seq}`, modName: `Mod ${seq}`, kind,
    before: kind === 'ruleRemoved' ? { type: 'before', reference: { id: 'tex' } } : null,
    after: kind === 'ruleAdded' ? { type: 'before', reference: { id: 'tex' } } : null,
    batch: null, ...fields,
});
const pendingOf = (entries) => timeline.build({ entries, picture: { mods: { tex: { name: '4K Textures' } } } }).pending;

test('rules added one by one, close together, with no batch id fold into one "N rules added" row', () => {
    const entries = Array.from({ length: 18 }, (_, i) => ruleEntry(i + 1, 'ruleAdded', i * 40));
    const rows = pendingOf(entries);
    assert.strictEqual(rows.length, 1);
    const g = rows[0];
    assert.deepStrictEqual([g.type, g.what, g.count, g.countText, g.label], ['batch', 'Rule added', 18, '18 rules added', '']);
    assert.strictEqual(g.id, 'rules-1', 'named after the oldest rule');
    assert.strictEqual(g.time, entries[17].time, 'at the newest rule');
    assert.strictEqual(g.rows[0].detail, 'load before 4K Textures', 'each rule is still inside, newest first');
    assert.ok(g.rows.every((r) => r.undoable), 'each rule keeps its own Undo');
});

test('the folded rules header: added only, removed only, or a mix', () => {
    assert.strictEqual(pendingOf([1, 2, 3].map((n) => ruleEntry(n, 'ruleRemoved', n)))[0].countText, '3 rules removed');
    const mix = pendingOf([ruleEntry(1, 'ruleAdded', 0), ruleEntry(2, 'ruleRemoved', 10)])[0];
    assert.deepStrictEqual([mix.countText, mix.what], ['2 rules changed', 'Changed']);
    assert.strictEqual(pendingOf([ruleEntry(1, 'ruleAdded', 0), ruleEntry(2, 'ruleAdded', 5)])[0].countText, '2 rules added', 'two is enough');
});

test('a single rule stays a plain row; rules far apart or split by another change do not fold', () => {
    const one = pendingOf([ruleEntry(1, 'ruleAdded', 0)]);
    assert.deepStrictEqual(one.map((r) => [r.type, r.what]), [['change', 'Rule added']]);
    const apart = pendingOf([ruleEntry(1, 'ruleAdded', 0), ruleEntry(2, 'ruleAdded', timeline.CHAIN_GAP_MS + 1000)]);
    assert.deepStrictEqual(apart.map((r) => r.type), ['change', 'change']);
    const split = pendingOf([ruleEntry(1, 'ruleAdded', 0), ruleEntry(2, 'enabled', 10, { after: null }), ruleEntry(3, 'ruleAdded', 20)]);
    assert.deepStrictEqual(split.map((r) => r.type), ['change', 'change', 'change']);
});

test('a small batch of rules (under FOLD_AT) folds too, under its batch id', () => {
    const rows = pendingOf([1, 2, 3].map((n) => ruleEntry(n, 'ruleAdded', n, { batch: 'auto-7' })));
    assert.deepStrictEqual([rows.length, rows[0].id, rows[0].countText], [1, 'auto-7', '3 rules added']);
});

test("the folded rules' Undo lists every rule", () => {
    const entries = Array.from({ length: 5 }, (_, i) => ruleEntry(i + 10, 'ruleAdded', i * 40));
    const [g] = pendingOf(entries);
    assert.deepStrictEqual(g.seqs.slice().sort((a, b) => a - b), [10, 11, 12, 13, 14]);
    assert.ok(g.undoable);
});
