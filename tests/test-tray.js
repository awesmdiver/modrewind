'use strict';
// The tray: the server's side (lib/tray-link.js and the rules it leans on), then the real helper/bin/ModRewind.exe on
// scratch folders, a spare port, its own names and its own registry key. The real program is skipped when not built.
// Nothing opens a browser, shows a box or touches the real startup entry, and all of it is on a hidden desktop
// (tools/offscreen) so a slip still shows nothing. The icon by the clock is the one thing that needs the real screen
// (a hidden desktop has no taskbar): node tests/test-tray.js --on-screen checks it too.

const offscreen = require('../tools/offscreen/offscreen');
offscreen.stayOffScreen();
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const cp = require('child_process');
const { PassThrough } = require('stream');
const trayLink = require('../lib/tray-link');
const updateCheck = require('../lib/update-check');
const helpers = require('../lib/helpers-present');
const runSignals = require('../lib/run-signals');
const runResult = require('../lib/run-result');
const crashNotice = require('../lib/crash-notice');
const freezeClues = require('../lib/freeze-clues');
const { readJson, writeJsonAtomic } = require('../lib/data-dir');

const run = (id, result, extra = {}) => ({ id, pid: 1, start: 1000, stops: [], judgement: { result }, ...extra });

test('the icon: waiting, watching, frozen, crashed until looked at, and the last crash for the menu', () => {
    const view = { runs: [{ id: 'run-new', result: 'good', start: 30 }, { id: 'run-b', result: 'crashed', start: 20, seeWhy: true }, { id: 'run-a', result: 'crashed', start: 10, seeWhy: true }] };
    assert.deepStrictEqual(trayLink.status({}), { state: 'waiting', lastCrash: null, game: false });
    assert.deepStrictEqual(trayLink.status({ runs: [run('r', 'running')], view, unseenCrash: 'run-b' }), { state: 'watching', lastCrash: 'run-b', game: true });
    assert.strictEqual(trayLink.status({ runs: [run('r', 'running', { stops: [{ at: 5, endedMs: null }] })] }).state, 'frozen');
    assert.strictEqual(trayLink.status({ runs: [run('r', 'crashed')], unseenCrash: 'r' }).state, 'crashed');
    assert.strictEqual(trayLink.statusLine({ state: 'waiting', lastCrash: null, game: false }), 'status waiting - 0');
});

test('the red dot follows the crash pop-up: closing its x keeps it, See why or the next game clears it', () => {
    let shut = 0;
    const notice = crashNotice.create({ address: 'http://127.0.0.1:1/', openedAt: 0, show: () => ({ close: () => { shut++; } }) });
    notice.watch([run('run-a', 'crashed')]);
    notice.close();
    assert.strictEqual(shut, 1);
    assert.strictEqual(notice.pending(), 'run-a');
    notice.seen('run-a');
    assert.strictEqual(notice.pending(), null);
    notice.watch([run('run-b', 'crashed')]);
    assert.strictEqual(notice.pending(), 'run-b');
    notice.watch([run('run-b', 'crashed'), run('run-c', 'running')]);
    assert.strictEqual(notice.pending(), null);
});

test('a game cut off by signing out is never called a crash; a crash from before it still is', () => {
    const now = 1000000;
    const all = {};
    const live = { id: 'run-live', readable: true, lastWrite: now - 1000, stops: [] };
    assert.deepStrictEqual(runSignals.markCutOff(all, [live, { id: 'run-old', readable: true, lastWrite: 1 }, { id: 'run-quit', readable: true, lastWrite: now, cleanQuit: true }], now), ['run-live']);
    const record = (time) => ({ source: 'windows-crash-event', time });
    assert.strictEqual(runResult.judge(live, { ended: true, cutOffAt: now, records: [record(now + 50)] }).result, 'closed');
    assert.strictEqual(runResult.judge(live, { ended: true, cutOffAt: now, records: [record(now - 50)] }).result, 'crashed');
});

test('check for updates never says "up to date" without a release to read', async () => {
    const answer = (status, body) => async () => ({ ok: status === 200, json: async () => body });
    const go = (get) => updateCheck.check({ current: '1.0.0', get });
    assert.deepStrictEqual(await go(answer(404, {})), { result: 'unknown' });
    assert.deepStrictEqual(await go(async () => { throw new Error('offline'); }), { result: 'unknown' });
    assert.deepStrictEqual(await go(answer(200, { tag_name: 'nightly' })), { result: 'unknown' });
    assert.deepStrictEqual(await go(answer(200, { tag_name: 'v1.0.0' })), { result: 'current' });
    assert.deepStrictEqual(await go(answer(200, { tag_name: 'v1.1' })), { result: 'newer', version: '1.1.0' });
});

