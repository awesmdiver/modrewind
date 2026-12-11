'use strict';
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const fx = require('./fixtures/evidence/crashes');
const filesToMods = require('../lib/evidence/files-to-mods');
const crashReport = require('../lib/evidence/crash-report');
const crashFacts = require('../lib/evidence/crash-facts');
const suspects = require('../lib/evidence/suspects');
const knownCrashes = require('../lib/evidence/known-crashes');
const addressLibrary = require('../lib/evidence/address-library');

const T0 = Date.parse('2026-11-20T18:00:00Z');
const MIN = 60000;

// Two deployments: Beta Tweaks 2.0 until T0+60 min, then 2.1.
const game = path.join(dirs.root, 'game');
const snaps = path.join(dirs.root, 'snapshots');
async function deploy(files, time) {
    fs.mkdirSync(path.join(game, 'Data'), { recursive: true });
    fs.writeFileSync(path.join(game, 'Data', 'vortex.deployment.json'), fx.deployment({ time, files }));
    return filesToMods.recordSnapshots(game, { dir: snaps });
}
const ready = (async () => {
    await deploy(fx.DEPLOY_1, T0);
    await deploy(fx.DEPLOY_2, T0 + 60 * MIN);
})();

const history = [
    { seq: 1, time: new Date(T0 + 50 * MIN).toISOString(), modId: 'beta-tweaks-2.1', modName: 'Beta Tweaks', kind: 'updated', before: { version: '2.0' }, after: { version: '2.1' } },
    { seq: 2, time: new Date(T0 - 10 * MIN).toISOString(), modId: 'alpha-hooks-1.0', modName: 'Alpha Hooks', kind: 'installed' },
    { seq: 3, time: new Date(T0 - 10 * MIN).toISOString(), modId: 'gamma-core-0.5', modName: 'Gamma Core', kind: 'installed' },
];
const picture = { mods: { 'sample-plugin-1': { name: 'Sample Plugin' }, 'engine-fixes-7': { name: 'Engine Fixes' }, 'beta-tweaks-2.0': { name: 'Beta Tweaks' } } };

// ---------------------------------------------------------------- files to mods

test('files to mods: the deployment record is read for DLLs and plugins only, and kept once per deployment', async () => {
    await ready;
    const scan = await filesToMods.scanManifest(path.join(game, 'Data', 'vortex.deployment.json'));
    assert.strictEqual(scan.deploymentTime, T0 + 60 * MIN);
    assert.deepStrictEqual(Object.keys(scan.files).sort(), ['sample.esp', 'skse\\plugins\\alphahooks.dll', 'skse\\plugins\\betatweaks.dll', 'skse\\plugins\\enginefixes.dll', 'skse\\plugins\\gammacore.dll']);
    assert.strictEqual(filesToMods.listSnapshots(snaps).length, 2);
    assert.deepStrictEqual(await filesToMods.recordSnapshots(game, { dir: snaps }), [], 'nothing new: no new snapshot');
});

test('files to mods: a file belongs to the mod whose copy was deployed at the time of the run', async () => {
    await ready;
    const before = filesToMods.ownersAt(T0 + 30 * MIN, { entries: history, picture, dir: snaps });
    const after = filesToMods.ownersAt(T0 + 90 * MIN, { entries: history, picture, dir: snaps });
    assert.strictEqual(before('BetaTweaks.dll').mod.id, 'beta-tweaks-2.0');
    assert.strictEqual(after('BetaTweaks.dll').mod.id, 'beta-tweaks-2.1');
    assert.strictEqual(before('BetaTweaks.dll').basis, 'deployment-at-run');
    assert.strictEqual(after('AlphaHooks.dll').mod.name, 'Alpha Hooks', 'names from the history');
    assert.strictEqual(after('Sample.esp').mod.name, 'Sample Plugin', 'names from the starting picture');
    assert.strictEqual(after('alphahooks.DLL').mod.id, 'alpha-hooks-1.0', 'file names are matched without case');
    const byPath = after('BetaTweaks.dll', `${fx.GAME}\\Data\\SKSE\\Plugins\\BetaTweaks.dll`);
    assert.strictEqual(byPath.file, 'SKSE\\Plugins\\BetaTweaks.dll');
});

