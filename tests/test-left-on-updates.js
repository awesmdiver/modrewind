'use strict';
// An update is not a removed mod (lib/left-on.js, lib/same-mod.js). Shapes from a real upgrade of two mods, as the
// Bridge's history holds them, and a patch that must still be reported. No real files.
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const leftOn = require('../lib/left-on');

const T = Date.parse('2026-12-07T06:00:00Z');
const MIN = 60000;
const iso = (ms) => new Date(ms).toISOString();
const DLL = 'skse\\plugins\\renderpipeline.dll';
const ESP = 'renderpipeline.esp';

// A Nexus mod as the history holds it.
const nexus = (name, version, modId, fileId) => ({
    name, version, fileId, archiveId: `dl-${fileId}`, archiveName: `${name} ${modId} ${version} 2026-12-03T02-54Z tSB${fileId}.zip`,
    source: { type: 'nexus', game: 'skyrimse', modId, fileId }, rules: [],
});
const byHand = (name, version = null) => ({ name, version, archiveId: `dl-${name}`, archiveName: `${name}.zip`, source: 'unknown', fileId: null, rules: [] });

let n = 0;
// old is on; new arrives and old goes (or the other way round); the crash comes after. newHas: the files new holds.
function story(old, neu, { kind = 'removed', newFirst = true, newHas = [DLL, ESP], others = [] } = {}) {
    const dir = path.join(dirs.root, `deployments-${++n}`);
    fs.mkdirSync(dir, { recursive: true });
    const snap = (time, files) => fs.writeFileSync(path.join(dir, `data-${time}.json`), JSON.stringify({ format: 1, kind: 'data', deploymentTime: time, files }));
    const files = (source, keys) => Object.fromEntries(keys.map((k) => [k, { relPath: k, source }]));
    snap(T - 120 * MIN, files('old', [DLL, ESP]));
    snap(T - 10 * MIN, { ...files('new', newHas), ...Object.assign({}, ...others.map((o) => files(o.id, o.has))) });

    const picture = { seq: 0, activeProfileId: 'p', mods: { old }, profiles: { p: { name: 'Main', enabled: { old: true } } } };
    const add = (id, mod) => [{ kind: 'installed', modId: id, modName: mod.name, after: mod }, { kind: 'enabled', modId: id, modName: mod.name, before: { enabled: false }, after: { enabled: true } }];
    const arrive = [...add('new', neu), ...others.flatMap((o) => add(o.id, o.mod))];
    const leave = [kind === 'removed' ? { kind, modId: 'old', modName: old.name, before: old, after: null }
        : { kind, modId: 'old', modName: old.name, before: { enabled: true }, after: { enabled: false } }];
    const entries = (newFirst ? [...arrive, ...leave] : [...leave, ...arrive])
        .map((e, i) => ({ seq: i + 1, time: iso(T - 30 * MIN + i * 1000), profileId: 'p', ...e }));
    const view = { runs: [{ id: 'crash', type: 'run', result: 'crashed', start: T, end: T + MIN }, { id: 'good', type: 'run', result: 'good', start: T - 90 * MIN, end: T - 60 * MIN }] };
    return leftOn.forRun(view, 'crash', { entries, picture, dir }).map((l) => `${l.mod.name} / ${l.patch.name}`);
}

test('a new version is never a removed mod: removed or off, either order, up or down', () => {
    for (const [title, page] of [['TheosRenderPipeline Universal', 191382], ['TheosRenderPipeline Standard', 192113]]) {
        const a = nexus(`${title} 0.7.7`, '0.7.7', page, 849695);
        const b = nexus(`${title} 0.7.8`, '0.7.8', page, 850001);
        for (const kind of ['removed', 'disabled']) {
            for (const newFirst of [true, false]) {
                assert.deepStrictEqual(story(a, b, { kind, newFirst }), [], `${title} ${kind} newFirst=${newFirst}`);
                assert.deepStrictEqual(story(b, a, { kind, newFirst }), [], `${title} downgrade`);
            }
        }
        assert.deepStrictEqual(story(a, b, { newHas: [DLL] }), [], 'a new version that dropped a file');
        // A fix that overwrote the shared DLL after the update has its mod: the new version is on.
        assert.deepStrictEqual(story(a, b, { newHas: [ESP], others: [{ id: 'fix', mod: byHand('Pipeline crash fix'), has: [DLL] }] }), []);
    }
    // The player renamed the old one: the download's name still says which file it is.
    const renamed = { ...nexus('Pipeline 1.0', '1.0', 7, 1), name: 'My renderer' };
    assert.deepStrictEqual(story(renamed, nexus('Pipeline 1.1', '1.1', 7, 2)), []);
});

