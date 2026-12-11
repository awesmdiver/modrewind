'use strict';
// The clearer change history: one row per real change, folded sorting, the
// filter chips' defaults, the crash marks on rows (and their tint), and the mod's name over its archive's.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const timeline = require('../lib/timeline');
const crashLine = require('../lib/crash-line');
const filters = require('../web/public/history-filters');

const BASE = Date.parse('2026-12-03T14:00:00.000Z');
const MIN = 60 * 1000;

// A made-up history: add(minute, kind, fields) in order.
function history() {
    const entries = [];
    const add = (m, kind, fields = {}) => {
        entries.push({ seq: entries.length + 1, time: new Date(BASE + m * MIN).toISOString(), game: 'skyrimse', profileId: 'p1', profileName: 'Default', modId: null, modName: null, kind, before: null, after: null, batch: null, ...fields });
        return entries.length;
    };
    return { entries, add };
}
const mod = (id, name) => ({ modId: id, modName: name });
const pending = (entries, undos = []) => timeline.build({ entries, runs: [], undos }).pending;

test('folding: off, remove, install of an older version, on is one "Rolled back" row with its steps kept', () => {
    const { entries, add } = history();
    const m = mod('iwe', 'Immersive World Encounters SE');
    add(0, 'disabled', { ...m, before: { enabled: true }, after: { enabled: false } });
    add(1, 'removed', { ...m, before: { version: 'V4.0.0' } });
    add(3, 'installed', { ...m, after: { version: 'V3.6.1' } });
    add(3.1, 'enabled', { ...m, before: { enabled: false }, after: { enabled: true } });
    const rows = pending(entries);
    assert.strictEqual(rows.length, 1);
    const r = rows[0];
    assert.strictEqual(r.what, 'Rolled back');
    assert.strictEqual(r.dot, 'a');
    assert.deepStrictEqual(r.ver, { from: 'V4.0.0', to: 'V3.6.1' });
    assert.strictEqual(r.turnedOn, true);
    assert.deepStrictEqual(r.seqs, [1, 2, 3, 4], 'Undo takes every step');
    assert.deepStrictEqual(r.steps.map((s) => s.what), ['Enabled', 'Installed', 'Removed', 'Disabled'], 'the raw steps, newest first');
    assert.strictEqual(r.cat, 'version');
});

test('folding: the same steps to a newer version are "Updated"; an in-place update to an older one is "Rolled back"', () => {
    const { entries, add } = history();
    const m = mod('lake', 'That Night on the Lake');
    add(0, 'disabled', m);
    add(1, 'removed', { ...m, before: { version: '5.0' } });
    add(2, 'installed', { ...m, after: { version: '5.1.1' } });
    add(2.2, 'enabled', m);
    add(30, 'updated', { ...mod('x', 'Another Mod'), before: { version: '1.10' }, after: { version: '1.9' } });
    const rows = pending(entries);
    assert.deepStrictEqual(rows.map((r) => [r.what, r.dot]), [['Rolled back', 'a'], ['Updated', 'b']]);
    assert.deepStrictEqual(rows[1].ver, { from: '5.0', to: '5.1.1' });
    assert.strictEqual(rows[1].steps.length, 4);
});

test('folding: install + turn on is "Installed · turned on"; turn off + remove is "Removed"; far-apart steps stay apart', () => {
    const { entries, add } = history();
    add(0, 'installed', { ...mod('cs', 'Community Shaders NR'), after: { version: '1.2.6' } });
    add(0.1, 'enabled', mod('cs', 'Community Shaders NR'));
    add(10, 'disabled', mod('old', 'Old Mod'));
    add(11, 'removed', { ...mod('old', 'Old Mod'), before: { version: '2.0' } });
    add(20, 'disabled', mod('slow', 'Slow Mod'));
    add(20 + timeline.CHAIN_GAP_MS / MIN + 1, 'removed', { ...mod('slow', 'Slow Mod'), before: { version: '1.0' } });
    const rows = pending(entries);
    assert.deepStrictEqual(rows.map((r) => r.what), ['Removed', 'Disabled', 'Removed', 'Installed']);
    const installed = rows[3];
    assert.strictEqual(installed.detail, '1.2.6 · enabled');
    assert.strictEqual(installed.dot, 'g');
    assert.strictEqual(installed.steps.length, 2);
    assert.deepStrictEqual(rows[2].ver, { from: '2.0' });
    assert.strictEqual(rows[2].dot, 'r');
    assert.ok(!rows[0].steps && !rows[1].steps, 'steps more than the window apart are two rows');
});