test('files to mods: files no mod installed say so plainly; with no record at all the owner is unknown', async () => {
    await ready;
    const o = filesToMods.ownersAt(T0 + 90 * MIN, { dir: snaps });
    assert.deepStrictEqual(o('SkyrimSE.exe'), { file: 'SkyrimSE.exe', mod: null, notFromMod: true, basis: 'deployment-at-run' });
    assert.strictEqual(o('ManualThing.dll').notFromMod, true);
    const none = filesToMods.ownersAt(T0, { dir: path.join(dirs.root, 'no-snapshots') });
    assert.strictEqual(none('AlphaHooks.dll').unknown, true);
});

test('files to mods: a run older than every snapshot uses the oldest one and says so; a mod changed since is uncertain', async () => {
    await ready;
    const o = filesToMods.ownersAt(T0 - 120 * MIN, { entries: history, dir: snaps });
    const alpha = o('AlphaHooks.dll');
    assert.strictEqual(alpha.basis, 'later-deployment');
    assert.ok(alpha.uncertain, 'Alpha Hooks was installed after that run');
    const eng = o('EngineFixes.dll');
    assert.strictEqual(eng.basis, 'later-deployment');
    assert.strictEqual(eng.uncertain, undefined, 'no change to Engine Fixes in the history: still its file');
});

// ---------------------------------------------------------------- crash facts and same finding

async function owner(time) { await ready; return filesToMods.ownersAt(time, { entries: history, picture, dir: snaps }); }

// A crash in Alpha Hooks: the game and Windows first (where it showed up), then Alpha Hooks, then Beta Tweaks.
const ALPHA_WALK = [['ucrtbase.dll', '11858'], ['ucrtbase.dll', '73712'], ['SkyrimSE.exe', '1D11E0'], ['skse64_1_6_1170.dll', '1044B'], ['AlphaHooks.dll', '4A171'], ['BetaTweaks.dll', '10DDE2'], ['GammaCore.dll', '2D0C89']];
const ALPHA_FRAMES = [['P', 'SkyrimSE.exe', '01D11E0'], ['S', 'EngineFixes.dll', '00F0E05'], ['S', 'AlphaHooks.dll', '004A171'], ['S', 'AlphaHooks.dll', '0049E7C'], ['S', 'BetaTweaks.dll', '010DDE2']];

async function crash(id, minute, { pid, withReport = false, reportPid = pid, withDump = true, error, frames = ALPHA_FRAMES, walk = ALPHA_WALK, fastFail } = {}) {
    const time = T0 + minute * MIN;
    const rep = withReport ? { parsed: crashReport.parse(fx.report({ pid: reportPid, frames, error, objects: [['RBX', '(TESNPC*) "Bandit" [0xFE001234] ("Sample.esp")']] })), file: `crash-${id}.log`, matchedBy: reportPid === pid ? 'process id' : 'time' } : null;
    const dmp = withDump ? { parsed: fx.dump({ pid, walk, ...(fastFail !== undefined ? { code: '0xC0000409', codeName: 'STATUS_STACK_BUFFER_OVERRUN', fastFail } : {}) }), file: `SkyrimSE.exe.${pid}.dmp` } : null;
    return crashFacts.build({ id, pid, time, report: rep, dump: dmp, owner: await owner(time) });
}

test('crash facts: the stack becomes module entries, and the lead skips where damage only showed up', async () => {
    const c = await crash('a', 10, { pid: 11, withReport: true });
    assert.deepStrictEqual(c.stacks['crash-data'].map((e) => e.module), ['ucrtbase.dll', 'SkyrimSE.exe', 'skse64_1_6_1170.dll', 'AlphaHooks.dll', 'BetaTweaks.dll', 'GammaCore.dll']);
    assert.strictEqual(c.stacks['crash-data'][0].lines, 2, 'two lines in ucrtbase are one entry');
    assert.deepStrictEqual(c.leads['crash-data'], { module: 'AlphaHooks.dll', place: 4, mod: { id: 'alpha-hooks-1.0', name: 'Alpha Hooks' }, notFromMod: undefined });
    assert.strictEqual(c.leads['crash-report'].module, 'AlphaHooks.dll', 'Engine Fixes (a hook framework) is skipped even though a mod installed it');
    assert.deepStrictEqual(c.lead.namedBy, ['crash-report', 'crash-data']);
    assert.deepStrictEqual(c.records, [{ where: 'RBX', type: 'TESNPC', name: 'Bandit', formId: '0xFE001234', plugin: 'Sample.esp', mod: { id: 'sample-plugin-1', name: 'Sample Plugin' }, notFromMod: undefined, text: 'Bandit (Sample.esp)' }]);
    assert.ok(c.loaded.includes('GameOverlayRenderer64.dll'));
});

