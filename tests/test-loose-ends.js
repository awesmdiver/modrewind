'use strict';
// Undo and Turn off, five loose ends: what the player changed between two goes at an undo; a version edited with the
// same file; a history that starts again; Vortex not answering as a change ends; finishing while Vortex has the other
// game open. Against the stand-in Vortex only (tests/fake-vortex.js), never the real one.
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
const turnOff = require('../lib/turn-off');
const timeline = require('../lib/timeline');
const { startFakeVortex } = require('./fake-vortex');
const { story, vortexNow } = require('./fixtures/undo-story');

Object.assign(runner.timing, { shortLookMs: 300, lookMs: [20], lookForMs: 300, pollMs: 10, pollMaxMs: 50, verifyWaitMs: 5 });

const goodView = { lastGoodRunId: 'good', runs: [{ id: 'good', stateSeq: 1, start: Date.parse('2026-11-21T18:05:00Z'), end: Date.parse('2026-11-21T18:20:00Z') }] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let n = 0;
async function setup(change) {
    n += 1;
    process.env.MODREWIND_DATA_DIR = path.join(dirs.root, `loose-${n}`, 'data');
    fs.mkdirSync(process.env.MODREWIND_DATA_DIR, { recursive: true });
    const s = story();
    const v = vortexNow(path.join(dirs.root, `loose-${n}`));
    if (change) change(s, v);
    const fake = await startFakeVortex({ vortex: v, entries: s.entries, picture: s.picture });
    process.env.MODREWIND_BRIDGE_URL = fake.url;
    const sync = () => historyStore.sync({ wantPicture: true });
    await sync();
    return { fake, sync, v, s };
}

async function waitUndo() {
    for (let i = 0; i < 500 && runner.isRunning(); i++) await sleep(10);
    assert.strictEqual(runner.isRunning(), false, 'the undo ended');
    await sleep(20);
}

// A change the player makes in Vortex, as the Bridge's recorder would write it.
function playerChange(fake, kind, fields) {
    const seq = fake.entries[fake.entries.length - 1].seq + 1;
    fake.entries.push({ seq, time: new Date().toISOString(), game: 'skyrimse', profileId: 'default', profileName: 'Default', modId: null, modName: null, kind, before: null, after: null, source: 'unknown', batch: null, ...fields });
    return seq;
}

const view = () => timeline.build({ entries: historyStore.readEntries('skyrimse'), picture: historyStore.readPicture('skyrimse'), runs: [], undos: undo.records(), turnOffs: turnOff.shown() });
const shownSeqs = () => {
    const v = view();
    return [...v.pending, ...v.runs.flatMap((x) => x.rows)].flatMap((r) => (r.type === 'batch' ? r.rows : [r])).flatMap((r) => r.seqs || [r.seq]);
};

test('finishing a stopped undo leaves what the player changed in between in the history', async () => {
    const { fake, sync } = await setup();
    try {
        const r = undo.plan({ to: 'good' }, goodView);
        fake.failNext('POST /mods/install-archive', { status: 500, body: { error: 'The installer failed.' } });
        await undo.start(r.plan.id, { sync });
        await waitUndo();
        const id = undo.status().last.id;
        await sleep(20);
        const mine = playerChange(fake, 'enabled', { modId: 'zulu', modName: 'Zulu Extra', before: { enabled: false }, after: { enabled: true } });
        await sync();
        assert.ok(shownSeqs().includes(mine));

        await undo.finish(id, { sync });
        await waitUndo();
        assert.strictEqual(undo.status().last.state, 'done');
        assert.ok(shownSeqs().includes(mine), "still the player's own after the finish");
        const spans = undo.records()[0].spans;
        assert.strictEqual(spans.length, 2);
        assert.ok(spans[1].endSeq > mine, "the finish's own changes have their own stretch");
        assert.deepStrictEqual(shownSeqs().filter((s) => s > mine), [], 'and are not rows');
    } finally { await fake.close(); }
});

test('an undo cut off long ago does not take the changes made since', async () => {
    const { fake, sync } = await setup();
    try {
        const p = plans.toGoodRun({ entries: historyStore.readEntries('skyrimse'), picture: historyStore.readPicture('skyrimse'), goodSeq: 1 });
        const j = journal.create({ ...p, game: 'skyrimse' }, { now: Date.now() - 60 * 60 * 1000 });
        j.state = 'running';
        journal.save(j);
        const mine = playerChange(fake, 'enabled', { modId: 'zulu', modName: 'Zulu Extra', before: { enabled: false }, after: { enabled: true } });
        await sync();
        assert.ok(shownSeqs().includes(mine));
    } finally { await fake.close(); }
});

test('a version edited with the same file goes back through the version itself, with no reinstall', async () => {
    const { fake, sync, v, s } = await setup((st, vortex) => {
        const last = st.entries[st.entries.length - 1].seq;
        const rec = { archiveId: 'dl-bravo-15', archiveName: 'Bravo Camera 1.5.zip', fileId: 15, installerChoices: null };
        st.entries.push({ seq: last + 1, time: st.at(40), game: 'skyrimse', profileId: 'default', profileName: 'Default', modId: 'bravo', modName: 'Bravo Camera', kind: 'updated', before: { ...rec, version: '1.5' }, after: { ...rec, version: '9.9' }, source: 'unknown', batch: null });
        vortex.mods.bravo.attributes.version = '9.9';
    });
    try {
        const r = undo.plan({ seq: s.entries[s.entries.length - 1].seq });
        assert.deepStrictEqual(r.plan.lines, [{ name: 'Bravo Camera', action: 'back to 1.5' }]);
        await undo.start(r.plan.id, { sync });
        await waitUndo();
        assert.strictEqual(undo.status().last.state, 'done');
        assert.strictEqual(v.mods.bravo.attributes.version, '1.5');
        assert.deepStrictEqual(fake.calls.filter((c) => c.key.startsWith('POST')).map((c) => c.key), ['POST /mods/set-attributes']);
    } finally { await fake.close(); }
});

test('a version that will not go back stops the undo', async () => {
    const { fake, sync, s } = await setup((st, vortex) => {
        const rec = { archiveId: 'dl-bravo-15', archiveName: 'Bravo Camera 1.5.zip', fileId: 15, installerChoices: null };
        st.entries.push({ seq: 11, time: st.at(40), game: 'skyrimse', profileId: 'default', profileName: 'Default', modId: 'bravo', modName: 'Bravo Camera', kind: 'updated', before: { ...rec, version: '1.5' }, after: { ...rec, version: '9.9' }, source: 'unknown', batch: null });
        vortex.mods.bravo.attributes.version = '9.9';
    });
    try {
        const r = undo.plan({ seq: s.entries[s.entries.length - 1].seq });
        fake.failNext('POST /mods/set-attributes', { status: 500, body: { error: 'no' } });
        await undo.start(r.plan.id, { sync });
        await waitUndo();
        assert.deepStrictEqual([undo.status().last.state, undo.status().last.line], ['stopped', "Bravo Camera couldn't go back to 1.5."]);
    } finally { await fake.close(); }
});

test('after the history starts again, older records hide nothing and mark nothing', async () => {
    const { fake, sync } = await setup();
    try {
        const r = await turnOff.start({ runId: 'run-1', mods: [{ id: 'echo', name: 'Echo Weaver' }] }, { sync, wait: true });
        assert.strictEqual(turnOff.load(r.id).game, 'skyrimse');
        const p = undo.plan({ seq: 3 });
        await undo.start(p.plan.id, { sync });
        await waitUndo();
        await sleep(20);

        // The Bridge's file is deleted: its numbers start again from 1.
        fake.entries.splice(0, fake.entries.length);
        const at = new Date(Date.now() + 5000).toISOString();
        for (let seq = 1; seq <= 6; seq++) {
            fake.entries.push({ seq, time: at, game: 'skyrimse', profileId: 'default', profileName: 'Default', modId: `new-${seq}`, modName: `New ${seq}`, kind: 'enabled', before: { enabled: false }, after: { enabled: true }, source: 'unknown', batch: null });
        }
        assert.strictEqual((await sync()).restarted, true);

        assert.deepStrictEqual(shownSeqs().sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
        const rec = undo.records()[0];
        assert.deepStrictEqual([rec.spans, rec.undone], [[], []]);
        assert.strictEqual(turnOff.shown()[0].fromSeq, null);
        assert.ok(Number.isInteger(turnOff.list()[0].fromSeq), 'the saved record keeps its numbers');
    } finally { await fake.close(); }
});

test('entries Vortex made before a change ended are its own, even when read only later', async () => {
    const { fake, sync } = await setup();
    try {
        // Vortex answers the changes, but not the read of the history as the Turn off ends.
        let ending = false;
        const r = await turnOff.start({ runId: 'run-1', mods: [{ id: 'echo', name: 'Echo Weaver' }] }, { sync: async () => { if (!ending) { ending = true; return sync(); } return null; }, wait: true });
        const rec = turnOff.load(r.id);
        assert.strictEqual(rec.endSeq, rec.fromSeq, 'nothing of its own was read as it ended');
        await sync();
        const own = fake.entries[fake.entries.length - 1];
        assert.strictEqual(own.kind, 'disabled');
        assert.strictEqual(timeline.belongsToTurnOff(own, rec), true);
        await sleep(20);
        const mine = { ...own, seq: own.seq + 1, time: new Date(rec.endBy + 1).toISOString() };
        assert.strictEqual(timeline.belongsToTurnOff(mine, rec), false, "what the player does after stays theirs");
    } finally { await fake.close(); }
});

test('Vortex not answering as an undo ends: a change landing just after is still the undo\'s', async () => {
    const { fake, sync } = await setup();
    try {
        const r = undo.plan({ to: 'good' }, goodView);
        // Vortex is gone as the undo ends: for the history read and the "are you there" after it.
        const gone = async () => { await fake.close(); };
        await undo.start(r.plan.id, { sync: gone });
        await waitUndo();
        const rec = undo.records()[0];
        const span = rec.spans[0];
        assert.ok(span.endBy >= span.finishedAt + 60000);
    } finally { await fake.close().catch(() => {}); }
});

test('finishing while Vortex has the other game open is refused, for an undo and a Turn off', async () => {
    const { fake, sync, v } = await setup();
    const other = await startFakeVortex({ vortex: v, entries: [], gameId: 'skyrimvr' });
    try {
        const r = undo.plan({ to: 'good' }, goodView);
        fake.failNext('POST /mods/install-archive', { status: 500, body: { error: 'The installer failed.' } });
        await undo.start(r.plan.id, { sync });
        await waitUndo();
        const id = undo.status().last.id;
        const alpha = v.mods.alpha;
        delete v.mods.alpha;
        const off = await turnOff.start({ runId: 'run-1', mods: [{ id: 'echo', name: 'Echo Weaver' }, { id: 'alpha', name: 'Alpha Shaders' }] }, { sync, wait: true });
        v.mods.alpha = alpha;
        assert.strictEqual(turnOff.load(off.id).state, 'partial');

        process.env.MODREWIND_BRIDGE_URL = other.url;
        const blocked = { kind: 'other-game', line: 'This was started in Skyrim Special Edition. Switch Vortex to that game, then try again.' };
        assert.deepStrictEqual(await undo.finish(id, { sync }), { blocked });
        assert.deepStrictEqual(await turnOff.retryDeploy(off.id, { sync }), { blocked });
        assert.deepStrictEqual(other.calls.filter((c) => c.key.startsWith('POST')), [], 'nothing was sent to the other game');
    } finally { await fake.close(); await other.close(); }
});
