'use strict';
// The undo carried out against a stand-in Vortex Bridge (tests/fake-vortex.js): one full undo, one stopped partway
// and finished, one cut off by a restart and finished, and one stopped by the fetch-first check. Never the real Vortex.
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

delete process.env.NEXUS_API_KEY;
process.env.MODREWIND_NEXUS_URL = 'http://127.0.0.1:1';
process.env.MODREWIND_GAME_RUNNING = '0';

const historyStore = require('../lib/history-store');
const undo = require('../lib/undo');
const runner = require('../lib/undo/runner');
const journal = require('../lib/undo/journal');
const plans = require('../lib/undo/plan');
const timeline = require('../lib/timeline');
const { startFakeVortex } = require('./fake-vortex');
const { story, vortexNow } = require('./fixtures/undo-story');

Object.assign(runner.timing, { shortLookMs: 300, lookMs: [20], lookForMs: 300, pollMs: 10, pollMaxMs: 50, verifyWaitMs: 5 });

const goodView = { lastGoodRunId: 'good', runs: [{ id: 'good', stateSeq: 1, start: Date.parse('2026-11-21T18:05:00Z'), end: Date.parse('2026-11-21T18:20:00Z') }] };
let n = 0;

// A fresh data folder, Vortex and Bridge for each test.
async function setup(opts) {
    n += 1;
    process.env.MODREWIND_DATA_DIR = path.join(dirs.root, `run-${n}`, 'data');
    fs.mkdirSync(process.env.MODREWIND_DATA_DIR, { recursive: true });
    const s = story();
    const fake = await startFakeVortex({ vortex: vortexNow(path.join(dirs.root, `run-${n}`), opts), entries: s.entries, picture: s.picture });
    process.env.MODREWIND_BRIDGE_URL = fake.url;
    const sync = () => historyStore.sync({ wantPicture: true });
    await sync();
    return { fake, sync, v: fake.vortex };
}

