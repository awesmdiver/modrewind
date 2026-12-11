'use strict';
// Crash Logger's freeze records and newer crash report sections. The files here are made up in the shapes its source
// writes (alandtse/CrashLoggerSSE at 7380e4d); made-up mod names; never a real game.

const { dirs, writeStory } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const records = require('../lib/freeze-clues/crashlogger-records');
const otherReports = require('../lib/freeze-clues/other-reports');
const crashReport = require('../lib/evidence/crash-report');
const crashFacts = require('../lib/evidence/crash-facts');
const seeWhy = require('../lib/see-why');

const T = new Date(2026, 11, 1, 19, 57, 0).getTime();
const MODS = { 'lockmod.dll': { id: 'lock-mod-1', name: 'Lock Mod' }, 'settingsmod.dll': { id: 'settings-mod-3', name: 'Settings Mod' } };
const owner = (file) => (MODS[String(file).toLowerCase()] ? { file, mod: MODS[String(file).toLowerCase()] } : { file, mod: null, notFromMod: true });

const frame = (i, text) => `\t[${String(i).padStart(2)}] 0x7FFE427C116A ${text}`;
const thread = (index, id, frames) => [
    `===== THREAD ${index} (ID: ${id}) =====`, 'REGISTERS:', '\tRAX 0x1D0              (size_t) [464]', '',
    '\tCALLSTACK:', ...frames.map((f, i) => frame(i, f)), '',
];
const MAIN = [
    '     ntdll.dll+009F0F4', '   LockMod.dll+0001234\tcall rax |  C:\\dev\\lock\\src\\Lock.cpp:10 void Lock::Wait(void) [?Wait@Lock@@QEAAXXZ]',
    '  SkyrimSE.exe+11B8613 -> 90879+0xA3\tmov [rsp+0x58], rax', 'ModRewindRunRecorder.dll+0000100', ' SettingsMod.dll+0000200',
];
function dump({ automatic = true } = {}) {
    return [
        '========================================', `THREAD DUMP (${automatic ? 'Automatic Freeze Detection' : 'Manual Trigger'})`, '========================================',
        'TIME: 2026-12-01 19:58:00', 'Skyrim SSE v1.6.1170', 'CrashLoggerSSE v1-29-2-0 Nov 1 2026 10:00:00',
        ...(automatic ? ['FREEZE DUMP (automatic): the main thread (id 4242) has not run a queued task for 45 s', 'Game window in foreground: yes',
            'Loading: save load no, loading menu closed', 'Process CPU while stalled: 10 ms/s against a healthy baseline of 900 ms/s (idle: likely a deadlock)',
            'Main thread CPU while stalled: 0 ms over 3 s', 'Threshold applied: 45 s (idle)', ''] : []),
        'Total Threads: 3', '',
        ...thread(7, 99, ['  OtherThing.dll+0000001']),
        ...thread(1, 4242, MAIN),
        '===== THREAD 2 (ID: 5) [CURRENT THREAD] =====', '',
    ].join('\r\n');
}

const RUN = { id: 'run-f', result: 'froze', label: 'Froze', dot: 'a', start: T - 240000, end: T + 10000, doing: 'playing' };
const RAW = { id: 'run-f', start: RUN.start, end: RUN.end, stops: [{ at: T, sinceMovedMs: 10000, minimised: false, loading: false, endedMs: null }] };

test('an automatic freeze record names its main thread; a hotkey record needs a known id, never the list\'s order', () => {
    const auto = records.parse(dump());
    assert.deepStrictEqual([auto.readable, auto.trigger, auto.mainThreadId, auto.logger], [true, 'Automatic Freeze Detection', 4242, 'CrashLoggerSSE 1-29-2-0']);
    assert.strictEqual(records.mainThreadOf(auto).id, 4242);
    const key = records.parse(dump({ automatic: false }));
    assert.strictEqual(key.mainThreadId, null);
    assert.strictEqual(records.mainThreadOf(key, 99).id, 99);
    assert.strictEqual(records.mainThreadOf(key), null);
    assert.strictEqual(records.analyseRecords([{ file: 'threaddump-x.log', time: T + 60000, parsed: key }], { owner }), null);
    assert.strictEqual(records.parse('Hang report').readable, false);
});

