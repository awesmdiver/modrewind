'use strict';
// A new install starts its history from today (lib/history-store.js): nothing older is listed, undone or read as a
// removal; a copy that already holds history keeps pulling everything.   node --test tests/test-new-history.js
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startFakeBridge } = require('./fake-bridge');
const historyStore = require('../lib/history-store');
const appState = require('../lib/app-state');
const plans = require('../lib/undo/plan');
const model = require('../lib/undo/state-model');
const { writeJsonAtomic } = require('../lib/data-dir');

const T0 = Date.now() - 30 * 24 * 3600 * 1000;
const at = (ms) => new Date(ms).toISOString();
const mod = (name) => ({ name, version: '1.0', archiveId: `a-${name}`, rules: [], state: 'installed' });
const entry = (seq, kind, modId, more = {}) => ({ seq, time: at(T0 + seq * 1000), game: 'skyrimse', profileId: 'p', profileName: 'Main', modId, modName: modId, kind, before: null, after: null, ...more });
const installed = (seq, id) => entry(seq, 'installed', id, { after: mod(id) });
const on = (seq, id) => entry(seq, 'enabled', id, { before: { enabled: false }, after: { enabled: true } });

// The Bridge: a picture taken when Vortex started (it has only "Old"), then four changes before ModRewind was installed.
const picture = { gameId: 'skyrimse', seq: 1, activeProfileId: 'p', profiles: { p: { name: 'Main', enabled: { Old: true } } }, mods: { Old: mod('Old') }, plugins: { profileId: 'p', entries: {} } };
const before = [on(1, 'Old'), installed(2, 'SinceStart'), on(3, 'SinceStart'), installed(4, 'Extra'), entry(5, 'removed', 'Extra', { before: mod('Extra') })];

const runFile = (name, start) => {
    const lines = [{ t: at(start), event: 'run_started', schema: 1, pid: 1 }, { t: at(start + 1000), event: 'main_menu' },
        { t: at(start + 2000), event: 'new_game' }, { t: at(start + 3000), event: 'save_made' }, { t: at(start + 4000), event: 'clean_quit' }];
    fs.writeFileSync(path.join(dirs.runs, name), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
};

test('a new install takes nothing older, knows the setup as it is now, and works from there', async () => {
    const bridge = await startFakeBridge({ entries: before, picture, newInstall: true, pageLimit: 2 });
    process.env.MODREWIND_BRIDGE_URL = bridge.url;
    try {
        let view = (await appState.refresh()).view;
        assert.deepStrictEqual([view.runs, view.pending, view.lastGoodRunId, view.checks.noRuns], [[], [], null, true], "today's empty page");
        assert.strictEqual(historyStore.currentGame(), 'skyrimse', 'known with nothing in it, so it shows with Vortex closed');
        const st = historyStore.loadState('skyrimse');
        assert.deepStrictEqual([st.lastSeq, st.startSeq, historyStore.readEntries('skyrimse').length], [5, 5, 0]);

        const now = model.fromPicture(historyStore.readPicture('skyrimse'));
        assert.deepStrictEqual(Object.keys(now.mods).sort(), ['Old', 'SinceStart'], 'the picture is moved on to where the history starts');
        assert.deepStrictEqual(now.enabled.p, { Old: true, SinceStart: true });
        assert.strictEqual(now.seq, 5);

        // A good run from before the install (its diary was still there), and one after.
        runFile('run-old.jsonl', st.startedAt - 3600 * 1000);
        view = (await appState.refresh()).view;
        assert.deepStrictEqual([view.runs[0].result, view.runs[0].beforeHistory, view.lastGoodRunId], ['good', true, null], 'never compared with');
        runFile('run-new.jsonl', st.startedAt + 1000);
        view = (await appState.refresh()).view;
        assert.strictEqual(view.lastGoodRunId, 'run-new');
        const entries0 = historyStore.readEntries('skyrimse');
        const none = plans.toGoodRun({ entries: entries0, picture: historyStore.readPicture('skyrimse'), goodSeq: 0 });
        assert.deepStrictEqual(none.steps, [], 'nothing to undo, and nothing missing reads as a removal');

        // A change made now is listed, and undoing back to the good run takes only that back.
        const later = { ...installed(6, 'Fresh'), time: at(Date.now() + 5000) };
        bridge.setEntries([...before, later]);
        view = (await appState.refresh()).view;
        assert.strictEqual(view.pending.length, 1, '"Not played yet" has the one change');
        const entries = historyStore.readEntries('skyrimse');
        const p = historyStore.readPicture('skyrimse');
        const back = plans.toGoodRun({ entries, picture: p, goodSeq: view.runs.find((r) => r.id === 'run-new').stateSeq || 0 });
        assert.deepStrictEqual(back.undone, [6]);
        assert.ok(back.lines.length === 1 && back.lines[0].name === 'Fresh', JSON.stringify(back.lines));
        assert.ok(Object.keys(model.stateAt(0, { picture: p, entries }).mods).includes('SinceStart'));

        // The next start of ModRewind asks for the picture again: Vortex has not restarted, so it is moved on again.
        await historyStore.sync({ wantPicture: true });
        assert.deepStrictEqual(Object.keys(historyStore.readPicture('skyrimse').mods).sort(), ['Old', 'SinceStart']);
        assert.strictEqual(historyStore.readEntries('skyrimse').length, 1);
    } finally {
        await bridge.close();
        process.env.MODREWIND_BRIDGE_URL = 'http://127.0.0.1:1';
    }
});

test('a copy that already holds history pulls everything since, however long it was away', async () => {
    writeJsonAtomic(historyStore.files('skyrimvr').state, { lastSeq: 2, gaps: [], recordingSince: null });
    const bridge = await startFakeBridge({ entries: before, picture, gameId: 'skyrimvr', newInstall: true });
    process.env.MODREWIND_BRIDGE_URL = bridge.url;
    try {
        const r = await historyStore.sync({ wantPicture: true });
        assert.strictEqual(r.added, 3);
        assert.strictEqual(historyStore.loadState('skyrimvr').startedAt, undefined);
        assert.strictEqual(historyStore.readPicture('skyrimvr').seq, 1, "the Bridge's picture as it is");
    } finally {
        await bridge.close();
        process.env.MODREWIND_BRIDGE_URL = 'http://127.0.0.1:1';
    }
});
