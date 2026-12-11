'use strict';
// What kind of crash this is (lib/evidence/crash-type.js, signs from Phostwood's Crash Analyzer), the changes on the
// files it names (lib/evidence/file-changes.js), and how they reach the main page's line and See why's model.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const crashType = require('../lib/evidence/crash-type');
const fileChanges = require('../lib/evidence/file-changes');
const knownCrashes = require('../lib/evidence/known-crashes');
const crashLine = require('../lib/crash-line');
const seeWhy = require('../lib/see-why');
const ex = require('./fixtures/see-why-examples');

const HEAD = ['Skyrim SE v1.6.1170', 'CrashLogger v1.20.1', 'Unhandled exception "EXCEPTION_ACCESS_VIOLATION" at 0x7FF700112233 SkyrimSE.exe+1B2C3D', ''];
// Crash Logger's newer format (the object's plugin on the register line, the place's under ParentCell).
const NEW = [...HEAD, 'REGISTERS:',
    '\tRSI 0x26F554CD4E0      (TESObjectREFR*) [0x3B08C78A] ("DynDOLOD.esp")',
    '\t\tObject Reference: None',
    '\t\tParentCell: ---',
    '\t\t\tFile: "DynDOLOD.esp"',
    '\t\t\tModified by: Skyrim.esm -> DynDOLOD.esp',
    '\t\tModified by: Skyrim.esm -> DynDOLOD.esp',
    '\tRDI 0x1  (Character*) [0xFE0A684D] ("AetheriusSpells.esp")',
    '\t\tObject Reference: None',
    '\t\tParentCell: ---',
    '\t\t\tFile: "Skyrim.esm"',
    '', 'MODULES:', '\tSkyrimSE.exe 0x7FF700000000', ''].join('\n');
// The older format: plain File: lines, no plugin on the register line.
const OLD = [...HEAD, 'REGISTERS:',
    '\tRSI 0x2326C9C1AE0      (TESObjectREFR*)',
    '\t\tObject Reference: None',
    '\t\tParentCell: ---',
    '\t\t\tFile: "Crimson Patch.esp"',
    '\t\tFile: "Crimson Blood Armor.esp"',
    '\t\tModified by: Crimson Blood Armor.esp',
    '', 'MODULES:', ''].join('\n');
const NOTHING = [...HEAD, 'REGISTERS:', '\tRAX 0x0', '', 'MODULES:', '\tSkyrimSE.exe 0x7FF700000000', ''].join('\n');

test('Object Reference: None is named, with the files it names and what each is (never base game files)', () => {
    const t = crashType.detect({ reportText: NEW, errorName: 'EXCEPTION_ACCESS_VIOLATION' });
    assert.strictEqual(t.key, 'object-reference-none');
    assert.strictEqual(t.technical, 'Object Reference: None');
    assert.strictEqual(t.headline, "A mod pointed at something that isn't there");
    assert.deepStrictEqual(t.files, [
        { file: 'DynDOLOD.esp', what: ['an object in the world', 'a place'] },
        { file: 'AetheriusSpells.esp', what: ['an object in the world'] },
    ], 'Skyrim.esm is never listed');
    const o = crashType.detect({ reportText: OLD });
    assert.deepStrictEqual(o.files.map((f) => `${f.file}: ${f.what.join(' + ')}`), ['Crimson Blood Armor.esp: an object in the world', 'Crimson Patch.esp: a place']);
});

test('a report that matches nothing names no type', () => {
    assert.strictEqual(crashType.detect({ reportText: NOTHING, errorName: 'EXCEPTION_ACCESS_VIOLATION' }), null);
    assert.strictEqual(crashType.detect({ reportText: '' }), null);
    assert.strictEqual(crashType.detect(null), null);
});

test('the other kinds read from their own signs', () => {
    assert.strictEqual(crashType.detect({ reportText: NOTHING, errorName: 'EXCEPTION_INT_DIVIDE_BY_ZERO' }).key, 'divide-by-zero');
    assert.strictEqual(crashType.detect({ reportText: NOTHING.replace('SkyrimSE.exe+1B2C3D', 'SkyrimSE.exe+A0D789') }).key, 'a0d789');
    const save = NOTHING.replace('\tRAX 0x0', '\tRAX 0x0\n\t[ 3] 0x7FF7 SkyrimSE.exe+1 BGSSaveLoadManager::Load');
    assert.strictEqual(crashType.detect({ reportText: save }).key, 'save-load');
    const strings = NOTHING.replace('\tRAX 0x0', '\tRAX 0x0\n\tx.STRINGS BGSStoryManagerBranchNode PlayerCharacter');
    assert.strictEqual(crashType.detect({ reportText: strings }).key, 'strings-file');
});

