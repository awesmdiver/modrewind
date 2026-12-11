'use strict';
// The freeze reader can never leave the game stuck: its pause is released when a read hangs or faults and when its own
// deadline ends it, it outlives the app, and it finds the main thread by the game's window. Only ever run against the
// stand-in (helper/freeze-reader/stand-in), never a real game; skipped when `npm run build:helper` has not built them.

require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const freezeClues = require('../lib/freeze-clues');
const trayLink = require('../lib/tray-link');

const BUILD = path.join(__dirname, '..', 'helper', 'build', 'freeze-reader', 'Release');
const READER = path.join(__dirname, '..', 'helper', 'bin', 'modrewind-freeze-reader.exe');
const TEST_READER = path.join(BUILD, 'modrewind-freeze-reader-test.exe');
const STAND_IN = path.join(BUILD, 'modrewind-freeze-stand-in.exe');
const skip = !(fs.existsSync(READER) && fs.existsSync(TEST_READER) && fs.existsSync(STAND_IN)) && 'npm run build:helper has not built the reader and the stand-in';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startStandIn(mode) {
    return new Promise((resolve, reject) => {
        const child = cp.spawn(STAND_IN, [mode], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
        child.out = '';
        const timer = setTimeout(() => { child.kill(); reject(new Error('the stand-in never got ready')); }, 10000);
        child.stdout.on('data', (d) => { child.out += d; if (child.out.includes('ready')) { clearTimeout(timer); resolve(child); } });
        child.on('error', reject);
    });
}

const lastSpin = (child) => Number((child.out.match(/spin (-?\d+)\r?\n/g) || ['spin 0']).pop().slice(5));

// The stand-in's spinning thread still moves: it was not left paused.
async function stillRunning(child) {
    await sleep(300);
    const before = lastSpin(child);
    await sleep(500);
    assert.notStrictEqual(lastSpin(child), before, "the stand-in's thread is stuck");
}

function read(exe, child, extra) {
    const began = Date.now();
    const r = cp.spawnSync(exe, ['--pid', String(child.pid), '--exe', path.basename(STAND_IN), ...extra], { encoding: 'utf8', timeout: 30000, windowsHide: true });
    return { status: r.status, ms: Date.now() - began, lines: freezeClues.parseLines(r.stdout) };
}

test("the reader's own deadline is well under both time limits the app has for it", () => {
    assert.ok(freezeClues.MAX_MS > freezeClues.CHECKS * freezeClues.EVERY_MS);
    assert.ok(freezeClues.MAX_MS < trayLink.FINISH_MS);
    assert.ok(freezeClues.MAX_MS < freezeClues.TIME_LIMIT_MS);
});

test('a read that hangs: the thread is released while the reader is still stuck, and the reader ends on time', { skip, timeout: 40000 }, async () => {
    const child = await startStandIn('spin');
    try {
        const reader = cp.spawn(TEST_READER, ['--pid', String(child.pid), '--exe', path.basename(STAND_IN), '--test-hold-ms', '60000', '--max-ms', '6000'],
            { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
        let out = '';
        reader.stdout.on('data', (d) => { out += d; });
        const began = Date.now();
        const closed = new Promise((r) => reader.on('close', r));
        await sleep(3500); // past the pause limit, before the deadline
        assert.strictEqual(reader.exitCode, null);
        await stillRunning(child);
        assert.strictEqual(await closed, 0);
        assert.ok(Date.now() - began < 12000);
        assert.deepStrictEqual(freezeClues.parseLines(out).pop(), { kind: 'end', checks: 0, why: 'out of time' });
        await stillRunning(child);
    } finally { child.kill(); }
});

test('a read that faults: the thread is released, the check says so, and the reader goes on', { skip, timeout: 30000 }, async () => {
    const child = await startStandIn('spin');
    try {
        const r = read(TEST_READER, child, ['--test-fault', '1', '--checks', '2', '--every-ms', '200']);
        assert.strictEqual(r.status, 0);
        const checks = r.lines.filter((l) => l.kind === 'check');
        assert.strictEqual(checks.length, 2);
        assert.strictEqual(checks[0].stacks[0].error, 574); // ERROR_UNHANDLED_EXCEPTION
        await stillRunning(child);
    } finally { child.kill(); }
});

test('the deadline cuts a long look short; checks are spaced from start to start', { skip, timeout: 30000 }, async () => {
    const child = await startStandIn('spin');
    try {
        const r = read(READER, child, ['--checks', '60', '--every-ms', '1000', '--max-ms', '3500']);
        assert.strictEqual(r.status, 0);
        assert.ok(r.ms < 8000);
        const checks = r.lines.filter((l) => l.kind === 'check');
        assert.ok(checks.length >= 3 && checks.length <= 5, `${checks.length} checks`);
        for (let i = 1; i < checks.length; i++) assert.ok(checks[i].t - checks[i - 1].t < 1150, `check ${i} came late`);
        assert.ok(checks.every((c) => c.stacks[0].walk.some((f) => f.module === 'StandInLockMod.dll')));
        assert.strictEqual(r.lines.pop().why, 'out of time');
        await stillRunning(child);
    } finally { child.kill(); }
});

test("the main thread is the one with the game's window; with no window, the oldest", { skip, timeout: 30000 }, async () => {
    const windowed = await startStandIn('window');
    const plain = await startStandIn('spin');
    try {
        const tid = Number(windowed.out.match(/window (\d+)/)[1]);
        const a = read(READER, windowed, ['--checks', '1']).lines[0];
        assert.deepStrictEqual([a.mainThread, a.mainBy], [tid, 'window']);
        assert.notStrictEqual(a.oldestThread, tid);
        assert.strictEqual(read(READER, plain, ['--checks', '1']).lines[0].mainBy, 'oldest');
    } finally { windowed.kill(); plain.kill(); }
});

test('the reader is not ended with the app: it finishes by itself', { skip, timeout: 60000 }, async () => {
    const child = await startStandIn('spin');
    // A stand-in for the app: a node program that starts a capture the way ModRewind does, then is killed.
    const script = `require(${JSON.stringify(require.resolve('../lib/run-hidden'))}).execOutliving(${JSON.stringify(READER)},
        ['--pid', '${child.pid}', '--exe', ${JSON.stringify(path.basename(STAND_IN))}, '--max-ms', '8000'],
        { timeout: 60000, onStdout: () => process.send('heard') });`;
    const app = cp.spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
    const readers = () => cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `@(Get-CimInstance Win32_Process -Filter "Name='modrewind-freeze-reader.exe'" | Where-Object { $_.CommandLine -match '--pid ${child.pid} ' }).Count`],
    { encoding: 'utf8', windowsHide: true }).trim();
    try {
        await new Promise((r) => app.once('message', r));
        const gone = new Promise((r) => app.once('exit', r));
        app.kill();
        await gone;
        assert.strictEqual(readers(), '1');
        await sleep(9000);
        assert.strictEqual(readers(), '0');
        await stillRunning(child);
    } finally { app.kill(); child.kill(); }
});
