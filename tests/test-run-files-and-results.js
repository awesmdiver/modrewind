'use strict';
const { dirs, writeStory } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const runFiles = require('../lib/run-files');
const runResult = require('../lib/run-result');
const crashRecords = require('../lib/crash-records');
const runSignals = require('../lib/run-signals');

const s = writeStory();
const runs = runFiles.readRuns([dirs.runs]);
const byPid = (pid) => runs.find((r) => r.pid === pid);

async function judgeAll(now) {
    const records = await crashRecords.allRecords();
    const out = {};
    for (let i = 0; i < runs.length; i++) {
        const run = runs[i];
        const alive = await runSignals.isAlive(run, now, async (pid) => pid === s.alivePid);
        const recs = crashRecords.recordsForRun(run, records, runs[i + 1] ? runs[i + 1].start : null);
        out[run.pid] = runResult.judge(run, { alive, records: recs });
    }
    return out;
}

test('run files: the story reads in start order with what each file shows', () => {
    assert.deepStrictEqual(runs.map((r) => r.pid), [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008]);
    const r1 = byPid(1001);
    assert.ok(r1.readable && r1.saveLoaded && r1.saveMade && r1.quitStarted && r1.cleanQuit);
    assert.strictEqual(r1.gameVersion, '1.6.1170.0');
    const r3 = byPid(1003);
    assert.strictEqual(r3.doing, 'loading a save');
    const r2 = byPid(1002);
    assert.strictEqual(r2.stops.length, 1);
    assert.strictEqual(r2.doing, 'playing');
});

test('run files: a loading screen before the main menu is still starting up; after it, loading a save', () => {
    const line = (event, extra) => ({ t: '2026-12-04T21:24:08.881Z', event, ...extra });
    const first = line('run_started', { schema: runFiles.KNOWN_SCHEMA, pid: 53112 });
    const before = runFiles.summarise([first, line('heartbeat', { phase: 'starting' }), line('loading_started'), line('heartbeat', { phase: 'starting', loading: true })], 'run-a.jsonl', null);
    assert.strictEqual(before.doing, 'starting up');
    const after = runFiles.summarise([first, line('main_menu', { count: 1 }), line('loading_started')], 'run-b.jsonl', null);
    assert.strictEqual(after.doing, 'loading a save');
});

test('run files: a torn line anywhere is skipped, and a newer schema is unreadable, not guessed', () => {
    const odd = runFiles.readRuns([path.join(__dirname, 'fixtures', 'runs-odd')]);
    const torn = odd.find((r) => r.pid === 2001);
    assert.ok(torn.readable);
    assert.ok(torn.saveMade && torn.cleanQuit, 'lines after the torn one still count');
    assert.strictEqual(torn.processExit, false, 'the torn last line is not read');
    const newer = odd.find((r) => r.pid === 2002);
    assert.strictEqual(newer.readable, false);
    assert.strictEqual(runResult.judge(newer, {}).label, 'Result unknown');
});

test('results: each run of the story gets the right result, in the right order of rules', async () => {
    const now = s.base + 221.5 * 60000; // run 8's file was written a moment ago
    // run 8 is fresh only if its file was written lately: give it a fresh write time
    byPid(1008).lastWrite = now - 5000;
    const j = await judgeAll(now);
    assert.strictEqual(j[1001].result, 'good');
    assert.strictEqual(j[1002].result, 'froze');
    assert.strictEqual(j[1003].result, 'crashed');
    assert.deepStrictEqual(j[1003].crashSources, ['windows-crash-data']);
    assert.strictEqual(j[1004].result, 'crashedClosing');
    assert.deepStrictEqual(j[1004].crashSources, ['windows-crash-event']);
    assert.strictEqual(j[1005].result, 'unknown', 'no ending and no record: never called a crash');
    assert.strictEqual(j[1006].result, 'unknown', 'a stop while minimised is not a freeze');
    assert.strictEqual(j[1007].result, 'closed');
    assert.strictEqual(j[1008].result, 'running');
});

test('results: the running check needs a fresh file and the game still running under that id', async () => {
    const r8 = byPid(1008);
    const now = s.base + 300 * 60000;
    r8.lastWrite = now - 10 * 60000; // nothing written for 10 minutes
    assert.strictEqual(await runSignals.isAlive(r8, now, async () => true), false);
    r8.lastWrite = now - 1000;
    assert.strictEqual(await runSignals.isAlive(r8, now, async () => false), false, 'the id now belongs to something else');
    assert.strictEqual(await runSignals.isAlive(r8, now, async () => true), true);
});

test('results: a crash event for another process id is never matched', async () => {
    const records = await crashRecords.allRecords();
    const other = records.filter((r) => r.pid === 0x9999);
    assert.strictEqual(other.length, 1);
    for (const run of runs) assert.ok(!crashRecords.recordsForRun(run, other).length);
});

test('results: a crash report (no process id) matches by time inside the run only', () => {
    const run = byPid(1005);
    const inside = { source: 'crash-report', file: 'crash-a.log', time: run.end + 60000, pid: null };
    const later = { source: 'crash-report', file: 'crash-b.log', time: byPid(1006).start + 1000, pid: null };
    const next = byPid(1006).start;
    assert.deepStrictEqual(crashRecords.recordsForRun(run, [inside, later], next).map((r) => r.file), ['crash-a.log']);
    assert.strictEqual(runResult.judge(run, { records: [inside] }).result, 'crashed');
});

test('results: the player\'s marks, the Task Manager rule and the Windows hang event', () => {
    const r5 = byPid(1005);
    assert.strictEqual(runResult.judge(r5, {}, 'good').result, 'good', 'a run marked good counts as good');
    assert.strictEqual(runResult.judge(byPid(1001), {}, 'problem').label, 'Problem run');
    assert.strictEqual(runResult.judge(r5, { taskManager: true }).result, 'taskManager');
    assert.strictEqual(runResult.judge(r5, { records: [{ source: 'windows-hang-event', pid: 1005, time: r5.end }] }).result, 'unknown',
        'a hang event alone does not make a label');
});

test('signals: found records are kept, once each, and survive the Windows log rolling over', () => {
    const all = {};
    const rec = { source: 'windows-crash-event', time: 5, pid: 7 };
    runSignals.remember(all, 'run-x', [rec], 10);
    runSignals.remember(all, 'run-x', [rec], 20);
    runSignals.remember(all, 'run-x', [], 30);
    assert.strictEqual(all['run-x'].records.length, 1);
    assert.strictEqual(all['run-x'].firstChecked, 10);
    assert.strictEqual(all['run-x'].lastChecked, 30);
});

test('crash records: Windows event ids are read in hex or decimal', () => {
    assert.strictEqual(crashRecords.parsePid('0x3ec'), 1004);
    assert.strictEqual(crashRecords.parsePid('1004'), 1004);
    assert.strictEqual(crashRecords.parsePid('nope'), null);
    const shaped = crashRecords.shapeEvents([{ id: 1002, time: '2026-11-20T18:00:00Z', exe: 'SkyrimSE.exe', pid: '0x10' }]);
    assert.strictEqual(shaped[0].source, 'windows-hang-event');
});
