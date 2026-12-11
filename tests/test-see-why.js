'use strict';
// See why's words (lib/see-why.js) from the made-up Examples A, B and D (tests/fixtures/see-why-examples.js).
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const seeWhy = require('../lib/see-why');
const ex = require('./fixtures/see-why-examples');

const T = Date.parse('2026-11-20T20:16:00Z');
const run = (extra) => ({ id: 'run-x', label: 'Crashed', dot: 'r', start: T - 10 * 60000, end: T, doing: 'loading a save', ...extra });
const view = { runs: [], lastGoodRunId: 'good' };

test('A: Windows crash data only; the error line, the known crash first, rows in crash order, extra Possible folded', () => {
    const m = seeWhy.forCrash({ run: run(), ev: ex.exampleA(T), view, now: T });
    assert.strictEqual(m.sourcesNote, 'No Skyrim crash report; Windows saved crash data');
    assert.strictEqual(m.error, 'Error: a bad value was passed, so Skyrim stopped itself.');
    assert.deepStrictEqual(m.known.map((k) => [k.key, k.fixOn]), [['SampleQueueFix', false]]);
    assert.deepStrictEqual(m.rows.map((r) => `${r.mark} ${r.name}`), ['Likely String Weaver', 'Possible Story Engine', 'Possible Voice Bridge', 'Possible Hearth Actions']);
    assert.deepStrictEqual(m.more.map((r) => r.name), ['Engine Patches', 'Quiet Footsteps']);
    assert.strictEqual(m.orderNote, true);
    assert.strictEqual(m.rows[0].place, 3, 'the real place in the crash stays in the data (the page numbers rows 1 to N)');
    assert.deepStrictEqual(m.rows[0].saw, [], 'no "3rd in the crash, after ..." line any more');
    assert.strictEqual(m.rows[0].same, '6 of 6 crashes');
    assert.strictEqual(m.rows[1].changed, 'Updated: 0.10.0 → 0.11.0');
    assert.deepStrictEqual(m.more[0].notes, ['A framework many mods run through: Broad engine function patches']);
    assert.match(m.more[1].notes[0], /may not have owned this file then/, 'an uncertain owner shows the evidence\'s own line');
    assert.strictEqual(m.tryStep, null, 'no What to try beside a known crash');
    const p = m.rows[0].popups['crash-data'];
    assert.strictEqual(p.title, 'String Weaver: why Likely');
    assert.strictEqual(p.rows[3].text, "It's first in 6 of 6 crashes like this one, but only Windows crash data shows it.");
    assert.strictEqual(p.technical.error, 'STATUS_STACK_BUFFER_OVERRUN (fast-fail 5 (invalid argument)) at ucrtbase.dll+0x11858');
    assert.strictEqual(p.technical.windows, null);
    assert.deepStrictEqual(p.technical.steps.map((x) => x.module), ['ucrtbase.dll', 'SkyrimSE.exe', 'StringWeaver.dll', 'StoryEngine.dll',
        'VoiceBridge.dll', 'HearthActionsNative.dll', 'EnginePatches.dll', 'QuietFootsteps.dll'], 'the steps in crash order');
    assert.deepStrictEqual(p.technical.steps[2], { module: 'StringWeaver.dll', offset: '0x3009', mine: true });
    assert.deepStrictEqual(p.technical.steps.filter((x) => x.mine).map((x) => x.module), ['StringWeaver.dll'], 'only the pop-up\'s own mod is highlighted');
    assert.deepStrictEqual(p.technical.records, [], 'no records from Windows crash data');
    assert.ok(m.full.crashData.technical.steps.every((x) => !x.mine), 'Full reports highlights nothing');
    assert.deepStrictEqual(m.other.map((o) => o.name), ['Programs loaded into Skyrim', 'The graphics driver was reset', '9 crashes today'], 'the loaded programs fold into one row');
    assert.deepStrictEqual(m.other[0].list, ["Steam's overlay", "NVIDIA's capture"]);
    assert.strictEqual(m.other[0].source, 'loaded');
    assert.strictEqual(m.other[1].detail, 'Windows recorded it 2 min before the crash', 'the other rows are unchanged');
});

