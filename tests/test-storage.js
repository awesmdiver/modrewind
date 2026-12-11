'use strict';
// The database, the one-time move, the diary import and the damaged-database recovery. Stand-in folders only.

const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const dbs = require('../lib/db');
const backups = require('../lib/backups');
const diaries = require('../lib/diaries');
const storage = require('../lib/storage');
const runFiles = require('../lib/run-files');
const { move } = require('../lib/move');
const { dataPath, writeJsonAtomic, readJson, readJsonCached, appendText, readText } = require('../lib/data-dir');

let n = 0;
const fresh = (name) => { const d = path.join(dirs.root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const write = (root, rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const read = (f) => fs.readFileSync(f, 'utf8');

test('a store path goes to the database; anything else stays a file', () => {
    writeJsonAtomic(dataPath('marks.json'), { a: 1 });
    assert.ok(!fs.existsSync(dataPath('marks.json')));
    assert.deepStrictEqual(readJson(dataPath('marks.json'), null), { a: 1 });
    assert.deepStrictEqual(readJsonCached(dataPath('marks.json'), null), { a: 1 });
    writeJsonAtomic(dataPath('marks.json'), { a: 2 });
    assert.deepStrictEqual(readJsonCached(dataPath('marks.json'), null), { a: 2 });
    appendText(dataPath('history', 'skyrimse.jsonl'), 'one\n');
    appendText(dataPath('history', 'skyrimse.jsonl'), 'two\n');
    assert.strictEqual(readText(dataPath('history', 'skyrimse.jsonl')), 'one\ntwo\n');
    writeJsonAtomic(dataPath('settings.json'), { k: 1 });
    assert.ok(fs.existsSync(dataPath('settings.json')));
});

// What an older version left behind, plus things that are not ours.
function oldData() {
    const old = fresh('old');
    const ours = {
        'layout.json': '{"layout":1,"app":"1.0.0"}',
        'marks.json': '{"run-a":{"mark":"good"}}',
        'history/skyrimse.jsonl': '{"seq":1}\n{"seq":2}\n',
        'history/skyrimse.state.json': '{"lastSeq":2}',
        'freeze-clues/run-a.json': '{"x":1}',
        'evidence/dumps/SkyrimSE.exe.1.dmp-10-20.json': '{"ok":true}',
        'evidence/unwind/0000ABCD-1000.unwind': 'binary\u0000stuff',
        'deployments/data-123.json': '{"files":[]}',
        'logs/modrewind.log': 'hello\n',
    };
    const theirs = { 'notes.txt': 'mine', 'history/readme.md': 'mine', 'SkyrimSE.exe.1.dmp': 'a dump', 'run-clues.json': 'not json at all' };
    for (const [rel, text] of Object.entries({ ...ours, ...theirs, 'settings.json': '{"nexus":"x"}' })) write(old, rel, text);
    return { old, ours, theirs };
}

const left = (root, under = '') => fs.readdirSync(path.join(root, under), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? left(root, `${under}${e.name}/`) : [`${under}${e.name}`]));

function checkMoved(old, dir, ours, theirs) {
    for (const [rel, text] of Object.entries(ours)) {
        if (rel === 'layout.json') continue;
        const doc = require('../lib/data-dir').storeName(rel);
        assert.strictEqual(doc ? dbs.read(dir, doc) : read(path.join(dir, rel)), text, rel);
    }
    assert.deepStrictEqual(left(old).sort(), [...Object.keys(theirs), 'settings.json'].sort(), 'only what is not ours, or in doubt, stays');
    assert.strictEqual(read(path.join(dir, 'settings.json')), '{"nexus":"x"}');
}

test('the move stores, backs up, then removes only what ModRewind made', async () => {
    const { old, ours, theirs } = oldData();
    const dir = fresh('new');
    const said = [];
    await move(old, dir, { log: (l) => said.push(l) });
    checkMoved(old, dir, ours, theirs);
    assert.ok(backups.good(backups.list(dir)[0]));
    assert.ok(said.some((l) => l.includes('run-clues.json') && l.includes('left where it is')), said.join('\n'));
    await move(old, dir);
    checkMoved(old, dir, ours, theirs);
});

// A file where the backups folder goes: every backup fails.
const noBackups = (dir) => write(dir, 'backups', 'in the way');

test('a backup that fails keeps every old file, says why, and the start goes on', async () => {
    const { old, ours, theirs } = oldData();
    const dir = fresh('no-backup');
    noBackups(dir);
    const before = left(old).sort();
    const said = [];
    const r = await move(old, dir, { log: (l) => said.push(l) });
    assert.strictEqual(r.moved, 0);
    assert.deepStrictEqual(left(old).sort(), before);
    assert.ok(said.some((l) => l.includes("couldn't be backed up")), said.join('\n'));
    assert.strictEqual(dbs.read(dir, 'marks.json'), ours['marks.json'], 'ModRewind can still read it');
    fs.unlinkSync(path.join(dir, 'backups'));
    await move(old, dir);
    checkMoved(old, dir, ours, theirs);
    dbs.close(dir);
});

test('something that cannot be brought in stops the start, with the reason, and removes nothing', async (t) => {
    const { old } = oldData();
    const dir = fresh('full');
    const before = left(old).sort();
    t.mock.method(dbs, 'put', () => { throw Object.assign(new Error('database or disk is full'), { code: 'ERR_SQLITE_ERROR', errcode: 13 }); });
    const e = await move(old, dir).then(() => null, (x) => x);
    assert.match(e.message, /^couldn't bring in .*: database or disk is full$/);
    assert.strictEqual(storage.whyNot(e), 'full');
    assert.deepStrictEqual(left(old).sort(), before);
    assert.strictEqual(storage.whyNot(Object.assign(new Error('x'), { code: 'EPERM' })), 'refused');
    assert.strictEqual(storage.whyNot(new Error('x')), 'other');
    dbs.close(dir);
});

test('a stop anywhere in the move loses nothing, and running it again finishes it', async () => {
    for (const [where, after] of [['copied', 1], ['copied', 6], ['backed-up', 1], ['removed', 1], ['removed', 5]]) {
        const { old, ours, theirs } = oldData();
        const dir = fresh('cut');
        let seen = 0;
        await assert.rejects(move(old, dir, { step: (s) => { if (s === where && ++seen === after) throw new Error('power cut'); } }), /power cut/);
        // Every one of ours is still in its old place or safely in the new one.
        for (const [rel, text] of Object.entries(ours)) {
            if (rel === 'layout.json' || fs.existsSync(path.join(old, rel))) continue;
            const doc = require('../lib/data-dir').storeName(rel);
            assert.strictEqual(doc ? dbs.read(dir, doc) : read(path.join(dir, rel)), text, `${where} ${after}: ${rel}`);
        }
        await move(old, dir);
        checkMoved(old, dir, ours, theirs);
        dbs.close(dir);
    }
});

test('a hard stop while the move is writing leaves a whole database', () => {
    const { old, ours, theirs } = oldData();
    const dir = fresh('killed');
    const script = write(fresh('script'), 'stop.js', `
        const { move } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'move'))});
        let seen = 0;
        move(process.argv[2], process.argv[3], { step: () => { if (++seen === 4) process.kill(process.pid, 'SIGKILL'); } });
    `);
    const r = cp.spawnSync(process.execPath, [script, old, dir], { env: { ...process.env, MODREWIND_DATA_DIR: dir }, timeout: 60000 });
    assert.notStrictEqual(r.status, 0);
    assert.strictEqual(storage.repair(dir), null, 'the database is whole');
    return move(old, dir).then(() => checkMoved(old, dir, ours, theirs));
});

const diary = (pid, extra = '') => `{"t":"2026-01-01T10:00:00.000Z","event":"run_started","schema":1,"pid":${pid},"plugin_version":"1.3.0"}\n{"t":"2026-01-01T10:00:20.000Z","event":"main_menu"}\n${extra}`;
const QUIT = '{"t":"2026-01-01T10:05:00.000Z","event":"quit"}\n';
const age = (f) => { const t = new Date(Date.now() - 10 * 60000); fs.utimesSync(f, t, t); return f; };

test('a diary is stored first and removed only when its game has ended and a backup holds it', async () => {
    const folder = fresh('runs');
    const done = age(write(folder, 'run-a-pid1.jsonl', diary(1)));
    const going = age(write(folder, 'run-b-pid2.jsonl', diary(2)));
    const justWritten = write(folder, 'run-c-pid3.jsonl', diary(3));
    const unreadable = age(write(folder, 'run-d-pid4.jsonl', 'garbage\n'));
    const notes = age(write(folder, 'notes.txt', 'mine'));
    const gone = async (pid) => pid !== 2;
    const before = runFiles.readRuns([folder]).map((r) => r.id).sort();

    await diaries.sweep([folder], { remove: false, gone });
    assert.ok(fs.existsSync(done), 'a copy run from the source removes nothing');

    await assert.rejects(diaries.sweep([folder], { remove: true, gone, step: (s) => { if (s === 'backed-up') throw new Error('power cut'); } }), /power cut/);
    assert.ok(fs.existsSync(done));
    const r = await diaries.sweep([folder], { remove: true, gone });
    assert.deepStrictEqual(r, { imported: 0, removed: 1 });
    assert.ok(!fs.existsSync(done));
    for (const f of [going, justWritten, unreadable, notes]) assert.ok(fs.existsSync(f), f);
    assert.deepStrictEqual(runFiles.readRuns([folder]).map((x) => x.id).sort(), before, 'the run still shows');
    assert.strictEqual(diaries.stored([folder]).length, 1, 'stored once');
});

test('a diary that changed after it was stored is kept', async () => {
    const folder = fresh('runs');
    const f = age(write(folder, 'run-e-pid5.jsonl', diary(5)));
    const gone = async () => true;
    await diaries.sweep([folder], { remove: false, gone });
    fs.appendFileSync(f, QUIT);
    const said = [];
    await diaries.sweep([folder], { remove: true, gone, log: (l) => said.push(l), now: Date.now() });
    assert.ok(fs.existsSync(f), 'just written: left');
    age(f);
    await diaries.sweep([folder], { remove: true, gone });
    assert.ok(!fs.existsSync(f), 'the newer text was stored, then removed');
    assert.strictEqual(diaries.body(diaries.stored([folder])[0].id).text, diary(5, QUIT));
});

test('a damaged database is set aside and the newest good backup restored', async () => {
    const dir = fresh('damaged');
    dbs.put(dir, 'marks.json', '{"kept":1}');
    await backups.make(dir);
    dbs.close(dir);
    fs.writeFileSync(dbs.fileIn(dir), Buffer.alloc(8192, 7));
    const r = storage.repair(dir);
    assert.ok(r.at && r.kept);
    assert.ok(fs.existsSync(path.join(r.kept, dbs.FILE)), 'the damaged file is kept');
    assert.strictEqual(dbs.read(dir, 'marks.json'), '{"kept":1}');
});

test('a database from a newer ModRewind is not written to', () => {
    const dir = fresh('newer');
    const db = dbs.get(dir);
    db.exec(`PRAGMA user_version = ${dbs.SCHEMA + 1}`);
    dbs.close(dir);
    const before = fs.readFileSync(dbs.fileIn(dir));
    assert.throws(() => dbs.put(dir, 'marks.json', '{}'), dbs.NewerDatabase);
    assert.ok(fs.readFileSync(dbs.fileIn(dir)).equals(before));
});