test('folding: a burst of plugin moves is one quiet "Sorted" row; a single move stays "Moved"', () => {
    const { entries, add } = history();
    const move = (m, p) => add(m, 'loadOrderMoved', { plugin: p, pluginId: p, after: { after: 'x.esp' } });
    move(0, 'a.esp'); move(0, 'b.esp'); move(0.5, 'c.esp');
    add(5, 'enabled', mod('m', 'Some Mod'));
    move(20, 'd.esp');
    const rows = pending(entries);
    assert.deepStrictEqual(rows.map((r) => r.what), ['Moved', 'Enabled', 'Sorted']);
    const s = rows[2];
    assert.strictEqual(s.type, 'sorted');
    assert.strictEqual(s.name, '3 plugins reordered');
    assert.deepStrictEqual(s.seqs, [1, 2, 3]);
    assert.deepStrictEqual(s.steps.map((x) => x.name), ['c.esp', 'b.esp', 'a.esp']);
    assert.strictEqual(rows[0].cat, 'move');
});

test('folding: Vortex re-sorting after an undo\'s deploy belongs to the undo, not new Sorted rows at the top', () => {
    const { entries, add } = history();
    add(0, 'enabled', mod('m', 'Some Mod'));
    add(10, 'disabled', mod('m', 'Some Mod')); // the undo's own change
    add(11, 'loadOrderMoved', { plugin: 'a.esp' }); // Vortex sorts after the deploy, after the undo noted its end
    add(11, 'loadOrderMoved', { plugin: 'b.esp' });
    add(40, 'loadOrderMoved', { plugin: 'c.esp' }); // much later: the player's own
    const undo = { id: 'u1', state: 'done', startedAt: BASE + 9.5 * MIN, finishedAt: BASE + 10.2 * MIN, fromSeq: 1, endSeq: 2, total: 1, done: 1, undone: [1] };
    const view = timeline.build({ entries, runs: [], undos: [undo] });
    assert.deepStrictEqual(view.pending.map((r) => r.what), ['Moved']);
    assert.strictEqual(view.pending[0].name, 'c.esp');
});

test('versions: newer and older, with a leading v, numbers as numbers and pre-release words', () => {
    const c = timeline.compareVersions;
    assert.strictEqual(c('V4.0.0', '3.6.1'), 1);
    assert.strictEqual(c('1.10', '1.9'), 1);
    assert.strictEqual(c('1.0b', '1.0a'), 1);
    assert.strictEqual(c('1.0-beta', '1.0'), -1);
    assert.strictEqual(c('1.0.1', '1.0'), 1);
    assert.strictEqual(c('2.0', '2.0'), 0);
    assert.strictEqual(c(null, '1.0'), null);
});

test('names: the mod\'s name, not its archive\'s', () => {
    assert.strictEqual(timeline.cleanModName('ModRewind_1.0.1.zip'), 'ModRewind Game Plugin', 'the game plugin zip');
    assert.strictEqual(timeline.cleanModName('ModRewind_1.0.1'), 'ModRewind Game Plugin', 'its mod id in Vortex');
    assert.strictEqual(timeline.cleanModName('ModMender-Game-Plugin.zip'), 'ModMender Game Plugin', 'history from before the rename keeps its name');
    assert.strictEqual(timeline.cleanModName('ModMender_1.0.1.zip'), 'ModMender Game Plugin', 'the versioned zip: the same name');
    assert.strictEqual(timeline.cleanModName('ModMender_1.0.1'), 'ModMender Game Plugin', 'Vortex\'s mod id for it');
    assert.strictEqual(timeline.cleanModName('Some Patch-37693-2-10-1704998971.rar'), 'Some Patch');
    assert.strictEqual(timeline.cleanModName('Amela teen ESL 1.70.7z'), 'Amela teen ESL 1.70');
    assert.strictEqual(timeline.cleanModName('Immersive World Encounters SE'), 'Immersive World Encounters SE');
    const { entries, add } = history();
    add(0, 'installed', { ...mod('ModMender-Game-Plugin', 'ModMender-Game-Plugin.zip'), after: { version: null, archiveName: 'ModMender-Game-Plugin.zip' } });
    add(5, 'updated', { ...mod('z', 'Zip Mod'), before: {}, after: { archiveName: 'Zip Mod-1-2-1700000000.zip' } });
    const rows = pending(entries);
    assert.strictEqual(rows[1].name, 'ModMender Game Plugin');
    assert.ok(!/\.zip/.test(rows[0].detail), 'an update with no versions never shows the archive name');
});

