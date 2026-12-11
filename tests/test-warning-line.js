'use strict';
// The one reserved warning line: the most important warning first with "+N" for the rest (each with its button in the
// hover list), the list below never moves (measured in a real Edge, 0, 1 and 3 warnings), and a busy Vortex is given
// 2 minutes before "isn't answering" while a closed one is said at once.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const cp = require('child_process');
const os = require('os');
const appState = require('../lib/app-state');

const APP = fs.readFileSync(path.join(__dirname, '..', 'web', 'public', 'app.js'), 'utf8');

// ---------------------------------------------------------------- the page's functions, on a stand-in document
function fakeNode(tag) {
    const n = {
        tagName: tag, className: '', children: [], attrs: {}, listeners: {}, ownText: '',
        appendChild(c) { this.children.push(c); return c; },
        setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(ev, fn) { this.listeners[ev] = fn; },
        findAll(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) if (c.findAll) c.findAll(pred, out); return out; },
    };
    Object.defineProperty(n, 'textContent', { get() { return this.ownText + this.children.map((c) => c.textContent).join(''); }, set(v) { this.ownText = String(v); this.children = []; } });
    return n;
}
function page() {
    const grab = (name) => {
        const start = APP.indexOf(`function ${name}(`);
        assert.ok(start >= 0, name);
        let depth = 0;
        for (let i = APP.indexOf('{', start); i < APP.length; i++) {
            if (APP[i] === '{') depth++;
            else if (APP[i] === '}' && --depth === 0) return APP.slice(start, i + 1);
        }
        throw new Error(name);
    };
    const box = fakeNode('div');
    const ctx = {
        serverDown: false,
        document: { createElement: fakeNode, createTextNode: (t) => ({ textContent: String(t) }), getElementById: () => box, querySelector: () => null },
        api: () => Promise.resolve({}),
    };
    vm.createContext(ctx);
    vm.runInContext(['el', 'drawChecks', 'warnRow', 'masterWarnings', 'warnings', 'warnText', 'warnLine', 'showButton'].map(grab).join('\n'), ctx);
    return { box, ctx, draw: (checks) => ctx.drawChecks({ checks: { minBridgeVersion: '0.33.0', ...checks } }) };
}
const reserved = (p) => p.box.children[0] ? p.box.children[0].children[0] : null; // the line itself (warnrow > p.warn)
const byClass = (node, cls) => node.findAll((n) => (n.className || '').split(' ').includes(cls));

test('line: nothing wrong is an empty line; one warning has no "+N"', () => {
    const p = page();
    p.draw({ bridge: 'ok' });
    assert.strictEqual(p.box.children.length, 0, 'silence is the green state');
    p.draw({ bridge: 'down' });
    assert.strictEqual(p.box.textContent, "⚠️ Vortex Bridge isn't answering. Open Vortex to bring in your latest mod changes.");
    assert.strictEqual(byClass(p.box, 'more').length, 0);
    assert.strictEqual(byClass(p.box, 'wtext')[0].attrs.title, "Vortex Bridge isn't answering. Open Vortex to bring in your latest mod changes.", 'the whole text on hover');
});

test('line: several warnings, the most important first, "+N", and every one with its button in the hover list', () => {
    const p = page();
    p.ctx.serverDown = true;
    p.draw({ bridge: 'old', bridgeUpdate: '0.36.0', bridgeZip: true, noRuns: true, pluginZip: 'ModRewind_1.0.1.zip' });
    assert.strictEqual(reserved(p).textContent, "⚠️ Can't reach ModRewind. Open it again from the Start menu.", 'ModRewind itself comes first');
    const more = byClass(p.box, 'more')[0];
    assert.strictEqual(more.textContent, '+1');
    assert.strictEqual(more.attrs.tabindex, '0', 'reachable with the keyboard (focus shows the list)');
    const lines = byClass(byClass(p.box, 'warnlist')[0], 'warn');
    assert.deepStrictEqual(lines.map((l) => byClass(l, 'wtext')[0].textContent), [
        "⚠️ Can't reach ModRewind. Open it again from the Start menu.",
        '⚠️ Your Vortex Bridge is too old to keep a change history. Update it to 0.33.0 or newer.',
    ]);
    assert.deepStrictEqual(lines.map((l) => (l.findAll((n) => n.tagName === 'button')[0] || {}).textContent || null), [null, 'How to update'], 'no game runs is the checklist, not a warning');

    p.ctx.serverDown = false;
    p.draw({ bridge: 'ok', bridgeUpdate: '0.36.0', bridgeZip: true, noRuns: true, pluginZip: false });
    assert.strictEqual(reserved(p).textContent, '⚠️ A newer Vortex Bridge is ready.How to update', 'its button at the end of the line');
    assert.strictEqual(byClass(p.box, 'more').length, 0);
});

