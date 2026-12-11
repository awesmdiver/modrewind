'use strict';
// Reading all of Vortex's deployment record, naming files when there is none (Mod Organizer 2), and the crash report
// layouts and record look-ups around them. Made-up mod names; never a real game.

const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const filesToMods = require('../lib/evidence/files-to-mods');
const crashReport = require('../lib/evidence/crash-report');
const crashFacts = require('../lib/evidence/crash-facts');
const suspects = require('../lib/evidence/suspects');
const knownCrashes = require('../lib/evidence/known-crashes');
const kinds = require('../lib/evidence/module-kinds');
const crashType = require('../lib/evidence/crash-type');
const evidence = require('../lib/evidence');
const leftOn = require('../lib/left-on');
const records = require('../lib/freeze-clues/crashlogger-records');
const otherReports = require('../lib/freeze-clues/other-reports');
const freezeClues = require('../lib/freeze-clues');
const { analyse } = require('../lib/freeze-clues/analyse');
const seeWhy = require('../lib/see-why');
const { writeJsonAtomic } = require('../lib/data-dir');

const T = Date.parse('2026-12-01T19:57:00Z');
const MIN = 60000;

// ---------------------------------------------------------------- the deployment record

const RECORD = {
    version: 1, gameId: 'skyrimse', deploymentTime: T, targetPath: 'C:\\Games\\Skyrim\\Data',
    files: [
        { relPath: 'Merged.dll', source: 'merged-mod', merged: ['a', 'b'], extra: { source: 'not-this', list: [] } },
        { relPath: 'After.dll', source: 'after-mod', merged: [] },
        { relPath: 'Last.esp', source: 'last-mod' },
    ],
};
const written = (name, text) => {
    const file = path.join(dirs.root, name);
    fs.writeFileSync(file, text);
    return file;
};
const sources = (scan) => Object.values(scan.files).map((f) => `${f.relPath}=${f.source}`);
const ALL = ['Merged.dll=merged-mod', 'After.dll=after-mod', 'Last.esp=last-mod'];

test('a file with its own lists does not end the list of files', async () => {
    const scan = await filesToMods.scanManifest(written('indented.json', JSON.stringify(RECORD, null, 2)));
    assert.deepStrictEqual(sources(scan), ALL);
    assert.deepStrictEqual([scan.deploymentTime, scan.gameId, scan.targetPath], [T, 'skyrimse', RECORD.targetPath]);
});

test('a small record on one line is read whole; a record cut off part way is an error', async () => {
    assert.deepStrictEqual(sources(await filesToMods.scanManifest(written('compact.json', JSON.stringify(RECORD)))), ALL);
    const half = JSON.stringify(RECORD, null, 2);
    await assert.rejects(filesToMods.scanManifest(written('half.json', half.slice(0, half.indexOf('After.dll')))), /cut off/);
});

// ---------------------------------------------------------------- no deployment record

const unknown = (file) => ({ file, mod: null, unknown: true });
const f = (module, offset = '0x1000') => ({ module, offset });
const check = (i, walk) => ({ i, t: T + i * 1000, mainChain: null, cycles: [], modules: [], stacks: [{ tid: 1, role: 'main', walk, scan: [] }] });

test('with no deployment record a freeze still names the files, saying the mod is unknown', () => {
    const walk = [f('ntdll.dll'), f('LockMod.dll'), f('SkyrimSE.exe'), f('SettingsMod.dll')];
    const a = analyse({ checks: [0, 1, 2].map((i) => check(i, walk)) }, { owner: unknown });
    assert.deepStrictEqual(a.suspects.map((s) => [s.module, s.role, s.mark]), [['LockMod.dll', 'lead', 'Likely'], ['SettingsMod.dll', 'path', 'Possible']]);
    const run = { id: 'r', result: 'froze', start: T - MIN, end: T + MIN };
    const model = seeWhy.forFreeze({ run, raw: { stops: [] }, view: null, clues: a });
    const row = [...model.rows, ...model.more][0];
    assert.deepStrictEqual([row.name, row.modId, row.notes], ['LockMod.dll', null, ['mod unknown']]);
    assert.strictEqual(model.card, null, 'nothing to turn off without a mod');
});

