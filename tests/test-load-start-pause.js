'use strict';
// A new game or save load can stand still for a while before its loading screen opens: not a freeze until it has lasted.
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const runFiles = require('../lib/run-files');
const runResult = require('../lib/run-result');
const freezeClues = require('../lib/freeze-clues');
const freezeNotice = require('../lib/freeze-notice');

const T = Date.now() - 3600000;
const iso = (s) => new Date(T + s * 1000).toISOString();
const line = (s, event, extra = {}) => JSON.stringify({ t: iso(s), event, ...extra });
const started = [line(0, 'run_started', { schema: 1, pid: 48596, heartbeat_s: 5, game_path: 'C:\\Game\\SkyrimSE.exe' }), line(300, 'main_menu')];
const stopped = (at) => line(at + 10, 'stopped', { stopped_at: iso(at), since_moved_ms: 10000, loading: false, minimised: false });
const beats = (from, to) => Array.from({ length: (to - from) / 5 }, (_, i) => line(from + (i + 1) * 5, 'heartbeat', { since_moved_ms: 0, loading: false }));

let n = 0;
function read(lines, result = 'running') {
    const file = path.join(dirs.root, `run-pause-${++n}.jsonl`);
    fs.writeFileSync(file, [...started, ...lines].join('\n') + '\n');
    const run = runFiles.readRunFile(file);
    return { ...run, judgement: { result } };
}
const judged = (run, records = []) => runResult.judge(run, { ended: true, records }).result;

// The director's run of 2026-12-10: new game, 22 s with nothing moving, then the loading screen.
const pause = [line(337, 'new_game'), stopped(337)];

test('the pause before a new game loads is not a freeze, and is once it has lasted a minute', () => {
    const early = read([...pause, ...beats(347, 392)]);
    assert.strictEqual(early.stops[0].loadStart, true);
    assert.strictEqual(freezeClues.openStop(early), null);
    assert.strictEqual(judged(early), 'unknown', 'closed while it still stood: not a freeze, and not a normal close');
    const late = read([...pause, ...beats(347, 402)]);
    assert.strictEqual(freezeClues.openStop(late).at, T + 337000);
    assert.strictEqual(judged(late), 'froze');
});

test('a save load that begins the same way gets the same time', () => {
    const run = read([line(335, 'save_loaded', { ok: false }), stopped(335)]);
    assert.strictEqual(freezeClues.openStop(run), null);
});

test('a crash in that pause is a crash at once', () => {
    const run = read(pause);
    assert.strictEqual(judged(run, [{ source: 'windows-crash-event', pid: 48596, time: T + 350000 }]), 'crashed');
});

test('any other stop is told at once: in play, after the loading screen, or after moving again', () => {
    for (const lines of [
        [line(337, 'new_game'), stopped(500)],
        [line(337, 'new_game'), line(342, 'loading_started'), line(360, 'loading_ended'), stopped(361)],
        [...pause, line(359, 'moving_again', { stop_ms: 22248 }), stopped(362)],
        [line(335, 'save_loaded', { ok: true }), stopped(336)],
    ]) assert.ok(freezeClues.openStop(read(lines)), lines.join(' '));
});

test('a warned stop that recovers is saved with how long it stood still', () => {
    const notice = freezeNotice.create({ show: () => ({ close() {} }), checking: () => 'no', hotkeyFor: () => null });
    const logged = [];
    const opts = { log: (l) => logged.push(l) };
    const frozen = read([...pause, ...beats(347, 402)]);
    notice.watch([frozen], opts);
    assert.strictEqual(freezeNotice.notices().at(-1).recovered, null);
    const moved = read([...pause, ...beats(347, 402), line(410, 'moving_again', { stop_ms: 73000 })]);
    notice.watch([{ ...moved, id: frozen.id }], opts);
    const kept = freezeNotice.notices().at(-1);
    assert.deepStrictEqual([kept.runId, kept.recovered, kept.afterMs], [frozen.id, true, 73000]);
    assert.ok(logged.some((l) => l.includes('moving again after 73 s')));
});
