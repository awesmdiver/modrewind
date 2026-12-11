'use strict';
// Stutters: the game plugin's `stutter` line (1.1.0), the busy-programs helper's lines (lib/pc-watch.js), and the one
// row per run on the history (lib/stutters.js, lib/timeline.js).
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const runFiles = require('../lib/run-files');
const runResult = require('../lib/run-result');
const pcWatch = require('../lib/pc-watch');
const stutters = require('../lib/stutters');
const timeline = require('../lib/timeline');

const T0 = Date.parse('2026-12-04T21:30:00.000Z');
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const line = (seq, s, event, extra) => JSON.stringify({ seq, t: iso(s), event, ...extra });
const stutterLine = (seq, s, ms, also = 0, extra = {}) => line(seq, s, 'stutter', { stutter_ms: ms, ended_at: iso(s - 0.5), also, phase: 'playing', loading: false, minimised: false, background: false, ...extra });

function goodRun(withStutters) {
    const out = [
        line(1, 0, 'run_started', { schema: 1, plugin_version: '1.1.0', pid: 4242, game_version: '1.6.1170.0', runtime: 'AE', game_path: 'C:\\Games\\Skyrim\\SkyrimSE.exe', skse_version: '2.2.6.0', heartbeat_s: 5, stop_after_s: 10, slow_load_s: 60, stutter_ms: 1000 }),
        line(2, 10, 'main_menu', { count: 1 }),
        line(3, 20, 'save_loaded', { save: 'Save 1', ok: true }),
    ];
    if (withStutters) out.push(stutterLine(4, 60, 2100), stutterLine(5, 70, 3400, 2), stutterLine(6, 80, 1500, 0, { minimised: true }));
    out.push(line(7, 100, 'save_made', { save: 'Save 2' }), line(8, 110, 'quit_started', { via: 'quit_game_flag' }), line(9, 111, 'clean_quit'));
    return out.join('\n') + '\n';
}

test('stutter line: read into run.stutters, and an app that does not know it reads the run the same', () => {
    const dir = path.join(dirs.root, 'stutter-runs');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'run-with-pid4242.jsonl'), goodRun(true));
    fs.writeFileSync(path.join(dir, 'run-without-pid4243.jsonl'), goodRun(false));
    const [a, b] = runFiles.readRuns([dir]).sort((x, y) => x.id.localeCompare(y.id));
    const withS = a.id.includes('with-') ? a : b;
    const without = withS === a ? b : a;
    assert.deepStrictEqual(withS.stutters.map((s) => [s.ms, s.also, s.minimised]), [[2100, 0, false], [3400, 2, false], [1500, 0, true]]);
    assert.strictEqual(withS.stutters[0].at, T0 + 59500); // ended_at, not the time the line was written
    // Everything else the run file says is unchanged by the new lines: an old reader skips them (unknown events).
    const strip = (r) => { const { id, file, lastWrite, events, stutters: _s, ...rest } = r; return rest; };
    assert.deepStrictEqual(strip(withS), strip(without));
    assert.strictEqual(runResult.judge(withS, { alive: false, ended: true, records: [] }).result, 'good'); // a clue, not a verdict
});

test('busy programs: the helper lines are parsed, and a stutter takes the sample that covers it', () => {
    const s = pcWatch.parseLine('{"t":1000,"cpu":53.9,"memFreeMB":18665,"memTotalMB":64978,"top":[{"name":"GoogleDriveFS.exe","pct":9.04},{"name":"MsMpEng.exe","pct":6},{"bad":1}],"selfCpuMs":93}\r');
    assert.deepStrictEqual(s, { t: 1000, cpu: 53.9, memFreeMB: 18665, memTotalMB: 64978, top: [{ name: 'GoogleDriveFS.exe', pct: 9 }, { name: 'MsMpEng.exe', app: 'Windows Defender', pct: 6 }], topMem: [], gameMB: null, selfCpuMs: 93 });
    // The helper's memory per program and the game's own (an older helper sends neither: above).
    const m = pcWatch.parseLine('{"t":2000,"cpu":20,"memFreeMB":5800,"memTotalMB":64978,"top":[],"topMem":[{"name":"obs64.exe","mb":2150},{"name":"chrome.exe","mb":1433.6},{"mb":5}],"gameMB":28848,"selfCpuMs":125}');
    assert.deepStrictEqual(m.topMem, [{ name: 'obs64.exe', mb: 2150 }, { name: 'chrome.exe', mb: 1434 }]);
    assert.strictEqual(m.gameMB, 28848);
    assert.strictEqual(pcWatch.parseLine('{"error":"no parent"}'), null);
    assert.strictEqual(pcWatch.parseLine('{"t":5,"top":[{"name":"x'), null); // cut off
    assert.strictEqual(pcWatch.parseLine(''), null);

    const list = [{ t: 10000, top: ['a'] }, { t: 15000, top: ['b'] }, { t: 20000, top: ['c'] }];
    assert.strictEqual(pcWatch.pickSample(list, 14000, 1000).top[0], 'b'); // inside 10 to 15 s
    assert.strictEqual(pcWatch.pickSample(list, 16000, 3000).top[0], 'b'); // 13 to 16 s: mostly in 10 to 15 s
    assert.strictEqual(pcWatch.pickSample(list, 21000, 1000), 'wait'); // no sample after it yet
    assert.strictEqual(pcWatch.pickSample([], 21000, 1000), 'wait');
    assert.strictEqual(pcWatch.pickSample(list, 3000, 1000), null); // before anything was kept
});

