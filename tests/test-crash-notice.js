'use strict';
// The "Skyrim crashed" notice (lib/crash-notice.js). Made-up runs; no window is ever shown. The last test runs the real
// notice helper only with --render, with an ended parent and with an address it must refuse, and is skipped when it is
// not built.

const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const vm = require('vm');
const crashNotice = require('../lib/crash-notice');
const freezeNotice = require('../lib/freeze-notice');

const OPENED = 1000000;
const ADDRESS = 'http://127.0.0.1:47830/';
const run = (id, result, start = OPENED - 5000) => ({ id, pid: 1, start, judgement: { result } });

function make() {
    const shown = [];
    const closed = [];
    const notice = crashNotice.create({
        address: ADDRESS,
        openedAt: OPENED,
        show: (game, text) => { shown.push({ game, text }); const n = shown.length; return { close: () => closed.push(n) }; },
    });
    return { notice, shown, closed };
}

test('a run that was running and ended in a crash is told once, with See why for that run', () => {
    const { notice, shown, closed } = make();
    notice.watch([run('run-a', 'running')]);
    notice.watch([run('run-a', 'unknown')]); // the crash record is not there yet
    assert.strictEqual(shown.length, 0);
    notice.watch([run('run-a', 'crashed')]);
    notice.watch([run('run-a', 'crashed')]);
    assert.deepStrictEqual(shown, [{ game: null, text: {
        title: 'Skyrim crashed', lines: ['ModRewind has a look at what happened.'], button: 'See why', url: `${ADDRESS}#why/run-a`,
    } }]);
    assert.deepStrictEqual(closed, [], 'it stays up');
    notice.watch([run('run-a', 'crashed'), run('run-b', 'running')]);
    assert.deepStrictEqual(closed, [1], 'the next game starting closes it');
    notice.watch([run('run-a', 'crashed'), run('run-b', 'good')]);
    assert.strictEqual(shown.length, 1);
});

test('a crash while closing counts, and so does a run that came and went between two looks', () => {
    const { notice, shown } = make();
    notice.watch([run('run-a', 'crashedClosing', OPENED + 10)]);
    assert.strictEqual(shown.length, 1);
});

test('never after a normal quit or a freeze, and never for a crash from before the app opened', () => {
    const { notice, shown } = make();
    for (const result of ['good', 'closed', 'froze', 'unknown', 'taskManager', 'markedCrashed']) {
        notice.watch([run(`run-${result}`, 'running')]);
        notice.watch([run(`run-${result}`, result)]);
    }
    notice.watch([run('run-old', 'crashed')]);
    // A crash that is no longer the newest run is old news.
    notice.watch([run('run-c', 'running')]);
    notice.watch([run('run-c', 'crashed'), run('run-d', 'good')]);
    assert.strictEqual(shown.length, 0);
});

test('opening See why closes it, and a crash already looked at is not told', () => {
    const { notice, shown, closed } = make();
    notice.watch([run('run-a', 'running')]);
    notice.watch([run('run-a', 'crashed')]);
    notice.seen('run-a');
    assert.deepStrictEqual(closed, [1]);
    notice.seen('run-b');
    notice.watch([run('run-b', 'crashed', OPENED + 10)]);
    assert.strictEqual(shown.length, 1);
});

test('the page is told to leave alone what was announced or looked at, not what had no window', () => {
    const { notice } = make();
    notice.watch([run('run-a', 'crashed', OPENED + 10)]);
    notice.seen('run-b');
    assert.deepStrictEqual(notice.settled(), ['run-a', 'run-b']);
    const noHelper = crashNotice.create({ address: ADDRESS, openedAt: OPENED, show: () => null });
    noHelper.watch([run('run-c', 'crashed', OPENED + 10)]);
    assert.deepStrictEqual(noHelper.settled(), []);
    noHelper.seen('run-c');
    assert.deepStrictEqual(noHelper.settled(), ['run-c']);
});

// The page's own pop-up (that part of web/public/see-why.js), with a stand-in for the pop-up box.
function page() {
    const source = fs.readFileSync(path.join(__dirname, '..', 'web', 'public', 'see-why.js'), 'utf8');
    const from = source.indexOf('var pageOpenedAt');
    const to = source.indexOf("window.addEventListener('hashchange'");
    assert.ok(from > 0 && to > from);
    const box = { hidden: true, firstChild: null };
    const popups = [];
    const ctx = {
        document: { getElementById: () => box },
        showModal: (title) => { popups.push(title); box.hidden = false; box.firstChild = {}; },
        closeModal: () => { box.hidden = true; box.firstChild = null; },
        sentence: (t) => t, clock: () => '', openWhy: () => {}, location: {}, whyShown: null,
    };
    vm.createContext(ctx);
    vm.runInContext(source.slice(from, to), ctx);
    const view = (result) => ({ runs: [{ id: 'run-a', result, start: 1 }] });
    return { ctx, box, popups, view };
}