test('B: crash report and crash data; Strong, the named record beside the crash (not a row), one clear step', () => {
    const m = seeWhy.forCrash({ run: run(), ev: ex.exampleB(T), view, now: T });
    assert.strictEqual(m.sourcesNote, null);
    assert.strictEqual(m.error, "Error: Skyrim tried to use memory it couldn't reach.");
    assert.deepStrictEqual(m.rows.map((r) => `${r.mark} ${r.name}`), ['Strong Zone Encounters', 'Possible Engine Patches']);
    assert.deepStrictEqual(m.named, [{ name: 'Bandit Chief', plugin: 'Outlaws.esp' }], 'Named in the crash is the page\'s own box');
    assert.ok(!m.rows.some((r) => r.saw.some((t) => /Named in the crash/.test(t))), 'not a line under the lead\'s row');
    assert.ok(!m.rows.some((r) => /Outlaws/.test(r.name)), 'a named record is never its own row');
    assert.strictEqual(m.orderNote, false, 'the framework comes first in the crash, so the order is not the crash\'s own');
    assert.strictEqual(m.tryStep, 'Try disabling Zone Encounters, then load the same save.');
    assert.deepStrictEqual(m.rows[0].sources.map((s) => s.label), ['Skyrim crash report', 'Windows crash data']);
    assert.match(m.rows[0].popups['crash-report'].rows[0].text, /The crash report names Bandit Chief \(Outlaws\.esp\)\./);
    const t = m.rows[0].popups['crash-report'].technical;
    assert.deepStrictEqual(t.steps.map((x) => `${x.module}${x.mine ? '*' : ''}`), ['SkyrimSE.exe', 'EnginePatches.dll', 'SkyrimSE.exe', 'ZoneEncounters.dll*']);
    assert.deepStrictEqual(t.records, ['RBX: (TESNPC*) Bandit Chief (Outlaws.esp) [0xFE01A0B5]'], 'the crash report\'s records, one per line');
    assert.deepStrictEqual(m.rows[0].popups['crash-data'].technical.records, [], 'records only under the crash report');
    const startingUp = seeWhy.forCrash({ run: run({ doing: 'starting up' }), ev: ex.exampleB(T), view, now: T });
    assert.strictEqual(startingUp.tryStep, 'Try disabling Zone Encounters, then start Skyrim again.', 'a crash while starting up never says to load a save');
});

test('D: only a Possible mod is still named as the best guess', () => {
    const m = seeWhy.forCrash({ run: run(), ev: ex.exampleD(T), view, now: T });
    assert.strictEqual(m.noClearCause, false);
    assert.strictEqual(m.best.title, 'Best guess: Quiet Footsteps.');
    assert.strictEqual(m.best.text, 'Try disabling it or checking for an update.', 'nothing shows it asked, so no sentence says so');
    assert.deepStrictEqual(m.rows, []);
    assert.deepStrictEqual(m.more.map((r) => r.name), ['Quiet Footsteps']);
    assert.strictEqual(m.more[0].same, 'This crash only');
    assert.deepStrictEqual(m.other, [], 'one crash that day is not a finding');
});

test('E: nothing stands out, so the best two are named; every mod in the crash with its place, Named in the crash as its own list, programs folded', () => {
    const m = seeWhy.forCrash({ run: run(), ev: ex.exampleE(T), view, now: T });
    const [a, b] = m.more.filter((r) => !r.framework).map((r) => r.name); // a framework is never the guess
    assert.deepStrictEqual(m.best, { title: `Best guesses: ${a}, then ${b}.`, text: `Try disabling ${a} first, then test again.` });
    assert.deepStrictEqual(m.more.map((r) => r.place), [2, 4, 6, 8, 9, 10, 11, 12], 'the real places in the crash stay in the data; the page shows 1 to N');
    assert.ok(m.more.every((r) => r.saw.length === 0), 'no place words and no named records under any row');
    assert.deepStrictEqual(m.more[2].changedVer, { from: '2.2.6', to: '2.2.8' });
    assert.strictEqual(m.more[1].unchanged, true);
    assert.deepStrictEqual(m.named, [
        { name: 'Road Brawler', plugin: 'Skyrim.esm' }, { name: 'Velka', plugin: 'VelkaFollower.esp' },
        { name: 'Storm Cloak Drain', plugin: 'VelkaFollower.esp' }, { name: 'Sparks', plugin: 'MoreMagic.esp' },
        { name: 'Hit', plugin: 'Giant Steps.esp' }, { name: 'A line of dialogue', plugin: 'Calm Words - Add-on.esp' },
    ], 'a record with no name says what it is');
    assert.deepStrictEqual(m.other.map((o) => o.name), ['Programs loaded into Skyrim', '3 crashes today']);
    assert.deepStrictEqual(m.other[0].list, ["Steam's overlay", 'OBS Studio', "NVIDIA's capture", "NVIDIA's telemetry"]);
    assert.strictEqual(m.other[1].detail, 'None of the others look like this one');
    assert.strictEqual(m.loaded.length, 4, 'the Loaded software pop-up still has every program');
    const t = require('../lib/ai-report').build({ model: m });
    assert.match(t, /Named in the crash:\r\n- Road Brawler \(Skyrim\.esm\)/, 'the AI file keeps the named records');
    assert.match(t, /Place in the crash: 4/, 'and each mod\'s place');
});

