'use strict';
// Windows' crash dump settings (lib/windows-dumps.js) with stand-in registry results, and when See why says they're off.
//   node tests/test-windows-dumps.js

const { dirs } = require('./_setup');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const windowsDumps = require('../lib/windows-dumps');
const crashRecords = require('../lib/crash-records');
const { buildApp } = require('../server');

const standIn = path.join(dirs.root, 'localdumps.json');
const setRegistry = (value) => {
    fs.writeFileSync(standIn, JSON.stringify(value));
    process.env.MODREWIND_LOCALDUMPS_FILE = standIn;
};
const usual = dirs.crashDumps;
const custom = path.join(dirs.root, 'MyDumps');
process.env.MODREWIND_TEST_DUMPS = custom;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('no LocalDumps key: off; a key that is not known says nothing', async () => {
    assert.strictEqual(windowsDumps.settingsFor({ exists: false }).on, false);
    assert.strictEqual(windowsDumps.settingsFor(null), null);
    assert.strictEqual(await windowsDumps.read(), null); // MODREWIND_NO_REGISTRY
});

test('the key counts as on, with only other programs under it too', () => {
    assert.deepStrictEqual(windowsDumps.settingsFor({ exists: true, values: {}, apps: {} }), { on: true, folder: usual });
    assert.strictEqual(windowsDumps.settingsFor({ exists: true }).on, true);
});

test('the program\'s own values go over the ones for every program, one by one', () => {
    const reg = { exists: true, values: { DumpFolder: '%MODREWIND_TEST_DUMPS%', DumpCount: 0 }, apps: { 'skyrimse.exe': { DumpCount: 5 } } };
    assert.deepStrictEqual(windowsDumps.settingsFor(reg, 'SkyrimSE.exe'), { on: true, folder: custom });
    assert.strictEqual(windowsDumps.settingsFor(reg, 'SkyrimVR.exe').on, false); // a count of 0 keeps nothing
});

test('a folder with an unknown name or no full path falls back to the usual one', () => {
    for (const DumpFolder of ['%NO_SUCH_NAME_HERE%\\x', 'relative\\x']) {
        assert.strictEqual(windowsDumps.settingsFor({ exists: true, values: { DumpFolder } }).folder, usual);
    }
});

test('dumps are read from the usual folder and the one the settings name', async () => {
    fs.mkdirSync(custom, { recursive: true });
    fs.writeFileSync(path.join(usual, 'SkyrimSE.exe.11.dmp'), 'stand-in');
    fs.writeFileSync(path.join(custom, 'SkyrimSE.exe.22.dmp'), 'stand-in');
    setRegistry({ exists: true, values: {}, apps: { 'SkyrimSE.exe': { DumpFolder: '%MODREWIND_TEST_DUMPS%' } } });
    const found = (await crashRecords.allRecords()).filter((r) => r.source === 'windows-crash-data');
    assert.deepStrictEqual(found.map((r) => [r.pid, r.path]).sort((a, b) => a[0] - b[0]),
        [[11, path.join(usual, 'SkyrimSE.exe.11.dmp')], [22, path.join(custom, 'SkyrimSE.exe.22.dmp')]]);
});

test('See why says it only for a crash with no report and no dump, with dumps off', async () => {
    let left = { report: false, dump: false };
    const appState = require('../lib/app-state');
    const evidence = { crash: { sources: [], stacks: {}, error: null, time: Date.now() }, suspects: [], like: { crashes: [] }, other: {}, full: {} };
    // One crashed run, from a Windows crash event only.
    const start = Date.now() - 30 * 60 * 1000;
    fs.writeFileSync(dirs.events, JSON.stringify([{ id: 1000, time: new Date(start + 60000).toISOString(), exe: 'SkyrimSE.exe', pid: 900 }]));
    const at = (ms) => new Date(start + ms).toISOString();
    const lines = [{ seq: 1, t: at(0), event: 'run_started', schema: 1, plugin_version: '1.0.0', pid: 900, game_version: '1.6.1170.0', runtime: 'AE', game_path: 'C:\\Games\\Skyrim\\SkyrimSE.exe', heartbeat_s: 5 },
        { seq: 2, t: at(30000), event: 'main_menu', count: 1 }];
    const file = path.join(dirs.runs, 'run-1-pid900.jsonl');
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    fs.utimesSync(file, new Date(start + 30000), new Date(start + 30000));

    const http = buildApp({ evidenceFor: async () => ({ ...evidence, left }) }).listen(0, '127.0.0.1');
    await new Promise((r) => http.once('listening', r));
    try {
        const cur = await appState.refresh();
        const run = cur.view.runs.find((r) => r.seeWhy);
        assert.ok(run, 'the stand-in run has See why');
        const ask = async () => {
            const res = await fetch(`http://127.0.0.1:${http.address().port}/api/runs/${encodeURIComponent(run.id)}/see-why`);
            return (await res.json()).dumpsOff;
        };
        setRegistry({ exists: false });
        assert.deepStrictEqual(await ask(), { exe: 'SkyrimSE.exe' });
        left = { report: true, dump: false };
        assert.strictEqual(await ask(), null);
        left = { report: false, dump: true };
        assert.strictEqual(await ask(), null);
        left = { report: false, dump: false };
        setRegistry({ exists: true });
        assert.strictEqual(await ask(), null);
    } finally {
        http.close();
    }
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n${e.stack}`); }
    }
    console.log(failed ? `${failed} of ${tests.length} failed` : `all ${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
