'use strict';
// A stand-in Vortex Bridge serving a story's history, for the tests and the screenshot. It answers the four read
// routes this item uses, the way USING-THE-BRIDGE.md describes them (recipe 13), on a port picked at run time.

const http = require('http');

// ModRewind starts a game it has never held from "now". A stand-in Bridge is one it has been reading all along (so the
// whole stand-in history is read), unless the test says newInstall. Only ever in a scratch data folder.
function alreadyReading(gameId) {
    if (!process.env.MODREWIND_DATA_DIR) return;
    const { dataPath, writeJsonAtomic, exists } = require('../lib/data-dir');
    const state = dataPath('history', `${gameId}.state.json`);
    if (!exists(state) && !exists(dataPath('history', `${gameId}.jsonl`))) writeJsonAtomic(state, { lastSeq: 0, gaps: [], recordingSince: null });
}

function startFakeBridge({ entries = [], picture = null, version = '0.34.0', gameId = 'skyrimse', pageLimit = 500, newInstall = false } = {}) {
    if (!newInstall) alreadyReading(gameId);
    const calls = [];
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        calls.push(url.pathname + url.search);
        const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
        if (url.pathname === '/health') return send(200, { ok: true, gameId, version, id: 'vortex-bridge' });
        if (url.pathname === '/history/info') {
            const last = entries.length ? entries[entries.length - 1].seq : null;
            return send(200, { gameId, recording: true, firstSeq: entries.length ? entries[0].seq : null, lastSeq: last, fileSize: 1, recordingSince: entries.length ? entries[0].time : null, gaps: [], waitingToWrite: 0 });
        }
        if (url.pathname === '/history') {
            const since = Number(url.searchParams.get('since') || 0);
            const limit = Math.min(Number(url.searchParams.get('limit') || 500), pageLimit);
            const after = entries.filter((e) => e.seq > since);
            const page = after.slice(0, limit);
            return send(200, { gameId, entries: page, lastSeq: page.length ? page[page.length - 1].seq : since, more: after.length > page.length });
        }
        if (url.pathname === '/history/picture') return picture ? send(200, picture) : send(404, { error: 'no picture yet' });
        return send(404, { error: 'not found' });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const url = `http://127.0.0.1:${server.address().port}`;
            resolve({ url, calls, server, setEntries: (e) => { entries = e; }, close: () => new Promise((r) => server.close(r)) });
        });
    });
}

module.exports = { startFakeBridge, alreadyReading };