test('with no deployment record a crash keeps the other files on its path, and where a lead far down sits', () => {
    const many = Array.from({ length: 12 }, (_, i) => `\t[${i}][P] 0x1 ${i % 2 ? 'ucrtbase.dll' : 'SkyrimSE.exe'}+10`);
    const text = (frames) => ['Skyrim SSE v1.6.1170', 'CrashLoggerSSE v1.28.0', 'CRASH TIME: 2026-12-01 19:57:00',
        'Unhandled exception "EXCEPTION_ACCESS_VIOLATION" at 0x1 SkyrimSE.exe+0x1234', '', 'CALL STACK:', ...frames, ''].join('\n');
    const build = (frames) => crashFacts.build({ id: 'c', time: T, report: { parsed: crashReport.parse(text(frames)), matchedBy: 'process id' }, owner: unknown });
    const two = build(['\t[0][P] 0x1 FirstThing.dll+10', '\t[1][P] 0x1 SecondThing.dll+20']);
    assert.deepStrictEqual(suspects.rate(two, [two]).suspects.map((s) => s.module), ['FirstThing.dll', 'SecondThing.dll']);
    const far = build([...many, '\t[12][P] 0x1 FarThing.dll+30']);
    const [lead] = suspects.rate(far, [far]).suspects;
    assert.deepStrictEqual([lead.module, lead.places['crash-report'].offset], ['FarThing.dll', '0x30']);
});

// ---------------------------------------------------------------- crash report layouts

test('crash report: dotted versions, 0x offsets, padded numbers, bare registers and light plugins are read', () => {
    const r = crashReport.parse(['SkyrimSE v1.6.1170', 'CrashLoggerSSE v1.28.0 Oct 25 2026',
        'Unhandled exception "EXCEPTION_ACCESS_VIOLATION" at 0x7FF7 SkyrimSE.exe+0x1234', '',
        'POSSIBLE RELEVANT OBJECTS:', '\tRSP+0x50: (TESTopic*) "Hit" [0x00013EBB] ("Talk.esp")', '',
        'CALL STACK ([P]robable / [S]tack scan):', '\t[0 ][P] 0x7FF7 SkyrimSE.exe+0x1234', '',
        'REGISTERS:', '\tRAX 0x0', '\tRCX 0x5 (size_t) [5]', '',
        'PLUGINS:', '\t[ 0]     Skyrim.esm', '\t[FE:  0] First.esl', '\t[FE 001] Second.esl', ''].join('\n'));
    assert.deepStrictEqual([r.gameVersion, r.logger, r.error.offset, r.frames[0].offset], ['1.6.1170', 'CrashLoggerSSE 1.28.0', '0x1234', '0x1234']);
    assert.deepStrictEqual([r.registers.RAX.value, r.registers.RCX.value, r.objects[0].where], ['0x0', '0x5', 'RSP+0x50']);
    assert.deepStrictEqual(r.plugins.map((p) => `${p.index} ${p.name}`), ['0 Skyrim.esm', 'FE:0 First.esl', 'FE:001 Second.esl']);
});

test('crash report: a record written on the lines under its register (Crash Logger before 1.20.1) is read', () => {
    const r = crashReport.parse(['REGISTERS:', '\tRSI 0x2326C9C1AE0      (TESObjectREFR*)',
        '\t\tObject Reference: None', '\t\tParentCell: ---', '\t\t\tFile: "Place.esp"', '\t\t\tName: "A Place"', '\t\t\tFormID: 0x00016EA1',
        '\t\tFile: "Object.esp"', '\t\tFormID: 0x2C08C78A', '\t\tName: "A Chair"',
        '\tRDI 0x1  (TESNPC*) "Someone" [0xFE000001] ("Npc.esp")', '\t\tFile: "Elsewhere.esp"', ''].join('\n'));
    assert.deepStrictEqual(r.registers.RSI.object, { type: 'TESObjectREFR', name: 'A Chair', formId: '0x2C08C78A', plugin: 'Object.esp' });
    assert.strictEqual(r.registers.RDI.object.plugin, 'Npc.esp');
});