test('busy programs: a live run\'s stutters get their sample saved once', () => {
    pcWatch.samples.length = 0;
    pcWatch.samples.push({ t: T0 + 55000, cpu: 40, memFreeMB: 9000, memTotalMB: 32000, top: [{ name: 'claude-workflow-board.exe', pct: 18 }] });
    const run = { id: 'run-live-pid7', stutters: [{ at: T0 + 54000, ms: 2000, also: 0, minimised: false }, { at: T0 + 58000, ms: 1200, also: 0, minimised: false }] };
    pcWatch.attach(run);
    const store = pcWatch.load(run.id);
    assert.deepStrictEqual(Object.keys(store), [String(T0 + 54000)]); // the second waits for a later sample
    assert.strictEqual(store[String(T0 + 54000)].top[0].name, 'claude-workflow-board.exe');
    pcWatch.samples.length = 0;
});

test('at a crash: a live run that ends badly keeps its last two samples; one that ends well keeps none', () => {
    const sample = (t, gameMB) => ({ t, cpu: 30, memFreeMB: 5800, memTotalMB: 64978, top: [{ name: 'obs64.exe', pct: 9 }], topMem: [{ name: 'obs64.exe', mb: 2150 }], gameMB });
    const live = (id) => ({ id, judgement: { result: 'running' } });
    const done = (id, result) => ({ id, judgement: { result } });
    pcWatch.samples.length = 0;
    pcWatch.samples.push(sample(T0 + 1000, 28000), sample(T0 + 6000, 28500), sample(T0 + 11000, 28848), sample(T0 + 16000, null)); // the last: the game was gone

    pcWatch.noteEnded([live('run-crash-pid1'), live('run-fine-pid2'), live('run-slow-pid3')], new Set(['run-crash-pid1', 'run-fine-pid2', 'run-slow-pid3']), T0);
    pcWatch.noteEnded([done('run-crash-pid1', 'crashed'), done('run-fine-pid2', 'good'), done('run-slow-pid3', 'unknown')], new Set(), T0 + 20000);
    const saved = pcWatch.atCrash('run-crash-pid1');
    assert.deepStrictEqual(saved.samples.map((s) => s.t), [T0 + 6000, T0 + 11000], 'the one nearest the end and the one before, with the game still there');
    assert.strictEqual(saved.samples[1].gameMB, 28848);
    assert.deepStrictEqual(saved.samples[1].topMem, [{ name: 'obs64.exe', mb: 2150 }]);
    assert.strictEqual(pcWatch.atCrash('run-fine-pid2'), null, 'a good run keeps nothing');
    assert.ok(pcWatch.atCrash('run-slow-pid3'), '"Result unknown" ended badly too');

    // ModRewind wasn't open while the run was live: nothing, and nothing is shown.
    pcWatch.noteEnded([done('run-unseen-pid4', 'crashed')], new Set(), T0 + 30000);
    assert.strictEqual(pcWatch.atCrash('run-unseen-pid4'), null);
    pcWatch.samples.length = 0;
});

test('timeline row: none, several, and "often busy"', () => {
    assert.strictEqual(stutters.summarize([], null), null);
    assert.strictEqual(stutters.summarize([{ at: 1, ms: 1500, also: 0, minimised: true }], null), null); // minimised only

    const list = [
        { at: 1000, ms: 2100, also: 0 },
        { at: 2000, ms: 3400, also: 2 },
        { at: 3000, ms: 1200, also: 0 },
        { at: 4000, ms: 1000, also: 0, minimised: true },
    ];
    const plain = stutters.summarize(list, null);
    assert.strictEqual(plain.count, 5); // three lines, two more counted on one
    assert.strictEqual(plain.longestMs, 3400);
    assert.strictEqual(plain.label, '5, longest 3.4 s');
    assert.strictEqual(plain.often, null);
    assert.deepStrictEqual(plain.lines.map((l) => l.at), [3000, 2000, 1000]); // newest first
    assert.ok(plain.lines.every((l) => l.busy === null)); // ModRewind wasn't open: no busy part

    const top = (...names) => ({ top: names.map((n, i) => ({ name: n, pct: 20 - i })) });
    const busy = { 1000: top('claude-workflow-board.exe', 'GoogleDriveFS.exe', 'MsMpEng.exe', 'x.exe'), 2000: top('Claude-Workflow-Board.exe', 'MsMpEng.exe'), 3000: top('MsMpEng.exe') };
    const often = stutters.summarize(list, busy);
    assert.strictEqual(often.often, 'claude-workflow-board.exe');
    assert.strictEqual(often.lines[2].busy.length, 3); // the 3 busiest only

    // No program on top at most of them: no "often busy".
    const split = stutters.summarize(list, { 1000: top('a.exe'), 2000: top('b.exe'), 3000: top('c.exe') });
    assert.strictEqual(split.often, null);
    // One sample is not "often".
    assert.strictEqual(stutters.summarize(list, { 1000: top('a.exe') }).often, null);

    // On the history: the run carries its row; a run without stutters carries none.
    const runs = [
        { id: 'r1', start: 100, stutters: list, judgement: { result: 'good', label: 'Good run', dot: 'g' } },
        { id: 'r2', start: 5000, stutters: [], judgement: { result: 'good', label: 'Good run', dot: 'g' } },
    ];
    const view = timeline.build({ runs, stutterBusy: { r1: busy } });
    const r1 = view.runs.find((r) => r.id === 'r1');
    assert.strictEqual(r1.stutters.label, '5, longest 3.4 s');
    assert.strictEqual(r1.stutters.often, 'claude-workflow-board.exe');
    assert.strictEqual(r1.result, 'good');
    assert.strictEqual(view.runs.find((r) => r.id === 'r2').stutters, null);
});
