'use strict';
// The security review's probe: every route that changes something, asked the ways a
// hostile web page or program could ask, against the real app on a scratch port. Nothing here may get through.

require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { buildApp } = require('../server');

const WRITES = [
    ['POST', '/api/runs/run-1/mark', { mark: 'good' }],
    ['POST', '/api/runs/run-1/note', { note: 'x' }],
    ['POST', '/api/runs/run-1/seen', {}],
    ['POST', '/api/send-logs', {}],
    ['POST', '/api/send-logs/open', { id: '0123456789abcdef' }],
    ['POST', '/api/turn-off/start', { runId: 'run-1' }],
    ['POST', '/api/turn-off/retry-deploy', { id: 'turnoff-1234567890123-abcd' }],
    ['POST', '/api/undo/plan', { to: 'good' }],
    ['POST', '/api/undo/start', { planId: 'plan-1234567890123-abcd' }],
    ['POST', '/api/undo/finish', { id: 'x' }],
    ['POST', '/api/game-plugin/show', {}],
    ['POST', '/api/bridge-zip/show', {}],
    ['POST', '/api/page/open', { part: '' }],
];

let server;
let port;
test.before(async () => {
    server = http.createServer(buildApp({ ready: Promise.resolve() }));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
});
test.after(() => server.close());

function ask(method, path, { headers = {}, body, host } = {}) {
    return new Promise((resolve, reject) => {
        const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
        const h = { Host: host || `127.0.0.1:${port}`, ...headers };
        if (data !== null) h['Content-Length'] = Buffer.byteLength(data);
        const req = http.request({ host: '127.0.0.1', port, path, method, headers: h }, (res) => {
            let text = '';
            res.on('data', (d) => { text += d; });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
        });
        req.on('error', reject);
        if (data !== null) req.write(data);
        req.end();
    });
}

const JSON_H = { 'Content-Type': 'application/json' };

test('a foreign Host (DNS rebinding) is refused on every route', async () => {
    for (const [m, p, b] of WRITES) {
        const r = await ask(m, p, { host: `evil.example:${port}`, headers: { ...JSON_H, 'X-ModRewind': '1' }, body: b });
        assert.strictEqual(r.status, 403, `${m} ${p}`);
    }
    assert.strictEqual((await ask('GET', '/api/state', { host: 'rebind.example' })).status, 403);
    assert.strictEqual((await ask('GET', '/api/state', { host: `127.0.0.1.evil.example:${port}` })).status, 403);
});

test('a write from another site (Origin, Sec-Fetch-Site) is refused even with the custom header', async () => {
    for (const [m, p, b] of WRITES) {
        for (const extra of [{ Origin: 'https://evil.example' }, { Origin: 'null' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }]) {
            const r = await ask(m, p, { headers: { ...JSON_H, 'X-ModRewind': '1', ...extra }, body: b });
            assert.strictEqual(r.status, 403, `${m} ${p} ${JSON.stringify(extra)}`);
        }
    }
});

test('a write without the custom header, or not as JSON, is refused (the "simple request" a form could send)', async () => {
    for (const [m, p, b] of WRITES) {
        const noHeader = await ask(m, p, { headers: JSON_H, body: b });
        assert.strictEqual(noHeader.status, 403, `${m} ${p} without X-ModRewind`);
        const text = await ask(m, p, { headers: { 'Content-Type': 'text/plain', 'X-ModRewind': '1' }, body: JSON.stringify(b) });
        assert.strictEqual(text.status, 415, `${m} ${p} as text/plain`);
        const form = await ask(m, p, { headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-ModRewind': '1' }, body: 'a=b' });
        assert.strictEqual(form.status, 415, `${m} ${p} as a form`);
    }
});

test('no answer ever carries a CORS header, and a preflight is not granted', async () => {
    const pre = await ask('OPTIONS', '/api/undo/start', { headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-modrewind,content-type' } });
    assert.strictEqual(pre.status, 403);
    for (const path of ['/api/ping', '/', '/api/state']) {
        const r = await ask('GET', path);
        assert.ok(!Object.keys(r.headers).some((k) => k.startsWith('access-control-')), path);
    }
});

test('under /api only same-origin or typed-in requests pass; the page carries the strict policy', async () => {
    assert.strictEqual((await ask('GET', '/api/ping', { headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403);
    assert.strictEqual((await ask('GET', '/API/ping', { headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403);
    const own = await ask('GET', '/api/ping', { headers: { 'Sec-Fetch-Site': 'same-origin' } });
    assert.strictEqual(own.status, 200);
    const page = await ask('GET', '/');
    assert.match(page.headers['content-security-policy'], /default-src 'none'/);
    assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
});

test('GET routes change nothing the page did not ask for: no GET route is a write (undo, turn-off, send-logs answer 404 to GET)', async () => {
    for (const p of ['/api/undo/start', '/api/undo/finish', '/api/turn-off/start', '/api/send-logs', '/api/game-plugin/show']) {
        const r = await ask('GET', p);
        assert.strictEqual(r.status, 404, p);
    }
});

test('an undo cannot start without a plan the server itself worked out', async () => {
    const r = await ask('POST', '/api/undo/start', { headers: { ...JSON_H, 'X-ModRewind': '1' }, body: { planId: 'plan-1234567890123-abcd' } });
    assert.strictEqual(r.status, 200);
    assert.match(JSON.parse(r.text).error, /out of date/);
});

test('paths from the page never reach a file route: run ids, crash ids and report names are checked', async () => {
    for (const id of ['..%2f..%2fetc', '..\\..\\x', 'run-1/../../x', '%00', 'crash-' + 'a'.repeat(200)]) {
        const r = await ask('GET', `/api/crashes/${id}/crash-report`);
        assert.ok([400, 404].includes(r.status), `${id} -> ${r.status}`);
    }
    const bad = await ask('GET', '/api/runs/run-1/freeze-report?source=__proto__&file=x');
    assert.strictEqual(bad.status, 400);
    const slash = await ask('GET', '/api/runs/run-1/freeze-report?source=crashlogger&file=..%5C..%5Cx.log');
    assert.strictEqual(slash.status, 400);
});

test('a body over 16 KB is refused', async () => {
    const r = await ask('POST', '/api/runs/run-1/note', { headers: { ...JSON_H, 'X-ModRewind': '1' }, body: { note: 'x'.repeat(20000) } });
    assert.ok(r.status === 413 || r.status === 400, String(r.status));
});
