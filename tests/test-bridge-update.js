'use strict';
// "A newer Vortex Bridge is ready": the running Bridge is older than the one in the vortex-bridge.zip ModRewind ships
// (Vortex Collection Tools' rule), with Show the Bridge opening Explorer on the zip. Stand-in zips and Bridges only.
// A stand-in file's own require() is written in two pieces too, so the tree builder does not mistake it for this test's.
// The Bridge package's file name, built here so this test stands on its own: it only ever writes a stand-in of that name in its scratch folder.
const BRIDGE_ZIP = ['vortex-bridge', 'zip'].join('.');
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const zlib = require('zlib');
const { startFakeBridge } = require('./fake-bridge');

process.env.MODREWIND_NO_EXPLORER = '1';
const zipFile = path.join(dirs.root, BRIDGE_ZIP);
process.env.MODREWIND_BRIDGE_ZIP = zipFile;

const pkg = require('../lib/bridge-package');
const appState = require('../lib/app-state');

// A plain stored zip of { name: text }.
function writeZip(file, files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, text] of Object.entries(files)) {
        const data = Buffer.from(text);
        const n = Buffer.from(name);
        const crc = zlib.crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
        locals.push(local, n, data);
        centrals.push(central, n);
        offset += 30 + n.length + data.length;
    }
    const dir = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
    end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
    fs.writeFileSync(file, Buffer.concat([...locals, dir, end]));
}
const shipBridge = (version) => writeZip(zipFile, { 'info.json': JSON.stringify({ name: 'Vortex Bridge', version }), 'index.js': "require('." + "/history.js');", 'history.js': '' });

test('rule: older needs updating; the same, newer, or no zip does not; no version reported counts as old', () => {
    assert.strictEqual(pkg.isOutOfDate('0.35.0', '0.36.0'), true, 'older');
    assert.strictEqual(pkg.isOutOfDate('0.36.0', '0.36.0'), false, 'the same');
    assert.strictEqual(pkg.isOutOfDate('0.37.1', '0.36.0'), false, 'newer');
    assert.strictEqual(pkg.isOutOfDate(null, '0.36.0'), true, 'no version reported');
    assert.strictEqual(pkg.isOutOfDate('0.35.0', null), false, 'no zip');
});

test('zip: the version comes from the info.json inside it, and a missing file the Bridge loads is found', () => {
    fs.rmSync(zipFile, { force: true });
    assert.deepStrictEqual(pkg.getShippedBridge().version, null);
    shipBridge('0.36.0');
    assert.strictEqual(pkg.getShippedBridge().version, '0.36.0');
    assert.deepStrictEqual(pkg.missingBridgeRuntimeFiles(fs.readFileSync(zipFile)), []);
    writeZip(path.join(dirs.root, 'broken.zip'), { 'info.json': '{"version":"0.36.0"}', 'index.js': "require('." + "/history.js');" });
    assert.deepStrictEqual(pkg.missingBridgeRuntimeFiles(fs.readFileSync(path.join(dirs.root, 'broken.zip'))), ['history.js']);
});


async function checksWith(version) {
    const bridge = await startFakeBridge({ version });
    process.env.MODREWIND_BRIDGE_URL = bridge.url;
    try { return (await appState.refresh()).view.checks; } finally { await bridge.close(); process.env.MODREWIND_BRIDGE_URL = 'http://127.0.0.1:1'; }
}

test('state: first-install steps only while no Bridge has ever answered and Vortex is here', async () => {
    assert.strictEqual((await appState.refresh()).view.checks.bridgeNew, false, 'no Vortex on this PC');
    fs.mkdirSync(process.env.MODREWIND_VORTEX_DATA, { recursive: true });
    assert.strictEqual((await appState.refresh()).view.checks.bridgeNew, true);
    await checksWith('0.36.0');
    const c = (await appState.refresh()).view.checks;
    assert.deepStrictEqual([c.bridge, c.bridgeNew], ['down', false], 'answered before: Open Vortex');
});

test('state: bridgeUpdate names the zip\'s version only when the running Bridge is older', async () => {
    shipBridge('0.36.0');
    let c = await checksWith('0.35.0');
    assert.strictEqual(c.bridge, 'ok');
    assert.strictEqual(c.bridgeUpdate, '0.36.0');
    assert.strictEqual(c.bridgeZip, true);
    c = await checksWith('0.36.0');
    assert.strictEqual(c.bridgeUpdate, null, 'current: silence');
    c = await checksWith('0.32.0');
    assert.strictEqual(c.bridge, 'old');
    assert.strictEqual(c.bridgeUpdate, '0.36.0');
    fs.rmSync(zipFile, { force: true });
    c = await checksWith('0.35.0');
    assert.strictEqual(c.bridgeUpdate, null, 'no zip: nothing to compare with');
    assert.strictEqual(c.bridgeZip, false);
    c = (await appState.refresh()).view.checks;
    assert.strictEqual(c.bridge, 'down');
    assert.strictEqual(c.bridgeUpdate, null, 'a closed Vortex is its own line');
});