test('Crash Logger freeze record: padded numbers, 0x offsets and a dotted version are read', () => {
    const p = records.parse(['THREAD DUMP (hotkey)', 'CrashLoggerSSE v1.28.0', '===== THREAD 1 (ID: 7) =====', '\tCALLSTACK:', '\t[0 ] 0x7FF7 LockMod.dll+0x1A2B', ''].join('\n'));
    assert.deepStrictEqual([p.logger, p.threads[0].frames[0].offset], ['CrashLoggerSSE 1.28.0', '0x1A2B']);
});

// ---------------------------------------------------------------- known crashes, kinds, types

test('known crashes: 1.6 ids are never looked up in the 1.5.97 game, and the exception alone does not outvote a sign', () => {
    const db = { offsetOf: () => 0x500 };
    const catalogue = { fixes: [{ key: 'K', line: 'l', link: 'x', faults: [{ module: 'SkyrimSE.exe', offset: '0x100', id: 7 }], exceptions: ['EXCEPTION_ACCESS_VIOLATION'], registers: [{ register: 'RBX', value: '0xFFFF000000000001' }] }] };
    const crash = (gameVersion, offset, registers) => ({ gameVersion, faults: [{ module: 'SkyrimSE.exe', offset }], registers, exceptionName: 'EXCEPTION_ACCESS_VIOLATION' });
    assert.strictEqual(knownCrashes.match(crash('1.5.97', '0x500', null), { db, catalogue }).length, 0);
    assert.strictEqual(knownCrashes.match(crash('1.6.640', '0x500', null), { db, catalogue }).length, 1);
    assert.strictEqual(knownCrashes.match(crash('1.6.1170', '0x100', { RBX: '0xFFFF000000000001' }), { catalogue }).length, 1);
    assert.strictEqual(knownCrashes.match(crash('1.6.1170', '0x100', { RBX: '0xFFFF000000000000' }), { catalogue }).length, 0, 'one apart in the last of 64 bits');
});

test('module kinds: Windows own folder wins over a framework name; the video player and loaders are not mods', () => {
    assert.strictEqual(kinds.kindOf('d3d11.dll', 'C:\\Windows\\System32\\d3d11.dll'), 'windows');
    assert.strictEqual(kinds.kindOf('d3d11.dll', 'C:\\Games\\Skyrim\\d3d11.dll'), 'framework');
    assert.strictEqual(kinds.kindOf('nvspcap64.dll', 'C:\\Windows\\System32\\nvspcap64.dll'), 'overlay');
    assert.strictEqual(kinds.kindOf('bink2w64.dll'), 'windows');
    assert.strictEqual(kinds.kindOf('sksevr_steam_loader.dll'), 'framework');
    assert.strictEqual(kinds.systemPath('d3d11.dll'), null);
    const [e] = crashFacts.entries([{ module: 'comctl32.dll', offset: '0x1' }], unknown);
    assert.strictEqual(e.kind, process.platform === 'win32' ? 'windows' : 'other');
});

test('our own game plugin found only by a stack scan is not named', () => {
    const list = crashFacts.entries([{ module: 'ModRewindRunRecorder.dll', offset: '0x1', how: 'scan' }, { module: 'Real.dll', offset: '0x2', how: 'scan' }], unknown);
    assert.strictEqual(crashFacts.lead(list).module, 'Real.dll');
    const walked = crashFacts.entries([{ module: 'ModRewindRunRecorder.dll', offset: '0x1', how: 'probable' }], unknown);
    assert.strictEqual(crashFacts.lead(walked).module, 'ModRewindRunRecorder.dll', 'a probable line still says so');
});

