'use strict';
// Undo and Turn off interrupted: ModRewind closed partway, a switch that fails, a second press, a deploy that dies, a
// history that starts again. Against stand-ins only (tests/fake-vortex.js and a stand-in Nexus), never the real ones.
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');

delete process.env.NEXUS_API_KEY;
process.env.MODREWIND_NEXUS_URL = 'http://127.0.0.1:1';
process.env.MODREWIND_GAME_RUNNING = '0';

const appState = require('../lib/app-state');
const historyStore = require('../lib/history-store');
const undo = require('../lib/undo');
const runner = require('../lib/undo/runner');
const journal = require('../lib/undo/journal');
const nexus = require('../lib/undo/nexus');
const turnOff = require('../lib/turn-off');
const timeline = require('../lib/timeline');
const { startFakeVortex } = require('./fake-vortex');
const { story, vortexNow } = require('./fixtures/undo-story');
const { writeJsonAtomic, appendText } = require('../lib/data-dir');

Object.assign(runner.timing, { shortLookMs: 300, lookMs: [20], lookForMs: 300, pollMs: 10, pollMaxMs: 50, verifyWaitMs: 5, deployIdleMs: 80 });

let n = 0;
async function setup(change) {
    n += 1;
    process.env.MODREWIND_DATA_DIR = path.join(dirs.root, `int-${n}`, 'data');
    fs.mkdirSync(process.env.MODREWIND_DATA_DIR, { recursive: true });
    const s = story();
    const v = vortexNow(path.join(dirs.root, `int-${n}`));
    if (change) change(s, v);
    const fake = await startFakeVortex({ vortex: v, entries: s.entries, picture: s.picture });
    process.env.MODREWIND_BRIDGE_URL = fake.url;
    const sync = () => historyStore.sync({ wantPicture: true });
    await sync();
    return { fake, sync, v, s };
}

