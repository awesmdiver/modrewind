'use strict';
// One page of ModRewind (lib/page-open.js, web/public/page-open.js): open one only when none is there, and a reload
// never throws away something half done. The windows themselves are Windows' business, checked by looking.

const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const { PassThrough } = require('stream');
const pageOpen = require('../lib/page-open');
const trayLink = require('../lib/tray-link');

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// A server with only the page's line on it, and stand-in pages.
async function serve(t, opts = {}) {
    const file = opts.file || path.join(dirs.root, `page-${Math.random().toString(16).slice(2)}.txt`);
    const marks = [];
    const pages = pageOpen.create({ file, wait: 1500, front: async (title) => { marks.push(title); return opts.inFront !== false; }, ...opts.more });
    const server = http.createServer((req, res) => {
        res.status = (code) => { res.statusCode = code; return res; };
        pages.line(req, res);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => { server.close(); server.closeAllConnections(); });
    const join = () => new Promise((resolve) => {
        const req = http.get({ host: '127.0.0.1', port: server.address().port, agent: false }, (res) => {
            const page = { status: res.statusCode, heard: '', leave: () => req.destroy() };
            res.on('data', (d) => { page.heard += d; });
            res.on('error', () => {});
            resolve(page);
        });
        req.on('error', () => {});
        t.after(() => req.destroy());
    });
    return { pages, file, marks, join };
}

test('no page: open one. A page there: that one is marked, brought forward and told to reload', async (t) => {
    const s = await serve(t);
    assert.strictEqual(await s.pages.open(''), 'new');
    const page = await s.join();
    assert.strictEqual(await s.pages.open('#why/run-1'), 'shown');
    await sleep(50);
    assert.match(page.heard, /event: hello\ndata: \{"boot":"[0-9a-f]{16}"\}/);
    assert.ok(page.heard.includes(`event: mark\ndata: {"title":"${s.marks[0]}"}`));
    assert.match(page.heard, /event: asked\ndata: \{"go":"#why\/run-1"\}/);
    await s.pages.open('javascript:alert(1)');
    await sleep(50);
    assert.match(page.heard, /event: asked\ndata: \{"go":""\}/, 'only See why is a place to go');
});

test('a page behind other tabs is said to be behind, and asks made together are one', async (t) => {
    const s = await serve(t, { inFront: false });
    await s.join();
    const both = await Promise.all([s.pages.open(''), s.pages.open('')]);
    assert.deepStrictEqual(both, ['behind', 'behind']);
    assert.strictEqual(s.marks.length, 1);
});

test('a page closed a moment ago does not stop a new one, and nothing is waited for', async (t) => {
    const s = await serve(t);
    const page = await s.join();
    assert.ok(fs.existsSync(s.file));
    page.leave();
    for (let i = 0; i < 50 && s.pages.count(); i++) await sleep(20);
    assert.strictEqual(fs.existsSync(s.file), false);
    const began = Date.now();
    assert.strictEqual(await s.pages.open(''), 'new');
    assert.ok(Date.now() - began < 500);
});

test('after a restart a page that was open is waited for; one never coming back is not waited for twice', async (t) => {
    const before = await serve(t);
    const old = await before.join();
    before.pages.leaving(); // ModRewind's own going
    old.leave();
    for (let i = 0; i < 50 && before.pages.count(); i++) await sleep(20);
    assert.ok(fs.existsSync(before.file), 'kept for the next start');

    const after = await serve(t, { file: before.file });
    const asked = after.pages.open('');
    await sleep(200);
    await after.join();
    assert.strictEqual(await asked, 'shown');

    fs.writeFileSync(after.file, String(Date.now()));
    const none = await serve(t, { file: after.file });
    assert.strictEqual(await none.pages.open(''), 'new');
    assert.strictEqual(fs.existsSync(none.file), false);
    fs.writeFileSync(none.file, String(Date.now() - 3600000));
    const began = Date.now();
    assert.strictEqual(await none.pages.open(''), 'new');
    assert.ok(Date.now() - began < 500, 'seen an hour ago: not waited for');
});

test('only so many lines: a browser has 6 connections to one address', async (t) => {
    const s = await serve(t);
    for (let i = 0; i < pageOpen.MAX_LINES; i++) await s.join();
    assert.strictEqual((await s.join()).status, 204);
});

test("the tray's ask is answered on its pipe", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let said = '';
    output.on('data', (d) => { said += d; });
    const asked = [];
    const link = trayLink.start({ port: 1, input, output, exit: () => {}, pages: { open: async (p) => { asked.push(p); return p ? 'shown' : 'new'; }, leaving: () => {} } });
    await link.command('open -');
    await link.command('open #why/run-1');
    link.stop();
    assert.deepStrictEqual(asked, ['', '#why/run-1']);
    assert.match(said, /@tray page new\n@tray page shown\n/);
});

