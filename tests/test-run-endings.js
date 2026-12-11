'use strict';
// How a run ends: the plugin's quit lines (quit_started from the quit flag or the game's own shutdown, clean_quit), and
// the app's rule for a run with no quit line (older plugins, or SSE Engine Fixes' safe exit ending the game outright):
// ended, no freeze, no crash record -> Good run or Closed normally. Also the run folder under My Games\Skyrim.INI.
// Stand-in run files only, under the test folder (tests/_setup.js).
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const runFiles = require('../lib/run-files');
const runResult = require('../lib/run-result');
const runSignals = require('../lib/run-signals');
const paths = require('../lib/paths');

const T0 = Date.parse('2026-12-03T20:56:57.000Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
let n = 0;

// Writes one run file from [seconds, event, fields] and reads it back.
function runOf(events, { pid = 5000 + n, dir = path.join(dirs.root, 'endings', `r${++n}`) } = {}) {
    fs.mkdirSync(dir, { recursive: true });
    const lines = [{ seq: 1, t: at(0), event: 'run_started', schema: 1, plugin_version: '1.0.0', pid, game_version: '1.6.1170.0', runtime: 'AE' }];
    events.forEach(([s, event, extra], i) => lines.push({ seq: i + 2, t: at(s), event, ...(extra || {}) }));
    const file = path.join(dir, `run-x-pid${pid}.jsonl`);
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return runFiles.readRuns([dir]).find((r) => r.pid === pid);
}

const PLAYED = [[30, 'main_menu', { count: 1 }], [60, 'loading_started'], [90, 'save_loaded', { save: 'Save20.ess', ok: true }], [94, 'loading_ended'], [200, 'heartbeat']];
const SAVED = [...PLAYED, [300, 'save_made', { save: 'Save21' }], [310, 'heartbeat']];
const after = (run, ms) => Math.max(run.end, run.lastWrite) + ms;
const ended = (run) => ({ alive: false, ended: runSignals.hasEnded(run, false, after(run, 6 * 60 * 1000)), records: [] });

test('run reader: the new quit lines (quit flag, then the game\'s own shutdown) give a clean quit', () => {
    const r = runOf([...SAVED, [400, 'quit_started', { via: 'quit_game_flag' }], [401, 'clean_quit', { via: 'game_shutdown' }]]);
    assert.ok(r.quitStarted && r.cleanQuit && !r.processExit);
    assert.strictEqual(runResult.judge(r, { alive: false }).label, 'Good run');
    const menu = runOf([[30, 'main_menu', { count: 1 }], [40, 'quit_started', { via: 'game_shutdown' }], [41, 'clean_quit', { via: 'game_shutdown' }]]);
    assert.strictEqual(runResult.judge(menu, { alive: false }).label, 'Closed normally');
});

test('the game ended with no quit line: the crash-record window decides when', () => {
    const r = runOf(SAVED);
    assert.strictEqual(runSignals.hasEnded(r, true, after(r, 60 * 60 * 1000)), false, 'still running: not ended');
    assert.strictEqual(runSignals.hasEnded(r, false, after(r, 60 * 1000)), false, 'a minute after: records may still come');
    assert.strictEqual(runSignals.hasEnded(r, false, after(r, 5 * 60 * 1000 + 1)), true, 'past the 5-minute window');
    assert.strictEqual(runResult.judge(r, { alive: false, ended: false, records: [] }).label, 'Result unknown');
});

test('no quit line, ended, no crash record: Good run when loaded and saved, else Closed normally', () => {
    const good = runOf(SAVED);
    const g = runResult.judge(good, ended(good));
    assert.strictEqual(g.label, 'Good run');
    assert.strictEqual(g.why, 'loaded and saved, then closed with no crash on record');
    const loaded = runOf(PLAYED);
    assert.strictEqual(runResult.judge(loaded, ended(loaded)).label, 'Closed normally', 'loaded but never saved');
    const fresh = runOf([[30, 'main_menu', { count: 1 }], [40, 'new_game'], [500, 'save_made', { save: 'Save1' }]]);
    assert.strictEqual(runResult.judge(fresh, ended(fresh)).label, 'Good run', 'a new game and a save');
    const quitSeen = runOf([...SAVED, [400, 'quit_started', { via: 'quit_game_flag' }]]);
    assert.strictEqual(runResult.judge(quitSeen, ended(quitSeen)).label, 'Good run', 'quit started, then ended outright');
});

test('no quit line, ended: a crash record still makes a crash, a freeze stays a freeze, a loading screen stays unknown', () => {
    const r = runOf(SAVED);
    const rec = [{ source: 'crash-report', file: 'crash-x.log', time: r.end, pid: null }];
    assert.strictEqual(runResult.judge(r, { ...ended(r), records: rec }).label, 'Crashed');
    const quitThenCrash = runOf([...SAVED, [400, 'quit_started', { via: 'quit_game_flag' }]]);
    assert.strictEqual(runResult.judge(quitThenCrash, { ...ended(quitThenCrash), records: rec }).label, 'Crashed while closing');
    const frozen = runOf([...SAVED, [320, 'stopped', { stopped_at: at(310), since_moved_ms: 10000, minimised: false, loading: false }]]);
    assert.strictEqual(runResult.judge(frozen, ended(frozen)).label, 'Froze');
    const midLoad = runOf([...SAVED, [320, 'loading_started']]);
    assert.strictEqual(runResult.judge(midLoad, ended(midLoad)).label, 'Result unknown', 'ended on a loading screen: not called closed');
    assert.strictEqual(runResult.judge(r, ended(r), 'crashed').label, 'Crashed', "the player's mark still wins");
    assert.strictEqual(runResult.judge(r, ended(r), 'problem').label, 'Problem run');
});

test('folders: runs and crash reports under My Games\\Skyrim.INI are found', () => {
    const keep = { runs: process.env.MODREWIND_RUNS_DIR, reports: process.env.MODREWIND_CRASH_REPORT_DIR, docs: process.env.MODREWIND_DOCUMENTS };
    const docs = path.join(dirs.root, 'docs-ini');
    const runsDir = path.join(docs, 'My Games', 'Skyrim.INI', 'ModRewind', 'runs');
    try {
        delete process.env.MODREWIND_RUNS_DIR;
        delete process.env.MODREWIND_CRASH_REPORT_DIR;
        process.env.MODREWIND_DOCUMENTS = docs;
        runOf(SAVED, { pid: 7777, dir: runsDir });
        const found = runFiles.readRuns(paths.runsFolders());
        assert.ok(found.some((r) => r.pid === 7777), 'the run under Skyrim.INI is read');
        assert.ok(paths.runsFolders().some((f) => f.includes(path.join('My Games', 'Skyrim Special Edition'))), 'the real folder is read too');
        assert.ok(paths.crashReportFolders().includes(path.join(docs, 'My Games', 'Skyrim.INI', 'SKSE')), 'Crash Logger reports there are found');
    } finally {
        process.env.MODREWIND_RUNS_DIR = keep.runs;
        process.env.MODREWIND_CRASH_REPORT_DIR = keep.reports;
        process.env.MODREWIND_DOCUMENTS = keep.docs;
    }
});