test('our old-named game plugin (history from before the rename): the old zip out and ModMender_1.0.1.zip in is one Updated row', () => {
    const { entries, add } = history();
    const old = mod('ModMender-Game-Plugin', 'ModMender-Game-Plugin.zip');
    const neu = mod('ModMender_1.0.1', 'ModMender_1.0.1.zip');
    add(0, 'disabled', { ...old, before: { enabled: true }, after: { enabled: false } });
    add(0.5, 'removed', { ...old, before: { version: null, archiveName: 'ModMender-Game-Plugin.zip' } });
    add(1, 'installed', { ...neu, after: { version: null, archiveName: 'ModMender_1.0.1.zip' } });
    add(1.1, 'enabled', { ...neu, before: { enabled: false }, after: { enabled: true } });
    const rows = pending(entries);
    assert.strictEqual(rows.length, 1, 'one row, not a Removed and an Installed');
    assert.strictEqual(rows[0].what, 'Updated');
    assert.strictEqual(rows[0].name, 'ModMender Game Plugin');
    assert.deepStrictEqual(rows[0].ver, { to: '1.0.1' }, 'the version chip');
    assert.strictEqual(rows[0].modId, 'ModMender_1.0.1');
    assert.deepStrictEqual(rows[0].seqs, [1, 2, 3, 4]);
});

test('our game plugin: ModRewind_1.0.2.zip dropped in first, ModRewind_1.0.1 removed after, is one Updated 1.0.1 → 1.0.2', () => {
    const { entries, add } = history();
    const a = mod('ModRewind_1.0.1', 'ModRewind_1.0.1.zip');
    const b = mod('ModRewind_1.0.2', 'ModRewind_1.0.2.zip');
    add(0, 'installed', { ...b, after: {} });
    add(0.1, 'enabled', { ...b, before: { enabled: false }, after: { enabled: true } });
    add(1, 'disabled', { ...a, before: { enabled: true }, after: { enabled: false } });
    add(1.2, 'removed', { ...a, before: {} });
    const rows = pending(entries);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].what, 'Updated');
    assert.deepStrictEqual(rows[0].ver, { from: '1.0.1', to: '1.0.2' });
    assert.strictEqual(rows[0].modId, 'ModRewind_1.0.2');
    // another mod is never joined to it
    const other = history();
    other.add(0, 'installed', { ...mod('x', 'Some Mod_2.0.zip'), after: {} });
    other.add(0.5, 'removed', { ...a, before: {} });
    assert.strictEqual(pending(other.entries).length, 2);
    // the old-named plugin out and the renamed one in: two rows, each under its own name (history is history)
    const renamed = history();
    renamed.add(0, 'removed', { ...mod('ModMender_1.0.1', 'ModMender_1.0.1.zip'), before: {} });
    renamed.add(0.5, 'installed', { ...b, after: {} });
    assert.deepStrictEqual(pending(renamed.entries).map((r) => r.name).sort(), ['ModMender Game Plugin', 'ModRewind Game Plugin']);
});

test('filters: All, with "Hide plugin moves" on, by default; Mod changes and Updates and rollbacks', () => {
    assert.deepStrictEqual(filters.load(null), { show: 'all', hideMoves: true });
    const store = { v: {}, getItem(k) { return this.v[k] ?? null; }, setItem(k, x) { this.v[k] = x; } };
    store.setItem(filters.KEY, '{broken');
    assert.deepStrictEqual(filters.load(store), filters.defaults(), 'a broken saved choice reads as the defaults');
    filters.save(store, { show: 'version', hideMoves: false });
    assert.deepStrictEqual(filters.load(store), { show: 'version', hideMoves: false }, 'remembered');
    const rows = [{ cat: 'move' }, { cat: 'version' }, { cat: 'mod' }, { cat: 'other' },
        { type: 'batch', rows: [{ cat: 'version' }, { cat: 'other' }], count: 2 }];
    assert.deepStrictEqual(filters.apply(rows, filters.defaults()).map((r) => r.cat || r.type), ['version', 'mod', 'other', 'batch']);
    assert.deepStrictEqual(filters.apply(rows, { show: 'mod', hideMoves: false }).map((r) => r.cat || r.type), ['version', 'mod', 'batch']);
    const versions = filters.apply(rows, { show: 'version', hideMoves: true });
    assert.deepStrictEqual(versions.map((r) => r.cat || r.type), ['version', 'batch']);
    assert.strictEqual(versions[1].count, 1, 'a batch keeps only its rows that pass');
});

