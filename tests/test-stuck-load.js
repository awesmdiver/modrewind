'use strict';
// A stuck loading screen (lib/stuck-load.js) and the "Skyrim looks frozen" notice (lib/freeze-notice.js,
// lib/crash-logger-hotkey.js). Made-up run files and a made-up game folder; no window is ever shown. The last test runs
// the real notice helper only with --render and with an ended game, and is skipped when it is not built.

const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const runFiles = require('../lib/run-files');
const runResult = require('../lib/run-result');
const stuckLoad = require('../lib/stuck-load');
const freezeClues = require('../lib/freeze-clues');
const freezeNotice = require('../lib/freeze-notice');
const hotkey = require('../lib/crash-logger-hotkey');
const seeWhy = require('../lib/see-why');
const runSignals = require('../lib/run-signals');
const crashRecords = require('../lib/crash-records');

const T0 = Date.parse('2026-12-10T08:00:00Z');
const iso = (s) => new Date(T0 + s * 1000).toISOString();

// A run file: events as [seconds, event, extra]. beats(from, to) adds heartbeats with the main thread quiet since `from`.
const line = (s, event, extra = {}) => ({ t: iso(s), event, ...extra });
const beats = (from, to, extra = {}) => Array.from({ length: Math.floor((to - from) / 5) }, (_, i) => line(from + 5 * (i + 1), 'heartbeat', { since_moved_ms: 5000 * (i + 1), loading: true, minimised: false, background: true, ...extra }));
const start = line(0, 'run_started', { schema: 1, pid: 4321, game_path: 'X:\\none\\SkyrimSE.exe' });
const menu = [line(1, 'loading_started'), line(60, 'main_menu'), line(61, 'loading_ended', { duration_ms: 60000 })];

let n = 0;
function write(events, dir = path.join(dirs.root, `load-${++n}`)) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `run-${events[0].t.replace(/[^0-9]/g, '')}.jsonl`);
    fs.writeFileSync(file, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    return { dir, file };
}
const read = (events) => runFiles.readRuns([write(events).dir])[0];
const stuck = (run) => run.stops.filter((s) => s.stuckLoad);

test('a loading screen where the main thread has not moved for 3 minutes is a freeze; a shorter one is not', () => {
    const quiet = read([start, ...menu, line(100, 'loading_started'), ...beats(100, 275)]);
    assert.deepStrictEqual(stuck(quiet), []);
    assert.strictEqual(runResult.judge(quiet, { ended: true }).result, 'unknown');

    const run = read([start, ...menu, line(100, 'loading_started'), ...beats(100, 350)]);
    assert.strictEqual(stuck(run).length, 1);
    const s = stuck(run)[0];
    assert.deepStrictEqual([s.at, s.sinceMovedMs, s.loading, s.endedMs, s.background], [T0 + 100000, 180000, false, null, true]);
    assert.strictEqual(runResult.judge(run, { ended: true }).result, 'froze');
    assert.strictEqual(freezeClues.openStop(run), s);
    const due = freezeClues.due([{ ...run, judgement: { result: 'running' } }]);
    assert.strictEqual(due.length, 1);
    // See why: it froze when the main thread last moved.
    const model = seeWhy.forFreeze({ run: { id: run.id, result: 'froze', start: run.start }, raw: run, view: null });
    assert.deepStrictEqual([model.stoppedAt, model.stuckMs], [T0 + 100000, 250000]);
});

test('one move inside a stuck loading screen is still the same freeze', () => {
    const run = read([start, ...menu, line(100, 'loading_started'), ...beats(100, 385), ...beats(385, 500)]);
    assert.strictEqual(stuck(run).length, 1);
    assert.strictEqual(stuck(run)[0].at, T0 + 100000);
});

test('a loading screen that ended was only slow; a quit, or a minimised game, is never stuck', () => {
    const ended = read([start, ...menu, line(100, 'loading_started'), ...beats(100, 350), line(360, 'loading_ended', { duration_ms: 260000 })]);
    assert.deepStrictEqual(stuck(ended), []);
    assert.deepStrictEqual(stuck(read([start, ...menu, line(100, 'loading_started'), ...beats(100, 350), line(351, 'quit_started')])), []);
    assert.deepStrictEqual(stuck(read([start, ...menu, line(100, 'loading_started'), ...beats(100, 350, { minimised: true })])), []);
});

