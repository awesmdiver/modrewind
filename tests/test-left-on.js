'use strict';
// See why spots a patch left on without its mod (lib/left-on.js, lib/see-why.js): a made-up history of the real
// 2026-12-04 case. A mod (its .esp and DLL) is turned off, a crash fix that ships only a newer copy of the same DLL is
// installed and on, and Skyrim crashes at startup inside that DLL. Invented names; no real files.
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const leftOn = require('../lib/left-on');
const seeWhy = require('../lib/see-why');
const stateModel = require('../lib/undo/state-model');

const MIN = 60000;
const T = Date.parse('2026-12-04T23:11:00Z'); // the crash
const OFF = T - 34 * MIN; // the mod turned off
const M = 'Sample Detection 1234 4.2.0 4t2yDuJJG';
const P = 'Sample-Detection-menu-crash-fix';
const DLL = 'skse\\plugins\\sampledetection.dll';
const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

const dir = path.join(dirs.root, 'left-on-deployments');
fs.mkdirSync(dir, { recursive: true });
const snap = (time, files) => fs.writeFileSync(path.join(dir, `data-${time}.json`), JSON.stringify({ format: 1, kind: 'data', deploymentTime: time, files }));
snap(T - 120 * MIN, { // before: the mod owns its plugin and its DLL
    'sampledetection.esp': { relPath: 'SampleDetection.esp', source: M },
    [DLL]: { relPath: 'SKSE\\Plugins\\SampleDetection.dll', source: M },
    'other.esp': { relPath: 'Other.esp', source: 'other-mod' },
});
snap(T - 20 * MIN, { // the deployment the run used: only the fix's DLL is left
    [DLL]: { relPath: 'SKSE\\Plugins\\SampleDetection.dll', source: P },
    'other.esp': { relPath: 'Other.esp', source: 'other-mod' },
});

const picture = {
    seq: 0, activeProfileId: 'prof',
    mods: { [M]: { name: 'Sample Detection', version: '4.2.0' }, 'other-mod': { name: 'Other Mod' } },
    profiles: { prof: { name: 'Main', enabled: { [M]: true, 'other-mod': true } } },
};
const iso = (ms) => new Date(ms).toISOString();
const entries = [
    { seq: 1, time: iso(OFF), profileId: 'prof', kind: 'disabled', modId: M, modName: 'Sample Detection', before: { enabled: true }, after: { enabled: false } },
    { seq: 2, time: iso(OFF + MIN), profileId: 'prof', kind: 'installed', modId: P, modName: `${P}.zip`, after: { name: `${P}.zip`, rules: [] } },
    { seq: 3, time: iso(OFF + MIN), profileId: 'prof', kind: 'enabled', modId: P, modName: `${P}.zip`, before: { enabled: false }, after: { enabled: true } },
];
const run = { id: 'run-crash', type: 'run', result: 'crashed', label: 'Crashed', dot: 'r', start: T - 2 * MIN, end: T, doing: 'starting up', seeWhy: true };
const view = { runs: [run, { id: 'run-good', type: 'run', result: 'good', start: T - 90 * MIN, end: T - 30 * MIN }], lastGoodRunId: 'run-good' };
// The good run ended after the mod was turned off (Vortex changed it while Skyrim was still open), as in the real case.

// The crash: Skyrim's crash report names the fix's DLL first, Likely (the shape lib/evidence answers).
function evidence(module = 'SampleDetection.dll', mod = { id: P, name: `${P}.zip` }) {
    const stack = [{ place: 1, module, offset: '0x1A2B', lines: 1, kind: 'mod', mod }, { place: 2, module: 'SkyrimSE.exe', offset: '0x10', lines: 1, kind: 'game', mod: null }];
    return {
        format: 1,
        crash: {
            id: run.id, time: T, sources: [{ kind: 'crash-report', file: 'crash.log' }],
            error: { name: 'EXCEPTION_ACCESS_VIOLATION', code: 0xC0000005, module, offset: '0x1A2B', from: 'crash-report' },
            stacks: { 'crash-report': stack }, records: [],
        },
        like: { count: 1, crashes: [] },
        suspects: [{ mark: 'Likely', why: 'own-code-at-crash', role: 'lead', module, mod, sources: ['crash-report'], tightSources: ['crash-report'], places: { 'crash-report': { place: 1, offset: '0x1A2B' } }, seenIn: 1, of: 1, bothSourcesIn: 0, changed: [] }],
        known: { matches: [] },
        other: {},
        full: {},
    };
}