test('same finding: the same error and the same lead module, whichever source named the error', async () => {
    const fromReport = await crash('r', 10, { pid: 21, withReport: true, withDump: false });
    const fromDump = await crash('d', 20, { pid: 22 });
    assert.strictEqual(fromReport.errorKey, '0xC0000005');
    assert.strictEqual(fromReport.signature, fromDump.signature);
    const ff = await crash('f', 30, { pid: 23, fastFail: 5 });
    assert.strictEqual(ff.errorKey, '0xC0000409/5');
    assert.notStrictEqual(ff.signature, fromDump.signature, 'another error is another finding');
    assert.match(ff.error.detail, /fast-fail 5 \(invalid argument\)/);
    const other = await crash('o', 40, { pid: 24, walk: [['SkyrimSE.exe', '1'], ['BetaTweaks.dll', '2']] });
    assert.notStrictEqual(other.signature, fromDump.signature, 'another lead is another finding');
});

test('same finding: a crash with a crash report, crash data and a Windows record is counted once', async () => {
    const one = await crash('x', 10, { pid: 31, withReport: true });
    const events = [{ source: 'windows-crash-event', time: one.time, pid: 31, module: 'ucrtbase.dll', offset: '11858', code: 'c0000409' }];
    const withEvent = crashFacts.build({ id: 'x', pid: 31, time: one.time, report: null, dump: { parsed: fx.dump({ pid: 31, walk: ALPHA_WALK }) }, events, owner: await owner(one.time) });
    const r = suspects.rate(withEvent, [withEvent]);
    assert.strictEqual(r.like.count, 1);
    assert.strictEqual(withEvent.sources.length, 2);
});

// ---------------------------------------------------------------- marks

const lead = (r) => r.suspects.find((s) => s.role === 'lead');

test('marks: with only one crash found by a stack scan, nothing is above Possible', async () => {
    const c = await crash('one', 10, { pid: 41, withReport: true });
    const r = suspects.rate(c, [c]);
    assert.strictEqual(lead(r).mark, 'Possible');
    assert.ok(r.suspects.every((s) => s.mark === 'Possible'));
});

test('marks: the lead in two crashes like this one from one source is Likely', async () => {
    const a = await crash('l1', 10, { pid: 51 });
    const b = await crash('l2', 20, { pid: 52 });
    const r = suspects.rate(b, [a, b]);
    assert.strictEqual(lead(r).mark, 'Likely');
    assert.strictEqual(lead(r).module, 'AlphaHooks.dll');
    assert.strictEqual(lead(r).seenIn, 2);
    assert.strictEqual(lead(r).of, 2);
});

test('marks: named first by both the crash report and the crash data in two crashes like this one is Strong', async () => {
    const a = await crash('s1', 10, { pid: 61, withReport: true });
    const b = await crash('s2', 20, { pid: 62, withReport: true });
    const c = await crash('s3', 30, { pid: 63 });
    const r = suspects.rate(c, [a, b, c]);
    assert.strictEqual(lead(r).mark, 'Strong');
    assert.strictEqual(lead(r).bothSourcesIn, 2);
    const aDumpOnly = { ...a, lead: { ...a.lead, tightlyNamedBy: ['crash-data'] } };
    const onlyOneBoth = suspects.rate(b, [aDumpOnly, b]);
    assert.strictEqual(lead(onlyOneBoth).mark, 'Likely', 'both sources in only one crash: Likely');
});

test('marks: a crash report matched only by time cannot raise a mark', async () => {
    const a = await crash('t1', 10, { pid: 71, withReport: true, withDump: false, reportPid: 999 });
    const b = await crash('t2', 20, { pid: 72, withReport: true, withDump: false, reportPid: 998 });
    assert.strictEqual(a.sources[0].loose, true);
    assert.strictEqual(a.lead.module, 'AlphaHooks.dll', 'still shown');
    const r = suspects.rate(b, [a, b]);
    assert.strictEqual(r.like.count, 1, 'and never groups crashes');
    assert.strictEqual(lead(r).mark, 'Possible');
    assert.strictEqual(lead(r).why, 'not-repeated-by-a-firm-source');
});