test('a known crash whose fix the player already has on says so; no evidence still gives a page', () => {
    const ev = ex.exampleA(T);
    ev.known.matches[0].fix = 'on';
    const m = seeWhy.forCrash({ run: run(), ev, view, now: T });
    assert.strictEqual(m.known[0].fixLine, "You already have Crash Fix Compendium's SampleQueueFix fix turned on, so this crash may be something else.");
    const none = seeWhy.forCrash({ run: run(), ev: null, view, now: T });
    assert.strictEqual(none.noClearCause, true);
    assert.strictEqual(none.canUndo, true);
});

test('froze: when it stopped and for how long, and the changes since the last good run', () => {
    const v = { lastGoodRunId: 'g', runs: [
        { id: 'f', result: 'froze', rows: [{ type: 'change', seq: 3 }] },
        { id: 'u', result: 'unknown', rows: [{ type: 'batch', count: 6, rows: [] }] },
        { id: 'g', result: 'good', rows: [{ type: 'change', seq: 1 }] },
    ] };
    const m = seeWhy.forFreeze({ run: { id: 'f', label: 'Froze', dot: 'a', start: T - 600000, end: T, doing: 'playing' },
        raw: { end: T, stops: [{ at: T - 120000, sinceMovedMs: 12000, minimised: false, loading: false }] }, view: v });
    assert.strictEqual(m.stoppedAt, T - 120000, "the stop's own time, not moved back again by sinceMovedMs");
    assert.strictEqual(m.stuckMs, 120000);
    assert.strictEqual(m.changes.count, 7, 'a batch counts its changes; the good run\'s own changes are not since it');
});

test('changes since the last good run leave out collection changes: they can\'t affect the game', () => {
    const coll = { type: 'change', fold: 'collection', kind: 'collectionChanged', steps: [{ kind: 'addedToCollection' }] };
    const v = { lastGoodRunId: 'g', runs: [
        { id: 'c', result: 'crashed', rows: [{ type: 'change', seq: 5, kind: 'updated' }, coll] },
        { id: 'u', result: 'unknown', rows: [{ type: 'batch', count: 2, rows: [{ kind: 'installed' }, { kind: 'removedFromCollection' }] }, coll] },
        { id: 'g', result: 'good', rows: [] },
    ] };
    const ch = seeWhy.changesSinceGood(v, 'c');
    assert.strictEqual(ch.count, 2);
    assert.deepStrictEqual(ch.rows.map((r) => r.fold || r.type), ['change', 'batch']);
    assert.deepStrictEqual(ch.rows[1].rows.map((r) => r.kind), ['installed']);
    assert.deepStrictEqual(seeWhy.needsOf({ active: 'p', enabled: { p: { vortex_collection_A: true, x: true } },
        mods: { x: { name: 'X' }, vortex_collection_A: { name: 'My Mods', rules: [{ type: 'requires', reference: { id: 'x' } }] } } }, 'x'), [],
    'a collection the player made is never one of "the mods that need this one"');
});

