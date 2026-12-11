'use strict';
// Crash records land on the right game run: the process id and time a crash report holds, Windows' two ways of writing
// a process id, a stop the game got over, a crash while closing, and process ids Windows used again.
// Stand-in files only, under the test folder (tests/_setup.js).
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crashRecords = require('../lib/crash-records');
const runResult = require('../lib/run-result');
const runSignals = require('../lib/run-signals');
const dumpReader = require('../lib/evidence/dump-reader');
const evidence = require('../lib/evidence');

const MIN = 60 * 1000;
const T0 = new Date(2026, 10, 20, 18, 0, 0).getTime(); // local, as Crash Logger writes its crash time
const pad = (n) => String(n).padStart(2, '0');
const local = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const run = (pid, start, end, extra = {}) => ({ id: `run-pid${pid}-${start}`, readable: true, pid, start, end, lastWrite: end, stops: [], ...extra });

function report(name, { pid, crashAt, writtenAt }) {
    const file = path.join(dirs.crashReports, name);
    const lines = ['Skyrim SSE v1.6.1170', 'CrashLoggerSSE v1-27-0-0'];
    if (crashAt) lines.push(`CRASH TIME: ${local(crashAt)}`);
    lines.push('', 'Unhandled exception "EXCEPTION_ACCESS_VIOLATION" at 0x7FF600001000 SkyrimSE.exe+0001000');
    if (pid) lines.push('', 'PROCESS INFO:', `\tProcess ID: ${pid}`);
    fs.writeFileSync(file, lines.join('\r\n') + '\r\n');
    fs.utimesSync(file, new Date(writtenAt), new Date(writtenAt));
    return file;
}
const clear = () => { for (const f of fs.readdirSync(dirs.crashReports)) fs.rmSync(path.join(dirs.crashReports, f)); };

test('a restart within the minute: the report stays with the game that crashed, however late it is finished', () => {
    clear();
    const first = run(100, T0, T0 + 10 * MIN);
    const second = run(200, T0 + 10 * MIN + 20000, T0 + 30 * MIN);
    report('crash-a.log', { pid: 100, crashAt: T0 + 10 * MIN + 2000, writtenAt: T0 + 10 * MIN + 45000 });
    const all = crashRecords.crashReports();
    assert.deepStrictEqual([all[0].pid, all[0].time], [100, T0 + 10 * MIN + 2000], 'the id and time written inside');
    assert.strictEqual(crashRecords.recordsForRun(first, all, second.start, second.pid).length, 1);
    assert.strictEqual(crashRecords.recordsForRun(second, all).length, 0);
});

test('a report with no process id never goes back past the run\'s start, nor onto a run that quit cleanly', () => {
    clear();
    const first = run(100, T0, T0 + 10 * MIN);
    const second = run(200, T0 + 10 * MIN + 20000, T0 + 30 * MIN);
    report('crash-b.log', { writtenAt: T0 + 10 * MIN + 5000 });
    const all = crashRecords.crashReports();
    assert.strictEqual(crashRecords.recordsForRun(first, all, second.start, second.pid).length, 1);
    assert.strictEqual(crashRecords.recordsForRun(second, all).length, 0);
    assert.strictEqual(crashRecords.recordsForRun({ ...first, cleanQuit: true }, all, second.start, second.pid).length, 0);
});

test('a report kept for the wrong run by time alone is let go, and its own run keeps it once', () => {
    clear();
    const file = report('crash-c.log', { pid: 100, crashAt: T0 + 5 * MIN, writtenAt: T0 + 5 * MIN + 3000 });
    const all = crashRecords.crashReports();
    const old = { source: 'crash-report', file: 'crash-c.log', path: file, time: T0 + 5 * MIN + 3000, pid: null };
    const event = { source: 'windows-crash-event', time: T0, pid: 200 };
    assert.deepStrictEqual(crashRecords.stillTheirs([old, event], run(200, T0, T0 + MIN), all), [event]);
    const kept = { x: { records: crashRecords.stillTheirs([old], run(100, T0, T0 + MIN), all) } };
    assert.strictEqual(runSignals.remember(kept, 'x', all).length, 1);
});

