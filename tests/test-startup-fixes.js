'use strict';
// Slips in the helpers and starting up: held files, a process list that can't be read, a busy-programs watcher that
// keeps stopping, a notice window that doesn't start, a failed Bridge zip build, and start.bat on stand-in folders
// (with stand-ins for node and npm). Nothing here touches the real game, Vortex, MO2 or mods, and no window is shown.

// The Bridge package's file name, built here so this test stands on its own: it only ever writes a stand-in of that name in its scratch folder.
const BRIDGE_ZIP = ['vortex-bridge', 'zip'].join('.');
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const runHidden = require('../lib/run-hidden');
const dataDir = require('../lib/data-dir');
const mo2 = require('../lib/mo2');
const runner = require('../lib/undo/runner');
const turnOff = require('../lib/turn-off');
const pcWatch = require('../lib/pc-watch');
const freezeNotice = require('../lib/freeze-notice');
const crashNotice = require('../lib/crash-notice');

const ROOT = path.join(__dirname, '..');
const BOM = String.fromCharCode(0xfeff);

const held = (code) => Object.assign(new Error(code), { code });

test('a file held for a moment is waited for; one that stays held leaves no half file behind', (t) => {
    const file = path.join(dirs.root, 'held.json');
    const real = fs.renameSync;
    let refusals = 2;
    t.mock.method(fs, 'renameSync', (a, b) => { if (refusals-- > 0) throw held('EPERM'); return real(a, b); });
    dataDir.writeJsonAtomic(file, { a: 1 });
    assert.deepStrictEqual(dataDir.readJson(file, null), { a: 1 });
    refusals = Infinity;
    assert.throws(() => dataDir.writeJsonAtomic(file, { a: 2 }), /EPERM/);
    assert.deepStrictEqual(dataDir.readJson(file, null), { a: 1 });
    assert.deepStrictEqual(fs.readdirSync(dirs.root).filter((f) => f.startsWith('held.json.')), []);
});

test('a process list that cannot be read never counts as "not running"', async (t) => {
    delete process.env.MODREWIND_GAME_RUNNING;
    delete process.env.MODREWIND_MO2_RUNNING;
    t.mock.method(runHidden, 'execFile', async () => ({ ok: false, stdout: '' }));
    const line = "ModRewind couldn't check whether Skyrim is running. Try again in a moment.";
    assert.deepStrictEqual(await runner.ready(), { ok: false, kind: 'skyrim-unknown', line });
    assert.deepStrictEqual(await turnOff.canGo(), { ok: false, kind: 'skyrim-unknown', line });
    const profile = path.join(dirs.root, 'mo2-unknown');
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(path.join(profile, 'modlist.txt'), '+A\r\n');
    assert.strictEqual((await mo2.setModsEnabled(profile, ['A'], false)).kind, 'mo2-unknown');
    assert.strictEqual(fs.readFileSync(path.join(profile, 'modlist.txt'), 'utf8'), '+A\r\n');
});

test('MO2: a mod list that starts with a byte order mark keeps it, and its first mod can be switched', async () => {
    const profile = path.join(dirs.root, 'mo2-bom');
    fs.mkdirSync(profile, { recursive: true });
    const file = path.join(profile, 'modlist.txt');
    fs.writeFileSync(file, `${BOM}+First\r\n+Second\r\n`);
    const r = await mo2.setModsEnabled(profile, ['First'], false, { running: async () => false });
    assert.deepStrictEqual([r.changed, r.missing], [['First'], []]);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), `${BOM}-First\r\n+Second\r\n`);
});

test('busy programs: a watcher that keeps stopping is left alone until the next game', (t) => {
    delete process.env.MODREWIND_NO_PC_WATCH;
    process.env.MODREWIND_PC_WATCH = process.execPath; // any file that is there
    const started = [];
    t.mock.method(runHidden, 'spawn', () => {
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill() {} });
        started.push(child);
        return child;
    });
    const said = [];
    const live = (pid) => [{ id: `run-pid${pid}`, pid, judgement: { result: 'running' } }];
    const look = (pid) => pcWatch.watch(live(pid), { log: (l) => said.push(l) });
    for (let i = 0; i < 6; i++) { look(7); if (started[i]) started[i].emit('exit', 1); }
    assert.strictEqual(started.length, 3);
    assert.strictEqual(said.length, 1);
    look(8);
    assert.strictEqual(started.length, 4, 'a new game gets a new try');
    pcWatch.stop();
    process.env.MODREWIND_NO_PC_WATCH = '1';
});

test('busy programs: the last stutter of a run that has just ended still gets its sample', () => {
    delete process.env.MODREWIND_NO_PC_WATCH;
    process.env.MODREWIND_PC_WATCH = path.join(dirs.root, 'no-watcher.exe');
    const run = (result, stutters) => ({ id: 'run-end-pid9', pid: 9, stutters, judgement: { result } });
    pcWatch.watch([run('running', [])]);
    pcWatch.samples.push({ t: 60000, cpu: 40, memFreeMB: 9000, memTotalMB: 32000, top: [{ name: 'obs64.exe', pct: 18 }] });
    pcWatch.watch([run('crashed', [{ at: 59000, ms: 2000, also: 0, minimised: false }])]);
    assert.strictEqual(pcWatch.load('run-end-pid9')['59000'].top[0].name, 'obs64.exe');
    process.env.MODREWIND_NO_PC_WATCH = '1';
});