// A real crash (Crash Logger, 2026-12-04): before the main menu, SKSE Menu Framework opened its menu and Advanced Nudity
// Detection's page read the player's inventory before there was a player. Owners are stand-ins for the deployment.
test('a real crash: the mod whose code crashed is named first, with who called it and its function names', () => {
    const fs = require('fs');
    const path = require('path');
    const crashReport = require('../lib/evidence/crash-report');
    const crashFacts = require('../lib/evidence/crash-facts');
    const suspects = require('../lib/evidence/suspects');
    const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'evidence', 'crash-menu-before-main-menu.log'), 'utf8');
    const names = { 'advancednuditydetection.dll': 'Advanced Nudity Detection', 'sksemenuframework.dll': 'SKSE Menu Framework',
        'po3_dialoguehistory.dll': 'Dialogue History', 'po3_photomode.dll': 'Photo Mode', 'communityshaders.dll': 'Community Shaders' };
    const owner = (m) => (names[m.toLowerCase()] ? { mod: { id: names[m.toLowerCase()], name: names[m.toLowerCase()] } } : { mod: null, notFromMod: true });
    const facts = crashFacts.build({ id: 'run-x', pid: 53112, time: T, report: { parsed: crashReport.parse(text), file: 'crash.log', matchedBy: 'process id' }, owner });
    const rated = suspects.rate(facts, [facts]);
    const ev = { crash: facts, like: rated.like, suspects: rated.suspects, known: { matches: [] }, other: {}, full: { crashReport: { file: 'crash.log' } } };
    const m = seeWhy.forCrash({ run: run({ doing: 'starting up' }), ev, view, now: T });
    assert.strictEqual(m.noClearCause, false, 'its own code was running: Likely, so not "No clear cause found."');
    const first = m.rows[0];
    assert.strictEqual(first.name, 'Advanced Nudity Detection');
    assert.strictEqual(first.mark, 'Likely');
    assert.ok([...m.rows.slice(1), ...m.more].every((r) => r.mark === 'Possible'), 'only the mod whose code crashed is raised');
    assert.deepStrictEqual(first.saw, ['Running when Skyrim crashed, called by SKSE Menu Framework.']);
    assert.strictEqual(first.place, 2);
    const p = first.popups['crash-report'];
    assert.strictEqual(p.rows[3].text, "Skyrim crashed while this mod's code was running. This is the first crash like this, so it isn't Strong yet.");
    assert.ok([...m.rows.slice(1), ...m.more].every((r) => r.saw.length === 0), 'the "called by" line is on the named-first row only');
    const steps = p.technical.steps;
    assert.deepStrictEqual(steps[1], { module: 'AdvancedNudityDetection.dll', offset: '0x73F90', mine: true, fn: 'RE::BSReadLockGuard::BSReadLockGuard',
        fns: ['RE::BSReadLockGuard::BSReadLockGuard', 'RE::ExtraDataList::HasType', 'RE::TESObjectREFR::GetInventoryChanges', 'RE::TESObjectREFR::GetInventory',
            'GetPlayerWornObjectList', 'SKSEConfig::RegisterTwoPartObjectMenu::OnMenuEvent'] });
    assert.strictEqual(steps[2].fn, 'Event::DispatchEvent');
    assert.strictEqual(steps[0].fn, undefined, 'the game\'s own line has no function name');
    assert.ok(!JSON.stringify(p.technical).includes(':\\\\'), 'no source path anywhere in Technical details');
    assert.strictEqual(m.tryStep, 'Try disabling Advanced Nudity Detection, then start Skyrim again.');
    assert.ok(!/save/i.test(JSON.stringify({ t: m.tryStep, c: m.card })), 'nothing tells him to load a save');
    assert.strictEqual(seeWhy.cardFor(run({ doing: 'starting up' }), [], [], null), null);
});

