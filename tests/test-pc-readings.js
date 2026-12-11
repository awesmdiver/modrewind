'use strict';
// The fuller readings of the PC at a crash or freeze (lib/pc-watch.js): what is kept of a watcher's lines, what is
// saved when a run ends badly, Windows' drive and hardware records, and what Ask your AI says. See why gains nothing.

const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const pcWatch = require('../lib/pc-watch');
const windows = require('../lib/evidence/windows-records');
const seeWhy = require('../lib/see-why');
const aiReport = require('../lib/ai-report');

const full = (t, committed = 50000) => ({
    t, cpu: 40, memFreeMB: 32768, memTotalMB: 65536, top: [], topMem: [], gameMB: 4096,
    commit: { usedMB: committed, limitMB: 61440 }, pageFile: { usedMB: 1024, sizeMB: 20480 },
    game: { cpu: 12.5, commitMB: 8192, handles: 2713, threads: 71 }, gpuLoad: { card: 99, game: 97 },
    gpuCard: { tempC: 83, powerW: 570, powerLimitW: 575, heldBackBy: ['heat'] },
    drives: [{ drive: 'E:', freeMB: 2048, totalMB: 1000000, busyPct: 100 }],
});
const PC = { pc: { windows: { build: '26300.10248', release: '26H2' }, pageFileDrives: 'C',
    cards: [{ name: 'NVIDIA GeForce RTX 5090', driver: '32.0.16.2147', driverDate: '2026-11-28', installed: '2026-12-01' }] } };

test('a line keeps only readings that have their numbers: never a zero for unknown', () => {
    const s = pcWatch.parseLine(JSON.stringify(full(1000)));
    assert.deepStrictEqual(s.commit, { usedMB: 50000, limitMB: 61440 });
    assert.deepStrictEqual(s.gpuCard.heldBackBy, ['heat']);
    const bare = pcWatch.parseLine(JSON.stringify({ t: 1, top: [], commit: { usedMB: 5, limitMB: 0 }, pageFile: {}, game: { handles: 'x' }, gpuLoad: null, drives: [{ drive: 'E:' }] }));
    for (const k of ['commit', 'pageFile', 'game', 'gpuLoad', 'gpuCard', 'drives']) assert.ok(!(k in bare), k);
    assert.deepStrictEqual(pcWatch.parsePc(JSON.stringify(PC)), PC.pc);
    assert.strictEqual(pcWatch.parsePc(JSON.stringify(full(1))), null);
});

test('the drives that hold the game and Vortex\'s mods are named', () => {
    const game = path.join(dirs.root, 'game');
    fs.mkdirSync(path.join(game, 'Data'), { recursive: true });
    fs.writeFileSync(path.join(game, 'Data', 'vortex.deployment.json'), '{\n  "stagingPath": "Q:\\\\Vortex Mods\\\\skyrimse",\n  "files": []\n}');
    const drive = `${game[0].toUpperCase()}:`;
    assert.deepStrictEqual(pcWatch.driveRoles(path.join(game, 'SkyrimSE.exe')), { [drive]: ['game'], 'Q:': ['mods'] });
    assert.deepStrictEqual(pcWatch.driveRoles(null), {});
});

test('a run that ends badly keeps the last minute of readings, what the PC is and which drive is what', () => {
    const now = 1_000_000;
    pcWatch.samples.length = 0;
    pcWatch.onData(`${JSON.stringify(PC)}\n${JSON.stringify(full(now - 10000, 40000))}\n${JSON.stringify(full(now - 5000, 50000))}\n${JSON.stringify(full(now, 61000))}\n`);
    assert.strictEqual(pcWatch.record().history.length, 3);
    const run = { id: 'run-readings', start: now - 60000, end: now };
    pcWatch.noteEnded([{ ...run, judgement: { result: 'running' } }], new Set([run.id]), now);
    pcWatch.noteEnded([{ ...run, judgement: { result: 'crashed' } }], new Set(), now);
    const saved = pcWatch.atCrash(run.id);
    assert.deepStrictEqual(saved.history.map((s) => s.commit.usedMB), [40000, 50000, 61000]);
    assert.ok(!('top' in saved.history[0]));
    assert.strictEqual(saved.samples.length, 2, 'See why still gets its two');
    assert.strictEqual(saved.pc.windows.build, '26300.10248');
    assert.deepStrictEqual(saved.roles, { 'C:': ['page file'] });
    pcWatch.samples.length = 0;
});