test('crash types: no plugin borrowed from the object above, nothing from the raw stack, A0D789 only as the offset', () => {
    const files = crashType.objectReferenceFiles(['REGISTERS:', '\tRAX 0x1 (TESNPC*) "A" [0x1] ("Above.esp")', '\tRSI 0x2 (TESObjectREFR*)', '\t\tObject Reference: None', ''].join('\n'));
    assert.deepStrictEqual(files, []);
    const HEAD = 'Unhandled exception "EXCEPTION_ACCESS_VIOLATION" at 0x7FF7A0D789000 SkyrimSE.exe+0000100';
    const onStack = [HEAD, 'POSSIBLE RELEVANT OBJECTS:', '\tRSP+920: (BGSSaveLoadManager*)', '', 'STACK:', '\t[RSP+920 ] 0x1 (BGSSaveLoadManager*)', ''].join('\n');
    assert.strictEqual(crashType.detect({ reportText: onStack }), null);
    assert.strictEqual(crashType.detect({ reportText: [HEAD, 'REGISTERS:', '\tRCX 0x1 (BGSSaveLoadManager*)', ''].join('\n') }).key, 'save-load');
    assert.strictEqual(crashType.detect({ reportText: HEAD.replace('+0000100', '+0A0D789') }).key, 'a0d789');
});

// ---------------------------------------------------------------- look-ups and windows

test('a patch that had already taken the shared file before its mod was turned off is still found', () => {
    const dir = path.join(dirs.root, 'deployments-patch-first');
    fs.mkdirSync(dir, { recursive: true });
    const dll = 'skse\\plugins\\thing.dll';
    const snap = (time, files) => writeJsonAtomic(path.join(dir, `data-${time}.json`), { files });
    snap(1000, { [dll]: { relPath: 'thing.dll', source: 'M' }, 'thing.esp': { relPath: 'thing.esp', source: 'M' } });
    snap(2000, { [dll]: { relPath: 'thing.dll', source: 'P' }, 'thing.esp': { relPath: 'thing.esp', source: 'M' } });
    const mine = leftOn.filesBeforeFrom(dir)('M', 3000).map((x) => x.relPath).sort();
    assert.deepStrictEqual(mine, ['thing.dll', 'thing.esp']);
});

test('changes since the last good run count from when that run started', () => {
    const runs = [{ start: T, end: T + 30 * MIN, judgement: { result: 'good' } }];
    const entries = [{ seq: 1, modId: 'm', kind: 'updated', time: new Date(T + 10 * MIN).toISOString() }];
    const changes = evidence.changesSinceGood({ time: T + 61 * MIN, runStart: T + 60 * MIN }, runs, entries);
    assert.strictEqual(changes('m').length, 1);
});

test("another mod's freeze report written after the next run began is not this run's", () => {
    const dir = process.env.MODREWIND_BLACKBOX_DIR;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'Hang_next.txt');
    fs.writeFileSync(file, 'x');
    fs.utimesSync(file, new Date(T + 3 * MIN), new Date(T + 3 * MIN));
    const run = { start: T, end: T + MIN };
    assert.strictEqual(otherReports.forRun(run).length, 1);
    assert.strictEqual(otherReports.forRun(run, { nextStart: T + 2 * MIN }).length, 0);
});

test('the freeze that ended the run never borrows the checks of an earlier one the game got over', () => {
    const store = path.join(dirs.data, 'freeze-clues');
    fs.mkdirSync(store, { recursive: true });
    const earlier = { stopAt: T, startedAt: T, checks: [check(0, [f('LockMod.dll')])] };
    writeJsonAtomic(path.join(store, 'run-two-stops.json'), { captures: [earlier] });
    const raw = { id: 'run-two-stops', start: T - MIN, pid: 1, stops: [{ at: T, endedMs: 5000 }, { at: T + 10 * MIN, endedMs: null }] };
    assert.strictEqual(freezeClues.forRun(raw), null);
    assert.strictEqual(freezeClues.forRun({ ...raw, stops: [raw.stops[0]] }).checks, 1);
});