test('a report matched only by time never overrides the crash data, or steers the grouping', async () => {
    const walk = [['SkyrimSE.exe', '1'], ['ucrtbase.dll', '2']]; // the crash data names no mod
    const opts = { walk, withReport: true, error: 'EXCEPTION_ILLEGAL_INSTRUCTION' };
    const a = await crash('lo1', 10, { pid: 73, reportPid: 997, ...opts });
    const b = await crash('lo2', 20, { pid: 74, reportPid: 996, ...opts });
    const alone = await crash('lo3', 30, { pid: 75, walk });
    assert.strictEqual(a.lead.module, 'AlphaHooks.dll', 'its lead is still shown');
    assert.strictEqual(a.signature, null);
    assert.strictEqual(a.errorKey, '0xC0000005');
    assert.strictEqual(a.error.from, 'crash-data');
    assert.deepStrictEqual(a.loaded, alone.loaded);
    assert.deepStrictEqual(a.path, alone.path);
    assert.ok(!suspects.alike(a, b));
});

test('marks: two stack scans are not two witnesses, so never Strong', async () => {
    const walk = [['SkyrimSE.exe', '1']]; // too short: the crash data is read from its scan
    const make = async (id, minute, pid) => {
        const time = T0 + minute * MIN;
        const parsed = fx.dump({ pid, walk });
        parsed.scan = [{ module: 'AlphaHooks.dll', offset: '0x4A171', afterCall: true }];
        const report = { parsed: crashReport.parse(fx.report({ pid, frames: ALPHA_FRAMES })), file: `${id}.log`, matchedBy: 'process id' };
        return crashFacts.build({ id, pid, time, report, dump: { parsed, file: `${id}.dmp` }, owner: await owner(time) });
    };
    const a = await make('sc1', 10, 76);
    const b = await make('sc2', 20, 77);
    const r = suspects.rate(b, [a, b]);
    assert.deepStrictEqual([lead(r).mark, lead(r).why, lead(r).bothSourcesIn], ['Likely', 'both-sources-scanned', 2]);
});

test('crash facts: a scanned line lends no function name to a probable one, and a null call keeps how it was read', () => {
    const line = (how, module, fn) => ({ how, module, offset: '0x1', fn });
    const [nul, mod] = crashFacts.entries([line('probable', null, null), line('probable', 'A.dll', null), line('scan', 'A.dll', 'Stale::Name')]);
    assert.strictEqual(nul.how, 'probable');
    assert.strictEqual(mod.fns, undefined);
    assert.strictEqual(crashReport.functionName('|???'), null);
});

test('same finding: with no lead, the same error in the same file is not enough', () => {
    const at = (id, minute, offset) => pathCrash(id, minute, [], { walk: [['ucrtbase.dll', '11858'], ['SkyrimSE.exe', offset]] });
    const a = at('n1', 1, '111');
    const b = at('n2', 2, '222');
    assert.strictEqual(a.lead, null);
    assert.ok(!suspects.alike(a, b));
    const same = pathCrash('n3', 3, [], { walk: GAME_PATH });
    assert.ok(suspects.alike(same, pathCrash('n4', 4, [], { walk: GAME_PATH })), 'the same path through the game still is');
});

test('marks: other modules in the first 10 entries are Possible; the game, Windows and records never get a mark', async () => {
    const a = await crash('p1', 10, { pid: 81, withReport: true });
    const b = await crash('p2', 20, { pid: 82, withReport: true });
    const r = suspects.rate(b, [a, b]);
    const names = r.suspects.map((s) => `${s.mark} ${s.module}`);
    assert.deepStrictEqual(names, ['Strong AlphaHooks.dll', 'Possible EngineFixes.dll', 'Possible BetaTweaks.dll', 'Possible GammaCore.dll']);
    assert.ok(!r.suspects.some((s) => /SkyrimSE|ucrtbase|skse64/i.test(s.module)));
    assert.ok(!r.suspects.some((s) => s.module === 'Sample.esp'), 'a record and its plugin are context, not a mark');
    assert.strictEqual(r.suspects.find((s) => s.module === 'EngineFixes.dll').framework, 'Broad engine function patches');
});

// His 1:26 PM crash (2026-12-04): Advanced Nudity Detection's own code was running, called by SKSE Menu Framework.
const ADN_NAMES = { 'advancednuditydetection.dll': 'Advanced Nudity Detection', 'sksemenuframework.dll': 'SKSE Menu Framework',
    'po3_dialoguehistory.dll': 'Dialogue History', 'po3_photomode.dll': 'Photo Mode', 'communityshaders.dll': 'Community Shaders' };