test('a missing helper is named with what it can no longer do', () => {
    assert.deepStrictEqual(helpers.missing(() => true), []);
    const gone = helpers.missing((p) => !p.endsWith('modrewind-freeze-reader.exe'));
    assert.deepStrictEqual(gone, [{ file: 'modrewind-freeze-reader.exe', cannot: 'check a frozen game' }]);
});

test('a look Windows refused is remembered as refused, not as a check', () => {
    const dir = path.join(dirs.data, 'freeze-clues');
    fs.mkdirSync(dir, { recursive: true });
    writeJsonAtomic(path.join(dir, 'run-r.json'), { captures: [{ stopAt: 1, checks: [], refused: true }] });
    assert.strictEqual(freezeClues.refused({ id: 'run-r' }), true);
    assert.strictEqual(freezeClues.refused({ id: 'run-none' }), false);
});

test('the server side: says it is listening, and quit frees the port before it ends', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let said = '';
    output.on('data', (d) => { said += d; });
    const calls = [];
    const server = { close: () => calls.push('close'), closeAllConnections: () => calls.push('drop') };
    await new Promise((resolve) => {
        trayLink.start({ server, port: 4567, input, output, exit: (c) => { calls.push(`exit ${c}`); resolve(); } });
        input.write('quit\n');
    });
    assert.match(said, /^@tray listening 4567\n@tray status waiting - 0\n/);
    assert.deepStrictEqual(calls, ['close', 'drop', 'exit 0']);
});

// ------------------------------------------------------------------------------------------------ the real program

const EXE = path.join(__dirname, '..', 'helper', 'bin', 'ModRewind.exe');
const skip = !fs.existsSync(EXE) && 'npm run build:helper has not built it';
const REG = `Software\\ModRewindTest\\${process.pid}`;
const WM_CLOSE = 0x10;
const WM_COMMAND = 0x111;
const WM_ENDSESSION = 0x16;
const [OPEN, , STARTUP, UPDATES, QUIT] = [100, 101, 102, 103, 104];
let copies = 0;

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
async function until(check, what, ms = 20000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (check()) return;
    assert.fail(`timed out waiting for ${what}`);
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

// One test copy of the tray: its own names and trace file. more: environment on top.
function tray(port, more = {}) {
    const name = `.test-${process.pid}-${++copies}`;
    const trace = path.join(dirs.root, `tray${copies}.txt`);
    const env = {
        ...process.env, PORT: String(port), MODREWIND_TRAY_NAME: name, MODREWIND_TRAY_TRACE: trace, MODREWIND_TRAY_ANSWER: '1',
        MODREWIND_TRAY_REG: REG, MODREWIND_TRAY_GAME: '0', MODREWIND_TRAY_NO_ICON: '1', ...more,
    };
    const read = () => { try { return fs.readFileSync(trace, 'utf8'); } catch { return ''; } };
    const t = {
        read,
        count: (text) => read().split('\n').filter((l) => l.startsWith(text)).length,
        start(...args) {
            const child = cp.spawn(EXE, args, { env, stdio: 'ignore' });
            child.done = new Promise((r) => child.on('exit', r));
            t.children.push(child);
            return child;
        },
        children: [],
        post(message, value = 0) {
            cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'tray-post.ps1'),
                '-Class', `ModRewindTray${name}`, '-Message', String(message), '-Value', String(value)], { windowsHide: true });
        },
        serverPid: () => Number([...read().matchAll(/^server (\d+)$/gm)].pop()[1]),
        end() { for (const c of t.children) if (c.exitCode === null) c.kill(); },
    };
    return t;
}

const get = (port, p) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve(b)); }).on('error', reject);
});

test('tray: opens once listening, a second start opens the same one, a dead server is said and started again, Quit', { skip, timeout: 90000 }, async (t) => {
    const port = await freePort();
    const icon = process.argv.includes(offscreen.ON_SCREEN);
    if (!icon) t.diagnostic(`the icon by the clock is not checked without ${offscreen.ON_SCREEN}`);
    const a = tray(port, icon ? { MODREWIND_TRAY_NO_ICON: '' } : {});
    t.after(() => a.end());
    const first = a.start();
    const url = `open http://127.0.0.1:${port}/`;
    await until(() => a.count(url) === 1, 'the page');
    assert.ok(a.read().indexOf(`listening ${port}`) < a.read().indexOf(url), 'never before it listens');
    if (icon) assert.match(a.read(), /^icon added$/m);
    assert.match(await get(port, '/api/ping'), /"app":"modrewind"/);

    await a.start().done;
    await until(() => a.count(url) === 2, 'the second start');
    await a.start('--quiet').done;
    assert.strictEqual(a.count('server '), 1, 'one server');

    process.kill(a.serverPid()); // the test's own server
    await until(() => a.count('tip ModRewind stopped. Open it to start again') === 1, 'stopped');
    a.post(WM_COMMAND, OPEN);
    await until(() => a.count(url) === 3, 'started again');

    const pid = a.serverPid();
    a.post(WM_COMMAND, QUIT); // no game: no question
    await first.done;
    assert.strictEqual(a.count('box '), 0);
    assert.strictEqual(alive(pid), false);
    assert.match(fs.readFileSync(path.join(dirs.data, 'logs', 'server.log'), 'utf8'), /ModRewind running at/);
});