// ---------------------------------------------------------------- the page, on a stand-in document
function page(more = {}) {
    const listeners = {};
    const done = [];
    const modal = { hidden: true, firstChild: null };
    const ctx = {
        editingNote: null, undoPoll: null, preparing: 0, shownPopup: null, failedPolls: 0, state: { version: 5 },
        find: '', done, modal, whereFile: null,
        query: () => ctx.find,
        undoBusy: () => false,
        poll: () => done.push('catch up'),
        closeModal: () => { modal.hidden = true; done.push('close'); },
        location: { reload: () => done.push('reload'), set hash(h) { done.push(`go ${h}`); } },
        document: { title: 'ModRewind', getElementById: (id) => (id === 'modal' ? modal : ctx.whereFile) },
        window: { EventSource: true, addEventListener: () => {} },
        EventSource: function () { this.addEventListener = (name, fn) => { listeners[name] = (data) => fn({ data: JSON.stringify(data) }); }; this.close = () => {}; },
        setInterval: () => 0, setTimeout: () => 0, clearTimeout: () => {},
        ...more,
    };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'web', 'public', 'page-open.js'), 'utf8'), ctx);
    return { ctx, done, send: (name, data) => listeners[name](data) };
}

test('page: asked for, it reloads (and goes to See why when that was asked)', () => {
    const p = page();
    p.send('mark', { title: 'ModRewind (ab12)' });
    assert.strictEqual(p.ctx.document.title, 'ModRewind (ab12)');
    p.send('asked', { go: '' });
    assert.strictEqual(p.ctx.document.title, 'ModRewind');
    p.send('asked', { go: '#why/run-1' });
    assert.deepStrictEqual(p.done, ['reload', 'go #why/run-1', 'reload']);
});

test('page: with something half done it only catches up', () => {
    for (const busy of [(c) => { c.modal.hidden = false; }, (c) => { c.editingNote = 'run-1'; }, (c) => { c.undoPoll = 3; },
        (c) => { c.find = 'sky'; }, (c) => { c.preparing = 1; }, (c) => { c.whereFile = {}; }]) {
        const p = page();
        busy(p.ctx);
        p.send('asked', { go: '#why/run-1' });
        assert.deepStrictEqual(p.done, ['catch up'], String(busy));
    }
});

test('page: See why asked over the crash pop-up answers it', () => {
    const p = page();
    const node = {};
    p.ctx.modal.hidden = false;
    p.ctx.modal.firstChild = node;
    p.ctx.shownPopup = { id: 'run-1', node };
    p.send('asked', { go: '#why/run-1' });
    assert.deepStrictEqual(p.done, ['close', 'go #why/run-1', 'reload']);
});

test('page: a restarted ModRewind reloads it, once nothing is half done', () => {
    const idle = page();
    idle.send('hello', { boot: 'a' });
    idle.send('hello', { boot: 'a' });
    assert.deepStrictEqual(idle.done, [], 'the same ModRewind');
    idle.send('hello', { boot: 'b' });
    assert.deepStrictEqual(idle.done, ['catch up', 'reload']);

    const busy = page();
    busy.send('hello', { boot: 'a' });
    busy.ctx.modal.hidden = false;
    busy.send('hello', { boot: 'b' });
    assert.deepStrictEqual(busy.done, ['catch up']);
});