const adnOwner = (m) => (ADN_NAMES[m.toLowerCase()] ? { mod: { id: ADN_NAMES[m.toLowerCase()], name: ADN_NAMES[m.toLowerCase()] } } : { mod: null, notFromMod: true });
function adnCrash(id, { matchedBy = 'process id', strip = false } = {}) {
    const parsed = crashReport.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'evidence', 'crash-menu-before-main-menu.log'), 'utf8'));
    if (strip) parsed.frames = parsed.frames.map((f) => ({ ...f, fn: null }));
    return crashFacts.build({ id, pid: 53112, time: T0, report: { parsed, file: `${id}.log`, matchedBy }, owner: adnOwner });
}

test('marks: a first crash inside a mod\'s own code is Likely, never Strong', () => {
    const c = adnCrash('adn');
    assert.strictEqual(c.lead.ownCode, true);
    const r = suspects.rate(c, [c]);
    assert.strictEqual(lead(r).module, 'AdvancedNudityDetection.dll');
    assert.strictEqual(lead(r).mark, 'Likely');
    assert.strictEqual(lead(r).why, 'own-code-at-crash');
    assert.ok(r.suspects.filter((s) => s.role !== 'lead').every((s) => s.mark === 'Possible'), 'only the lead is raised');
});

test('marks: own code at the crash needs the process id, a function name, and a lead that is not a framework', () => {
    const byTime = adnCrash('adn-t', { matchedBy: 'time' });
    assert.strictEqual(lead(suspects.rate(byTime, [byTime])).mark, 'Possible', 'matched only by time stays Possible');
    const noNames = adnCrash('adn-n', { strip: true });
    assert.strictEqual(noNames.lead.ownCode, false);
    assert.strictEqual(lead(suspects.rate(noNames, [noNames])).mark, 'Possible', 'without function names it stays Possible');
    const c = adnCrash('adn-f');
    const fw = { ...c, lead: { ...c.lead, module: 'EngineFixes.dll', ownCode: true } };
    assert.strictEqual(lead(suspects.rate(fw, [fw])).mark, 'Possible', 'a framework stays Possible at most');
});

test('marks: two crashes inside a mod\'s own code from the crash report alone are still not Strong', () => {
    const a = adnCrash('adn-1');
    const b = adnCrash('adn-2');
    const r = suspects.rate(b, [a, b]);
    assert.strictEqual(lead(r).mark, 'Likely', 'Strong still needs both sources in two or more crashes');
    assert.strictEqual(lead(r).why, 'one-source-repeated');
});

test('marks: changing a mod never raises its mark; the change is its own fact', async () => {
    const c = await crash('c1', 10, { pid: 91 });
    const changes = (modId) => (modId === 'alpha-hooks-1.0' ? [{ seq: 2, kind: 'installed' }] : []);
    const r = suspects.rate(c, [c], { changes });
    assert.strictEqual(lead(r).mark, 'Possible');
    assert.deepStrictEqual(lead(r).changed, [{ seq: 2, kind: 'installed' }]);
});

// ---------------------------------------------------------------- known crashes and Address Library

// Packs (id, offset) pairs the way Address Library's files do (each id and offset stored in full).
function addrLibFile(version, pairs) {
    const parts = [];
    const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v); parts.push(b); };
    i32(2); version.split('.').map(Number).forEach(i32);
    const name = Buffer.from('SkyrimSE.exe'); i32(name.length); parts.push(name);
    i32(8); i32(pairs.length);
    for (const [id, off] of pairs) {
        parts.push(Buffer.from([0x00]));
        const b = Buffer.alloc(16); b.writeBigUInt64LE(BigInt(id)); b.writeBigUInt64LE(BigInt(off), 8); parts.push(b);
    }
    return Buffer.concat(parts);
}

const catalogue = {
    fixes: [{ key: 'SampleFix', line: 'A made-up crash.', link: 'https://example.invalid/SampleFix', faults: [{ module: 'SkyrimSE.exe', offset: '0x70A2EE', id: 39736, idDelta: '0x13E' }], registers: [{ register: 'RAX', value: '0x0' }], exceptions: [], names: ['SampleQueue::Run'] }],
};