test('marks: a lead\'s mark on its rows; tint only for Strong and Likely; a change never raises a mark', () => {
    const ev = {
        crash: { sources: [{ kind: 'crash-report', matchedBy: 'process id' }, { kind: 'crash-data' }] },
        suspects: [
            { mark: 'Possible', role: 'involved', module: 'b.dll', mod: { id: 'b', name: 'Bee Mod' }, changed: [{ seq: 9 }] },
            { mark: 'Strong', role: 'lead', module: 'a.dll', mod: { id: 'a', name: 'Ay-Mod.zip' }, changed: [] },
            { mark: 'Likely', role: 'involved', module: 'c.dll', mod: { id: 'c', name: 'Cee Mod' }, changed: [] },
        ],
    };
    const line = crashLine.summarize(ev);
    assert.deepStrictEqual(line.leads.map((l) => [l.mark, l.name]), [['Strong', 'Ay Mod'], ['Likely', 'Cee Mod']], 'at most two, strongest first');
    assert.strictEqual(line.more, 1);
    assert.strictEqual(line.source, 'crash report + Windows crash data');
    assert.strictEqual(line.marks.b, 'Possible', 'changed since the last good run, still only Possible');
    const row = (modId) => ({ type: 'change', modId });
    const view = { runs: [
        { id: 'run-crash', result: 'crashed', rows: [row('a'), row('b'), row('c')] },
        { id: 'run-unknown', result: 'unknown', rows: [row('a')] },
        { id: 'run-good', result: 'good', rows: [row('a')] },
    ] };
    crashLine.annotate(view, { 'run-crash': line });
    const [a, b, c] = view.runs[0].rows;
    assert.deepStrictEqual([a.crashMark, a.tint], ['Strong', 'strong']);
    assert.deepStrictEqual([c.crashMark, c.tint], ['Likely', 'likely']);
    assert.deepStrictEqual([b.crashMark, b.tint], ['Possible', null], 'Possible: the mark, no tint');
    assert.strictEqual(view.runs[1].rows[0].crashMark, 'Strong', 'a change before an earlier run that was not good');
    assert.strictEqual(view.runs[2].rows[0].crashMark, undefined, 'a change played in a good run gets no mark');
    assert.strictEqual(view.runs[1].crashLine, null);
    assert.strictEqual(crashLine.tintFor('Possible'), null);
});

test('crash line: a freeze has no lead, an unread logger says so, and the line keeps its space before it is read', () => {
    const view = { runs: [
        { id: 'r4', result: 'running', rows: [] },
        { id: 'r3', result: 'froze', rows: [] },
        { id: 'r2', result: 'crashed', rows: [] },
        { id: 'r1', result: 'crashed', rows: [] },
    ] };
    const unread = crashLine.summarize({ crash: { sources: [] }, suspects: [], unreadableReport: { logger: 'Trainwreck' } });
    crashLine.annotate(view, { r1: unread });
    assert.deepStrictEqual(view.runs.map((r) => r.crashLine.kind), ['reserve', 'freeze', 'pending', 'unreadable']);
    assert.strictEqual(view.runs[3].crashLine.logger, 'Trainwreck');
});

test('crash line: space is reserved only where a line can appear, and only as tall as its rows', () => {
    const view = { runs: [
        { id: 'r5', result: 'closed', rows: [] },
        { id: 'r4', result: 'good', rows: [] },
        { id: 'r3', result: 'crashed', rows: [] },
        { id: 'r2', result: 'froze', rows: [] },
        { id: 'r1', result: 'crashed', rows: [] },
    ] };
    const ev = (n) => ({ crash: { sources: [] }, suspects: Array.from({ length: n }, (_, i) => ({ mark: 'Likely', role: 'involved', module: 'm' + i + '.dll', mod: { id: 'm' + i, name: 'Mod ' + i } })) });
    crashLine.annotate(view, { r1: crashLine.summarize(ev(3)) });
    const c = view.runs.map((r) => r.crashLine);
    assert.strictEqual(c[0], null, 'a normally closed newest run can never get a line: nothing reserved');
    assert.strictEqual(c[1], null, 'a good run: nothing reserved');
    assert.deepStrictEqual([c[2].kind, c[2].rows], ['pending', 2], 'an unread crash keeps the likely height: one lead and the Looks like row');
    assert.strictEqual(c[3].rows, 1);
    assert.strictEqual(c[4].rows, 3, 'two leads (at most) and the Looks like row');
    assert.strictEqual(crashLine.summarize(ev(1)).rows, 2);
    const running = { runs: [{ id: 'n', result: 'running', rows: [] }] };
    crashLine.annotate(running, {});
    assert.deepStrictEqual([running.runs[0].crashLine.kind, running.runs[0].crashLine.rows], ['reserve', 2], 'a run still going may crash: it keeps room');
});