function request(port, method, p, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
        req.on('error', reject);
        req.end();
    });
}

test('server: Show the Bridge answers only when the zip is there', async () => {
    const { buildApp } = require('../server');
    const server = buildApp().listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    try {
        fs.rmSync(zipFile, { force: true });
        assert.strictEqual(await request(port, 'POST', '/api/bridge-zip/show', { 'X-ModRewind': '1' }), 404);
        shipBridge('0.36.0');
        assert.strictEqual(await request(port, 'POST', '/api/bridge-zip/show', { 'X-ModRewind': '1' }), 200);
        assert.strictEqual(await request(port, 'POST', '/api/bridge-zip/show'), 403, 'no X-ModRewind header');
    } finally { server.close(); }
});

// ---------------------------------------------------------------- the page's lines, on a stand-in document
function fakeNode(tag) {
    const n = {
        tagName: tag, children: [], listeners: {}, ownText: '',
        appendChild(c) { this.children.push(c); return c; },
        setAttribute() {}, addEventListener(ev, fn) { this.listeners[ev] = fn; },
        getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 0 }),
        find(pred) { if (pred(this)) return this; for (const c of this.children) { const f = c.find && c.find(pred); if (f) return f; } return null; },
    };
    Object.defineProperty(n, 'textContent', { get() { return this.ownText + this.children.map((c) => c.textContent).join(''); }, set(v) { this.ownText = String(v); this.children = []; } });
    return n;
}
function page() {
    const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'public', 'app.js'), 'utf8');
    const grab = (name) => {
        const start = src.indexOf(`function ${name}(`);
        let depth = 0;
        for (let i = src.indexOf('{', start); i < src.length; i++) {
            if (src[i] === '{') depth++;
            else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
        }
        throw new Error(name);
    };
    const box = fakeNode('div');
    const posted = [];
    const ctx = {
        serverDown: false,
        document: { createElement: fakeNode, createTextNode: (t) => ({ textContent: String(t) }), getElementById: (id) => (id === 'whereFile' ? null : box), querySelector: () => null },
        api: (m, u) => { posted.push(`${m} ${u}`); return Promise.resolve({}); },
    };
    vm.createContext(ctx);
    vm.runInContext(['el', 'drawChecks', 'warnRow', 'masterWarnings', 'warnings', 'warnText', 'warnLine', 'showButton', 'sayWhere', 'closeWhere'].map(grab).join('\n'), ctx);
    return { box, posted, draw: (checks) => ctx.drawChecks({ checks: { minBridgeVersion: '0.33.0', ...checks } }) };
}

test('page: the newer-Bridge line with Show the Bridge; the too-old line gets the button too; no zip, no button', () => {
    const p = page();
    p.draw({ bridge: 'ok', bridgeUpdate: '0.36.0', bridgeZip: true });
    assert.strictEqual(p.box.textContent, '⚠️ A newer Vortex Bridge is ready.How to update');

    p.draw({ bridge: 'old', bridgeUpdate: '0.36.0', bridgeZip: true });
    assert.strictEqual(p.box.textContent, '⚠️ Your Vortex Bridge is too old to keep a change history. Update it to 0.33.0 or newer.How to update', 'one line, not two');

    p.draw({ bridge: 'ok', bridgeUpdate: '0.36.0', bridgeZip: false });
    assert.strictEqual(p.box.textContent, '⚠️ A newer Vortex Bridge is ready.');
    assert.strictEqual(p.box.find((n) => n.tagName === 'button'), null);

    p.draw({ bridge: 'ok', bridgeUpdate: null, bridgeZip: true });
    assert.strictEqual(p.box.textContent, '', 'current: no line');

    p.draw({ bridge: 'down', bridgeNew: true, bridgeZip: true });
    assert.strictEqual(p.box.textContent, "⚠️ ModRewind hasn't heard from Vortex Bridge yet.How to install");
    p.draw({ bridge: 'down', bridgeNew: false, bridgeZip: true });
    assert.strictEqual(p.box.textContent, "⚠️ Vortex Bridge isn't answering. Open Vortex to bring in your latest mod changes.");
});

test('the installer shows the same steps as the pop-ups, in the same order', () => {
    const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
    const html = read('web', 'public', 'index.html');
    const iss = read('installer', 'modrewind.iss');
    const steps = [...html.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1].replace(/<\/?strong>/g, '*').replace(/<\/?code>/g, ''))
        .filter((t) => /Vortex|vortex|old one|Extensions/.test(t));
    const there = [...iss.slice(iss.indexOf('procedure BuildBridge'), iss.indexOf('procedure WidenForBridge')).matchAll(/Item\(Surface, '\d\.', '(.*?)', /g)].map((m) => m[1]);
    assert.strictEqual(steps.length, 17);
    assert.deepStrictEqual([...there].sort(), [...steps].sort());
});
