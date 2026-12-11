'use strict';
// Where the app looks for run files and crash reports: the real My Games folders, plus My Games\Skyrim.INI where the
// game plugin's first build (and other CommonLibSSE-NG 3.7.0 plugins) wrote on AE 1.6.1170.
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const paths = require('../lib/paths');
const runFiles = require('../lib/run-files');

function withDocuments(fn) {
    const saved = { runs: process.env.MODREWIND_RUNS_DIR, crash: process.env.MODREWIND_CRASH_REPORT_DIR };
    delete process.env.MODREWIND_RUNS_DIR;
    delete process.env.MODREWIND_CRASH_REPORT_DIR;
    try { return fn(path.join(dirs.root, 'My Games')); } finally {
        process.env.MODREWIND_RUNS_DIR = saved.runs;
        process.env.MODREWIND_CRASH_REPORT_DIR = saved.crash;
    }
}

test('runs folders: every game folder, then the misnamed Skyrim.INI one, then the same under the old ModMender name', () => withDocuments((myGames) => {
    assert.deepStrictEqual(paths.runsFolders(), [
        path.join(dirs.data, 'runs'), // ModRewind's own, where the plugin writes once told to
        path.join(myGames, 'Skyrim Special Edition', 'ModRewind', 'runs'),
        path.join(myGames, 'Skyrim Special Edition GOG', 'ModRewind', 'runs'),
        path.join(myGames, 'Skyrim VR', 'ModRewind', 'runs'),
        path.join(myGames, 'Skyrim.INI', 'ModRewind', 'runs'),
        path.join(myGames, 'Skyrim Special Edition', 'ModMender', 'runs'),
        path.join(myGames, 'Skyrim Special Edition GOG', 'ModMender', 'runs'),
        path.join(myGames, 'Skyrim VR', 'ModMender', 'runs'),
        path.join(myGames, 'Skyrim.INI', 'ModMender', 'runs'),
    ]);
    assert.ok(paths.crashReportFolders().includes(path.join(myGames, 'Skyrim.INI', 'SKSE')));
}));

test('a run written to My Games\\Skyrim.INI is read, alongside one in the right folder', () => withDocuments((myGames) => {
    const line = (event, t) => JSON.stringify({ seq: 1, t: new Date(t).toISOString(), event, schema: 1 });
    const write = (game, name, t) => {
        const dir = path.join(myGames, game, 'ModRewind', 'runs');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, name), `${line('run_started', t)}\n${line('clean_quit', t + 60000)}\n`);
    };
    write('Skyrim.INI', 'run-20261203T205657Z-pid28576.jsonl', Date.UTC(2026, 11, 3, 20, 56, 57));
    write('Skyrim Special Edition', 'run-20261204T100000Z-pid1.jsonl', Date.UTC(2026, 11, 4, 10));
    const runs = runFiles.readRuns(paths.runsFolders());
    assert.strictEqual(runs.length, 2);
    assert.ok(runs[0].file.includes(path.join('My Games', 'Skyrim.INI')));
    assert.strictEqual(runs[0].cleanQuit, true);
}));

test('after the rename: runs the old ModMender plugin wrote still show, beside the new plugin\'s, and are left where they are', () => withDocuments((myGames) => {
    const line = (event, t) => JSON.stringify({ seq: 1, t: new Date(t).toISOString(), event, schema: 1 });
    const write = (folder, name, t) => {
        const dir = path.join(myGames, 'Skyrim Special Edition', folder, 'runs');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, name), `${line('run_started', t)}\n${line('clean_quit', t + 60000)}\n`);
        return path.join(dir, name);
    };
    const old = write('ModMender', 'run-20261201T100000Z-pid7.jsonl', Date.UTC(2026, 11, 1, 10));
    const ids = () => runFiles.readRuns(paths.runsFolders()).map((r) => r.id);
    assert.ok(ids().includes('run-20261201T100000Z-pid7'), 'only the old folder: its runs show');
    write('ModRewind', 'run-20261205T100000Z-pid8.jsonl', Date.UTC(2026, 11, 5, 10));
    assert.ok(ids().includes('run-20261201T100000Z-pid7') && ids().includes('run-20261205T100000Z-pid8'), 'both folders: both show, oldest first');
    assert.ok(fs.existsSync(old), 'the old run file is never moved or deleted');
}));