async function waitUndo() {
    for (let i = 0; i < 500 && runner.isRunning(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(runner.isRunning(), false, 'the undo ended');
    await new Promise((r) => setTimeout(r, 20));
}

const MODS = [{ id: 'echo', name: 'Echo Weaver' }, { id: 'alpha', name: 'Alpha Shaders' }];
const rowsNow = () => {
    const view = timeline.build({ entries: historyStore.readEntries('skyrimse'), picture: historyStore.readPicture('skyrimse'), runs: [], undos: undo.records(), turnOffs: turnOff.list() });
    return [...view.pending, ...view.runs.flatMap((x) => x.rows)].flatMap((r) => (r.type === 'batch' ? r.rows : [r]));
};

test('refresh asked for during a refresh gets one more look, shared', async () => {
    const { fake } = await setup();
    try {
        const before = fake.count('GET /history/info');
        const first = appState.refresh({});
        const second = appState.refresh({});
        const third = appState.refresh({});
        assert.notStrictEqual(second, first);
        assert.strictEqual(third, second, 'one follow-up for everyone waiting');
        assert.strictEqual(appState.join({}), first, 'the timer only joins');
        await Promise.all([first, second]);
        assert.strictEqual(fake.count('GET /history/info') - before, 2);
    } finally { await fake.close(); }
});

test('turn off cut off by ModRewind closing: Partial, later changes stay the player\'s, and it can be finished', async () => {
    const { fake, sync, v } = await setup();
    try {
        const startedAt = Date.now() - 60 * 60 * 1000;
        writeJsonAtomic(path.join(process.env.MODREWIND_DATA_DIR, 'turn-offs.json'), [{
            id: 'turnoff-1111111111111-abcdef', runId: 'run-1', mods: MODS, manager: 'vortex', profileId: 'default', action: 'off',
            state: 'running', startedAt, finishedAt: null, fromSeq: 10, endSeq: null, line: null, switched: [], unfinished: true, at: startedAt,
        }]);
        const rec = turnOff.list()[0];
        assert.deepStrictEqual([rec.state, rec.unfinished, rec.line], ['partial', true, 'ModRewind closed before it finished.']);
        const later = { seq: 11, time: new Date().toISOString(), kind: 'pluginDisabled', plugin: 'Alpha.esp' };
        assert.strictEqual(timeline.belongsToTurnOff(later, rec), false, "an hour later is the player's own change");
        assert.strictEqual(timeline.belongsToTurnOff({ ...later, time: new Date(startedAt + 1000).toISOString() }, rec), true);
        assert.strictEqual((await turnOff.settlePartial(rec)).state, 'partial', 'never done while switches are left');

        const r = await turnOff.retryDeploy(rec.id, { sync, wait: true });
        assert.strictEqual(r.started, true);
        assert.strictEqual(turnOff.load(rec.id).state, 'done');
        assert.strictEqual(v.profiles.default.enabled.echo, undefined);
        assert.strictEqual(v.profiles.default.enabled.alpha, undefined);
        assert.strictEqual(v.deployCount, 1);
        const mine = rowsNow().filter((x) => x.fold === 'turnOff');
        assert.deepStrictEqual(mine.map((x) => x.name), ['Echo Weaver and 1 mod'], "the finish's changes are in the same row");
    } finally { await fake.close(); }
});

test('turn off: the second mod fails: Partial, then Finish, then one Undo for both', async () => {
    const { fake, sync, v } = await setup();
    try {
        const alpha = v.mods.alpha;
        delete v.mods.alpha;
        const r = await turnOff.start({ runId: 'run-1', mods: MODS }, { sync, wait: true });
        let rec = turnOff.load(r.id);
        assert.deepStrictEqual([rec.state, rec.unfinished, rec.switched, rec.line], ['partial', true, ['echo'], "Alpha Shaders couldn't be disabled in Vortex."]);
        assert.strictEqual(v.deployCount, 0, 'no deploy with a needing mod still on');
        v.mods.alpha = alpha;
        await turnOff.retryDeploy(r.id, { sync, wait: true });
        rec = turnOff.load(r.id);
        assert.strictEqual(rec.state, 'done');
        assert.strictEqual(v.profiles.default.enabled.alpha, undefined);

        const row = rowsNow().find((x) => x.fold === 'turnOff');
        const p = undo.plan({ seqs: row.seqs });
        await undo.start(p.plan.id, { sync });
        await waitUndo();
        assert.strictEqual(v.profiles.default.enabled.echo, true);
        assert.strictEqual(v.profiles.default.enabled.alpha, true);
        assert.strictEqual(turnOff.forRun('run-1', undo.records()), null);
    } finally { await fake.close(); }
});

test('turn off: no answer to a switch that did happen is read back; nothing changed is Failed', async () => {
    const { fake, sync, v } = await setup();
    try {
        fake.failNext('POST /profiles/mods/set-enabled', { drop: true, apply: true });
        const a = await turnOff.start({ runId: 'run-1', mods: [MODS[0]] }, { sync, wait: true });
        assert.strictEqual(turnOff.load(a.id).state, 'done');
        fake.failNext('POST /profiles/mods/set-enabled', { status: 500, body: { error: 'no' } });
        const b = await turnOff.start({ runId: 'run-2', mods: [MODS[1]] }, { sync, wait: true });
        assert.strictEqual(turnOff.load(b.id).state, 'failed');
        assert.strictEqual(v.profiles.default.enabled.alpha, true);
    } finally { await fake.close(); }
});

test('turn off: only the re-sort is taken after its end', () => {
    const o = { fromSeq: 1, endSeq: 3, finishedAt: Date.parse('2026-12-10T10:00:00Z'), mods: MODS };
    const after = (kind) => ({ seq: 4, time: '2026-12-10T10:01:00Z', kind });
    assert.strictEqual(timeline.belongsToTurnOff(after('loadOrderMoved'), o), true);
    assert.strictEqual(timeline.belongsToTurnOff(after('pluginDisabled'), o), false);
    assert.strictEqual(timeline.belongsToTurnOff(after('pluginEnabled'), o), false);
});

test('two presses at once start one change', async () => {
    const { fake, sync } = await setup();
    try {
        const r = undo.plan({ to: 'good' }, { lastGoodRunId: 'good', runs: [{ id: 'good', stateSeq: 1, start: 1, end: 2 }] });
        const both = await Promise.all([undo.start(r.plan.id, { sync }), undo.start(r.plan.id, { sync }), turnOff.start({ runId: 'run-1', mods: MODS }, { sync })]);
        assert.deepStrictEqual(both.map((x) => (x.started ? 'started' : x.busy ? 'busy' : 'other')), ['started', 'busy', 'busy']);
        await waitUndo();
        assert.strictEqual(journal.list().length, 1, 'no phantom undo left behind');
        assert.strictEqual(turnOff.list().length, 0);
    } finally { await fake.close(); }
});

test('a deploy that dies after it began ends the wait', async () => {
    const { fake, v } = await setup();
    try {
        let polls = 0;
        v.progress = () => ({ active: ++polls === 1, done: false, error: null, blockingDialogs: [], externalChangesPending: false, deployBlockedByCycles: false, needToDeploy: true });
        fake.failNext('POST /mods/deploy-all', { status: 500, body: { error: 'cancelled' } });
        await assert.rejects(runner.deploy(), { line: "Vortex didn't finish deploying your mods. Deploy in Vortex to finish the undo." });
    } finally { await fake.close(); }
});

test('the same file with other installer choices is installed again with the earlier ones', async () => {
    const choices = (pick) => ({ type: 'fomod', options: [{ name: pick, groups: [] }] });
    const state = (pick) => ({ version: '1.5', archiveId: 'dl-bravo-15', archiveName: 'Bravo Camera 1.5.zip', fileId: 15, installerChoices: choices(pick) });
    const { fake, sync, v } = await setup((s, vortex) => {
        s.picture.mods.bravo.installerChoices = choices('First');
        vortex.mods.bravo.attributes.installerChoices = choices('Second');
        s.entries.push({ seq: 11, time: new Date().toISOString(), profileId: 'default', modId: 'bravo', modName: 'Bravo Camera', kind: 'updated', before: state('First'), after: state('Second') });
    });
    try {
        const r = undo.plan({ seq: 11 });
        assert.deepStrictEqual(r.plan.lines, [{ name: 'Bravo Camera', action: 'back to its earlier installer choices' }]);
        await undo.start(r.plan.id, { sync });
        await waitUndo();
        assert.strictEqual(undo.status().last.state, 'done');
        assert.deepStrictEqual(v.mods.bravo.attributes.installerChoices, choices('First'));
    } finally { await fake.close(); }
});

test('a history that starts again gets its new picture; the game in use is remembered', async () => {
    const { fake, s } = await setup();
    try {
        const f = historyStore.files('skyrimse');
        writeJsonAtomic(f.state, { lastSeq: 999 });
        s.picture.takenAt = 'new';
        const r = await historyStore.sync({ wantPicture: false });
        assert.strictEqual(r.restarted, true);
        assert.strictEqual(historyStore.readPicture('skyrimse').takenAt, 'new');

        const vr = historyStore.files('skyrimvr').entries;
        appendText(vr, ''); // touched last
        assert.strictEqual(historyStore.knownGames()[0], 'skyrimvr');
        assert.strictEqual(historyStore.currentGame(), 'skyrimse');
    } finally { await fake.close(); }
});

test('nexus: a bad redirect or a cut-off download is an error, with no part file left', async () => {
    const server = http.createServer((req, res) => {
        const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
        const base = `http://127.0.0.1:${server.address().port}`;
        if (req.url === '/v1/users/validate.json') return json({ is_premium: true });
        const link = /\/mods\/(\d)\/files\/1\/download_link\.json$/.exec(req.url);
        if (link) return json([{ URI: `${base}/file${link[1]}` }]);
        if (req.url === '/file1') { res.writeHead(302, { Location: 'http://[' }); return res.end(); }
        if (req.url === '/file2') { res.writeHead(200, { 'Content-Length': 1000 }); res.write('half'); return setTimeout(() => res.destroy(), 20); }
        return json({ file_name: 'x.7z' });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    process.env.MODREWIND_NEXUS_URL = `http://127.0.0.1:${server.address().port}`;
    process.env.NEXUS_API_KEY = 'stand-in';
    const destDir = path.join(dirs.root, 'nexus-dl');
    try {
        nexus._reset();
        await assert.rejects(nexus.download({ game: 'skyrimse', modId: 1, fileId: 1, destDir }), /somewhere else/);
        await assert.rejects(nexus.download({ game: 'skyrimse', modId: 2, fileId: 1, destDir }), { code: 'DOWNLOAD' });
        assert.deepStrictEqual(fs.readdirSync(destDir), []);
    } finally {
        delete process.env.NEXUS_API_KEY;
        process.env.MODREWIND_NEXUS_URL = 'http://127.0.0.1:1';
        server.closeAllConnections();
        server.close();
    }
});
