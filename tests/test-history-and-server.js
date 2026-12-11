'use strict';
const { dirs, writeStory } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const { startFakeBridge } = require('./fake-bridge');
const historyStore = require('../lib/history-store');
const { exists, listStores } = require('../lib/data-dir');

const s = writeStory();

function request(port, method, path, { headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const data = body === undefined ? undefined : JSON.stringify(body);
        const h = { ...headers };
        if (data !== undefined) { h['Content-Type'] = h['Content-Type'] || 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
        const req = http.request({ host: '127.0.0.1', port, path, method, headers: h }, (res) => {
            let text = '';
            res.on('data', (c) => { text += c; });
            res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, headers: res.headers }); });
        });
        req.on('error', reject);
        if (data !== undefined) req.write(data);
        req.end();
    });
}

test('history: read in pages from the last running number seen, and kept between syncs', async () => {
    const bridge = await startFakeBridge({ entries: s.entries, picture: s.picture, pageLimit: 20 });
    process.env.MODREWIND_BRIDGE_URL = bridge.url;
    try {
        const r1 = await historyStore.sync({ wantPicture: true });
        assert.strictEqual(r1.status.state, 'ok');
        assert.strictEqual(r1.added, s.entries.length);
        assert.ok(bridge.calls.includes('/history?since=0&limit=500'));
        assert.ok(bridge.calls.includes('/history?since=20&limit=500'), 'the second page starts after the first');
        assert.strictEqual(historyStore.loadState('skyrimse').lastSeq, s.entries.length);
        assert.strictEqual(historyStore.readPicture('skyrimse').activeProfileId, 'prof-survival');

        bridge.calls.length = 0;
        const more = { ...s.entries[s.entries.length - 1], seq: s.entries.length + 1, modId: 'late', modName: 'Late Mod' };
        bridge.setEntries([...s.entries, more]);
        const r2 = await historyStore.sync();
        assert.strictEqual(r2.added, 1);
        assert.ok(bridge.calls.includes(`/history?since=${s.entries.length}&limit=500`), 'asks only for what is new');
        assert.strictEqual(historyStore.readEntries('skyrimse').length, s.entries.length + 1);

        // The Bridge's history starts again from a lower number: the old copy is kept, reading starts from 0.
        bridge.setEntries(s.entries.slice(0, 3));
        const r3 = await historyStore.sync();
        assert.strictEqual(r3.restarted, true);
        assert.strictEqual(historyStore.readEntries('skyrimse').length, 3);
        assert.ok(listStores('history').some((s) => s.name.includes('.before-')));
    } finally {
        await bridge.close();
        process.env.MODREWIND_BRIDGE_URL = 'http://127.0.0.1:1';
    }
});

test('history: the first-run states of the Bridge', async () => {
    assert.strictEqual((await historyStore.bridgeStatus()).state, 'down');
    const old = await startFakeBridge({ version: '0.32.0' });
    process.env.MODREWIND_BRIDGE_URL = old.url;
    try { assert.strictEqual((await historyStore.bridgeStatus()).state, 'old'); } finally { await old.close(); }
    const other = await startFakeBridge({ gameId: 'fallout4' });
    process.env.MODREWIND_BRIDGE_URL = other.url;
    try { assert.strictEqual((await historyStore.bridgeStatus()).state, 'other-game'); } finally { await other.close(); }
    process.env.MODREWIND_BRIDGE_URL = 'http://127.0.0.1:1';
});

test('server: only its own page on this PC may talk to it', async () => {
    const { buildApp } = require('../server');
    const server = buildApp().listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    try {
        assert.strictEqual((await request(port, 'GET', '/api/ping')).json.app, 'modrewind');
        assert.strictEqual((await request(port, 'GET', '/api/ping', { headers: { Host: 'evil.example:80' } })).status, 403);
        assert.strictEqual((await request(port, 'GET', '/api/state', { headers: { Origin: 'https://evil.example' } })).status, 403);
        assert.strictEqual((await request(port, 'GET', '/api/state', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
        assert.strictEqual((await request(port, 'POST', '/api/runs/run-1-pid1001/mark', { body: { mark: 'good' } })).status, 403, 'no X-ModRewind header');
        assert.strictEqual((await request(port, 'POST', '/api/runs/run-1-pid1001/mark', { headers: { 'X-ModRewind': '1', 'Content-Type': 'text/plain' }, body: { mark: 'good' } })).status, 415);
        const page = await request(port, 'GET', '/');
        assert.match(page.headers['content-security-policy'], /script-src 'self'/);
        assert.ok(!page.headers['access-control-allow-origin']);
    } finally {
        server.close();
    }
});

test('server: state, then marks and notes, and the version only moves when something changed', async () => {
    const { buildApp } = require('../server');
    const bridge = await startFakeBridge({ entries: s.entries, picture: s.picture });
    process.env.MODREWIND_BRIDGE_URL = bridge.url;
    const server = buildApp().listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    const w = { 'X-ModRewind': '1' };
    try {
        const first = await request(port, 'GET', '/api/state');
        assert.ok(first.json.view && first.json.view.runs.length === 8);
        assert.strictEqual(first.json.view.checks.bridge, 'ok');
        const same = await request(port, 'GET', `/api/state?have=${first.json.version}`);
        assert.deepStrictEqual(same.json, { version: first.json.version, same: true, crashSettled: [] });

        const marked = await request(port, 'POST', '/api/runs/run-5-pid1005/mark', { headers: w, body: { mark: 'good' } });
        const r5 = marked.json.view.runs.find((r) => r.id === 'run-5-pid1005');
        assert.strictEqual(r5.result, 'good');
        assert.ok(marked.json.version > first.json.version);
        const noted = await request(port, 'POST', '/api/runs/run-5-pid1005/note', { headers: w, body: { note: '  Whiterun, all fine \u0007 ' } });
        assert.strictEqual(noted.json.view.runs.find((r) => r.id === 'run-5-pid1005').note, 'Whiterun, all fine');
        assert.ok(exists(`${dirs.data}/marks.json`), 'kept in the app\'s own data folder');

        assert.strictEqual((await request(port, 'POST', '/api/runs/..%2Fx/mark', { headers: w, body: { mark: 'good' } })).status, 400);
        assert.strictEqual((await request(port, 'POST', '/api/runs/run-5-pid1005/mark', { headers: w, body: { mark: 'great' } })).status, 400);
    } finally {
        server.close();
        await bridge.close();
        process.env.MODREWIND_BRIDGE_URL = 'http://127.0.0.1:1';
    }
});
