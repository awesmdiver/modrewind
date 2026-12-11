'use strict';
// ModRewind puts its game plugin's version on its own mod in Vortex through the Bridge (lib/plugin-version.js).
// The fake Vortex only: stand-in staging folders under the test's scratch folder.
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startFakeVortex } = require('./fake-vortex');

const pv = require('../lib/plugin-version');
const client = require('../lib/bridge-client');
const historyStore = require('../lib/history-store');
const { dataPath } = require('../lib/data-dir');
const { removeStore, exists } = require('../lib/data-dir');

let n = 0;
// A Vortex with our plugin (DLL in its folder), an impostor named like it (no DLL) and an ordinary mod.
function vortexWith(ourVersion) {
    const staging = path.join(dirs.root, `staging-${++n}`);
    const mod = (id, version, files) => {
        for (const f of files) { fs.mkdirSync(path.dirname(path.join(staging, id, f)), { recursive: true }); fs.writeFileSync(path.join(staging, id, f), 'x'); }
        return { id, state: 'installed', archiveId: `a-${id}`, installationPath: id, attributes: { name: id, ...(version ? { version } : {}) }, rules: [] };
    };
    const mods = {
        'ModRewind_1.0.1': mod('ModRewind_1.0.1', ourVersion, [pv.DLL]),
        'ModRewind_2.0.0': mod('ModRewind_2.0.0', null, ['readme.txt']),
        smoothcam: mod('smoothcam', null, [path.join('SKSE', 'Plugins', 'SmoothCam.dll')]),
    };
    return {
        mods, active: 'p1', profiles: { p1: { name: 'Default', enabled: {} } }, downloads: {}, plugins: [],
        paths: { stagingFolder: staging, downloadFolder: path.join(dirs.root, 'dl') },
    };
}
const picture = (v) => ({ mods: Object.fromEntries(Object.keys(v.mods).map((id) => [id, { name: id }])) });
async function withFake(vortex, fn) {
    removeStore(dataPath('plugin-version.json'));
    const fake = await startFakeVortex({ vortex, picture: picture(vortex) });
    process.env.MODREWIND_BRIDGE_URL = fake.url;
    try { await fn(fake); } finally { await fake.close(); process.env.MODREWIND_BRIDGE_URL = 'http://127.0.0.1:1'; }
}
const sets = (fake) => fake.calls.filter((c) => c.key === 'POST /mods/set-attributes');

test('sets the version once, on our plugin only; the impostor and other mods are left alone', async () => {
    const v = vortexWith(null);
    await withFake(v, async (fake) => {
        const done = await pv.stamp({ client, entries: [], picture: picture(v), runs: [] });
        assert.deepStrictEqual(done.map((d) => [d.modId, d.from, d.to, d.ok]), [['ModRewind_1.0.1', null, '1.0.1', true]]);
        assert.strictEqual(v.mods['ModRewind_1.0.1'].attributes.version, '1.0.1');
        assert.strictEqual(v.mods['ModRewind_2.0.0'].attributes.version, undefined, 'no DLL in its folder: not ours');
        assert.strictEqual(v.mods.smoothcam.attributes.version, undefined);
        assert.deepStrictEqual(sets(fake).map((c) => c.body), [{ modId: 'ModRewind_1.0.1', attributes: { version: '1.0.1' } }]);
        // Once: put back to nothing by hand, ModRewind does not send it again.
        delete v.mods['ModRewind_1.0.1'].attributes.version;
        assert.deepStrictEqual(await pv.stamp({ client, entries: [], picture: picture(v), runs: [] }), []);
        assert.strictEqual(sets(fake).length, 1);
    });
});

test('an older version is raised, and that change stays out of the history', async () => {
    const v = vortexWith('1.0.0');
    await withFake(v, async (fake) => {
        const done = await pv.stamp({ client, entries: [], picture: picture(v), runs: [] });
        assert.deepStrictEqual(done.map((d) => [d.from, d.to]), [['1.0.0', '1.0.1']]);
        assert.strictEqual(fake.entries.filter((e) => e.kind === 'updated').length, 1, 'Vortex recorded it');
        const r = await historyStore.sync({ wantPicture: false });
        assert.strictEqual(r.status.state, 'ok');
        assert.strictEqual(historyStore.readEntries(r.game).filter((e) => e.kind === 'updated').length, 0, 'ModRewind leaves it out');
    });
});

test('does nothing when the version is already right (or newer); an old-named copy takes the run file version', async () => {
    const v = vortexWith('1.0.1');
    await withFake(v, async (fake) => {
        assert.deepStrictEqual(await pv.stamp({ client, entries: [], picture: picture(v), runs: [] }), []);
        v.mods['ModRewind_1.0.1'].attributes.version = '1.2';
        assert.deepStrictEqual(await pv.stamp({ client, entries: [], picture: picture(v), runs: [] }), []);
        assert.strictEqual(sets(fake).length, 0);
    });
    const runs = [{ pluginVersion: '0.9.0' }, { pluginVersion: '1.0.0' }];
    assert.strictEqual(pv.wantedVersion('ModMender-Game-Plugin', { attributes: {} }, 1, runs), '1.0.0');
    assert.strictEqual(pv.wantedVersion('ModMender-Game-Plugin', { attributes: {} }, 2, runs), null, 'two copies: no telling which ran');
});

test('Vortex closed: nothing is sent and nothing is kept', async () => {
    removeStore(dataPath('plugin-version.json'));
    const v = vortexWith(null);
    assert.deepStrictEqual(await pv.stamp({ client, entries: [], picture: picture(v), runs: [] }), []);
    assert.strictEqual(exists(dataPath('plugin-version.json')), false);
});