test('drive and hardware records are read; other events from those names are not', () => {
    const at = '2026-12-10T10:00:00Z';
    const got = windows.shape([
        { id: 153, provider: 'disk', time: at }, { id: 55, provider: 'Ntfs', time: at }, { id: 129, provider: 'stornvme', time: at },
        { id: 98, provider: 'Microsoft-Windows-Ntfs', time: at }, { id: 17, provider: 'Microsoft-Windows-WHEA-Logger', level: 3, time: at },
    ]);
    assert.deepStrictEqual(got.map((r) => [r.kind, r.id]), [['disk-error', 153], ['disk-error', 55], ['disk-error', 129], ['hardware-error', 17]]);
    assert.strictEqual(got[3].level, 3);
});

const saved = { samples: [], history: [full(95_000), full(99_000, 61000)], pc: PC.pc, roles: { 'E:': ['game', 'mods'] } };

test('Ask your AI says the readings and the PC\'s records; See why\'s own lists are as they were', () => {
    const run = { id: 'r', result: 'crashed', start: 0, end: 100_000 };
    const other = [{ kind: 'low-memory', time: 90_000, minutesFromCrash: 0 }, { kind: 'disk-error', time: 91_000, minutesFromCrash: 0 },
        { kind: 'hardware-error', time: 92_000, corrected: true }, { kind: 'hardware-error', time: 93_000, corrected: true }];
    const ev = { crash: { time: 100_000, stacks: {}, sources: [], error: null }, other: { windows: other }, suspects: [], like: { crashes: [] }, full: { windows: [] } };
    const model = seeWhy.forCrash({ run, ev, view: { runs: [] }, atCrash: saved });
    assert.deepStrictEqual(model.windowsRecords.map((w) => w.kind), ['low-memory']);
    assert.ok(!model.other.some((r) => /drive|hardware/i.test(r.name)));
    const text = aiReport.build({ model });
    const part = text.slice(text.indexOf('=== The PC at the time ==='), text.indexOf('=== How the run went ==='));
    assert.match(part, /Windows build 26300\.10248 \(26H2\)/);
    assert.match(part, /driver 621\.47 \(32\.0\.16\.2147\), dated 2026-11-28, installed 2026-12-01/);
    assert.match(part, /\(5 s before\): processor 40% busy, Skyrim 12\.5%/);
    assert.match(part, /committed memory 59\.6 of a 60\.0 GB limit/);
    assert.match(part, /83 °C, 570 of 575 W, slowing itself down because of heat/);
    assert.match(part, /E: \(game, mods\) 2\.0 GB free, 100% busy/);
    assert.match(part, /Windows recorded a drive error/);
    assert.match(part, /hardware error \(the hardware corrected it\), 2 times within 10 minutes/);

    const none = aiReport.build({ model: seeWhy.forCrash({ run, ev: null, view: { runs: [] } }) });
    assert.ok(!none.includes('The PC at the time'));
});

test('a freeze with no saved ending uses the readings kept when it was looked at', () => {
    const run = { id: 'r', result: 'froze', start: 0, end: 100_000 };
    const model = seeWhy.forFreeze({ run, raw: null, view: { runs: [] }, atFreeze: saved, windows: [{ kind: 'disk-error', time: 90_000 }] });
    const text = aiReport.build({ model });
    assert.match(text, /=== The PC at the time ===/);
    assert.match(text, /Windows recorded a drive error/);
    assert.ok(!model.windowsRecords);
    aiReport.contents({ model, modList: null });
});