test('a crash type never replaces a Crash Fix Compendium match: both come out', () => {
    const catalogue = { fixes: [{ key: 'SampleFix', line: 'A known one', link: 'https://example.invalid', faults: [{ module: 'SkyrimSE.exe', offset: 0x1B2C3D }] }] };
    const known = knownCrashes.match({ gameVersion: '1.6.1170', fault: { module: 'SkyrimSE.exe', offset: 0x1B2C3D }, registers: {}, exceptionName: 'EXCEPTION_ACCESS_VIOLATION', reportText: NEW }, { catalogue });
    assert.deepStrictEqual(known.map((k) => k.key), ['SampleFix']);
    assert.strictEqual(crashType.detect({ reportText: NEW }).key, 'object-reference-none');
});

// ---------------------------------------------------------------- the changes on the named files

const T0 = Date.parse('2026-12-05T20:00:00');
const at = (min) => new Date(T0 + min * 60000).toISOString();
const runs = [
    { id: 'good', start: T0 - 30 * 60000, end: T0 - 10 * 60000, judgement: { result: 'good' } },
    { id: 'r1', start: T0 + 2 * 60000, end: T0 + 8 * 60000, judgement: { result: 'closed' } },
    { id: 'r2', start: T0 + 12 * 60000, end: T0 + 15 * 60000, judgement: { result: 'closed' } },
    { id: 'crash', start: T0 + 20 * 60000, end: T0 + 23 * 60000, judgement: { result: 'crashed' } },
];
const unit = { time: T0 + 23 * 60000, runStart: T0 + 20 * 60000 };
const rule = (type, id) => ({ type, reference: { id } });
const entries = [
    { seq: 1, time: at(-60), kind: 'ruleAdded', modId: 'dyn', modName: 'DynDOLOD', after: rule('after', 'old-mod'), batch: null },   // before the good run
    { seq: 2, time: at(1), kind: 'ruleAdded', modId: 'dyn', modName: 'DynDOLOD', after: rule('after', 'jay'), batch: null },
    { seq: 3, time: at(10), kind: 'ruleRemoved', modId: 'dyn', modName: 'DynDOLOD', before: rule('after', 'env'), batch: null },
    { seq: 4, time: at(10), kind: 'ruleAdded', modId: 'dyn', modName: 'DynDOLOD', after: rule('before', 'env'), batch: null },       // with 3: one "Rule changed"
    { seq: 5, time: at(11), kind: 'ruleAdded', modId: 'other', modName: 'Other Mod', after: rule('after', 'unrelated'), batch: null }, // not on the file
    { seq: 6, time: at(5), kind: 'ruleAdded', modId: 'collection_x', modName: 'A Collection', after: rule('requires', 'dyn'), batch: null }, // collection: never counted
    { seq: 7, time: at(18), kind: 'ruleAdded', modId: 'other', modName: 'Other Mod', after: rule('after', 'dyn'), batch: null },     // another mod's rule pointing at it
    { seq: 8, time: at(30), kind: 'ruleAdded', modId: 'dyn', modName: 'DynDOLOD', after: rule('after', 'later'), batch: null },     // after the crashed run started
];
const ownerOf = (f) => (/dyn/i.test(f) ? { mod: { id: 'dyn', name: 'DynDOLOD' } } : { mod: null, notFromMod: true });
const names = { id: 'x' };

test('changes on a named file: since the last good run, newest first, a pair is one Rule changed, runs ago counted', () => {
    const [dyn, aeth] = fileChanges.forFiles([{ file: 'DynDOLOD.esp', what: ['a place'] }, { file: 'AetheriusSpells.esp', what: [] }], { entries, runs, unit, owner: ownerOf });
    assert.deepStrictEqual(dyn.changes.map((c) => [c.pill, c.direction, c.other, c.ago]), [
        ['Rule added', 'Loaded after by', 'Other Mod', 'before this run'],
        ['Rule changed', 'Now loads before (was after)', 'env', '1 run ago'],
        ['Rule added', 'Loads after', 'jay', '2 runs ago'],
    ]);
    assert.deepStrictEqual(dyn.changes.map((c) => c.seqs[0]), [7, 4, 2]);
    assert.deepStrictEqual(dyn.older.map((c) => c.seqs[0]), [1], 'the older change waits behind "Show older changes"');
    assert.strictEqual(fileChanges.ruleChangeCount([dyn, aeth]), 3);
    assert.deepStrictEqual(aeth.changes, [], 'a file nothing touched');
    assert.ok(!dyn.changes.some((c) => [5, 6, 8].includes(c.seqs[0])), 'not another mod, not a collection, not after the run began');
});