test('starting up is given far longer, and a player with slower loads gets more room', () => {
    assert.deepStrictEqual(stuck(read([start, line(1, 'loading_started'), ...beats(1, 590)])), []);
    assert.strictEqual(stuck(read([start, line(1, 'loading_started'), ...beats(1, 610)])).length, 1);

    // An earlier run's finished load was quiet for 150 s, so this player's limit is 300 s.
    const dir = path.join(dirs.root, 'slow-player');
    write([start, ...menu, line(100, 'loading_started'), ...beats(100, 250), line(251, 'loading_ended')], dir);
    const later = [line(1000, 'run_started', { schema: 1, pid: 4322 }), line(1060, 'main_menu'), line(1100, 'loading_started')];
    const { file } = write([...later, ...beats(1100, 1350)], dir);
    assert.deepStrictEqual(stuck(runFiles.readRuns([dir])[1]), []);
    fs.writeFileSync(file, [...later, ...beats(1100, 1405)].map((e) => JSON.stringify(e)).join('\n') + '\n');
    assert.strictEqual(stuck(runFiles.readRuns([dir])[1]).length, 1);
    assert.strictEqual(stuck(runFiles.readRuns([dir])[1]).length, 1, 'reading again adds nothing');
    assert.strictEqual(stuckLoad.thresholdMs('game', 3600000), stuckLoad.RULES.game.atMostMs);
});

// A loading screen where the main thread still moves: every heartbeat says it moved a moment ago.
const ticking = (from, to, extra = {}) => beats(from, to, { since_moved_ms: 16, background: false, ...extra });

test('an endless loading screen that still moves is a freeze after 8 minutes on it, dated from when it began', () => {
    assert.deepStrictEqual(stuck(read([start, ...menu, line(100, 'loading_started'), ...ticking(100, 575)])), []);
    const run = read([start, ...menu, line(100, 'loading_started'), ...ticking(100, 700)]);
    assert.deepStrictEqual(stuck(run).map((s) => [s.at, s.longLoad, s.sinceMovedMs, s.loading, s.endedMs]), [[T0 + 100000, true, 16, false, null]]);
    assert.strictEqual(runResult.judge(run, { ended: true }).result, 'froze');
    // Starting up is given 15 minutes.
    assert.deepStrictEqual(stuck(read([start, line(1, 'loading_started'), ...ticking(1, 890)])), []);
    assert.strictEqual(stuck(read([start, line(1, 'loading_started'), ...ticking(1, 910)])).length, 1);
});

test('time elsewhere, a sleeping PC, a lost end line and a finished load never make a long load', () => {
    const load = [start, ...menu, line(100, 'loading_started')];
    assert.deepStrictEqual(stuck(read([...load, ...ticking(100, 900, { background: true })])), []);
    assert.deepStrictEqual(stuck(read([...load, ...ticking(100, 900, { minimised: true })])), []);
    assert.deepStrictEqual(stuck(read([...load, ...ticking(100, 160), ...ticking(30000, 30060)])), []);
    assert.deepStrictEqual(stuck(read([...load, ...ticking(100, 400), line(401, 'save_made'), ...ticking(401, 900)])), []);
    assert.deepStrictEqual(stuck(read([...load, ...ticking(100, 400), line(401, 'loading_started'), ...ticking(401, 700)])), []);
    assert.deepStrictEqual(stuck(read([...load, ...ticking(100, 900), line(901, 'loading_ended', { duration_ms: 801000 })])), []);
});

test('a player whose loads take longer is given longer, and the first rule met keeps its date', () => {
    // An earlier load ended after 5 minutes: this player's limit is 12.5 minutes.
    const dir = path.join(dirs.root, 'long-loader');
    write([start, ...menu, line(100, 'loading_started'), ...ticking(100, 400), line(400, 'loading_ended', { duration_ms: 300000 })], dir);
    const later = [line(1000, 'run_started', { schema: 1, pid: 4322 }), line(1060, 'main_menu'), line(1100, 'loading_started')];
    const { file } = write([...later, ...ticking(1100, 1800)], dir);
    assert.deepStrictEqual(stuck(runFiles.readRuns([dir])[1]), []);
    fs.writeFileSync(file, [...later, ...ticking(1100, 1860)].map((e) => JSON.stringify(e)).join('\n') + '\n');
    assert.strictEqual(stuck(runFiles.readRuns([dir])[1]).length, 1);
    // Long first, quiet afterwards: still the one stop it was.
    const both = read([start, ...menu, line(100, 'loading_started'), ...ticking(100, 700), ...beats(700, 1000, { background: false })]);
    assert.deepStrictEqual(stuck(both).map((s) => [s.at, s.longLoad]), [[T0 + 100000, true]]);
});

