'use strict';
// Was ModRewind running during a game (lib/watched.js), what See why says when it was not, and the PC's readings when
// it was.

const { dirs, writeStory } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const watched = require('../lib/watched');
const pcWatch = require('../lib/pc-watch');
const runClues = require('../lib/run-clues');
const seeWhy = require('../lib/see-why');
const aiReport = require('../lib/ai-report');

const T = Date.parse('2026-12-10T20:48:00');
const MIN = 60000;
const run = { id: 'run-x', start: T - 30 * MIN, end: T, lastWrite: T };

test('running all of it, part of it or not at all, from the record of when ModRewind ran', () => {
    const during = (...list) => watched.coverage(run, { list: [[T - 600 * MIN, T - 500 * MIN], ...list] });
    assert.strictEqual(during([T - 31 * MIN, T + MIN]), null);
    assert.strictEqual(during([T - 29 * MIN, T - 30000]), null, 'moments at either end do not count');
    assert.strictEqual(during(), 'none');
    assert.strictEqual(during([T + 5 * MIN, T + 60 * MIN]), 'none', 'opened after the game');
    assert.strictEqual(during([T - 10 * MIN, T + MIN]), 'part');
    assert.strictEqual(during([T - 40 * MIN, T - 20 * MIN]), 'part');
    assert.strictEqual(watched.coverage(run, { list: [[T - 600 * MIN, T - 500 * MIN]], seen: true }), null, 'readings say it was there');
});

test('a game from before the record: told by when ModRewind first looked at how it ended, else nothing is said', () => {
    const at = (firstChecked, more = {}) => watched.coverage(run, { list: [], entry: { firstChecked }, ...more });
    assert.strictEqual(at(T + 40 * MIN), 'none');
    assert.strictEqual(at(T + 20000), null);
    assert.strictEqual(at(T + 40 * MIN, { seen: true }), null);
    assert.strictEqual(watched.coverage(run, { list: [] }), null);
    assert.strictEqual(watched.coverage(run, { list: [[T + MIN, T + 90 * MIN]], entry: { firstChecked: T + 40 * MIN } }), 'none');
});

test('the record grows while ModRewind runs, and a gap starts a new stretch', () => {
    watched.beat(1000000);
    watched.beat(1005000);
    watched.beat(1040000);
    watched.beat(2000000);
    assert.deepStrictEqual(watched.load(), [[1000000, 1040000], [2000000, 2000000]]);
});

test('only what is really missing is listed', () => {
    const note = (more, rest = {}) => seeWhy.notWatchedNote({ watched: { state: 'none', ...more }, running: null, ...rest });
    assert.deepStrictEqual(note({}), { lead: "ModRewind wasn't running during this game, so some things are missing:",
        items: ['Memory, processor and graphics readings', 'What else was busy on your PC'] });
    assert.deepStrictEqual(note({ logsLost: true, mastersUnchecked: true, laterFiles: true }, { freeze: true, looked: false }).items, [
        'Memory, processor and graphics readings', 'What else was busy on your PC', 'What Skyrim was stuck on', "Skyrim's own logs from this game",
        'Whether any plugin was missing a master', 'Which mod files were active then (shown from a later setup).']);
    assert.strictEqual(note({}, { running: { memory: 'PC memory was 60% full', programs: null } }).items[0], 'Processor and graphics readings', "a crash report's memory figures are there");
    assert.deepStrictEqual(note({ state: 'part' }, { running: { programs: {} } }), { lead: 'ModRewind was running for only part of this game.', items: [] });
    assert.strictEqual(seeWhy.notWatchedNote({ watched: null, running: null }), null);
});

