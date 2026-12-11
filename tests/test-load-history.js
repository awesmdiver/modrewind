'use strict';
// Load times kept from finished runs (lib/load-history.js).   node --test tests/test-load-history.js

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const base = process.env.MODREWIND_TEST_DIR || path.join(require('os').tmpdir(), 'modrewind-tests');
fs.mkdirSync(base, { recursive: true });
const dir = fs.mkdtempSync(path.join(base, 'load-history-'));
process.env.MODREWIND_DATA_DIR = path.join(dir, 'data');

const runFiles = require('../lib/run-files');
const history = require('../lib/load-history');
const seeWhy = require('../lib/see-why');
const dbs = require('../lib/db');

test.after(() => { dbs.close(process.env.MODREWIND_DATA_DIR); fs.rmSync(dir, { recursive: true, force: true }); });

const T0 = Date.parse('2026-12-10T10:00:00Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
const line = (s, event, more = {}) => ({ t: at(s), event, ...more });

// A run that reached the main menu after `menu` seconds, then loaded a save taking each of `saves` seconds.
function run(id, result, { menu = 100, saves = [], newGame = null, exe = 'SkyrimSE.exe', extra = [] } = {}) {
    const lines = [line(0, 'run_started', { schema: 1, pid: 1, game_path: `E:\\Game\\${exe}`, game_version: '1.6.1170' })];
    if (menu !== null) lines.push(line(menu, 'main_menu'));
    let s = menu || 0;
    if (newGame !== null) { lines.push(line(s += 5, 'new_game'), line(s + 1, 'loading_started'), line(s += newGame, 'loading_ended')); }
    for (const took of saves) {
        lines.push(line(s += 60, 'save_loading'), line(s + 1, 'loading_started'), line(s + took - 1, 'save_loaded', { ok: true }), line(s += took, 'loading_ended'));
    }
    lines.push(...extra);
    const summary = runFiles.summarise(lines, path.join(dir, `${id}.jsonl`), { size: 1, mtimeMs: T0 });
    return { ...summary, judgement: { result } };
}

test('the start, each new game and each save load are kept apart, with what was slow', () => {
    const r = run('a', 'good', { menu: 200, newGame: 30, saves: [20, 24], extra: [line(900, 'load_times', { files: [['A.esm', 100], ['B.esp', 4000]], mods: [['x.dll', 50]] })] });
    const e = history.entryOf(r);
    assert.strictEqual(e.startMs, 200000);
    assert.deepStrictEqual(e.loads, [{ kind: 'new_game', ms: 30000 }, { kind: 'save', ms: 20000 }, { kind: 'save', ms: 24000 }]);
    assert.deepStrictEqual([e.filesTimed, e.modsTimed, e.slowFiles[0].name, e.gameVersion], [2, 1, 'B.esp', '1.6.1170']);
});

test('the usual time is the median of good runs and normal closes, each run counting once', () => {
    history.record([
        run('g1', 'good', { menu: 100, saves: [20, 20, 20, 20] }),
        run('g2', 'closed', { menu: 110, saves: [30] }),
        run('g3', 'good', { menu: 900 }),
        run('c1', 'crashed', { menu: 5000, saves: [500] }),
        run('f1', 'froze', { menu: 5000 }),
        run('v1', 'good', { menu: 10, exe: 'SkyrimVR.exe' }),
        run('now', 'running'),
    ]);
    const stored = history.load();
    assert.deepStrictEqual(Object.keys(stored).sort(), ['c1', 'f1', 'g1', 'g2', 'g3', 'v1'], 'every finished run, not the running one');
    assert.strictEqual(stored.c1.startMs, 5000000, 'a crashed run keeps its own times');
    const u = history.usual(stored, { exe: 'skyrimse.exe' });
    assert.deepStrictEqual(u, { startup: { ms: 110000, runs: 3 }, new_game: null, save: { ms: 25000, runs: 2 } });

    // Nothing is dropped when a run's file has gone, and a result found later replaces the old one.
    history.record([run('g3', 'crashed', { menu: 900 })]);
    assert.strictEqual(Object.keys(history.load()).length, 6);
    assert.strictEqual(history.usual(history.load(), { exe: 'skyrimse.exe' }).startup.runs, 2);
});

test('the texts put this run beside the usual, and say what did not finish', () => {
    const crashed = run('mine', 'crashed', { menu: 190, saves: [25, 41], extra: [line(2000, 'new_game')] });
    const lines = history.linesFor(crashed);
    assert.deepStrictEqual(lines, [
        'Start to main menu: 3 min 10 s (usually 1 min 45 s; 2 good runs)',
        'New game: did not finish',
        'Loading a save: 41 s, last of 2 (usually 25 s; 2 good runs)',
    ]);
    assert.strictEqual(history.linesFor(run('early', 'crashed', { menu: null }))[0], 'Start to main menu: not reached (usually 1 min 45 s; 2 good runs)');
    const text = seeWhy.summaryText({ kind: 'crash', start: T0, loadTimeLines: lines, mods: [], suspects: [], changes: null, reports: [] });
    assert.ok(text.includes(lines[0]), 'Copy summary has them');
});

test('plugins and mods turned on are counted from the Vortex history, when it reaches back that far', () => {
    const picture = { seq: 1, activeProfileId: 'p', profiles: { p: { enabled: { m1: true } } }, mods: { m1: { name: 'One' }, m2: { name: 'Two' } },
        plugins: { entries: { 'a.esp': { enabled: true }, 'b.esp': { enabled: false } } } };
    const entries = [{ seq: 1, time: at(-100), kind: 'gap' }];
    assert.deepStrictEqual(history.countsAt(T0, { picture, entries }), { plugins: 1, mods: 1 });
    assert.strictEqual(history.countsAt(T0 - 1000000, { picture, entries }), null);
});