test('Address Library: the packed file is read, and an offset is named by id and distance', () => {
    const db = addressLibrary.readDatabase(addrLibFile('1.6.1130.0', [[39736, 0x70A7DE - 0x13E], [39737, 0x70A900]]));
    assert.strictEqual(db.version, '1.6.1130.0');
    assert.strictEqual(db.offsetOf(39736), 0x70A6A0);
    assert.deepStrictEqual(db.idAt(0x70A7DE), { id: 39736, delta: 0x13E });
    assert.throws(() => addressLibrary.readDatabase(Buffer.from([9, 0, 0, 0])), /format 9/);
});

test('known crashes: matched by the faulting place and a sign, on 1.6.1170 and through Address Library on another version', () => {
    const regs = { RAX: '0x0' };
    const m1 = knownCrashes.match({ gameVersion: '1.6.1170', faults: [{ module: 'SkyrimSE.exe', offset: '0x70A2EE' }], registers: regs }, { catalogue });
    assert.strictEqual(m1.length, 1);
    assert.strictEqual(m1[0].how, 'address and signs');
    const db = addressLibrary.readDatabase(addrLibFile('1.6.1130.0', [[39736, 0x70A6A0]]));
    const m2 = knownCrashes.match({ gameVersion: '1.6.1130', faults: [{ module: 'SkyrimSE.exe', offset: '0x70A7DE' }], registers: regs }, { db, catalogue });
    assert.strictEqual(m2.length, 1, 'the same place in another version');
    assert.strictEqual(knownCrashes.match({ gameVersion: '1.6.1130', faults: [{ module: 'SkyrimSE.exe', offset: '0x70A2EE' }], registers: regs }, { db, catalogue }).length, 0, 'the 1.6.1170 offset means nothing on 1.6.1130');
    assert.strictEqual(knownCrashes.match({ gameVersion: '1.6.1170', faults: [{ module: 'SkyrimSE.exe', offset: '0x70A2EE' }], registers: { RAX: '0x5' }, reportText: 'nothing' }, { catalogue }).length, 0, 'signs that can be checked and do not hold: no match');
    const addrOnly = knownCrashes.match({ gameVersion: '1.6.1170', faults: [{ module: 'SkyrimSE.exe', offset: '0x70A2EE' }] }, { catalogue });
    assert.strictEqual(addrOnly[0].how, 'address only');
});

test('known crashes: an address that needs a sign beside it never matches on the address alone', () => {
    const common = { fixes: [{ key: 'LockFix', line: 'A made-up crash.', link: 'https://example.invalid/LockFix', faults: [{ module: 'SkyrimSE.exe', offset: '0xCC90CF', needs: ['SampleGroup'] }], registers: [], exceptions: ['EXCEPTION_ACCESS_VIOLATION'], names: [] }] };
    const crash = { gameVersion: '1.6.1170', faults: [{ module: 'SkyrimSE.exe', offset: '0xCC90CF' }], exceptionName: 'EXCEPTION_ACCESS_VIOLATION' };
    assert.strictEqual(knownCrashes.match(crash, { catalogue: common }).length, 0, 'no crash report');
    assert.strictEqual(knownCrashes.match({ ...crash, reportText: 'something else' }, { catalogue: common }).length, 0, 'the report does not hold it');
    assert.strictEqual(knownCrashes.match({ ...crash, reportText: 'RDI: (SampleGroup*)' }, { catalogue: common }).length, 1);
});

test('known crashes: the shipped catalogue claims nothing for a real report that only shares the game\'s read lock', () => {
    const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'evidence', 'crash-menu-before-main-menu.log'), 'utf8');
    const m = knownCrashes.match({ gameVersion: '1.6.1170', faults: [{ module: 'SkyrimSE.exe', offset: '0xCC90CF' }], exceptionName: 'EXCEPTION_ACCESS_VIOLATION', reportText: text });
    assert.deepStrictEqual(m.map((x) => x.key), []);
});

test('known crashes: the player\'s CrashFixCompendium.log says which fixes are on and how often they fired', () => {
    const log = [
        '[2026-11-20 18:00:00.000] [info] [SampleFix] active: hooked',
        '[2026-11-20 18:00:00.000] [info] [OtherFix] off by default (OtherFix=1 in CrashFixCompendium_Custom.ini enables it)',
        '[2026-11-20 18:10:00.000] [info] [SampleFix] cleared a freed thing (1 so far)',
        '[2026-11-20 18:20:00.000] [info] [SampleFix] cleared a freed thing (10 so far)',
    ].join('\n');
    const fixes = knownCrashes.readFixLog(log);
    assert.deepStrictEqual(fixes, { SampleFix: { state: 'on', fired: 10 }, OtherFix: { state: 'off', fired: 0 } });
    const [m] = knownCrashes.withFixState([{ key: 'SampleFix' }], fixes);
    assert.deepStrictEqual(m, { key: 'SampleFix', fix: 'on', fired: 10 });
    assert.strictEqual(knownCrashes.withFixState([{ key: 'SampleFix' }], null)[0].fix, 'not installed');
});