test('said in Copy summary, Ask your AI and the report, once', () => {
    const view = { runs: [], lastGoodRunId: null };
    const m = seeWhy.forCrash({ run: { id: 'run-x', result: 'crashed', label: 'Crashed', start: run.start, end: T }, ev: null, view, now: T, watched: { state: 'none' } });
    for (const text of [seeWhy.summaryText(m), aiReport.build({ model: m }), aiReport.build({ model: m, forAI: false })]) {
        assert.strictEqual(text.split("ModRewind wasn't running during this game").length, 2, text);
        assert.match(text, /- Memory, processor and graphics readings/);
    }
    const froze = seeWhy.forFreeze({ run: { id: 'run-x', result: 'froze', label: 'Froze', start: run.start, end: T }, raw: null, view, watched: { state: 'none' } });
    const text = aiReport.build({ model: froze });
    assert.match(text, /- What Skyrim was stuck on/);
    assert.ok(!text.includes('Keep ModRewind open while you play'), 'not said a second time');
});

test("the processor, the PC's memory and the graphics card's, each with Skyrim's share", () => {
    const sample = { t: T - 4000, cpu: 63.4, memFreeMB: 24576, memTotalMB: 65536, gameMB: 9216, top: [], topMem: [],
        gpu: { usedMB: 12288, totalMB: 32768, gameMB: 8192 }, game: { cpu: 21.6 } };
    const kept = pcWatch.endSamples([pcWatch.parseLine(JSON.stringify(sample))], run);
    const row = seeWhy.runningRow({ samples: kept }, null);
    assert.deepStrictEqual(row.processor, { busy: 'Processor was 63% busy', skyrim: 'Skyrim was using 22%' });
    assert.strictEqual(row.line, 'What else was running: Processor was 63% busy; Skyrim was using 22% of the processor; PC memory was 63% full (40 of 64 GB); Skyrim was using 9.0 GB; Graphics memory was 38% full (12.0 of 32.0 GB); Skyrim was using 8.0 GB');
    // Samples saved before: Skyrim's share is only in their history.
    const old = { samples: [{ ...sample, game: undefined }], history: [{ t: sample.t, game: { cpu: 21.6 } }] };
    assert.strictEqual(seeWhy.runningRow(old, null).processor.skyrim, 'Skyrim was using 22%');
    assert.strictEqual(seeWhy.runningRow({ samples: [{ ...sample, cpu: null, game: undefined }] }, null).processor, null, 'never a figure that was not measured');
});

test("Skyrim's log counts as lost only when a later game wrote over it", () => {
    const folder = path.join(dirs.root, 'My Games', 'Skyrim Special Edition', 'SKSE');
    fs.mkdirSync(folder, { recursive: true });
    const log = path.join(folder, 'skse64.log');
    const written = (at) => { fs.writeFileSync(log, 'x'); fs.utimesSync(log, new Date(at), new Date(at)); };
    written(T - MIN);
    assert.strictEqual(runClues.lost(run), false);
    written(T + 60 * MIN);
    assert.strictEqual(runClues.lost(run), true);
    fs.rmSync(log);
    assert.strictEqual(runClues.lost(run), false, 'no log at all is not a lost one');
});

test('server: a game ModRewind only learned about afterwards says so on See why', async () => {
    const s = writeStory();
    const { startFakeBridge } = require('./fake-bridge');
    const bridge = await startFakeBridge({ entries: s.entries, picture: s.picture });
    process.env.MODREWIND_BRIDGE_URL = bridge.url;
    fs.rmSync(path.join(dirs.data, 'watched.json'), { force: true });
    const { buildApp } = require('../server');
    const server = buildApp().listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const get = (p) => new Promise((resolve) => {
        http.get({ host: '127.0.0.1', port: server.address().port, path: p }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve(JSON.parse(b))); });
    });
    try {
        await get('/api/state');
        const why = await get('/api/runs/run-3-pid1003/see-why');
        assert.match(why.notWatched.lead, /^ModRewind wasn't running during this game/);
        assert.match((await get('/api/runs/run-3-pid1003/summary')).text, /ModRewind wasn't running during this game/);
    } finally {
        server.close();
        await bridge.close();
    }
});