test('the page says a crash only when the Windows notice did not', () => {
    const quiet = page();
    quiet.ctx.onView(quiet.view('running'));
    quiet.ctx.settleCrashes(['run-a']);
    quiet.ctx.onView(quiet.view('crashed'));
    assert.deepStrictEqual(quiet.popups, []);
    const noHelper = page();
    noHelper.ctx.onView(noHelper.view('running'));
    noHelper.ctx.settleCrashes([]);
    noHelper.ctx.onView(noHelper.view('crashed'));
    assert.deepStrictEqual(noHelper.popups, ['Skyrim crashed']);
});

test('the page says a freeze only when the Windows notice did not', () => {
    const quiet = page();
    quiet.ctx.onView(quiet.view('running'));
    quiet.ctx.settleCrashes(['run-a']);
    quiet.ctx.onView(quiet.view('froze'));
    assert.deepStrictEqual(quiet.popups, []);
    const unannounced = page();
    unannounced.ctx.onView(unannounced.view('running'));
    unannounced.ctx.settleCrashes([]);
    unannounced.ctx.onView(unannounced.view('froze'));
    assert.deepStrictEqual(unannounced.popups, ['Skyrim froze']);
});

test('a page pop-up closes once its crash is settled, and no other pop-up does', () => {
    const p = page();
    p.ctx.onView(p.view('running'));
    p.ctx.onView(p.view('unknown')); // the crash record is not there yet
    assert.strictEqual(p.box.hidden, false);
    p.ctx.settleCrashes(['run-b']);
    assert.strictEqual(p.box.hidden, false);
    p.ctx.settleCrashes(['run-a']);
    assert.strictEqual(p.box.hidden, true);
    p.ctx.showModal('Something else');
    p.ctx.settleCrashes(['run-a']);
    assert.strictEqual(p.box.hidden, false);
});

test('the history answers carry the settled crashes and freezes, an unchanged one too', async (t) => {
    const server = require('../server').buildApp().listen(0, '127.0.0.1');
    t.after(() => server.close());
    await new Promise((resolve) => server.once('listening', resolve));
    const get = async (query) => (await fetch(`http://127.0.0.1:${server.address().port}/api/state${query}`)).json();
    const first = await get('');
    assert.deepStrictEqual(first.crashSettled, []);
    const again = await get(`?have=${first.version}`);
    assert.strictEqual(again.same, true);
    assert.deepStrictEqual(again.crashSettled, []);
    t.mock.method(freezeNotice, 'settled', () => ['run-f']);
    assert.deepStrictEqual((await get(`?have=${first.version}`)).crashSettled, ['run-f']);
});

test('the helper is given no game, one button and the page it opens', () => {
    const args = freezeNotice.helperArgs(null, { ...crashNotice.words(), url: `${ADDRESS}#why/run-a` });
    assert.deepStrictEqual(args, ['--parent', String(process.pid), '--title', 'Skyrim crashed', '--line', 'ModRewind has a look at what happened.',
        '--button', 'See why', '--open', `${ADDRESS}#why/run-a`]);
});

const helper = path.join(__dirname, '..', 'helper', 'bin', 'modrewind-freeze-notice.exe');
test('the real notice helper draws the button, and only ever opens this PC', { skip: !fs.existsSync(helper) && 'npm run build:helper has not built it' }, () => {
    const go = (args) => cp.spawnSync(helper, args, { timeout: 10000, windowsHide: true }).status;
    const text = { ...crashNotice.words(), url: `${ADDRESS}#why/run-a` };
    const picture = path.join(dirs.root, 'crash-notice.bmp');
    assert.strictEqual(go([...freezeNotice.helperArgs(null, text), '--render', picture]), 0);
    assert.strictEqual(fs.readFileSync(picture).subarray(0, 2).toString(), 'BM');
    assert.strictEqual(go(freezeNotice.helperArgs(null, { ...text, url: 'https://example.com/' })), 2);
    assert.strictEqual(go(['--open-only', 'https://example.com/']), 2); // what the button starts, outside the tray's group
    // Addresses that start like this PC but go elsewhere, or carry what a command line shouldn't.
    for (const url of ['http://127.0.0.1:47830@example.com/', 'http://127.0.0.1:47830.example.com/', 'http://127.0.0.1:/', 'http://127.0.0.1:123456/',
        'http://127.0.0.1:47830/a b', 'http://127.0.0.1:47830/\\x', 'http://127.0.0.1:47830/#a@b']) {
        assert.strictEqual(go(['--open-only', url]), 2, url);
        assert.strictEqual(go(freezeNotice.helperArgs(null, { ...text, url })), 2, url);
    }
    assert.strictEqual(go([...freezeNotice.helperArgs(null, { ...text, url: 'http://127.0.0.1:47830' }), '--render', picture]), 0);
    const gone = freezeNotice.helperArgs(null, text);
    gone[1] = '999999';
    assert.strictEqual(go(gone), 3);
});