test('known crashes: the shipped catalogue says where it came from and when', () => {
    const c = knownCrashes.CATALOGUE;
    assert.match(c.source, /CrashFixCompendium/);
    assert.ok(c.takenOn && c.commit);
    assert.ok(c.fixes.length > 0 && c.fixes.every((f) => f.key && f.link));
});

test('crash report: a real Crash Logger report keeps each probable line\'s function name, never its source path', () => {
    const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'evidence', 'crash-menu-before-main-menu.log'), 'utf8');
    const r = crashReport.parse(text);
    assert.strictEqual(r.readable, true);
    assert.strictEqual(r.processId, 53112);
    const p = r.frames.filter((f) => f.how === 'probable');
    assert.strictEqual(p.length, 19);
    assert.deepStrictEqual(p.slice(0, 8).map((f) => [f.module, f.fn]), [
        ['SkyrimSE.exe', null],
        ['AdvancedNudityDetection.dll', 'RE::BSReadLockGuard::BSReadLockGuard'],
        ['AdvancedNudityDetection.dll', 'RE::ExtraDataList::HasType'],
        ['AdvancedNudityDetection.dll', 'RE::TESObjectREFR::GetInventoryChanges'],
        ['AdvancedNudityDetection.dll', 'RE::TESObjectREFR::GetInventory'],
        ['AdvancedNudityDetection.dll', 'GetPlayerWornObjectList'],
        ['AdvancedNudityDetection.dll', 'SKSEConfig::RegisterTwoPartObjectMenu::OnMenuEvent'],
        ['SKSEMenuFramework.dll', 'Event::DispatchEvent'],
    ]);
    assert.strictEqual(p[17].module, 'KERNEL32.DLL', 'a module name in capitals is still read');
    assert.strictEqual(r.frames.find((f) => f.index === 20).fn, 'operator new');
    for (const f of r.frames) if (f.fn) assert.ok(!/[\\/]|[A-Za-z]:\\|\.cpp|\.h:/.test(f.fn), `no source path in ${f.fn}`);
});

// ---------------------------------------------------------------- the same crash with another mod first

// Real shape (2026-12-10): fast-fail 5 in ucrtbase, the same game code above, then the mods. Taking the first mod out
// leaves the same crash with the next mod first.
const GAME_PATH = [['ucrtbase.dll', '11858'], ['SkyrimSE.exe', 'CE95EB'], ['SkyrimSE.exe', 'CFA078'], ['SkyrimSE.exe', '1C54DE'], ['SkyrimSE.exe', '1C9156']];
const NAMES = { 'first.dll': 'First Mod', 'second.dll': 'Second Mod', 'third.dll': 'Third Mod' };
const pathOwner = (m) => (NAMES[m.toLowerCase()] ? { mod: { id: NAMES[m.toLowerCase()], name: NAMES[m.toLowerCase()] } } : { mod: null, notFromMod: true });
function pathCrash(id, minute, mods, { loaded = mods, walk, scan } = {}) {
    const parsed = fx.dump({ pid: 100 + minute, code: '0xC0000409', codeName: 'STATUS_STACK_BUFFER_OVERRUN', fastFail: 5,
        walk: walk || [...GAME_PATH, ...mods.map((m, i) => [m, `${i + 1}0`])] });
    parsed.exception.at = { module: 'ucrtbase.dll', offset: '0x11858' };
    parsed.modules = ['SkyrimSE.exe', 'ucrtbase.dll', ...loaded].map((name) => ({ name, path: `${fx.GAME}\\${name}`, version: '1.6.1170.0' }));
    if (scan) parsed.scan = scan.map(([module, offset]) => ({ module, offset: `0x${offset}`, afterCall: true }));
    return crashFacts.build({ id, pid: 100 + minute, time: T0 + minute * MIN, dump: { parsed, file: `${id}.dmp` }, owner: pathOwner });
}