test('tray: with the page open, a second start asks for no other and says it is open', { skip, timeout: 60000 }, async (t) => {
    const port = await freePort();
    const a = tray(port);
    t.after(() => a.end());
    const first = a.start();
    const url = `open http://127.0.0.1:${port}/`;
    await until(() => a.count(url) === 1, 'the page');
    // A stand-in page: no window shows its title, as when its tab is behind others.
    const page = http.get({ host: '127.0.0.1', port, path: '/api/page/line', agent: false }, (res) => { res.on('data', () => {}); res.on('error', () => {}); });
    page.on('error', () => {});
    t.after(() => page.destroy());
    await new Promise((r) => page.once('response', r));
    await a.start().done;
    await until(() => a.count('notice already open') === 1, 'the notice');
    assert.strictEqual(a.count(url), 1);
    page.destroy();
    await sleep(300);
    a.post(WM_COMMAND, OPEN);
    await until(() => a.count(url) === 2, 'closed: a new one');
    a.post(WM_COMMAND, QUIT);
    await first.done;
});

test('tray: quiet start, the question with Skyrim running, Start with Windows, no release to check, signing out', { skip, timeout: 90000 }, async (t) => {
    const port = await freePort();
    const releases = http.createServer((req, res) => { res.statusCode = 404; res.end('{}'); });
    await new Promise((r) => releases.listen(0, '127.0.0.1', r));
    const a = tray(port, { MODREWIND_TRAY_GAME: '1', MODREWIND_TRAY_ANSWER: '0', MODREWIND_RELEASES_URL: `http://127.0.0.1:${releases.address().port}/` });
    const reg = (...args) => cp.spawnSync('reg.exe', args, { windowsHide: true, encoding: 'utf8' });
    t.after(() => { a.end(); releases.close(); reg('delete', `HKCU\\${REG}`, '/f'); });
    const first = a.start('--quiet');
    await until(() => a.count(`listening ${port}`) === 1, 'listening');

    a.post(WM_COMMAND, QUIT);
    await until(() => a.count('kept running') === 1, 'Keep running');
    assert.match(a.read(), /box Quit while Skyrim is running\? \| ModRewind won't notice a freeze in this game\./);
    assert.strictEqual(a.count('open '), 0, 'a quiet start opens nothing');

    a.post(WM_COMMAND, STARTUP);
    await until(() => a.count('startup on') === 1, 'startup on');
    assert.ok(reg('query', `HKCU\\${REG}\\Run`, '/v', 'ModRewind').stdout.includes(`"${EXE}" --quiet`));
    a.post(WM_COMMAND, STARTUP);
    await until(() => a.count('startup off') === 1, 'startup off');
    reg('add', `HKCU\\${REG}\\StartupApproved\\Run`, '/v', 'ModRewind', '/t', 'REG_BINARY', '/d', '030000000000000000000000', '/f');
    a.post(WM_COMMAND, STARTUP);
    await until(() => a.count('startup off') === 2, 'still off');
    assert.match(a.read(), /box Windows has this switched off/);
    assert.match(reg('query', `HKCU\\${REG}\\StartupApproved\\Run`, '/v', 'ModRewind').stdout, /030000000000/, "the player's switch is left alone");

    a.post(WM_COMMAND, UPDATES);
    await until(() => a.count("box Couldn't check for updates") === 1, 'the update answer');

    const runFile = path.join(dirs.runs, 'run-20261210T000000Z-pid4242.jsonl');
    const started = new Date().toISOString();
    fs.writeFileSync(runFile, `${JSON.stringify({ seq: 1, t: started, event: 'run_started', schema: 1, pid: 4242, game_path: 'C:\\Game\\SkyrimSE.exe' })}\n`);
    const pid = a.serverPid();
    a.post(WM_ENDSESSION, 1);
    await until(() => !alive(pid), 'the server ending');
    const signals = readJson(path.join(dirs.data, 'run-signals.json'), {});
    assert.ok(Object.values(signals).some((s) => s.cutOffAt));
    await first.done; // and the tray goes too
    assert.strictEqual(a.count('box Quit'), 1, 'nothing is asked when Windows closes');
    assert.strictEqual(a.count("box ModRewind couldn't start"), 0, 'the server ending is no failure then');
    assert.strictEqual(a.count('server '), 1);
    fs.rmSync(runFile);
});

test('tray: a server that cannot open the history says why on screen and in its log', { skip, timeout: 60000 }, async (t) => {
    // A data folder whose database is a folder: it can be written, but nothing opens.
    const data = path.join(dirs.root, 'unopenable');
    fs.mkdirSync(path.join(data, 'modrewind.db'), { recursive: true });
    const a = tray(await freePort(), { MODREWIND_DATA_DIR: data });
    t.after(() => a.end());
    const first = a.start();
    await until(() => a.count("box ModRewind couldn't start | Couldn't open your history.") === 1, 'the message');
    await until(() => a.count('server ended 1') === 1, 'the server to end');
    assert.strictEqual(a.count("box ModRewind couldn't start"), 1, 'one problem, one message');
    assert.match(fs.readFileSync(path.join(data, 'logs', 'modrewind.log'), 'utf8'), /ModRewind did not start: \S/);
    a.post(WM_CLOSE);
    await first.done;
});

test('tray: a port taken by something else is said plainly; one taken by ModRewind is only opened', { skip, timeout: 60000 }, async (t) => {
    const serve = async (body) => {
        const s = http.createServer((req, res) => res.end(body));
        await new Promise((r) => s.listen(0, '127.0.0.1', r));
        t.after(() => { s.close(); s.closeAllConnections(); });
        return s.address().port;
    };
    const other = await serve('hello');
    const a = tray(other);
    t.after(() => a.end());
    const first = a.start();
    await until(() => a.count(`box ModRewind couldn't start | Something else is using port ${other}`) === 1, 'the port message');
    assert.strictEqual(a.count('open '), 0);
    a.post(WM_CLOSE);
    await first.done;

    const ours = await serve('{"app":"modrewind","ok":true}');
    const b = tray(ours);
    t.after(() => b.end());
    assert.strictEqual(await b.start().done, 0);
    assert.strictEqual(b.count(`open http://127.0.0.1:${ours}/`), 1);
});

test('tray: the mutex is held until the server has ended, and a start meanwhile takes over after it', { skip, timeout: 60000 }, async (t) => {
    const app = path.join(dirs.root, 'slow-app');
    fs.mkdirSync(app, { recursive: true });
    // A stand-in server that takes 3 s to finish after "quit", as one in the middle of a freeze check would.
    fs.writeFileSync(path.join(app, 'server.js'), `
console.log('@tray listening 1');
setInterval(() => console.log('@tray status waiting - 0'), 200);
process.stdin.on('data', (d) => { if (String(d).includes('quit')) setTimeout(() => process.exit(0), 3000); });
`);
    const a = tray(1);
    t.after(() => a.end());
    const first = a.start('--quiet', '--app', app);
    await until(() => a.count('listening ') === 1, 'listening');
    const old = a.serverPid();
    a.post(WM_CLOSE);
    await sleep(500);
    assert.strictEqual(first.exitCode, null, 'still waiting for its server');
    const second = a.start('--quiet', '--app', app);
    await until(() => a.count('server ') === 2, 'the second one starting');
    assert.strictEqual(alive(old), false, 'never two servers at once');
    await first.done;
    await until(() => a.count('listening ') === 2, 'the second one listening');
    a.post(WM_CLOSE);
    await second.done;
});

test('tray: a silent server counts as stopped, and Quit leaves nothing it started behind', { skip, timeout: 60000 }, async (t) => {
    const app = path.join(dirs.root, 'silent-app');
    fs.mkdirSync(app, { recursive: true });
    const childFile = path.join(app, 'child.pid');
    // A stand-in server that starts a long-lived program of its own, says it listens, then says nothing.
    fs.writeFileSync(path.join(app, 'server.js'), `
const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' });
require('fs').writeFileSync(${JSON.stringify(childFile)}, String(c.pid));
console.log('@tray listening 1');
setInterval(() => {}, 1000);
`);
    const a = tray(1, { MODREWIND_TRAY_SILENT_MS: '1500' });
    t.after(() => a.end());
    const first = a.start('--quiet', '--app', app);
    await until(() => a.count('server silent') === 1, 'silence noticed');
    assert.strictEqual(a.count('tip ModRewind stopped. Open it to start again'), 1);
    const child = Number(fs.readFileSync(childFile, 'utf8'));
    assert.ok(alive(child));
    a.post(WM_CLOSE);
    await first.done;
    await until(() => !alive(child), 'its program ending', 5000);
});
