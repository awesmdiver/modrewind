'use strict';
// Walking crash data all the way down: the real dump reader on a stand-in game's own small dump (skipped when
// npm run build:helper has not built them), with the game's file swapped for another build as a runtime swapper does;
// and what the full walk is used for (known game functions; hooks are test-pass-along.js's).

const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const dumpReader = require('../lib/evidence/dump-reader');

const READER = path.join(__dirname, '..', 'helper', 'bin', 'modrewind-dump-reader.exe');
const STAND_IN = path.join(__dirname, '..', 'helper', 'build', 'Release', 'modrewind-dump-stand-in.exe');
const skip = !(fs.existsSync(READER) && fs.existsSync(STAND_IN)) && 'npm run build:helper has not built the reader and the stand-in';

// The stand-in under the game's name, faulted and still running: { exe, dump, child }.
async function crashedGame(name) {
    const dir = fs.mkdtempSync(path.join(dirs.root, `${name}-`));
    const exe = path.join(dir, 'SkyrimVR.exe');
    const dump = path.join(dir, `${name}.dmp`);
    fs.copyFileSync(STAND_IN, exe);
    const child = cp.spawn(exe, [dump], { stdio: ['pipe', 'pipe', 'ignore'] });
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { child.kill(); reject(new Error('the stand-in never got ready')); }, 10000);
        child.stdout.on('data', (d) => { if (String(d).includes('ready')) { clearTimeout(timer); resolve(); } });
    });
    return { exe, dump, child };
}
const closed = (child) => new Promise((resolve) => { child.on('exit', resolve); child.stdin.end(); });
// What a swapper does once the game has closed: another build lies under the game's name.
const swap = (exe) => fs.copyFileSync(READER, exe);
const inGame = (out) => out.walk.filter((f) => f.module === 'SkyrimVR.exe').length;

test('a swapped game file stops the walk; the tables kept while it ran take it all the way down', { skip, timeout: 60000 }, async () => {
    const g = await crashedGame('live');
    const kept = await dumpReader.keep(g.child.pid);
    assert.ok(kept.ok && kept.added > 1, JSON.stringify(kept));
    await closed(g.child);
    swap(g.exe);
    const tables = fs.readdirSync(dumpReader.tablesDir());
    assert.ok(tables.every((n) => /^[0-9A-F]{8}-[0-9A-F]+\.unwind$/.test(n)), tables.join());

    const bare = path.join(dirs.root, 'no-tables');
    const without = JSON.parse(cp.execFileSync(READER, [g.dump, '--tables', bare]).toString());
    assert.deepStrictEqual(without.missing.map((m) => m.name), ['SkyrimVR.exe']);

    const out = await dumpReader.read(g.dump);
    assert.deepStrictEqual(out.missing, []);
    assert.ok(inGame(out) >= 5, `Fault, Third, Second, First and main: ${JSON.stringify(out.walk)}`);
    assert.ok(out.walk.some((f) => /^kernel32/i.test(f.module || '')), 'to where the thread began');
    assert.ok(inGame(without) < inGame(out));

    // The stand-in's second thread waits inside the same functions: counted, and never mixed with searched finds.
    const together = out.threads.inGame.filter((t) => t.walked === 1);
    assert.ok(together.length >= 3, JSON.stringify(out.threads));
    assert.ok(together.every((t) => t.scanned === 0 && t.with['SkyrimVR.exe'] === 1));

    // Kept tables hold no code.
    const game = out.modules.find((m) => m.name === 'SkyrimVR.exe');
    const code = fs.readFileSync(STAND_IN).subarray(0x400, 0x440);
    assert.ok(!fs.readFileSync(dumpReader.tableFile(game)).includes(code));
});

test('a dump read before the tables were there is read again once they are', { skip, timeout: 60000 }, async () => {
    fs.rmSync(dumpReader.tablesDir(), { recursive: true, force: true });
    const g = await crashedGame('late');
    await closed(g.child);
    const backup = path.join(dirs.root, 'elsewhere.exe');
    fs.copyFileSync(g.exe, backup);
    swap(g.exe);
    const first = await dumpReader.read(g.dump);
    assert.deepStrictEqual(first.missing.map((m) => m.name), ['SkyrimVR.exe']);
    fs.mkdirSync(dumpReader.tablesDir(), { recursive: true });
    cp.execFileSync(READER, ['--keep', backup, '--tables', dumpReader.tablesDir()]);
    const again = await dumpReader.read(g.dump);
    assert.deepStrictEqual(again.missing, []);
    assert.ok(inGame(again) > inGame(first));
});

test('a copy of the game lying beside it is used when its build matches', { skip, timeout: 60000 }, async () => {
    fs.rmSync(dumpReader.tablesDir(), { recursive: true, force: true });
    const g = await crashedGame('copy');
    await closed(g.child);
    fs.mkdirSync(path.join(path.dirname(g.exe), 'backup'));
    fs.copyFileSync(g.exe, path.join(path.dirname(g.exe), 'backup', 'SkyrimVR_old.exe'));
    swap(g.exe);
    const out = await dumpReader.read(g.dump);
    assert.deepStrictEqual(out.missing, []);
    assert.ok(inGame(out) >= 5);
});

test('a running game is looked at when first seen and once more, never again', async () => {
    const before = process.env.MODREWIND_DUMP_READER;
    process.env.MODREWIND_DUMP_READER = process.execPath; // any file that is there
    try {
        const asked = [];
        const keeper = async (pid) => { asked.push(pid); return { ok: true }; };
        const runs = [{ id: 'live', pid: 77, judgement: { result: 'running' } }];
        for (const now of [0, 5000, 100000, 105000, 900000]) await dumpReader.watch(runs, { now, keeper });
        assert.deepStrictEqual(asked, [77, 77]);
    } finally {
        if (before === undefined) delete process.env.MODREWIND_DUMP_READER;
        else process.env.MODREWIND_DUMP_READER = before;
    }
});