test('same finding: the same path through the game with another mod first is the same crash', () => {
    const a = pathCrash('a', 1, ['First.dll', 'Second.dll', 'Third.dll']);
    const b = pathCrash('b', 2, ['First.dll', 'Second.dll', 'Third.dll']);
    const c = pathCrash('c', 3, ['Second.dll', 'Third.dll']);
    assert.notStrictEqual(a.signature, c.signature);
    assert.ok(suspects.alike(c, a));
    const r = suspects.rate(c, [a, b, c]);
    assert.strictEqual(r.like.count, 3);
    assert.strictEqual(r.like.mixed, true);
    assert.deepStrictEqual(r.suspects.map((s) => [s.module, s.mark, s.seenIn, s.notLoadedIn]), [['Second.dll', 'Possible', 3, 0], ['Third.dll', 'Possible', 3, 0]]);
    assert.deepStrictEqual(r.earlierLeads.map((g) => [g.module, g.loaded, g.leadIn]), [['First.dll', false, 2]]);
    const before = suspects.rate(a, [a, b, c]);
    const first = lead(before);
    assert.deepStrictEqual([first.mark, first.why, first.notLoadedIn], ['Possible', 'not-needed', 1], 'the crash has happened without it');
});

test('same finding: the same Windows error on another path through the game stays apart', () => {
    const a = pathCrash('a', 1, ['First.dll']);
    const other = pathCrash('o', 2, ['Second.dll'], { walk: [['ucrtbase.dll', '11858'], ['SkyrimSE.exe', 'CE95EB'], ['SkyrimSE.exe', 'CFA078'], ['SkyrimSE.exe', '999999'], ['Second.dll', '10']] });
    assert.strictEqual(a.errorKey, other.errorKey);
    assert.ok(!suspects.alike(a, other), 'two shared places are not enough');
});

test('crash facts: a stack walk that stops before any mod takes the mods from the stack scan', () => {
    const c = pathCrash('s', 1, [], { loaded: ['First.dll', 'Second.dll'], walk: GAME_PATH,
        scan: [['SkyrimSE.exe', '1C54DE'], ['First.dll', '10'], ['ntdll.dll', '1'], ['Second.dll', '20']] });
    assert.deepStrictEqual(c.stacks['crash-data'].map((e) => e.module), ['ucrtbase.dll', 'SkyrimSE.exe', 'First.dll', 'Second.dll']);
    assert.strictEqual(c.lead.module, 'First.dll');
});

test('crash data Windows has since deleted still counts, from what was kept when it was read', async () => {
    const dumpReader = require('../lib/evidence/dump-reader');
    const crashRecords = require('../lib/crash-records');
    const { writeJsonAtomic, removeStore } = require('../lib/data-dir');
    // Three crashes, their dumps all gone: an answer kept now (in the database), and two kept as files by a ModRewind
    // from before it, in the data folder itself and in the installed app's old place. Starting brings the files in.
    const old = path.join(dirs.root, 'old-data');
    const answer = (pid) => `SkyrimSE.exe.${pid}.dmp-1000-${T0}.json`;
    const asFile = (root, pid) => {
        const file = path.join(root, 'evidence', 'dumps', answer(pid));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ ok: true, processId: pid }, null, 2));
        return file;
    };
    writeJsonAtomic(path.join(process.env.MODREWIND_DATA_DIR, 'evidence', 'dumps', answer(4242)), { ok: true, processId: 4242 });
    const files = [asFile(process.env.MODREWIND_DATA_DIR, 4343), asFile(old, 4444)];
    process.env.MODREWIND_OLD_DATA_DIR = old;
    try {
        await require('../lib/storage').start();
    } finally {
        delete process.env.MODREWIND_OLD_DATA_DIR;
    }
    assert.deepStrictEqual(files.map((f) => fs.existsSync(f)), [false, false], 'moved, not left behind');

    const records = crashRecords.crashDumps(path.join(dirs.root, 'no-dumps'));
    for (const pid of [4242, 4343, 4444]) {
        const rec = records.find((r) => r.pid === pid);
        assert.deepStrictEqual(rec && [rec.file, rec.time], [`SkyrimSE.exe.${pid}.dmp`, T0], `${pid} is counted`);
        assert.strictEqual((await dumpReader.read(rec.path, { time: rec.time })).processId, pid, `${pid} is shown`);
    }
    for (const pid of [4242, 4343, 4444]) removeStore(path.join(process.env.MODREWIND_DATA_DIR, 'evidence', 'dumps', answer(pid)));
});
