'use strict';
// lib/safe-input.js and the local guard's rule for other ports on this PC.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { within, safeForExplorer, isOwnPageUrl } = require('../lib/safe-input');
const { refusal } = require('../lib/local-guard');

test('within: inside the folder only, never another drive or a network share', () => {
    const folder = 'F:\\mods\\downloads';
    assert.strictEqual(within(folder, 'a.7z'), path.join(folder, 'a.7z'));
    assert.strictEqual(within(folder, '..notes\\a.7z'), path.join(folder, '..notes', 'a.7z'));
    for (const out of ['..', '..\\a.7z', 'sub\\..\\..\\a.7z', 'D:\\a.7z', '\\\\server\\share\\a.7z', '\\a.7z', '', null]) {
        assert.strictEqual(within(folder, out), null, String(out));
    }
    assert.strictEqual(within(null, 'a.7z'), null);
});

test('what may go to Explorer and the browser', () => {
    assert.ok(safeForExplorer("F:\\a folder\\O'Brien & co.zip"));
    for (const bad of ['a".zip', 'a\r\nb', null]) assert.ok(!safeForExplorer(bad), String(bad));
    assert.ok(isOwnPageUrl('http://127.0.0.1:47830/'));
    for (const bad of ['http://127.0.0.1:47830@example.com/', 'http://127.0.0.1:47830/" & calc', 'https://example.com/', undefined]) {
        assert.ok(!isOwnPageUrl(bad), String(bad));
    }
});

test('the local guard: another port on this PC cannot read /api', () => {
    const ask = (url, site) => refusal({ method: 'GET', url, socket: { localPort: 47830 }, headers: { host: '127.0.0.1:47830', ...(site ? { 'sec-fetch-site': site } : {}) } });
    for (const url of ['/api/state', '/API/state', '/api', '/api?x=1']) assert.strictEqual(ask(url, 'same-site').status, 403, url);
    for (const site of ['same-origin', 'none', null]) assert.strictEqual(ask('/api/state', site), null, String(site));
    assert.strictEqual(ask('/', 'same-site'), null, 'the page itself may still be opened from elsewhere on this PC');
    assert.strictEqual(ask('/api/state', 'cross-site').status, 403);
});