test('What else was running: the crash report\'s memory lines, the watcher\'s programs, and the 90% warning', () => {
    const crashReport = require('../lib/evidence/crash-report');
    // The crash report's own lines (the director's crash, 2026-12-04).
    const parsed = crashReport.parse(['SYSTEM SPECS:', '\tPHYSICAL MEMORY: 57.68 GB/63.46 GB', '\tPROCESS MEMORY: Working Set: 28848.12 MB, Private: 30000.00 MB, Peak: 29000.00 MB', '\tGPU MEMORY: 13.50/30.68 GB'].join('\n'));
    assert.deepStrictEqual(parsed.memory, { pcUsedGB: 57.68, pcTotalGB: 63.46, skyrimMB: 28848.12, gpuUsedGB: 13.5, gpuTotalGB: 30.68 });
    const memory = parsed.memory;
    const atCrash = { samples: [{ t: T - 9000, memFreeMB: 7000, memTotalMB: 64978, top: [], topMem: [], gameMB: 28000 }, {
        t: T - 4000, memFreeMB: 6000, memTotalMB: 64978, gameMB: 28500,
        top: [{ name: 'obs64.exe', pct: 8.2 }, { name: 'MsMpEng.exe', pct: 1.1 }],
        topMem: [{ name: 'Memory Compression', mb: 2600 }, { name: 'obs64.exe', mb: 2150 }, { name: 'chrome.exe', mb: 1434 }, { name: 'Discord.exe', mb: 900 }, { name: 'steam.exe', mb: 300 }],
    }] };

    // Both: the crash report's figures (taken at the crash) lead; the watcher adds the other programs.
    const both = seeWhy.forCrash({ run: run(), ev: { ...ex.exampleB(T), other: { ...ex.exampleB(T).other, memory } }, view, now: T, atCrash }).running;
    assert.strictEqual(both.name, 'What else was running');
    assert.strictEqual(both.warn, true);
    assert.strictEqual(both.memory, '⚠️ PC memory was 91% full');
    assert.strictEqual(both.skyrim, 'Skyrim was using 28 GB'); // 28,848 MB, in Windows' GB (1,024 MB)
    assert.deepStrictEqual(both.heavy, [{ name: 'obs64.exe', size: '2.1 GB' }, { name: 'chrome.exe', size: '1.4 GB' }, { name: 'Discord.exe', size: '900 MB' }], 'the 3 heaviest programs, not Windows itself');
    assert.deepStrictEqual(both.programs.memory.map((p) => p.name), ['obs64.exe', 'chrome.exe', 'Discord.exe', 'steam.exe']);
    assert.deepStrictEqual(both.programs.processor, [{ name: 'obs64.exe', pct: '8.2%' }, { name: 'MsMpEng.exe', pct: '1.1%' }]);
    assert.strictEqual(both.programs.pc, '58 of 63 GB');
    assert.strictEqual(both.programs.graphics, '14 of 31 GB');
    assert.strictEqual(both.line, 'What else was running: PC memory was 91% full (58 of 63 GB); Skyrim was using 28 GB; other heavy apps: obs64.exe 2.1 GB, chrome.exe 1.4 GB, Discord.exe 900 MB');
    assert.ok(seeWhy.summaryText(seeWhy.forCrash({ run: run(), ev: ex.exampleB(T), view, now: T, atCrash })).includes('What else was running: PC memory was 91% full'), 'Copy summary has it');

    // No watcher (ModRewind wasn't open): the crash report alone still says how full memory was; no programs.
    const logOnly = seeWhy.runningRow(null, memory);
    assert.strictEqual(logOnly.memory, '⚠️ PC memory was 91% full');
    assert.deepStrictEqual(logOnly.heavy, []);
    assert.strictEqual(logOnly.programs, null, 'no Programs › without the watcher');

    // Under 90%: plain, no warning.
    const calm = seeWhy.runningRow(null, { pcUsedGB: 39.3, pcTotalGB: 63.46, skyrimMB: 9000 });
    assert.strictEqual(calm.warn, false);
    assert.strictEqual(calm.memory, 'PC memory was 62% full');
    assert.strictEqual(calm.skyrim, 'Skyrim was using 8.8 GB');
    // The watcher alone (no crash report): its own figures.
    const watchOnly = seeWhy.runningRow(atCrash, null);
    assert.strictEqual(watchOnly.memory, 'PC memory was 91% full'.replace('PC', '⚠️ PC'));
    assert.strictEqual(watchOnly.skyrim, 'Skyrim was using 28 GB');
    // Nothing known: no row.
    assert.strictEqual(seeWhy.runningRow(null, null), null);
    assert.strictEqual(seeWhy.forCrash({ run: run(), ev: ex.exampleA(T), view, now: T }).running, null);
});