test('the patch left on is found from the history and the deployment snapshots', () => {
    const found = leftOn.forRun(view, run.id, { entries, picture, dir });
    assert.strictEqual(found.length, 1);
    assert.deepStrictEqual(found[0].mod, { id: M, name: 'Sample Detection' });
    assert.deepStrictEqual(found[0].patch, { id: P, name: 'Sample Detection menu crash fix' }, 'the archive ending is gone');
    assert.deepStrictEqual(found[0].files, ['SKSE\\Plugins\\SampleDetection.dll']);
    assert.strictEqual(found[0].time, OFF);
    const back = [...entries, { seq: 4, time: iso(OFF + 2 * MIN), profileId: 'prof', kind: 'enabled', modId: M, modName: 'Sample Detection', before: { enabled: false }, after: { enabled: true } }];
    assert.deepStrictEqual(leftOn.forRun(view, run.id, { entries: back, picture, dir }), [], 'turned back on before the run: nothing to say');
});

test('a crash in the patch leads What to try with turning its mod back on', () => {
    const found = leftOn.forRun(view, run.id, { entries, picture, dir });
    const state = stateModel.stateAt(3, { picture, entries });
    const m = seeWhy.forCrash({ run, ev: evidence(), view, now: T, leftOn: found, current: { state, turnOff: null, turnOn: null } });
    assert.strictEqual(m.rows[0].name, 'Sample Detection menu crash fix', 'See why shows the name without .zip');
    assert.ok(m.rows[0].saw.includes(`Its mod, Sample Detection, was disabled at ${clock(OFF)}.`));
    assert.strictEqual(m.tryStep, 'Sample Detection was disabled, but Sample Detection menu crash fix still needs it. Enable Sample Detection, then start Skyrim again.');
    assert.strictEqual(m.card.action, 'on');
    assert.deepStrictEqual(m.card.mod, { id: M, name: 'Sample Detection' });
    assert.deepStrictEqual(m.card.needs, []);
    assert.strictEqual(m.card.already, false);
    const other = m.other.find((o) => o.source === 'changes');
    assert.deepStrictEqual(other, { name: 'Sample Detection was disabled, but Sample Detection menu crash fix needs it', detail: `Disabled at ${clock(OFF)}`, source: 'changes', label: null });
});

test('Copy summary and the Ask your AI file mention the patch left on; nothing added when there is none', () => {
    const aiReport = require('../lib/ai-report');
    const found = leftOn.forRun(view, run.id, { entries, picture, dir });
    const line = `Sample Detection was disabled at ${clock(OFF)}, but Sample Detection menu crash fix needs it.`;
    for (const ev of [evidence(), evidence('Elsewhere.dll', { id: 'other-mod', name: 'Other Mod' })]) {
        const m = seeWhy.forCrash({ run, ev, view, now: T, leftOn: found });
        const sum = seeWhy.summaryText(m);
        assert.strictEqual(sum.split(line).length, 2, `once in the summary:\n${sum}`);
        assert.ok(sum.indexOf(line) > sum.indexOf('Mods to check'), `after the mods to check:\n${sum}`);
        const file = aiReport.build({ model: m });
        assert.ok(file.includes('A patch left enabled without its mod:'), file);
        assert.ok(file.includes('SKSE\\Plugins\\SampleDetection.dll'), 'the shared file');
        assert.strictEqual(file.includes('This crash points at Sample Detection menu crash fix.'), ev.crash.error.module === 'SampleDetection.dll');
    }
    const plain = seeWhy.forCrash({ run, ev: evidence(), view, now: T, leftOn: [] });
    assert.ok(!seeWhy.summaryText(plain).includes('needs it'));
    assert.ok(!aiReport.build({ model: plain }).includes('A patch left enabled'));
});

test('the done line says "start Skyrim" once after a startup crash', () => {
    const found = leftOn.forRun(view, run.id, { entries, picture, dir });
    const state = stateModel.stateAt(3, { picture, entries });
    const m = seeWhy.forCrash({ run, ev: evidence(), view, now: T, leftOn: found, current: { state, turnOff: null, turnOn: null } });
    assert.strictEqual(m.card.test, 'Start Skyrim again to test.');
    const off = seeWhy.cardFor(run, [{ mark: 'Likely', modId: 'other-mod', name: 'Other Mod' }], [], { state });
    assert.strictEqual(off.test, 'Start Skyrim again to test.', 'Turn off too');
    const loading = seeWhy.cardFor({ ...run, doing: 'loading a save' }, [{ mark: 'Likely', modId: 'other-mod', name: 'Other Mod' }], [], { state });
    assert.strictEqual(loading.test, 'Start Skyrim and load the same save to test.');
});

test('a crash elsewhere still lists the risk, but What to try stays the usual one', () => {
    const found = leftOn.forRun(view, run.id, { entries, picture, dir });
    const m = seeWhy.forCrash({ run, ev: evidence('Elsewhere.dll', { id: 'other-mod', name: 'Other Mod' }), view, now: T, leftOn: found });
    assert.strictEqual(m.tryStep, 'Try disabling Other Mod, then start Skyrim again.');
    assert.strictEqual(m.leftOn, null);
    assert.ok(m.other.some((o) => o.name === 'Sample Detection was disabled, but Sample Detection menu crash fix needs it'));
});