test('a patch left on without its mod is still reported, an optional file on the same page included', () => {
    const main = nexus('Sample Detection', '4.2.0', 500, 10);
    const patch = nexus('Sample Detection - menu crash fix', '4.2.0', 500, 11);
    assert.deepStrictEqual(story(main, patch, { newHas: [DLL] }), ['Sample Detection / Sample Detection - menu crash fix']);
    assert.strictEqual(story(main, byHand('Sample-Detection-menu-crash-fix'), { newHas: [DLL], kind: 'disabled' }).length, 1);
    // Two pages are two mods, whatever they are called.
    assert.strictEqual(story(main, nexus('Sample Detection', '4.3.0', 900, 77)).length, 1);
    // One wearing the other's file number, under another name, is not its new version.
    assert.strictEqual(story(main, { ...nexus('Overlay Meshes', '1.0', 500, 10), archiveId: 'other' }).length, 1);
});

// What Vortex Bridge 0.38.0 adds to a mod.
const more = (mod, x) => ({ ...mod, ...x });

test('a new version whose file the author renamed on Nexus is not a removed mod (Bridge 0.38.0)', () => {
    const old = nexus('Pipeline Universal 1.0', '1.0', 7, 100);
    const neu = nexus('Renderer Rework 2.0', '2.0', 7, 200);
    assert.strictEqual(story(old, neu).length, 1, 'an older Bridge: nothing says they are one mod');
    for (const [a, b, why] of [
        [{ newestFileId: 200 }, { newestFileId: 200 }, 'one newest file for both'],
        [{ newestFileId: '200' }, {}, 'the old one\'s newest file is the new one, whose own is not in the history'],
    ]) {
        for (const kind of ['removed', 'disabled']) assert.deepStrictEqual(story(more(old, a), more(neu, b), { kind }), [], why);
        assert.deepStrictEqual(story(more(neu, b), more(old, a)), [], `${why}: going back`);
    }
    // Vortex's own file name, where the shown name is the player's.
    const mine = { ...nexus('mine', '1.0', 7, 1), name: 'My renderer', archiveName: 'a.zip' };
    assert.deepStrictEqual(story(more(mine, { logicalFileName: 'Pipeline 1.0' }), more(nexus('Other words', '1.1', 7, 2), { logicalFileName: 'Pipeline 1.1' })), []);
});

test('a patch on the same page is still reported with the new details', () => {
    const main = more(nexus('Sample Detection', '4.2.0', 500, 10), { logicalFileName: 'Sample Detection', fileMD5: 'aa', newestFileId: 10 });
    const patch = (x) => more(nexus('Sample Detection - menu crash fix', '4.2.0', 500, 11), { logicalFileName: 'Menu crash fix', fileMD5: 'bb', ...x });
    assert.strictEqual(story(main, patch({ newestFileId: 11 })).length, 1);
    assert.strictEqual(story(main, patch({})).length, 1);
    // "unknown" names no file.
    assert.strictEqual(story(more(main, { newestFileId: 'unknown' }), patch({ newestFileId: 'unknown' })).length, 1);
    // One wearing the other's file number and name, from another archive.
    const worn = more(nexus('Sample Detection', '4.2.0', 500, 10), { archiveId: 'other', archiveName: 'other.zip', fileMD5: 'cc' });
    assert.strictEqual(story(main, worn).length, 1);
});

test('the details follow the file through an update, either way', () => {
    const stateModel = require('../lib/undo/state-model');
    const before = more(nexus('A', '1', 7, 1), { logicalFileName: 'A', fileMD5: 'aa', newestFileId: 2, fileSize: 5 });
    const after = more(nexus('A', '2', 7, 2), { logicalFileName: 'A', fileMD5: 'bb' });
    const picture = { seq: 0, activeProfileId: 'p', mods: { m: before }, profiles: {} };
    const entries = [{ seq: 1, time: iso(T), kind: 'updated', modId: 'm', before, after }];
    const at = (seq) => stateModel.stateAt(seq, { picture, entries }).mods.m;
    assert.deepStrictEqual([at(1).fileMD5, at(1).newestFileId, at(1).fileSize], ['bb', undefined, undefined]);
    assert.deepStrictEqual([at(0).fileMD5, at(0).newestFileId], ['aa', 2]);
});

test('installed by hand: replaced when it holds every file and only the version differs', () => {
    assert.deepStrictEqual(story(byHand('SkyTool-1.2'), byHand('SkyTool-1.3')), []);
    assert.deepStrictEqual(story(byHand('SkyTool v2', '2'), byHand('SkyTool v3', '3'), { kind: 'disabled', newFirst: false }), []);
    assert.deepStrictEqual(story(nexus('SkyTool', '1.2', 3, 4), byHand('SkyTool 1.3')), []);
    assert.strictEqual(story(byHand('SkyTool-1.2'), byHand('SkyTool-1.3'), { newHas: [DLL] }).length, 1, 'it holds only some of the files');
    assert.strictEqual(story(byHand('SkyTool-1.2'), byHand('SkyTool Fix-1.2')).length, 1, 'another name');
    assert.strictEqual(story(byHand('SkyTool'), byHand('SkyTool 2')).length, 1, 'a plain number is part of the name');
});