test('called by: only from the probable lines, and only when the next file is another mod', () => {
    const { callerOf } = require('../lib/evidence/crash-facts');
    const a = { id: 'a', name: 'A' };
    const b = { id: 'b', name: 'B' };
    const e = (place, module, kind, mod, how = 'probable') => ({ place, module, kind, mod, how });
    assert.deepStrictEqual(callerOf([e(1, 'SkyrimSE.exe', 'game', null), e(2, 'A.dll', 'other', a), e(3, 'B.dll', 'other', b)], 2), { module: 'B.dll', mod: b, notFromMod: undefined });
    assert.strictEqual(callerOf([e(1, 'A.dll', 'other', a), e(2, 'B.dll', 'other', b, 'scan')], 1), null, 'never the stack scan');
    assert.strictEqual(callerOf([e(1, 'A.dll', 'other', a), e(2, 'SkyrimSE.exe', 'game', null)], 1), null, 'the game is not a caller');
    assert.strictEqual(callerOf([e(1, 'A.dll', 'other', a), e(2, 'A2.dll', 'other', a)], 1), null, 'the same mod\'s other file is not a caller');
    assert.strictEqual(callerOf([e(1, 'A.dll', 'other', a)], 1), null);
});

test('see why: a mod that was first before and is now off is said to be not needed, on the page and in the summary', () => {
    const sus = (module, name, seenIn, extra = {}) => ({ mark: 'Possible', why: 'in-first-entries', role: 'involved', module, mod: { id: name, name },
        sources: ['crash-data'], places: { 'crash-data': { place: extra.place || 3, offset: '0x1' } }, seenIn, of: 5, changed: [], notLoadedIn: 0, ...extra });
    const ev = {
        crash: { error: null, stacks: { 'crash-data': [] }, sources: [{ kind: 'crash-data' }], records: [], time: 0 },
        like: { count: 5, mixed: true, crashes: [] },
        suspects: [sus('Newer.dll', 'Newer', 2, { role: 'lead', why: 'not-needed', place: 3, notLoadedIn: 3 }), sus('Always.dll', 'Always', 5, { place: 4 })],
        earlierLeads: [{ module: 'Off.dll', mod: { id: 'off', name: 'Off Mod' }, loaded: false, notLoadedIn: 0, leadIn: 4, changed: [{ kind: 'disabled' }] }],
        known: { matches: [] }, other: {}, full: {},
    };
    const model = seeWhy.forCrash({ run: { id: 'r', start: 0, end: 60000 }, ev, view: { runs: [] } });
    assert.deepStrictEqual(model.more.map((r) => r.name), ['Always', 'Newer'], 'in all of them first; not needed last');
    assert.deepStrictEqual(model.more[1].saw, ['Not needed for this crash: Skyrim has crashed the same way without it.']);
    assert.deepStrictEqual([model.other[0].name, model.other[0].detail], ["Off Mod isn't needed for this crash", 'You disabled it, and Skyrim crashed the same way']);
    const text = seeWhy.summaryText(model);
    assert.ok(text.includes("Off Mod isn't needed for this crash: you disabled it, and Skyrim crashed the same way."));
    assert.ok(text.includes("Newer isn't needed for this crash: Skyrim has crashed the same way without it."));
    ev.earlierLeads[0].changed = [];
    assert.strictEqual(seeWhy.forCrash({ run: { id: 'r', start: 0, end: 60000 }, ev, view: { runs: [] } }).other[0].detail, "It wasn't loaded, and Skyrim crashed the same way", 'nothing says it was turned off');
});

