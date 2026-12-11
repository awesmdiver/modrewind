'use strict';
// One stage for every run and stop (lib/run-stage.js), what was loading, the load times, and our own plugin never
// taking the blame for standing in the path while it times things.

const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const runFiles = require('../lib/run-files');
const runStage = require('../lib/run-stage');
const crashFacts = require('../lib/evidence/crash-facts');
const analyse = require('../lib/freeze-clues/analyse');

const T0 = Date.parse('2026-12-10T20:00:00Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
const line = (s, event, more = {}) => ({ t: at(s), event, ...more });
const started = (more = {}) => line(0, 'run_started', { schema: 1, pid: 41, plugin_version: '1.2.0', ...more });
const read = (...lines) => runFiles.summarise([started(), ...lines], 'run-x.jsonl', { mtimeMs: T0 });

// The director's own order of events: a long first screen, the main menu before it closes, then a new game with a wait
// before its loading screen.
const MENU = [line(24, 'loading_started'), line(264, 'data_loaded'), line(324, 'main_menu'), line(330, 'loading_ended')];

test('starting the game, the main menu, and the wait before a new game\'s loading screen', () => {
    assert.strictEqual(read(MENU[0]).stage, 'starting');
    assert.strictEqual(read(MENU[0], MENU[1]).doing, 'starting up');
    assert.strictEqual(read(...MENU).stage, 'main_menu');
    const waiting = read(...MENU, line(337, 'new_game'), line(347, 'stopped', { stopped_at: at(337), loading: false }));
    assert.strictEqual(waiting.stage, 'new_game');
    assert.strictEqual(waiting.stops[0].stage, 'new_game', 'a stop in that wait is not "playing"');
    const loaded = read(...MENU, line(337, 'new_game'), line(359, 'loading_started'), line(385, 'loading_ended'));
    assert.deepStrictEqual([loaded.stage, loaded.doing], ['playing', 'playing']);
    assert.deepStrictEqual(loaded.gameLoads, [{ kind: 'new_game', ms: 48000 }], 'timed whole, the wait included');
});

test('a save load is loading a save until its screen goes, in the game and after a quit to the menu too', () => {
    const first = [...MENU, line(400, 'loading_started'), line(401, 'save_loading'), line(421, 'save_loaded', { ok: true })];
    assert.strictEqual(read(...first).doing, 'loading a save', 'loaded, but still behind the loading screen');
    const play = [...first, line(425, 'loading_ended')];
    assert.deepStrictEqual(read(...play).gameLoads, [{ kind: 'save', ms: 25000 }]);
    assert.strictEqual(read(...play).doing, 'playing');

    const door = read(...play, line(500, 'loading_started'));
    assert.deepStrictEqual([door.stage, door.doing], ['playing', 'loading']);
    assert.strictEqual(read(...play, line(500, 'save_loading')).doing, 'loading a save', 'quickload, before any screen');
    const again = read(...play, line(500, 'loading_started'), line(501, 'main_menu'), line(502, 'loading_ended'), line(600, 'loading_started'));
    assert.strictEqual(again.doing, 'loading a save', 'was "loading" after a quit to the main menu');
    // This game writes a "not ok" save_loaded as some loads begin: that is the load starting, and its pause.
    const early = read(...play, line(500, 'save_loaded', { ok: false }), line(510, 'stopped', { stopped_at: at(500), loading: false }));
    assert.deepStrictEqual([early.stage, early.stops[0].stage, early.stops[0].loadStart], ['loading_save', 'loading_save', true]);
    assert.strictEqual(read(...play, line(500, 'save_loading'), line(510, 'stopped', { stopped_at: at(500), loading: false })).stops[0].loadStart, true);
});

test('what was loading, from the .now file, and what was slow, from the run file', () => {
    const dir = fs.mkdtempSync(path.join(dirs.root, 'runs-'));
    const file = path.join(dir, 'run-20261210T200000Z-pid41.jsonl');
    const lines = [started(), line(24, 'loading_started'), line(60, 'slow_item', { kind: 'mod', name: 'SlowMod', ms: 4200, message: 'PostLoad' }),
        line(90, 'heartbeat', { since_moved_ms: 0, loading: true, busy_kind: 'file', busy: 'Early.esm' })];
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''));
    fs.writeFileSync(path.join(dir, 'run-20261210T200000Z-pid41.now'), '{"kind":"file","name":"Broken Patch.esp","message":"","since":5}'.padEnd(512));
    const [run] = runFiles.readRuns([dir]);
    assert.strictEqual(run.busy.name, 'Broken Patch.esp');
    assert.strictEqual(runStage.busyOfRun(run).name, 'Broken Patch.esp');
    assert.strictEqual(runStage.busyLine(run.busy), 'Plugin file being read at that moment: Broken Patch.esp');
    assert.deepStrictEqual(runStage.slowLines(run.slowItems), ['Slow to load: SlowMod (4.2 s)']);

    // The .now file moves on without the run file changing.
    fs.writeFileSync(path.join(dir, 'run-20261210T200000Z-pid41.now'), '{}'.padEnd(512));
    fs.utimesSync(file, new Date(), new Date());
    assert.strictEqual(runFiles.readRuns([dir])[0].busy, null);

    const times = read(line(20, 'load_times', { files: [['A.esm', 900], ['B.esp', 4000]], mods: [['M', 12]] })).loadTimes;
    assert.deepStrictEqual([times.files.count, times.files.ms, times.files.slowest[0].name, times.mods.count], [2, 4900, 'B.esp', 1]);
});

