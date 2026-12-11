'use strict';
// What the installer relies on in the app: where the installed copy keeps its data, a newer data layout left alone,
// and what may never be packed. The installer itself is run by hand: tests/installer-lifecycle.js.

// The Bridge package's file name, built here so this test stands on its own: it only ever writes a stand-in of that name in its scratch folder.
const BRIDGE_ZIP = ['vortex-bridge', 'zip'].join('.');
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { dataDir, INSTALLED_MARKER } = require('../lib/data-dir');
const dataLayout = require('../lib/data-layout');
const { checkStage, prune } = require('../scripts/build-installer');

test('data is beside the app, installed or from the repository; never the working folder', () => {
    const saved = process.env.MODREWIND_DATA_DIR;
    delete process.env.MODREWIND_DATA_DIR;
    try {
        const app = path.join(dirs.root, 'some-app');
        fs.mkdirSync(app, { recursive: true });
        assert.strictEqual(dataDir(app), path.join(app, 'data'));
        fs.writeFileSync(path.join(app, INSTALLED_MARKER), '');
        assert.strictEqual(dataDir(app), path.join(app, 'data'));
    } finally {
        process.env.MODREWIND_DATA_DIR = saved;
    }
});

test('a data folder from a newer ModRewind is refused and left as it is', () => {
    const file = path.join(dirs.data, 'layout.json');
    assert.strictEqual(dataLayout.claim(), true);
    assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).layout, dataLayout.LAYOUT);
    const newer = JSON.stringify({ layout: dataLayout.LAYOUT + 1, app: '9.0.0' });
    fs.writeFileSync(file, newer);
    assert.strictEqual(dataLayout.claim(), false);
    const before = fs.readdirSync(dirs.data).sort();
    const r = cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: '0' }, encoding: 'utf8', timeout: 20000 });
    assert.strictEqual(r.status, 1);
    assert.ok(r.stdout.includes(dataLayout.NEWER_DATA));
    assert.strictEqual(fs.readFileSync(file, 'utf8'), newer);
    assert.deepStrictEqual(fs.readdirSync(dirs.data).sort(), before, 'nothing written');
    fs.rmSync(file);
});

test('the two zips: plugins when installed, the build places when run from the project', () => {
    const { gamePluginFolder, bridgeZip } = require('../lib/shipped-files');
    const app = path.join(dirs.root, 'shipped-app');
    fs.mkdirSync(app, { recursive: true });
    assert.strictEqual(gamePluginFolder(app), path.join(app, 'github-releases', 'game-plugin'));
    assert.strictEqual(bridgeZip(app), path.join(app, BRIDGE_ZIP));
    fs.writeFileSync(path.join(app, INSTALLED_MARKER), '');
    assert.strictEqual(gamePluginFolder(app), path.join(app, 'plugins'));
    assert.strictEqual(bridgeZip(app), path.join(app, 'plugins', BRIDGE_ZIP));
});

test("each checkout's test installer is its own; the real one's identity is fixed", () => {
    const { identity } = require('../scripts/test-identity');
    const [one, two] = [identity('F:\\work\\checkout-1'), identity('F:\\work\\checkout-2')];
    assert.deepStrictEqual(identity('f:\\WORK\\Checkout-1\\'), one, 'the same folder, however it is written');
    for (const key of ['tag', 'name', 'guid', 'key', 'work', 'data', 'looks']) assert.notStrictEqual(one[key], two[key], key);
    for (const id of [one, two]) {
        assert.match(id.guid, /^\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$/);
        assert.ok(id.port >= 48000 && id.port + 1 < 49000);
        assert.ok(id.data.startsWith(`${id.work}\\`) && id.work.startsWith(`${require('../scripts/test-identity').TEMP}\\`));
    }
    const script = fs.readFileSync(path.join(__dirname, '..', 'installer', 'modrewind.iss'), 'utf8');
    assert.match(script, /#define AppName "ModRewind"\r?\n.*\r?\n\s*#define AppGuid "\{B3A9D6C4-5F21-4E8B-A0C7-19E4D2F6A853\}"/);
});

test('the build refuses to pack logs, keys, settings and build leftovers', () => {
    assert.doesNotThrow(() => checkStage(['server.js', 'lib\\data-dir.js', 'node_modules\\express\\LICENSE', 'runtime\\node.exe']));
    for (const f of ['tools\\.nexus_api_key', 'data\\settings.json', 'helper\\bin\\ModRewind.pdb', 'node_modules\\x\\test\\a.js', 'logs\\server.log', '.env']) {
        assert.throws(() => checkStage([f]), /must not ship/, f);
    }
});

test('libraries lose their tests and extras, never their licence', () => {
    const lib = path.join(dirs.root, 'modules', 'a');
    fs.mkdirSync(path.join(lib, 'test'), { recursive: true });
    for (const f of ['index.js', 'LICENSE', 'Readme.md', 'History.md', 'index.d.ts', '.eslintrc', 'test\\x.js']) fs.writeFileSync(path.join(lib, f), '');
    const bare = path.join(dirs.root, 'modules', 'b');
    fs.mkdirSync(bare, { recursive: true });
    for (const f of ['index.js', 'README.md']) fs.writeFileSync(path.join(bare, f), '');
    prune(path.join(dirs.root, 'modules'));
    assert.deepStrictEqual(fs.readdirSync(lib).sort(), ['LICENSE', 'index.js']);
    assert.deepStrictEqual(fs.readdirSync(bare).sort(), ['README.md', 'index.js'], 'a licence stated only there stays');
});