test('a frozen game that stops writing is still running while its own process is', async () => {
    const stop = { at: T0, endedMs: null, minimised: false, loading: false };
    const run = (id, extra = {}) => ({ id, pid: 4321, start: T0, lastWrite: T0 + 60000, stops: [stop], ...extra });
    const now = T0 + 60000 + runSignals.FRESH_MS + 1000;
    const ask = (r, state, created, opts = {}) => runSignals.isAlive(r, now, async () => true, { newest: true, state: async () => state, startedAt: async () => created, ...opts });
    assert.strictEqual(await ask(run('a'), true, T0 - 5000), true);
    assert.strictEqual(await ask(run('a'), null, null), true, 'Windows could not be asked: no change');
    assert.strictEqual(await ask(run('a'), false, null), false, 'closed');
    assert.strictEqual(await ask(run('a'), true, T0 - 5000), false, 'and not asked again');
    assert.strictEqual(await ask(run('b'), true, T0 + 3600000), false, 'a later game with the same id');
    assert.strictEqual(await ask(run('c'), true, null), false, 'start time unknown');
    assert.strictEqual(await ask(run('c'), true, T0), true, 'asked again');
    assert.strictEqual(await ask(run('d', { stops: [{ ...stop, endedMs: 4000 }] }), true, T0), false, 'no open stop');
    assert.strictEqual(await ask(run('e'), true, T0, { newest: false }), false);

    // It is cut off by a shutdown like any live game, and its records are looked for from when it was last seen.
    assert.deepStrictEqual(runSignals.markCutOff({}, [run('c', { readable: true }), run('z', { readable: true })], now), ['c']);
    const all = {};
    const later = T0 + 20 * 60000;
    assert.strictEqual(runSignals.noteSeen(all, run('c'), true, later), true);
    assert.strictEqual(runSignals.noteSeen(all, run('c'), true, later + 5000), false, 'at most once a minute');
    const seen = run('c', { readable: true, seenAliveAt: all.c.seenAliveAt });
    const record = { source: 'windows-crash-event', pid: 4321, time: later + 30000 };
    assert.deepStrictEqual(crashRecords.recordsForRun(seen, [record]), [record]);
    assert.strictEqual(runSignals.hasEnded(seen, false, later + 60000), false);
    assert.strictEqual(seeWhy.forFreeze({ run: { id: 'c' }, raw: seen, view: null }).stuckMs, 20 * 60000);
});

test("Crash Logger's hotkey is named from the player's own ini, and only when it would work", () => {
    const ini = (enable, keys) => `\uFEFF; settings\r\n[Debug]\r\n;Thread Dump Hotkey = 1\r\n${enable === null ? '' : `Enable Thread Dump Hotkey = ${enable}\r\n`}${keys === null ? '' : `Thread Dump Hotkey = ${keys}\r\n`}`;
    assert.strictEqual(hotkey.fromIni(ini('true', '17, 16, 123')), 'Ctrl+Shift+F12');
    assert.strictEqual(hotkey.fromIni(ini('1', '18,0x77 ; mine')), 'Alt+F8');
    assert.strictEqual(hotkey.fromIni(ini('true', null)), 'Ctrl+Shift+F12');
    assert.strictEqual(hotkey.fromIni(ini('false', '17, 16, 123')), null);
    assert.strictEqual(hotkey.fromIni(ini(null, '17, 16, 123')), null);
    assert.strictEqual(hotkey.fromIni(ini('true', '17, 255')), null);

    const game = path.join(dirs.root, 'game');
    const plugins = path.join(game, 'Data', 'SKSE', 'Plugins');
    fs.mkdirSync(plugins, { recursive: true });
    fs.writeFileSync(path.join(plugins, 'CrashLogger.ini'), ini('true', '17, 16, 122'));
    assert.strictEqual(hotkey.hotkeyFor(path.join(game, 'SkyrimSE.exe')), null, 'no CrashLogger.dll');
    fs.writeFileSync(path.join(plugins, 'CrashLogger.dll'), 'stand-in');
    assert.strictEqual(hotkey.hotkeyFor(path.join(game, 'SkyrimSE.exe')), 'Ctrl+Shift+F11');
});