test('a rule that was only re-saved the same is not a change', () => {
    const same = [
        { seq: 20, time: at(3), kind: 'ruleRemoved', modId: 'dyn', modName: 'DynDOLOD', before: rule('after', 'jay'), batch: 'b' },
        { seq: 21, time: at(3), kind: 'ruleAdded', modId: 'dyn', modName: 'DynDOLOD', after: rule('after', 'jay'), batch: 'b' },
    ];
    const [dyn] = fileChanges.forFiles([{ file: 'DynDOLOD.esp', what: [] }], { entries: same, runs, unit, owner: ownerOf });
    assert.deepStrictEqual(dyn.changes, []);
});

// ---------------------------------------------------------------- the main page line and See why

test('the main page line: the type, the first file and "N more", only the rule changes counted', () => {
    const type = crashType.detect({ reportText: NEW });
    const files = fileChanges.forFiles(type.files, { entries, runs, unit, owner: ownerOf });
    const ev = { ...ex.exampleB(T0), crashType: type, fileChanges: files };
    const line = crashLine.summarize(ev);
    assert.deepStrictEqual(line.type, { technical: 'Object Reference: None', short: 'a missing object', file: 'DynDOLOD.esp', moreFiles: 1, ruleChanges: 3 });
    const none = crashLine.summarize({ ...ex.exampleB(T0), crashType: null });
    assert.deepStrictEqual(none.type, { unknown: true }, 'nothing invented: it says the type is not recognised');
});

test('See why: the headline card, the files, the changes, and a button only for a change the history can open', () => {
    const type = crashType.detect({ reportText: NEW });
    const files = fileChanges.forFiles(type.files, { entries, runs, unit, owner: ownerOf });
    const ev = { ...ex.exampleB(T0), crashType: type, fileChanges: files };
    const view = { runs: [{ id: 'r', rows: [{ seq: 7 }, { type: 'batch', id: 'b', rows: [{ seq: 4 }] }, { seq: 9, steps: [{ seq: 2 }] }] }], lastGoodRunId: 'good' };
    const m = seeWhy.forCrash({ run: { id: 'run-x', label: 'Crashed', dot: 'r', start: T0, end: T0 + 1000 }, ev, view, now: T0 });
    assert.strictEqual(m.crashType.headline, "A mod pointed at something that isn't there");
    assert.deepStrictEqual(m.crashType.files, [{ file: 'DynDOLOD.esp', what: 'an object in the world, and a place' }, { file: 'AetheriusSpells.esp', what: 'an object in the world' }]);
    assert.strictEqual(m.crashType.credit.line, "Crash types from Phostwood's Crash Analyzer (GPL-3.0).");
    const dyn = m.fileChanges[0];
    assert.deepStrictEqual(dyn.changes.map((c) => c.open), [7, 4, 2], 'a change in a row, a batch and a folded step can all be opened');
    assert.match(dyn.changes[0].when, /PM|AM/);
    assert.strictEqual(m.fileChanges[1].empty, 'No changes since your last good run');
    const hidden = seeWhy.forCrash({ run: { id: 'run-x', label: 'Crashed', dot: 'r', start: T0, end: T0 + 1000 }, ev, view: { runs: [{ id: 'r', rows: [] }] }, now: T0 });
    assert.ok(hidden.fileChanges[0].changes.every((c) => c.open === null), 'no button when the history cannot open it');
});

test('a crash with no type leaves the page as it was', () => {
    const m = seeWhy.forCrash({ run: { id: 'run-x', label: 'Crashed', dot: 'r', start: T0, end: T0 + 1000 }, ev: { ...ex.exampleB(T0), crashType: null, fileChanges: [] }, view: { runs: [] }, now: T0 });
    assert.strictEqual(m.crashType, null);
    assert.deepStrictEqual(m.fileChanges, []);
});

