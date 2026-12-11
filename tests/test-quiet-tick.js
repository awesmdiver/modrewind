'use strict';
// While Skyrim runs and nothing new happens, a refresh reads, writes and starts next to nothing.
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const runHidden = require('../lib/run-hidden');
const runFiles = require('../lib/run-files');
const runSignals = require('../lib/run-signals');
const historyStore = require('../lib/history-store');
const pv = require('../lib/plugin-version');
const vortexProcess = require('../lib/vortex-process');
const appState = require('../lib/app-state');
const client = require('../lib/bridge-client');
const { startFakeVortex } = require('./fake-vortex');
const { dataPath } = require('../lib/data-dir');
const { fileMark, appendText } = require('../lib/data-dir');

const iso = (ms) => new Date(ms).toISOString();
const line = (t, event, extra = {}) => `${JSON.stringify({ t: iso(t), event, ...extra })}\n`;
const started = (t, pid) => line(t, 'run_started', { schema: 1, pid, heartbeat_s: 5 });

test('a run file that grew gives the same answer as reading it whole, half-written lines included', () => {
    const file = path.join(dirs.root, 'run-grow.jsonl');
    const now = Date.now();
    fs.writeFileSync(file, started(now - 20000, 5) + line(now - 19000, 'main_menu'));
    assert.strictEqual(runFiles.readRunFile(file).saveMade, false);
    const next = line(now - 5000, 'save_made', { name: 'Sauvegarde é' });
    fs.appendFileSync(file, next.slice(0, 20));
    assert.strictEqual(runFiles.readRunFile(file).saveMade, false);
    fs.appendFileSync(file, next.slice(20) + line(now, 'quit_started'));
    const grown = runFiles.readRunFile(file);
    const whole = runFiles.summarise(runFiles.completeLines(fs.readFileSync(file, 'utf8')), file, fs.statSync(file));
    assert.deepStrictEqual(grown, { ...whole, busy: null });
    assert.ok(grown.saveMade && grown.quitStarted);
    assert.strictEqual(grown.heartbeatS, 5);
});

test('tasklist is asked once while the heartbeats keep coming, again when they stop, never for a gone process', async () => {
    const kept = process.env.MODREWIND_ALIVE_PIDS;
    delete process.env.MODREWIND_ALIVE_PIDS;
    try {
        let asked = 0;
        const checks = { exists: () => true, ask: async () => { asked++; return true; } };
        const now = Date.now();
        const run = { id: 'run-alive', pid: 42, lastWrite: now, heartbeatS: 5 };
        for (let i = 0; i < 5; i++) assert.strictEqual(await runSignals.processIsGame(42, run, now + i * 1000, checks), true);
        assert.strictEqual(asked, 1);
        await runSignals.processIsGame(42, run, now + 60000, checks); // no heartbeat for a minute
        assert.strictEqual(asked, 2);
        assert.strictEqual(await runSignals.processIsGame(42, run, now, { ...checks, exists: () => false }), false);
        assert.strictEqual(asked, 2);
    } finally { process.env.MODREWIND_ALIVE_PIDS = kept; }
});

test('crash records: looked for until a look after the window; a stale Windows answer does not settle it', () => {
    const now = Date.now();
    const run = { id: 'run-settle', end: now - 3600000, lastWrite: now - 3600000 };
    const all = {};
    const stale = Object.assign([], { asOf: run.lastWrite + 60000, triedAsOf: run.lastWrite + 60000 });
    assert.strictEqual(runSignals.note(all, run, [], stale, now), true, 'a new entry is saved');
    assert.strictEqual(runSignals.note(all, run, [], stale, now + 5000), false, 'nothing new: nothing to save');
    assert.strictEqual(runSignals.stillLooking(all, run), true);
    const fresh = Object.assign([], { asOf: now, triedAsOf: now });
    assert.strictEqual(runSignals.note(all, run, [], fresh, now), true);
    assert.strictEqual(runSignals.stillLooking(all, run), false);
    assert.strictEqual(runSignals.stillLooking(all, { ...run, lastWrite: now }), true, 'the file was written again');
});

test('crash records: when Windows will not answer, the run is left alone for this session and not marked on disk', () => {
    const now = Date.now();
    const run = { id: 'run-no-answer', end: now - 3600000, lastWrite: now - 3600000 };
    const all = {};
    runSignals.note(all, run, [], Object.assign([], { asOf: 0, triedAsOf: now }), now);
    assert.strictEqual(runSignals.stillLooking(all, run), false);
    assert.strictEqual(all[run.id].settledFor, undefined);
});