test('busy Vortex: quiet for 2 minutes while Vortex is open; an answer resets it; a closed Vortex is said at once', () => {
    const t = 1e12;
    assert.strictEqual(appState.QUIET_MS, 120000);
    assert.strictEqual(appState.bridgeQuiet('ok', true, t), 'ok');
    assert.strictEqual(appState.bridgeQuiet('busy', true, t), 'waiting', 'starting or busy: nothing shown');
    assert.strictEqual(appState.bridgeQuiet('down', true, t + 119000), 'waiting');
    assert.strictEqual(appState.bridgeQuiet('busy', true, t + 120000), 'down', 'after 2 minutes of silence');
    assert.strictEqual(appState.bridgeQuiet('ok', true, t + 121000), 'ok', 'a slow answer that arrives counts');
    assert.strictEqual(appState.bridgeQuiet('busy', true, t + 122000), 'waiting', 'the clock starts again');
    assert.strictEqual(appState.bridgeQuiet('down', false, t + 123000), 'down', 'Vortex closed: no wait');
    assert.strictEqual(appState.bridgeQuiet('old', true, t), 'old');
});

test('server: a closed Vortex is reported at once (tests count Vortex as closed)', async () => {
    assert.strictEqual((await appState.refresh()).view.checks.bridge, 'down');
});

// ---------------------------------------------------------------- the real layout, in headless Edge
const EDGE = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));

async function cdp(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let id = 0;
    const waiting = new Map();
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } };
    const send = (method, params) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
    const evaluate = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result.result.value;
    return { evaluate, close: () => ws.close() };
}

// Edge starts helper processes of its own; kill() alone leaves them (and the page's open connection) behind.
function stopEdge(edge) {
    return new Promise((resolve) => {
        if (!edge.pid || edge.exitCode !== null) return resolve();
        edge.once('exit', () => resolve());
        try { cp.execFileSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { edge.kill(); }
        setTimeout(resolve, 3000);
    });
}

test('layout: the header is the same height with 0, 1 and 3 warnings, and the list below does not move', { skip: !EDGE && 'no Microsoft Edge' }, async () => {
    const { buildApp } = require('../server');
    const server = buildApp().listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const profile = fs.mkdtempSync(path.join(path.dirname(process.env.MODREWIND_DATA_DIR), 'edge-'));
    const edge = cp.spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1200,800',
        `http://127.0.0.1:${server.address().port}/?theme=dark`], { stdio: 'ignore', windowsHide: true });
    let client = null;
    try {
        const portFile = path.join(profile, 'DevToolsActivePort');
        for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 100));
        const port = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0];
        let target = null;
        for (let i = 0; i < 50 && !target; i++) {
            target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
            if (!target) await new Promise((r) => setTimeout(r, 100));
        }
        client = await cdp(target.webSocketDebuggerUrl);
        for (let i = 0; i < 50 && !(await client.evaluate("typeof drawChecks === 'function' && document.readyState === 'complete'")); i++) await new Promise((r) => setTimeout(r, 100));
        const measure = (checks) => client.evaluate(`(function () {
            setInterval = function () {}; serverDown = false; drawChecks({ checks: ${JSON.stringify(checks)} });
            return [document.getElementById('top').getBoundingClientRect().height, document.getElementById('history').getBoundingClientRect().top];
        })()`);
        const none = await measure({ bridge: 'ok' });
        const one = await measure({ bridge: 'down' });
        const three = await measure({ bridge: 'old', minBridgeVersion: '0.33.0', bridgeZip: true, diaryElsewhere: true, missingHelpers: [{ file: 'a.exe', cannot: 'x' }] });
        const long = await measure({ bridge: 'ok', bridgeUpdate: '0.36.0', bridgeZip: true });
        assert.deepStrictEqual(one, none, '1 warning');
        assert.deepStrictEqual(three, none, '3 warnings');
        assert.deepStrictEqual(long, none, 'a long line with its button');
    } finally {
        if (client) client.close();
        edge.kill();
        server.close();
    }
});