async function waitDone() {
    for (let i = 0; i < 500 && runner.isRunning(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(runner.isRunning(), false, 'the undo ended');
    await new Promise((r) => setTimeout(r, 20)); // its bookkeeping (onDone) runs as it ends
}

const posts = (fake) => fake.calls.filter((c) => c.key.startsWith('POST'));

function assertBackToGood(v) {
    assert.deepStrictEqual(Object.keys(v.mods).sort(), ['alpha', 'bravo', 'delta', 'echo']);
    assert.strictEqual(v.mods.alpha.archiveId, 'dl-alpha-200');
    assert.strictEqual(v.mods.alpha.attributes.version, '2.0.0');
    assert.strictEqual(v.mods.echo.attributes.version, '0.10.0');
    assert.strictEqual(v.mods.delta.attributes.version, '0.4.2');
    assert.deepStrictEqual(v.mods.delta.attributes.installerChoices, { type: 'fomod', options: [{ name: 'Main', groups: [] }] });
    assert.deepStrictEqual(v.mods.delta.rules, [{ type: 'after', reference: { id: 'alpha' } }]);
    assert.deepStrictEqual(Object.keys(v.profiles.default.enabled).sort(), ['alpha', 'bravo', 'delta', 'echo']);
    assert.deepStrictEqual(v.plugins.map((p) => [p.name, p.enabled]), [['Alpha.esp', true], ['Bravo.esp', true]]);
}

test('run: a full undo back to the last good run', async () => {
    const { fake, sync, v } = await setup();
    try {
        const r = undo.plan({ to: 'good' }, goodView);
        assert.strictEqual(r.plan.title, 'Undo 7 changes?');
        assert.strictEqual(r.plan.button, 'Undo 7 changes');
        const st = await undo.start(r.plan.id, { sync });
        assert.strictEqual(st.started, true);
        await waitDone();
        assertBackToGood(v);
        assert.strictEqual(v.deployCount, 1, 'deployed once');
        assert.strictEqual(fake.count('POST /mods/install-archive'), 3, 'each install sent once');
        const last = undo.status().last;
        assert.strictEqual(last.state, 'done');
        assert.deepStrictEqual([last.done, last.total], [7, 7]);

        // The history: the undo is its own header, its changes are not rows, the undone rows say so.
        const entries = historyStore.readEntries('skyrimse');
        assert.ok(last.endSeq > 10, 'the changes the undo made are in the history');
        const view = timeline.build({ entries, picture: historyStore.readPicture('skyrimse'), runs: [], undos: undo.records(entries.length) });
        const head = view.runs.find((x) => x.type === 'undo');
        assert.strictEqual(head.label, '7 changes undone');
        assert.strictEqual(head.line, 'Back to your last good run. Start Skyrim to check how it runs.');
        const rows = [...view.pending, ...head.rows].flatMap((x) => (x.type === 'batch' ? x.rows : [x]));
        assert.ok(rows.every((x) => x.seq <= 10), "the undo's own changes are not shown as rows");
        const charlie = rows.find((x) => x.seq === 4);
        assert.strictEqual(charlie.what, 'Undone');
        assert.strictEqual(charlie.detail, 'Original change: installed 1.0');
        assert.strictEqual(charlie.undoable, false);

        // Nothing left to undo now.
        const again = undo.plan({ to: 'good' }, goodView);
        assert.ok(again.nothing, 'nothing to undo after the undo: ' + JSON.stringify(again.plan && again.plan.lines));
    } finally { await fake.close(); }
});

test('run: an undo that stops partway says how far it got, then finishes', async () => {
    const { fake, sync, v } = await setup();
    try {
        const r = undo.plan({ to: 'good' }, goodView);
        fake.failNext('POST /mods/install-archive', { status: 500, body: { error: 'The installer failed.' } });
        await undo.start(r.plan.id, { sync });
        await waitDone();
        const last = undo.status().last;
        assert.strictEqual(last.state, 'stopped');
        assert.strictEqual(last.line, "Alpha Shaders 2.0.0 couldn't be installed: Vortex refused it.");
        assert.deepStrictEqual([last.done, last.total], [1, 7]);
        assert.deepStrictEqual(last.left.map((l) => l.name), ['Alpha Shaders', 'Bravo Camera', 'Delta Pipeline 0.4.2', 'Echo Weaver', 'Bravo.esp', 'Load order']);
        const head = timeline.undoHeader(undo.records(0)[0]);
        assert.deepStrictEqual([head.label, head.line, head.canFinish], ['Undo stopped', '1 of 7 changes undone', true]);

        const removed = (id) => posts(fake).filter((c) => c.key.startsWith('POST /mods/remove') && c.body.modIds.includes(id)).length;
        const before = { charlie: removed('charlie'), alpha: removed('alpha') };
        const f = await undo.finish(last.id, { sync });
        assert.strictEqual(f.started, true);
        await waitDone();
        assert.strictEqual(undo.status().last.state, 'done');
        assertBackToGood(v);
        assert.deepStrictEqual({ charlie: removed('charlie'), alpha: removed('alpha') }, before, 'nothing removed twice');
    } finally { await fake.close(); }
});

test('run: an undo cut off by a restart is shown as cut off, then finished without repeating a step', async () => {
    const { fake, sync, v } = await setup();
    try {
        // The undo got as far as removing Charlie Presets, and ModRewind closed before writing that down.
        const { entries, picture } = { entries: historyStore.readEntries('skyrimse'), picture: historyStore.readPicture('skyrimse') };
        const p = plans.toGoodRun({ entries, picture, goodSeq: 1 });
        const j = journal.create(p);
        j.state = 'running';
        j.found = { s2: { archiveId: 'dl-alpha-200' }, s3: { archiveId: 'dl-echo-010' }, s4: { archiveId: 'dl-delta-042' } };
        journal.markStep(j, 's1', 'running');
        delete v.mods.charlie;
        delete v.profiles.default.enabled.charlie;

        const rec = undo.records(10)[0];
        assert.strictEqual(rec.state, 'cutOff');
        assert.strictEqual(rec.line, 'The undo was cut off before it finished (ModRewind or Vortex closed).');
        assert.strictEqual(timeline.undoHeader(rec).canFinish, true);

        const f = await undo.finish(j.id, { sync });
        assert.strictEqual(f.started, true);
        await waitDone();
        assert.strictEqual(undo.status().last.state, 'done');
        assertBackToGood(v);
        assert.ok(!posts(fake).some((c) => c.key === 'POST /mods/remove' && c.body.modIds.includes('charlie')), 'Charlie Presets was already gone: not removed again');
    } finally { await fake.close(); }
});

test('run: an archive that cannot be fetched stops the undo before any change', async () => {
    const { fake, sync } = await setup({ leaveOut: ['dl-echo-010'] });
    try {
        const r = undo.plan({ to: 'good' }, goodView);
        await undo.start(r.plan.id, { sync });
        await waitDone();
        const last = undo.status().last;
        assert.strictEqual(last.state, 'abandoned');
        assert.strictEqual(last.line, "Echo Weaver 0.10.0 couldn't be downloaded: it's no longer in your downloads. Download it from its Nexus page with Vortex, then try again.");
        assert.strictEqual(posts(fake).length, 0, 'no changes were undone');
        assert.deepStrictEqual(undo.records(10), [], 'an undo that changed nothing is not in the history');
    } finally { await fake.close(); }
});

test('run: Skyrim running, or Vortex busy, stops it before anything with one line', async () => {
    const { fake, sync, v } = await setup();
    try {
        const r = undo.plan({ to: 'good' }, goodView);
        process.env.MODREWIND_GAME_RUNNING = '1';
        const a = await undo.start(r.plan.id, { sync });
        assert.deepStrictEqual(a.blocked, { kind: 'skyrim', line: "Mods can't be changed while Skyrim is running." });
        process.env.MODREWIND_GAME_RUNNING = '0';
        v.dialogs = [{ id: 'q' }];
        const b = await undo.start(r.plan.id, { sync });
        assert.deepStrictEqual(b.blocked, { kind: 'vortex-busy', line: 'Vortex is waiting for you to answer a question. Answer it in Vortex, then try again.' });
        assert.strictEqual(posts(fake).length, 0);
    } finally { process.env.MODREWIND_GAME_RUNNING = '0'; await fake.close(); }
});
