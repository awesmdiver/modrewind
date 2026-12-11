'use strict';
// The version next to ModRewind's name: filled in by the server from package.json before the page is sent.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');

function get(port, path) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { body += c; });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
        }).on('error', reject);
    });
}

test('the page heading carries the version from package.json', async () => {
    const { version } = require('../package.json');
    const { buildApp } = require('../server');
    const server = buildApp().listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    try {
        for (const path of ['/', '/index.html']) {
            const page = await get(port, path);
            assert.strictEqual(page.status, 200);
            assert.match(page.headers['content-type'], /text\/html/);
            assert.match(page.headers['content-security-policy'], /script-src 'self'/);
            assert.ok(page.body.includes(`ModRewind<span class="app-version" id="appVersion">v${version}</span></h1>`), path);
        }
    } finally {
        server.close();
    }
});