test('a row marked "mod unknown" speaks of the file\'s code, not a mod\'s', () => {
    const run = { id: 'f', start: Date.now() - 60000, end: Date.now() };
    const suspect = (module, mod) => ({ module, mod, mark: 'Possible', role: 'lead', state: 'running', seenIn: 1, of: 3, why: 'lead-some-checks' });
    const clues = { checks: 3, suspects: [suspect('Mystery.dll', null), suspect('Known.dll', { id: 'k', name: 'Known Mod' })], mainStack: [] };
    const rows = seeWhy.forFreeze({ run, raw: {}, clues, view: { runs: [] } });
    const all = [...(rows.rows || []), ...(rows.more || [])];
    const words = (file) => { const r = all.find((x) => x.file === file); return [r.saw[0], ...Object.values(r.popups)[0].rows.map((x) => x.text || '')].join(' | '); };
    assert.match(words('Mystery.dll'), /running this file's code/);
    assert.doesNotMatch(words('Mystery.dll'), /this mod's code/);
    assert.match(words('Known.dll'), /running this mod's code/);

    const crash = require('../lib/evidence/crash-facts').build({ id: 'c', pid: 1, time: Date.now(),
        report: { parsed: require('../lib/evidence/crash-report').parse([
            'CRASH TIME: 2026-11-20 18:30:00', 'CrashLoggerSSE v1-27-0-0', 'Unhandled exception "EXCEPTION_ACCESS_VIOLATION" at 0x7FF700001000',
            'CALL STACK ([P]robable / [S]tack scan):', '\t[ 0][P] 0x7FF700000000      Mystery.dll+0001\t|a.cpp:1 void Thing::Run()',
        ].join('\n')), file: 'crash.log', matchedBy: 'process id' },
        owner: () => ({ mod: null, unknown: true }) });
    const rated = require('../lib/evidence/suspects').rate(crash, [crash]);
    const page = seeWhy.forCrash({ run: { id: 'c', end: Date.now(), judgement: { result: 'crashed' } }, ev: { crash, suspects: rated.suspects, like: rated.like, known: { matches: [] }, other: {}, full: { windows: [] } }, view: { runs: [] } });
    const row = [...(page.rows || []), ...(page.more || [])].find((x) => x.file === 'Mystery.dll');
    assert.ok(row.notes.includes('mod unknown'));
    assert.match(Object.values(row.popups)[0].rows[3].text, /^Skyrim crashed while this file's code was running\./);
});

test('the crash order line: only when every row has its place in the same source', () => {
    const sus = (name, places) => ({ mark: 'Possible', why: 'in-first-entries', role: 'involved', module: `${name}.dll`, mod: { id: name, name },
        sources: Object.keys(places), places, seenIn: 1, of: 1, changed: [], notLoadedIn: 0 });
    const at = (place) => ({ place, offset: '0x1' });
    const model = (second) => seeWhy.forCrash({ run: run(), view, now: T, ev: {
        crash: { error: null, stacks: { 'crash-report': [{}] }, sources: [], records: [], time: T },
        suspects: [sus('First', { 'crash-report': at(1) }), sus('Second', second)], known: { matches: [] }, other: {}, full: {},
    } });
    assert.strictEqual(model({ 'crash-report': at(2) }).orderNote, true);
    assert.strictEqual(model({ 'crash-data': at(2) }).orderNote, false, 'a place in Windows crash data is not a place in the crash report');
});

// The walk shows Voice Bridge asking, and Hook only passing it along.
function askedExample({ asked = true, withAsker = 3 } = {}) {
    const suspect = (module, name, mark, why, extra) => ({ module, mod: { id: name, name }, mark, why, role: 'involved', sources: ['crash-data'],
        places: { 'crash-data': { place: extra, offset: '0x1' } }, seenIn: 1, of: 1, notLoadedIn: 0, changed: [] });
    return {
        crash: {
            time: T, error: null, stacks: {}, records: [], assets: [], sources: [],
            asker: asked ? { module: 'Voice.dll', fn: 14552 } : null,
            gameFunctions: [{ id: 14552, name: 'TESDescription::GetDescription', how: 'walk', source: 'crash-data' }],
            otherThreads: { inGame: [{ id: 14552, walked: 3, with: { 'voice.dll': withAsker } }] },
            passAlong: [{ module: 'Hook.dll', basis: 'own-log' }],
        },
        suspects: [suspect('Hook.dll', 'Hook', 'Possible', 'in-first-entries', 1), suspect('Voice.dll', 'Voice Bridge', 'Likely', 'one-crash', 2)],
        known: { matches: [] }, other: {}, full: {},
    };
}

test('the mod that asked leads, what Skyrim was doing is said, and the one that passed it along leaves the table', () => {
    const m = seeWhy.forCrash({ run: run(), ev: askedExample(), view, now: T });
    assert.deepStrictEqual(m.best, { title: 'Best guess: Voice Bridge.', text: 'Skyrim crashed while doing a job it asked for. Try disabling it or checking for an update.' });
    assert.deepStrictEqual(m.doingRows, [
        { name: 'Reading text from your mod files', detail: 'A description requested by Voice Bridge' },
        { name: '4 requests at the same time', detail: 'All from Voice Bridge. Several at once can trip the game up.' },
    ]);
    assert.deepStrictEqual(m.rows.map((r) => [r.name, r.asked]), [['Voice Bridge', true]]);
    assert.deepStrictEqual(m.other[0], { name: 'Hook only passed the request along', detail: "It didn't start the request.", source: 'passed', label: null });
    const summary = seeWhy.summaryText(m);
    for (const words of ['Best guess: Voice Bridge.', '4 requests at the same time', 'Hook only passed the request along']) assert.ok(summary.includes(words), words);
    const ai = require('../lib/ai-report').build({ model: m });
    for (const words of ['Best guess: Voice Bridge.', 'What Skyrim was doing:', 'Hook only passed the request along']) assert.ok(ai.includes(words), words);
});

test('nothing is said about who asked unless the walk shows it, or about all of them unless they all are', () => {
    const some = seeWhy.forCrash({ run: run(), ev: askedExample({ withAsker: 2 }), view, now: T });
    assert.strictEqual(some.doingRows[1].detail, '');
    const none = seeWhy.forCrash({ run: run(), ev: askedExample({ asked: false }), view, now: T });
    assert.deepStrictEqual(none.doingRows.map((d) => d.detail), ['A description', ''], 'a part-read crash still says what was being read');
    assert.ok(!/asked for/.test(none.best.text));
    const ev = askedExample();
    ev.crash.gameFunctions = [{ id: 14018, how: 'walk' }];
    assert.deepStrictEqual(seeWhy.forCrash({ run: run(), ev, view, now: T }).doingRows, [], 'a function with no plain words has no row');
});

// What is on now, as server.js seeWhyCurrent gives it: `on` is the mods that are.
function now(on, ids) {
    const mods = Object.fromEntries(ids.map((id) => [id, { name: id, rules: [] }]));
    return { state: { active: 'p', mods, enabled: { p: Object.fromEntries(on.map((id) => [id, true])) } } };
}

test('a best guess that is already off is not advised again, in the lead line or the texts', () => {
    const build = (on) => seeWhy.forCrash({ run: run(), ev: askedExample(), view, now: T, current: now(on, ['Voice Bridge', 'Hook']) });
    assert.match(build(['Voice Bridge']).best.text, /Try disabling it/);
    const off = build(['Hook']);
    assert.deepStrictEqual(off.best, { title: 'Best guess: Voice Bridge.', text: 'Skyrim crashed while doing a job it asked for.' });
    assert.strictEqual(off.card.already, true, 'What to try says it is already off');
    assert.strictEqual(off.tryStep, null);
    for (const text of [seeWhy.summaryText(off), require('../lib/ai-report').build({ model: off })]) assert.ok(!/turning (it )?off/i.test(text), text);

    const plain = seeWhy.forCrash({ run: run(), ev: ex.exampleD(T), view, now: T });
    const id = plain.more[0].modId;
    assert.deepStrictEqual(seeWhy.forCrash({ run: run(), ev: ex.exampleD(T), view, now: T, current: now([], [id]) }).best, { title: 'Best guess: Quiet Footsteps.', text: '' });
});

test('two best guesses: the first one that is still on is offered, or none', () => {
    const rows = seeWhy.forCrash({ run: run(), ev: ex.exampleE(T), view, now: T }).more.filter((r) => !r.framework);
    const [a, b] = rows;
    const ids = rows.map((r) => r.modId).filter(Boolean);
    assert.ok(a.modId && b.modId);
    const best = (off) => seeWhy.forCrash({ run: run(), ev: ex.exampleE(T), view, now: T, current: now(ids.filter((i) => !off.includes(i)), ids) }).best;
    assert.strictEqual(best([a.modId]).title, `Best guesses: ${a.name}, then ${b.name}.`);
    assert.strictEqual(best([a.modId]).text, `Try disabling ${b.name} first, then test again.`);
    assert.strictEqual(best(ids).text, '');
});

test('a guess from other crashes has its source link, and the pop-up says why', () => {
    const ev = askedExample({ asked: false });
    Object.assign(ev.suspects[1], { mark: 'Possible', why: 'asker-in-like-crashes', role: 'lead', sources: [], places: {} });
    const m = seeWhy.forCrash({ run: run(), ev, view, now: T });
    const row = m.more[0];
    assert.strictEqual(row.name, 'Voice Bridge');
    assert.deepStrictEqual(row.sources.map((x) => x.label), ['Windows crash data']);
    const p = row.popups['crash-data'];
    assert.strictEqual(p.title, 'Voice Bridge: why Possible');
    assert.strictEqual(p.rows[3].text, "This crash data was cut short, so who asked wasn't captured. In similar crashes read to the end, this mod made the request.");
    assert.match(m.best.text, /^Skyrim crashed while doing a job it asked for\./, 'the matching crashes show it asking');
});