test('Windows process ids: a number as it is; older event 1000 text is hex; 1002 text only when it can be nothing else', () => {
    assert.strictEqual(crashRecords.parsePid(52268, 1000), 52268);
    assert.strictEqual(crashRecords.parsePid('4ed0', 1000), 0x4ed0);
    assert.strictEqual(crashRecords.parsePid('3412', 1000), 0x3412);
    assert.strictEqual(crashRecords.parsePid('0xcc2c', 1000), 0xcc2c);
    assert.strictEqual(crashRecords.parsePid('2f18', 1002), 0x2f18);
    assert.strictEqual(crashRecords.parsePid('3412', 1002), 3412);
    assert.strictEqual(crashRecords.parsePid(null, 1000), null);
});

test('a stop the game got over is not a freeze', () => {
    const base = run(100, T0, T0 + 60 * MIN, { saveLoaded: true, saveMade: true, cleanQuit: false, quitStarted: false });
    const stop = (endedMs) => ({ at: T0 + MIN, minimised: false, loading: false, endedMs });
    assert.strictEqual(runResult.judge({ ...base, stops: [stop(12000)] }, { ended: true }).result, 'good');
    assert.strictEqual(runResult.judge({ ...base, stops: [stop(12000), stop(null)] }, { ended: true }).result, 'froze');
});

test('a crash while the game unloads is not a good run', () => {
    const r = run(100, T0, T0 + 10 * MIN, { saveLoaded: true, saveMade: true, quitStarted: true, cleanQuit: true });
    const records = [{ source: 'windows-crash-event', pid: 100, time: r.end + 2000 }];
    assert.strictEqual(crashRecords.recordsForRun(r, records).length, 1);
    assert.strictEqual(runResult.judge(r, { records }).result, 'crashedClosing');
    assert.strictEqual(runResult.judge(r, { records }, 'good').result, 'good', "the player's mark still wins");
    assert.strictEqual(runResult.judge(r, { records: [] }).result, 'good');
});

test('after a clean quit the records are looked for until one look past the window', () => {
    const r = run(100, T0, T0 + 10 * MIN, { cleanQuit: true });
    assert.strictEqual(runSignals.needsRecords(r, undefined), true);
    assert.strictEqual(runSignals.needsRecords(r, { lastChecked: r.end + MIN }), true);
    assert.strictEqual(runSignals.needsRecords(r, { lastChecked: r.end + 6 * MIN }), false);
    assert.strictEqual(runSignals.needsRecords({ ...r, cleanQuit: false }, { lastChecked: r.end + 60 * MIN }), true);
});

test('a dump written over by a later crash with the same id is not read as the earlier one', async () => {
    const file = path.join(dirs.crashDumps, 'SkyrimSE.exe.4242.dmp');
    fs.writeFileSync(file, 'stand-in');
    fs.utimesSync(file, new Date(T0 + 60 * MIN), new Date(T0 + 60 * MIN));
    assert.deepStrictEqual(await dumpReader.read(file, { time: T0 }), { ok: false, error: 'the dump is gone' });
    fs.rmSync(file);
});

test('crashes no run claims: one id days apart is two crashes, and a claimed dump hides only its own', async () => {
    clear();
    const day = 24 * 60 * MIN;
    report('crash-d.log', { pid: 321, crashAt: T0, writtenAt: T0 });
    report('crash-e.log', { pid: 321, crashAt: T0 + 3 * day, writtenAt: T0 + 3 * day });
    let units = await evidence.collect({});
    assert.deepStrictEqual(units.filter((u) => u.pid === 321).map((u) => u.records.length), [1, 1]);

    const file = path.join(dirs.crashDumps, 'SkyrimSE.exe.777.dmp');
    fs.writeFileSync(file, 'stand-in');
    fs.utimesSync(file, new Date(T0 + 3 * day), new Date(T0 + 3 * day));
    const crashed = run(777, T0 - 10 * MIN, T0, { judgement: { result: 'crashed' } });
    const signals = { [crashed.id]: { records: [{ source: 'windows-crash-data', file: path.basename(file), path: file, time: T0, pid: 777 }] } };
    units = await evidence.collect({ runs: [crashed], signals });
    assert.strictEqual(units.filter((u) => u.pid === 777).length, 2);
    fs.rmSync(file);
    clear();
});