test('the words only claim what is true', () => {
    assert.deepStrictEqual(freezeNotice.words({ checking: true, hotkey: 'Ctrl+Shift+F12' }), { title: 'Skyrim looks frozen', lines: [
        'ModRewind is checking it now.',
        'Press **Ctrl+Shift+F12** so Crash Logger saves its own record.',
        'Then close Skyrim and open ModRewind to see what it found.',
    ] });
    assert.deepStrictEqual(freezeNotice.words({ checking: false, hotkey: null }).lines, ['Close Skyrim and open ModRewind to see what it found.']);
});

test('one notice per freeze, closed when the game moves again, and held a moment for the first check', () => {
    const shown = [];
    let closed = 0;
    let look = 'starting';
    const notice = freezeNotice.create({
        show: (run, text) => { shown.push(text); return { close: () => { closed++; } }; },
        checking: () => look,
        hotkeyFor: () => null,
    });
    const run = (stops, result = 'running') => [{ id: 'run-a', pid: 1, stops, judgement: { result } }];
    const stop = { at: T0, endedMs: null, minimised: false, loading: false };
    notice.watch(run([stop]), { now: 0 });
    assert.strictEqual(shown.length, 0);
    look = 'yes';
    notice.watch(run([stop]), { now: 5000 });
    notice.watch(run([stop]), { now: 10000 });
    assert.strictEqual(shown.length, 1);
    assert.strictEqual(shown[0].lines[0], 'ModRewind is checking it now.');
    notice.watch(run([{ ...stop, endedMs: 4000 }]), { now: 15000 });
    assert.strictEqual(closed, 1);
    // A new freeze is told again; the game ending closes it. Checks that never start don't hold it back for ever.
    look = 'starting';
    const next = { ...stop, at: T0 + 60000 };
    notice.watch(run([next]), { now: 20000 });
    notice.watch(run([next]), { now: 20000 + freezeNotice.STARTING_WAIT_MS });
    assert.strictEqual(shown.length, 2);
    assert.strictEqual(shown[1].lines.length, 1);
    notice.watch(run([next], 'froze'), { now: 60000 });
    assert.strictEqual(closed, 2);
    notice.watch(run([{ ...stop, at: T0 + 90000, minimised: true }]), { now: 90000 });
    assert.strictEqual(shown.length, 2);
});

test('the page is told to leave alone a freeze that got a window, not one that had none', () => {
    const live = { id: 'run-a', pid: 1, judgement: { result: 'running' }, stops: [{ at: 5, endedMs: null }] };
    const shown = freezeNotice.create({ show: () => ({ close() {} }), checking: () => 'starting', hotkeyFor: () => null });
    shown.watch([live], { now: 0 });
    assert.deepStrictEqual(shown.settled(), [], 'still held back for the first check');
    shown.watch([live], { now: freezeNotice.STARTING_WAIT_MS });
    shown.watch([]);
    assert.deepStrictEqual(shown.settled(), ['run-a'], 'still settled after the game has ended');
    const noHelper = freezeNotice.create({ show: () => null, checking: () => 'no', hotkeyFor: () => null });
    noHelper.watch([live]);
    assert.deepStrictEqual(noHelper.settled(), []);
});

const helper = path.join(__dirname, '..', 'helper', 'bin', 'modrewind-freeze-notice.exe');
test('the real notice helper draws its words, and shows nothing for a game that has ended', { skip: !fs.existsSync(helper) && 'npm run build:helper has not built it' }, () => {
    const run = { pid: 999999 };
    const args = freezeNotice.helperArgs(run, freezeNotice.words({ checking: true, hotkey: 'Ctrl+Shift+F12' }));
    const picture = path.join(dirs.root, 'notice.bmp');
    assert.strictEqual(cp.spawnSync(helper, [...args, '--render', picture], { timeout: 10000, windowsHide: true }).status, 0);
    assert.strictEqual(fs.readFileSync(picture).subarray(0, 2).toString(), 'BM');
    assert.strictEqual(cp.spawnSync(helper, args, { timeout: 10000, windowsHide: true }).status, 3);
});