test('one record is one look: Possible, our own recorder left out, and See why says where it came from', () => {
    const a = records.analyseRecords([{ file: 'freezedump-x.log', time: T + 60000, parsed: records.parse(dump()) }], { owner });
    assert.deepStrictEqual(a.suspects.map((s) => [s.module, s.mark, s.role]), [['LockMod.dll', 'Possible', 'lead'], ['SettingsMod.dll', 'Possible', 'path']]);
    const m = seeWhy.forFreeze({ run: RUN, raw: RAW, view: null, records: a, reports: [{ source: 'crashlogger', name: 'Crash Logger', file: 'freezedump-x.log', time: T + 60000 }], olderLogger: '1.27.0' });
    assert.strictEqual(m.looked, true);
    assert.strictEqual(m.noClearCause, true);
    assert.strictEqual(m.loggerHint, null, 'a record is there, so nothing about versions');
    assert.deepStrictEqual(m.more[0].sources.map((s) => s.label), ["Crash Logger's record"]);
    assert.strictEqual(m.more[0].same, 'The only Crash Logger record of this freeze');
    const pop = m.more[0].popups.crashlogger;
    assert.match(pop.rows[0].text, /^In Crash Logger's record of this freeze, this mod's code was the first mod's code found/);
    assert.strictEqual(pop.technical.error, 'From freezedump-x.log');
    assert.strictEqual(pop.technical.steps[1].fn, 'Lock::Wait');
    assert.match(seeWhy.summaryText(m), /Possible: Lock Mod \(LockMod\.dll\)/);
});

test('records alone never reach Likely, however many agree; beside our checks a record is a second source', () => {
    const parsed = records.parse(dump());
    const a = records.analyseRecords([0, 1, 2].map((i) => ({ file: `threaddump-${i}.log`, time: T + 60000 + i, parsed })), { owner });
    assert.deepStrictEqual([a.suspects[0].mark, a.suspects[0].why, a.suspects[0].seenIn], ['Possible', 'rough-reading', 3]);
    const alone = seeWhy.forFreeze({ run: RUN, raw: RAW, view: null, records: a });
    assert.deepStrictEqual([alone.noClearCause, alone.tryStep, alone.card], [true, null, null]);
    assert.strictEqual(alone.more[0].popups.crashlogger.rows[3].text, "A Crash Logger record can list code left over from earlier, so records alone can't earn more than Possible.");
    const clues = {
        checks: 12, cycles: 0, mainStack: [], firstChain: null, firstHolders: [],
        suspects: [{ mark: 'Likely', why: 'lead-every-check', role: 'lead', module: 'lockmod.dll', mod: MODS['lockmod.dll'], seenIn: 12, of: 12, state: 'blocked', changed: [] }],
    };
    const m = seeWhy.forFreeze({ run: RUN, raw: RAW, view: null, clues, records: a });
    assert.deepStrictEqual(m.rows.map((r) => [r.name, r.sources.map((s) => s.key)]), [['Lock Mod', ['freeze-checks', 'crashlogger']], ['Settings Mod', ['crashlogger']]]);
    assert.strictEqual(m.rows[0].same, '12 of 12 checks of this freeze');
    // The Likely row's record pop-up does not explain a Possible mark.
    assert.ok(!m.rows[0].popups.crashlogger.rows.some((r) => r.label === 'Why this mark'));
    assert.strictEqual(m.rows[0].popups.crashlogger.title, 'Lock Mod: why Likely');
});

test('records are found by time, and one from before the freeze is left out', () => {
    const put = (name, at) => { const p = path.join(dirs.crashReports, name); fs.writeFileSync(p, dump()); fs.utimesSync(p, new Date(at), new Date(at)); };
    put('freezedump-2026-12-01-19-58-00.log', T + 60000);
    put('threaddump-2026-12-01-19-55-00.log', T - 120000); // pressed while the game was fine
    put('threaddump-2026-12-01-20-30-00.log', T + 33 * 60000); // long after
    const found = records.duringFreeze(RAW, otherReports.forRun(RAW));
    assert.deepStrictEqual(found.map((r) => r.file), ['freezedump-2026-12-01-19-58-00.log']);
    const stuckLoad = { ...RAW, stops: [{ ...RAW.stops[0], sinceMovedMs: 180000, stuckLoad: true }] };
    assert.deepStrictEqual(records.duringFreeze(stuckLoad, otherReports.forRun(RAW)).map((r) => r.file), found.map((r) => r.file), 'a stuck load\'s minutes of quiet do not move the start back');
    assert.deepStrictEqual(otherReports.forRun(RAW, { nextStart: T + 30000 }).filter((r) => r.time > T), [], 'never into the next run');
    const a = records.forRun(RAW, {}, found);
    assert.strictEqual(a.checks, 1);
    assert.ok(otherReports.read(RAW, 'crashlogger', found[0].file).includes('THREAD DUMP'));
});

test('an older Crash Logger gets one line; a newer one, or a stale log, none', () => {
    const log = path.join(dirs.crashReports, 'CrashLogger.log');
    fs.writeFileSync(log, '[01:35:53.717] [1] [I] CrashLogger v1-27-0-0\n');
    assert.strictEqual(records.olderVersion({ start: Date.now() - 1000 }), '1.27.0');
    assert.strictEqual(records.olderVersion({ start: Date.now() + 3600000 }), null);
    const m = seeWhy.forFreeze({ run: RUN, raw: RAW, view: null, olderLogger: '1.27.0' });
    assert.strictEqual(m.loggerHint, 'Crash Logger 1.28.0 or newer can record a freeze by itself. You have 1.27.0.');
    fs.writeFileSync(log, '[x] [1] [I] CrashLogger v1-28-0-0\n');
    assert.strictEqual(records.olderVersion({ start: Date.now() - 1000 }), null);
});

const REPORT = [
    'CRASH TIME: 2026-12-01 19:58:00', 'Skyrim SSE v1.6.1170', 'CrashLoggerSSE v1-29-2-0 Nov 1 2026 10:00:00', '',
    'Unhandled exception "EXCEPTION_ACCESS_VIOLATION" at 0x7FF700000000 SkyrimSE.exe+0001000',
    'Access Violation: Tried to read memory at 0x000000000018',
    'ACCESS VIOLATION ANALYSIS:', '\tInstruction: mov rax, [rcx+0x18]', '\tMemory Operand: [base=rcx, index=none, scale=0, disp=+0x18]',
    '\tBase Register: rcx = 0x0000000000000000 (likely invalid)', '\tComputed Address: 0x0000000000000018', '',
    'MODEL LOADING (this thread):', '\tloading now (resource ids on the stack, innermost first):', '\t\t[RSP+0x20] meshes\\armor\\madeup.nif',
    '\trecent Demand requests (newest first):', '\t\t    1.250 ms ago  meshes\\clutter\\older.nif', '',
    'CALL STACK ([P]robable / [S]tack scan):', '\t[0][P] 0x7FF700001000 SkyrimSE.exe+0001000', '',
    'SKSE PLUGINS:', '\tLockMod.dll v1.2.3 md5:0123456789abcdef0123456789abcdef', '',
    'GAME STATE:', '\tMain loop: active', '\tOpen menus: HUD Menu, Loading Menu (game paused)', '\tPlayer: interior cell "Made-up Barrow" [000151FC], position (1.0, 2.0, 3.0), 3D loaded', '',
    'PLUGINS:', '\tLight: 0\tRegular: 0\tTotal: 0', '',
    'MISSING MASTERS (FATAL: data load aborted before any plugin was loaded):', '\tPatch.esp -> Gone.esm: NOT FOUND', '\tOther.esp -> Gone.esm: NOT FOUND',
    '\tFix: install the missing file(s), or disable the plugin(s) that depend on them:', '\t\tmissing: Gone.esm',
].join('\n');

test("a newer crash report's added sections show in Other findings and Technical details; an older one is unchanged", () => {
    const p = crashReport.parse(REPORT);
    assert.deepStrictEqual(p.loadingModels, ['meshes\\armor\\madeup.nif'], 'only what was being loaded, not what was merely recent');
    assert.deepStrictEqual(p.missingMasters, [{ missing: 'Gone.esm', neededBy: ['Patch.esp', 'Other.esp'] }]);
    assert.deepStrictEqual(p.sksePlugins, [{ name: 'LockMod.dll', version: '1.2.3' }]);
    assert.strictEqual(p.access.length, 3);
    const build = (text) => {
        const facts = crashFacts.build({ id: 'c', pid: 1, time: T, report: { parsed: crashReport.parse(text), file: 'crash-x.log', matchedBy: 'time' }, owner });
        return { crash: facts, suspects: [], like: { crashes: [] }, other: { overlays: [], windows: [] } };
    };
    const m = seeWhy.forCrash({ run: { id: 'c', result: 'crashed', start: T - 60000, end: T }, ev: build(REPORT), view: null, now: T });
    assert.deepStrictEqual(m.other.map((o) => [o.name, o.detail]), [
        ['Missing master: Gone.esm', "Patch.esp and Other.esp need it, so Skyrim couldn't load your plugins."],
        ['A model was being loaded', 'meshes\\armor\\madeup.nif'],
        ['Where the game was', 'A loading screen was up · Indoors: Made-up Barrow'],
    ]);
    assert.match(seeWhy.summaryText(m), /Missing master: Gone\.esm: Patch\.esp and Other\.esp need it/);
    const old = build(['CRASH TIME: 2026-12-01 19:58:00', 'Unhandled exception "EXCEPTION_ACCESS_VIOLATION" at 0x7FF700000000', 'PROBABLE CALL STACK:', '\t[0] 0x7FF700001000 SkyrimSE.exe+0001000'].join('\n'));
    assert.strictEqual(old.crash.reportDetails, undefined);
    assert.deepStrictEqual(seeWhy.forCrash({ run: { id: 'c', result: 'crashed', start: T - 60000, end: T }, ev: old, view: null, now: T }).other, []);
});

test("the app's See why for a froze run reads a record lying beside the crash reports", async () => {
    const story = writeStory();
    const runFile = story.runs.find((r) => r.text.includes('"pid":1002'));
    const stopped = runFile.text.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.event === 'stopped');
    const at = Date.parse(stopped.t) + 20000;
    for (const f of fs.readdirSync(dirs.crashReports)) fs.rmSync(path.join(dirs.crashReports, f));
    const file = path.join(dirs.crashReports, 'freezedump-2026-11-20-12-00-00.log');
    fs.writeFileSync(file, dump());
    fs.utimesSync(file, new Date(at), new Date(at));
    const { buildApp } = require('../server');
    const server = buildApp().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/api/runs/${runFile.name.replace(/\.jsonl$/, '')}/see-why`);
        const m = await res.json();
        assert.strictEqual(res.status, 200);
        assert.deepStrictEqual([m.kind, m.looked, m.reports.map((r) => r.source)], ['freeze', true, ['crashlogger']]);
        // No deployment record here, so no mod is named; the record's main thread was still read.
        assert.strictEqual(m.technical.error, 'From freezedump-2026-11-20-12-00-00.log');
    } finally { server.close(); server.closeAllConnections(); }
});