test('the refresh: an ended run is looked at once; heartbeats of a running game rebuild and rewrite nothing', async () => {
    const now = Date.now();
    const old = path.join(dirs.runs, 'run-old.jsonl');
    fs.writeFileSync(old, started(now - 7200000, 7) + line(now - 3600000, 'heartbeat'));
    fs.utimesSync(old, new Date(now - 3600000), new Date(now - 3600000));
    const live = path.join(dirs.runs, 'run-live.jsonl');
    fs.writeFileSync(live, started(now - 60000, 8) + line(now - 1000, 'heartbeat'));
    process.env.MODREWIND_ALIVE_PIDS = '8';
    try {
        await appState.refresh({});
        await appState.crashLinesIdle(); // the crash lines come in the background, once
        const first = await appState.refresh({});
        const signals = dataPath('run-signals.json');
        const saved = fileMark(signals);
        fs.appendFileSync(live, line(now, 'heartbeat'));
        const second = await appState.refresh({});
        assert.strictEqual(second.version, first.version);
        assert.strictEqual(second.view.runs, first.view.runs, 'the history was not built again');
        assert.strictEqual(fileMark(signals), saved);
        fs.appendFileSync(live, line(now + 1000, 'stutter', { ended_at: iso(now + 1000), stutter_ms: 2000 }));
        const third = await appState.refresh({});
        assert.strictEqual(third.version, first.version + 1, 'something new still shows');
    } finally { process.env.MODREWIND_ALIVE_PIDS = ''; }
});

test('history: the same list until the file changes; a sync with nothing new writes nothing', async () => {
    const entry = (seq) => ({ seq, time: iso(Date.now()), kind: 'installed', modId: `m${seq}`, modName: `M${seq}` });
    const entries = [entry(1)];
    const fake = await startFakeVortex({ vortex: { mods: {}, active: 'p1', profiles: { p1: { name: 'D', enabled: {} } }, downloads: {}, plugins: [], paths: {} }, entries });
    process.env.MODREWIND_BRIDGE_URL = fake.url;
    try {
        await historyStore.sync();
        const list = historyStore.readEntries('skyrimse');
        const state = historyStore.files('skyrimse').state;
        const written = fileMark(state);
        await historyStore.sync();
        assert.strictEqual(historyStore.readEntries('skyrimse'), list);
        assert.strictEqual(fileMark(state), written);
        appendText(historyStore.files('skyrimse').entries, `${JSON.stringify(entry(2))}\n`);
        assert.strictEqual(historyStore.readEntries('skyrimse').length, 2);
    } finally { await fake.close(); process.env.MODREWIND_BRIDGE_URL = 'http://127.0.0.1:1'; }
});

test('the plugin version: Vortex is asked again only when our mod changed or the Bridge was away', async () => {
    const vortex = {
        mods: { 'ModRewind_1.0.1': { id: 'ModRewind_1.0.1', installationPath: 'ModRewind_1.0.1', attributes: { name: 'ModRewind_1.0.1', version: '1.0.1' }, rules: [] } },
        active: 'p1', profiles: { p1: { name: 'D', enabled: {} } }, downloads: {}, plugins: [], paths: { stagingFolder: path.join(dirs.root, 'staging') },
    };
    const fake = await startFakeVortex({ vortex });
    process.env.MODREWIND_BRIDGE_URL = fake.url;
    try {
        const picture = { mods: { 'ModRewind_1.0.1': { name: 'ModRewind_1.0.1' } } };
        const look = (entries) => pv.stampIfChanged({ client, entries, picture, runs: [] });
        pv.forget();
        await look([]);
        const calls = fake.calls.length;
        assert.ok(calls > 0);
        await look([]);
        await look([{ seq: 3, modId: 'someone-else' }]);
        assert.strictEqual(fake.calls.length, calls);
        await look([{ seq: 4, modId: 'ModRewind_1.0.1' }]);
        assert.ok(fake.calls.length > calls);
        const again = fake.calls.length;
        pv.forget();
        await look([{ seq: 4, modId: 'ModRewind_1.0.1' }]);
        assert.ok(fake.calls.length > again);
    } finally { await fake.close(); process.env.MODREWIND_BRIDGE_URL = 'http://127.0.0.1:1'; }
});

test('is Vortex open: a recent answer is used again, until the Bridge has answered in between', async () => {
    const kept = process.env.MODREWIND_VORTEX_RUNNING;
    const real = runHidden.execFile;
    delete process.env.MODREWIND_VORTEX_RUNNING;
    let launched = 0;
    runHidden.execFile = async () => { launched++; return { ok: true, stdout: '"Vortex.exe","1"' }; };
    try {
        vortexProcess.forget();
        const now = Date.now();
        assert.strictEqual(await vortexProcess.isVortexRunning({ maxAgeMs: 60000, now }), true);
        await vortexProcess.isVortexRunning({ maxAgeMs: 60000, now: now + 5000 });
        await vortexProcess.isVortexRunning({ maxAgeMs: Infinity, now: now + 3600000 });
        assert.strictEqual(launched, 1);
        await vortexProcess.isVortexRunning({ maxAgeMs: 60000, now: now + 61000 });
        vortexProcess.forget();
        await vortexProcess.isVortexRunning({ maxAgeMs: 60000, now: now + 62000 });
        assert.strictEqual(launched, 3);
    } finally { runHidden.execFile = real; process.env.MODREWIND_VORTEX_RUNNING = kept; }
});