// Crash Logger v1-27 puts SYSTEM SPECS between the call stack and the registers (an older one puts it after).
test('the crash type is found when SYSTEM SPECS comes before the registers, and still in the older order', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const real = fs.readFileSync(path.join(__dirname, 'fixtures', 'evidence', 'crash-specs-before-registers.log'), 'utf8');
    assert.ok(real.indexOf('SYSTEM SPECS:') < real.indexOf('REGISTERS:'));
    const t = crashType.detect({ reportText: real, errorName: 'EXCEPTION_ACCESS_VIOLATION' });
    assert.strictEqual(t.technical, 'Object Reference: None');
    assert.deepStrictEqual(t.files, [{ file: 'DynDOLOD.esp', what: ['an object in the world'] }], 'the object is named; "ParentCell: None" names no place');
    const older = NEW.replace('\nMODULES:', '\nSYSTEM SPECS:\n\tOS: Windows\n\nMODULES:');
    assert.strictEqual(crashType.detect({ reportText: older }).technical, 'Object Reference: None');
    const files = fileChanges.forFiles(t.files, { entries, runs, unit, owner: ownerOf });
    assert.strictEqual(fileChanges.ruleChangeCount(files), 3, 'the stand-in history has changes on the file');
    const line = crashLine.summarize({ ...ex.exampleB(T0), crashType: t, fileChanges: files });
    assert.deepStrictEqual(line.type, { technical: 'Object Reference: None', short: 'a missing object', file: 'DynDOLOD.esp', moreFiles: 0, ruleChanges: 3 });
    const m = seeWhy.forCrash({ run: { id: 'run-x', label: 'Crashed', dot: 'r', start: T0, end: T0 + 1000 }, ev: { ...ex.exampleB(T0), crashType: t, fileChanges: files }, view: { runs: [] }, now: T0 });
    assert.strictEqual(m.crashType.headline, "A mod pointed at something that isn't there");
});

// The REAL evidence path (lib/evidence), not a hand-made evidence object: the See why page and the history's crash line
// both have to get the crash type and the changes on the named files from it.
test('the real evidence() and forRuns() carry the crash type and the file changes into See why and the history line', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const os = require('node:os');
    const evidence = require('../lib/evidence');
    const dir = fs.mkdtempSync(path.join(process.env.MODREWIND_DATA_DIR || os.tmpdir(), 'real-evidence-'));
    const file = path.join(dir, 'crash-2026-12-05-22-01-32.log');
    fs.copyFileSync(path.join(__dirname, 'fixtures', 'evidence', 'crash-specs-before-registers.log'), file);
    const crashAt = T0 + 23 * 60000;
    // A stand-in deployment record (before the crash) saying DynDOLOD.esp comes from the mod 'dyn'.
    const fx = require('./fixtures/evidence/crashes');
    const game = path.join(dir, 'game');
    fs.mkdirSync(path.join(game, 'Data'), { recursive: true });
    fs.writeFileSync(path.join(game, 'Data', 'vortex.deployment.json'), fx.deployment({ time: T0 - 40 * 60000, files: [['DynDOLOD.esp', 'dyn']] }));
    await require('../lib/evidence/files-to-mods').recordSnapshots(game);
    const realRuns = runs.map((r) => (r.id === 'crash' ? { ...r, pid: null, gameVersion: '1.6.1170' } : r));
    const ctx = { runs: realRuns, entries, picture: null, signals: { crash: { records: [{ source: 'crash-report', file: path.basename(file), path: file, time: crashAt }] } } };

    const ev = await evidence.evidence('crash', ctx);
    assert.strictEqual(ev.crashType.technical, 'Object Reference: None');
    assert.strictEqual(ev._reportText, undefined);
    assert.strictEqual(ev.crash._reportText, undefined, 'the report text itself is not handed on');
    assert.deepStrictEqual(ev.crashType.files.map((f) => f.file), ['DynDOLOD.esp']);
    assert.strictEqual(ev.fileChanges.length, 1);
    const m = seeWhy.forCrash({ run: { id: 'crash', label: 'Crashed', dot: 'r', start: T0 + 20 * 60000, end: crashAt }, ev, view: { runs: [] }, now: T0 });
    assert.strictEqual(m.crashType.headline, "A mod pointed at something that isn't there");
    assert.deepStrictEqual(m.crashType.files.map((f) => f.file), ['DynDOLOD.esp']);
    assert.strictEqual(m.fileChanges.length, 1);
    assert.ok(m.fileChanges[0].changes.length > 0, 'the change rows are there');

    const many = await evidence.forRuns(ctx, ['crash']);
    assert.strictEqual(many.crash.crashType.technical, 'Object Reference: None');
    assert.strictEqual(many.crash.fileChanges.length, 1);
});