test('with the old plugin file still installed, one game is one run: the newer plugin\'s', () => {
    const run = (pluginVersion, start, pid = 41) => ({ pid, pluginVersion, start, file: path.join('runs', `${pluginVersion}-${start}.jsonl`) });
    const kept = runStage.onePerGame([run('1.2.0', 0), run('1.1.1', 20000), run('1.1.1', 3600000), run('1.1.1', 3600001, 42)]);
    assert.deepStrictEqual(kept.map((r) => [r.pluginVersion, r.start]), [['1.2.0', 0], ['1.1.1', 3600000], ['1.1.1', 3600001]]);
});

test('our plugin in the path of a load is not the lead; our own code failing still is', () => {
    const facts = (walk) => crashFacts.build({
        id: 'c', pid: 1, time: 1, owner: (m) => ({ mod: { id: m, name: m } }),
        dump: { file: 'c.dmp', parsed: { ok: true, exception: { code: '0xC0000005', at: { module: walk[0], offset: '0x1' } }, modules: [], scan: [],
            walk: walk.map((module) => ({ module, offset: '0x10' })) } },
    });
    const ours = '000ModRewindRunRecorder.dll';
    assert.strictEqual(facts(['SkyrimSE.exe', ours, 'SkyrimSE.exe', 'SomeMod.dll']).lead.module, 'SomeMod.dll');
    assert.strictEqual(facts(['ntdll.dll', 'TheirMod.dll', ours, 'skse64_1_6_1170.dll']).lead.module, 'TheirMod.dll');
    assert.strictEqual(facts([ours, 'SkyrimSE.exe']).lead.module, ours);
    assert.strictEqual(facts(['vcruntime140.dll', ours, 'SkyrimSE.exe']).lead.module, ours);

    // A freeze during loading, the same way.
    const list = (...names) => names.map((module) => ({ module, kind: module === 'SkyrimSE.exe' ? 'game' : module === 'ntdll.dll' ? 'windows' : 'other', mod: { id: module } }));
    assert.strictEqual(analyse.leadOf(list('SkyrimSE.exe', ours, 'OtherMod.dll')).module, 'OtherMod.dll');
    assert.strictEqual(analyse.leadOf(list('ntdll.dll', ours)).module, ours);
});
