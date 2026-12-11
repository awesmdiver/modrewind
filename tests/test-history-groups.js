'use strict';
// The history's groups fold (web/public/history-groups.js): the newest two open, the cut at the last good run,
// Find and the Show chips opening a hidden group, the bar's own buttons never folding it, and the run bar's time words.
const test = require('node:test');
const assert = require('node:assert');
const groups = require('../web/public/history-groups');

const MIN = 60 * 1000;
const NOW = Date.parse('2026-12-03T15:00:00.000Z');
const row = (name) => ({ type: 'change', name, cat: 'mod' });
const run = (id, result, rows) => ({ id, result, start: NOW - 60 * MIN, end: NOW - 40 * MIN, doing: 'playing', rows: rows || [] });

// Newest first, as /api/state sends them.
function view(lastGoodRunId, pending) {
    return {
        pending: pending || [],
        runs: [
            run('r6', 'crashed', [row('Alpha')]),
            run('r5', 'unknown', [row('Bravo'), row('Charlie')]),
            run('r4', 'good', [row('Delta')]),
            { type: 'undo', id: 'u1', rows: [] },
            run('r3', 'crashed', [row('Echo')]),
            run('r2', 'good', [row('Foxtrot Weather')]),
            run('r1', 'closed', []),
        ],
        lastGoodRunId,
    };
}
const nameFind = (q) => (rows) => (q ? rows.filter((r) => r.name.toLowerCase().includes(q)) : rows);
const keys = (p) => p.groups.map((g) => g.key);
const openKeys = (p) => p.groups.filter((g) => g.open).map((g) => g.key);

test('open by default: the newest two groups, everything else closed', () => {
    const p = groups.plan(view(null), {});
    assert.deepStrictEqual(openKeys(p), ['r6', 'r5']);
});

test('"Not played yet" counts as one of the two when it has changes, and is left out when it has none', () => {
    assert.deepStrictEqual(openKeys(groups.plan(view(null, [row('New')]), {})), ['pending', 'r6']);
    assert.strictEqual(keys(groups.plan(view(null, []), {}))[0], 'r6');
});

test("the player's own opens and closes win over the default", () => {
    const p = groups.plan(view(null), { opened: { r6: false, r3: true } });
    assert.deepStrictEqual(openKeys(p), ['r5', 'r3']);
});

test('the history starts at the newest good run: older groups hide behind "Show older history"', () => {
    const p = groups.plan(view('r4'), {});
    assert.deepStrictEqual(keys(p), ['r6', 'r5', 'r4']);
    assert.strictEqual(p.olderHidden, 4, 'the undo, r3, r2 and r1');
});

test('"Show older history" shows them all, closed', () => {
    const p = groups.plan(view('r4'), { showOlder: true });
    assert.deepStrictEqual(keys(p), ['r6', 'r5', 'r4', 'u1', 'r3', 'r2', 'r1']);
    assert.strictEqual(p.olderHidden, 0);
    assert.deepStrictEqual(openKeys(p), ['r6', 'r5']);
});

test('no good run yet: no cut, everything shows', () => {
    const p = groups.plan(view(null), {});
    assert.strictEqual(p.groups.length, 7);
    assert.strictEqual(p.olderHidden, 0);
});

test('Find reaches past the cut: a match in a hidden, closed group shows it open; groups without a match go', () => {
    const p = groups.plan(view('r4'), { q: 'foxtrot', searching: true, rowsFor: nameFind('foxtrot') });
    assert.deepStrictEqual(keys(p), ['r2']);
    assert.strictEqual(p.groups[0].open, true);
    assert.strictEqual(p.groups[0].older, true);
});

test('a Show chip reaches past the cut too: older groups with a match show open, the rest stay behind the line', () => {
    const onlyEcho = (rows) => rows.filter((r) => r.name === 'Echo');
    const p = groups.plan(view('r4'), { searching: true, rowsFor: onlyEcho });
    assert.deepStrictEqual(keys(p), ['r6', 'r5', 'r4', 'r3']);
    assert.strictEqual(p.groups[3].open, true);
    assert.strictEqual(p.olderHidden, 3);
});

test('a closed group counts its changes, a folded batch counting each change in it', () => {
    assert.strictEqual(groups.changeCount([row('a'), { type: 'batch', rows: [row('b'), row('c'), row('d')] }]), 4);
    assert.strictEqual(groups.countWords(1), '1 change');
    assert.strictEqual(groups.countWords(3), '3 changes');
});

test('a closed group never counts collection changes: Vortex housekeeping, not a change to the game', () => {
    const coll = { type: 'change', fold: 'collection', kind: 'collectionChanged', steps: [{}, {}, {}] };
    const member = { type: 'change', kind: 'addedToCollection' };
    assert.strictEqual(groups.changeCount([row('a'), coll, { type: 'batch', rows: [row('b'), member] }]), 2);
    assert.strictEqual(groups.changeCount([coll]), 0);
});

test("the bar's own buttons never fold it; its empty space does", () => {
    // A stand-in for a clicked element: closest() answers for the selectors it is inside of.
    const target = (inside) => ({ closest: (sel) => (sel.split(',').map((s) => s.trim()).some((s) => inside.includes(s)) ? {} : null) });
    for (const control of [['button'], ['a'], ['.menu', 'button']]) assert.strictEqual(groups.isBarControl(target(control)), true, control.join(' '));
    assert.strictEqual(groups.isBarControl(target(['.run'])), false);
});

test('run bar words: "Playing for" while running, past tense once finished, the clue kept for crashes and freezes', () => {
    const r = (result, minutes, doing) => ({ result, start: NOW - minutes * MIN, end: NOW, doing });
    assert.strictEqual(groups.timeWords({ result: 'running', start: NOW - 2 * MIN, doing: 'playing' }, NOW), 'Playing for 2 minutes');
    assert.strictEqual(groups.timeWords(r('good', 18, 'playing'), NOW), 'Played 18 minutes');
    assert.strictEqual(groups.timeWords(r('unknown', 18, 'playing'), NOW), 'Played 18 minutes');
    assert.strictEqual(groups.timeWords(r('crashed', 3, 'loading a save'), NOW), 'Played 3 minutes · crashed while loading a save');
    assert.strictEqual(groups.timeWords(r('crashedClosing', 11, 'closing'), NOW), 'Played 11 minutes · crashed while closing');
    assert.strictEqual(groups.timeWords(r('froze', 4, 'starting a new game'), NOW), 'Played 4 minutes · froze while starting a new game');
    assert.strictEqual(groups.timeWords(r('crashed', 1, 'at the main menu'), NOW), 'Played 1 minute · crashed at the main menu');
    assert.strictEqual(groups.timeWords(r('closed', 0.2, 'closing'), NOW), 'Played less than a minute');
    assert.match(groups.runLine(r('good', 18, 'playing'), NOW), /^Today .+ · Played 18 minutes$/);
});