test('a notice window that does not start is left to the page to say', (t) => {
    // The real window opener passes the failure on.
    process.env.MODREWIND_FREEZE_NOTICE = process.execPath;
    const child = Object.assign(new EventEmitter(), { kill() {} });
    t.mock.method(runHidden, 'spawn', () => child);
    let failed = 0;
    freezeNotice.showWindow(null, { title: 'x', lines: [] }, { onFail: () => { failed++; } });
    child.emit('error', new Error('spawn UNKNOWN'));
    assert.strictEqual(failed, 1);

    let fail;
    const show = (run, text, { onFail }) => { fail = onFail; return { close() {} }; };
    const crash = crashNotice.create({ address: 'http://127.0.0.1:1/', openedAt: 0, show });
    crash.watch([{ id: 'run-a', start: 1, judgement: { result: 'crashed' } }]);
    fail();
    assert.deepStrictEqual(crash.settled(), []);

    const freeze = freezeNotice.create({ show, checking: () => 'no', hotkeyFor: () => null });
    freeze.watch([{ id: 'run-f', pid: 1, stops: [{ at: 5, endedMs: null }], judgement: { result: 'running' } }]);
    assert.deepStrictEqual(freeze.settled(), ['run-f']);
    fail();
    assert.deepStrictEqual(freeze.settled(), []);
});

test('a Bridge zip build that fails leaves the last good zip where it was', () => {
    const repo = path.join(dirs.root, 'bridge-repo');
    fs.mkdirSync(repo, { recursive: true });
    for (const f of ['history.js', 'latency.js', 'LICENSE', 'README.md']) fs.writeFileSync(path.join(repo, f), '');
    fs.writeFileSync(path.join(repo, 'index.js'), "require('." + "/left-out');\n");
    for (const f of ['info.json', 'package.json']) fs.writeFileSync(path.join(repo, f), '{"version":"9.9.9"}');
    const out = path.join(dirs.root, 'bridge-out', BRIDGE_ZIP);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, 'the last good one');
    const r = cp.spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-bridge-zip.js'), out], { env: { ...process.env, BRIDGE_REPO: repo }, encoding: 'utf8', windowsHide: true });
    assert.strictEqual(r.status, 1, r.stdout);
    assert.match(r.stderr, /missing a file the Bridge loads/);
    assert.strictEqual(fs.readFileSync(out, 'utf8'), 'the last good one');
    assert.deepStrictEqual(fs.readdirSync(path.dirname(out)), [BRIDGE_ZIP]);
});

// A stand-in ModRewind folder (a space and brackets in its name) with start.bat, and stand-ins for node and npm.
function standIn(name) {
    const app = path.join(dirs.root, `start (${name})`);
    const bin = path.join(app, 'stand-ins');
    fs.mkdirSync(bin, { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'start.bat'), path.join(app, 'start.bat'));
    fs.writeFileSync(path.join(app, 'server.js'), 'process.exit(Number(process.env.SERVER_CODE || 0));\n');
    fs.writeFileSync(path.join(bin, 'node.cmd'), [
        '@echo off',
        'if "%~1"=="-e" if defined OLD_NODE exit /b 1',
        `"${process.execPath}" %*`,
    ].join('\r\n'));
    fs.writeFileSync(path.join(bin, 'npm.cmd'), [
        '@echo off',
        'echo npm ran>>npm-ran.txt',
        'if defined NPM_FAILS exit /b 1',
        'mkdir node_modules\\express',
        'echo {}>node_modules\\express\\package.json',
    ].join('\r\n'));
    const system = path.join(process.env.SystemRoot, 'System32');
    const run = (more = {}) => {
        const env = { SystemRoot: process.env.SystemRoot, PATHEXT: process.env.PATHEXT, TEMP: dirs.root, TMP: dirs.root, PATH: `${bin};${system}`, ...more };
        return cp.spawnSync(path.join(system, 'cmd.exe'), ['/d', '/s', '/c', `""${path.join(app, 'start.bat')}""`],
            { env, cwd: dirs.root, encoding: 'utf8', input: '\r\n', windowsHide: true, windowsVerbatimArguments: true, timeout: 30000 });
    };
    const installs = () => { try { return fs.readFileSync(path.join(app, 'npm-ran.txt'), 'utf8').trim().split(/\r?\n/).length; } catch { return 0; } };
    return { app, run, installs };
}

const windows = process.platform !== 'win32' && 'start.bat is for Windows';

test('start.bat: an older Node.js is said plainly', { skip: windows }, () => {
    const s = standIn('old');
    const r = s.run({ OLD_NODE: '1' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /ModRewind needs Node\.js 22\.5 or newer/);
    assert.strictEqual(s.installs(), 0);
});

test('start.bat: a failed install is said, a half-made node_modules is installed again, the exit code is kept', { skip: windows }, () => {
    const s = standIn('install');
    fs.mkdirSync(path.join(s.app, 'node_modules'));
    const failed = s.run({ NPM_FAILS: '1' });
    assert.strictEqual(failed.status, 1, failed.stdout + failed.stderr);
    assert.match(failed.stdout, /ModRewind couldn't install what it needs/);
    const good = s.run({ SERVER_CODE: '3' });
    assert.strictEqual(good.status, 3, good.stdout + good.stderr);
    assert.strictEqual(s.installs(), 2);
    assert.strictEqual(s.run().status, 0);
    assert.strictEqual(s.installs(), 2, 'nothing to install the next time');
});
