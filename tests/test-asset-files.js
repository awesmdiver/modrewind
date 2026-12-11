'use strict';
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const fx = require('./fixtures/evidence/crashes');
const filesToMods = require('../lib/evidence/files-to-mods');
const assetFiles = require('../lib/evidence/asset-files');
const seeWhy = require('../lib/see-why');

const T0 = Date.parse('2026-11-20T18:00:00Z');
const MIN = 60000;
const game = path.join(dirs.root, 'game');
const snaps = path.join(dirs.root, 'snapshots');

const FILES = [
    ...fx.DEPLOY_1,
    ['Meshes\\Sample\\Rock.nif', 'sample-plugin-1'],
    ['meshes\\actors\\character\\wave.hkx', 'beta-tweaks-2.0'],
];
const ready = (async () => {
    fs.mkdirSync(path.join(game, 'Data'), { recursive: true });
    fs.writeFileSync(path.join(game, 'Data', 'vortex.deployment.json'), fx.deployment({ time: T0, files: FILES }));
    await filesToMods.recordSnapshots(game, { dir: snaps });
})();

const REPORT = [
    'REGISTERS:',
    '\tRCX 0x1  (NiTexture*)',
    '\t\tName: "textures\\sample\\rock.dds"',
    '\t\tTexture[Normal]: [MISSING] textures\\sample\\gone.dds',
    '\t\tFile Name: "bare.nif"',
    '\tRDX 0x2  (BSFadeNode*)',
    '\t\tFile: "Sample\\Rock.nif"',
    '',
    'MODEL LOADING (this thread):',
    '\tloading now (resource ids on the stack, innermost first):',
    '\t\t[RSP+0x40] meshes\\actors\\character\\wave.hkx',
    '\trecent Demand requests (newest first):',
    '\t\t    0.120 ms ago  Architecture\\Whiterun\\Base Game Wall.nif',
].join('\r\n');

test('named: what was being loaded comes first; paths are made to read from Data; bare and missing files are left out', () => {
    assert.deepStrictEqual(assetFiles.named(REPORT), [
        'meshes\\actors\\character\\wave.hkx',
        'meshes\\architecture\\whiterun\\base game wall.nif',
        'textures\\sample\\rock.dds',
        'meshes\\sample\\rock.nif',
    ]);
    assert.strictEqual(assetFiles.dataPathOf('C:\\Games\\Skyrim\\Data\\Textures\\a.dds'), 'textures\\a.dds');
    assert.strictEqual(assetFiles.dataPathOf('D:\\elsewhere\\a.dds'), null);
});

test('owners: a deployed file names its mod; a file no mod deployed says nothing', async () => {
    await ready;
    const out = assetFiles.ownersOf(assetFiles.named(REPORT), T0 + 10 * MIN, { dir: snaps, picture: { mods: { 'sample-plugin-1': { name: 'Sample Plugin' } } } });
    assert.deepStrictEqual(out.map((a) => [a.file, a.mod.name]), [
        ['meshes\\actors\\character\\wave.hkx', 'beta-tweaks-2.0'],
        ['textures\\sample\\rock.dds', 'Sample Plugin'],
        ['meshes\\sample\\rock.nif', 'Sample Plugin'],
    ]);
});

test('owners: nothing is said for a run before the deployment, after an undeployed change, or without the file list', async () => {
    await ready;
    const paths = ['meshes\\sample\\rock.nif'];
    assert.deepStrictEqual(assetFiles.ownersOf(paths, T0 - MIN, { dir: snaps }), [], 'only a later deployment');
    const entries = [{ seq: 1, time: new Date(T0 + 5 * MIN).toISOString(), modId: 'other', kind: 'enabled' }];
    assert.deepStrictEqual(assetFiles.ownersOf(paths, T0 + 10 * MIN, { dir: snaps, entries }), [], 'a mod changed since that deployment');

    const old = path.join(dirs.root, 'old-snapshots');
    fs.mkdirSync(old, { recursive: true });
    for (const s of filesToMods.listSnapshots(snaps)) fs.copyFileSync(s.file, path.join(old, path.basename(s.file)));
    assert.deepStrictEqual(assetFiles.ownersOf(paths, T0 + 10 * MIN, { dir: old }), [], 'a copy kept before the file list');
});

test('a copy kept before the file list gets one when the same deployment is read again', async () => {
    await ready;
    const list = filesToMods.assetFile(filesToMods.listSnapshots(snaps)[0].file);
    fs.unlinkSync(list);
    const record = path.join(game, 'Data', 'vortex.deployment.json');
    fs.utimesSync(record, new Date(), new Date(Date.now() + 5000));
    assert.deepStrictEqual(await filesToMods.recordSnapshots(game, { dir: snaps }), [], 'no new copy');
    assert.ok(fs.existsSync(list));
});

test('See why: a named file shows in Named in the crash, on its mod\'s row and in Technical details, and changes no mark', () => {
    const run = { id: 'r1', result: 'crashed', start: T0, end: T0 + MIN };
    const ev = (assets) => ({
        crash: { sources: [], error: null, records: [], stacks: { 'crash-report': [{ place: 1, module: 'BetaTweaks.dll', offset: '0x1', mod: { id: 'b', name: 'Beta Tweaks' } }] }, assets, time: T0 },
        suspects: [{ mark: 'Possible', why: 'one-crash', role: 'lead', module: 'BetaTweaks.dll', mod: { id: 'b', name: 'Beta Tweaks' }, sources: ['crash-report'], places: { 'crash-report': { place: 1 } }, seenIn: 1, of: 1, changed: [] }],
    });
    const with1 = seeWhy.forCrash({ run, ev: ev([{ file: 'meshes\\sample\\rock.nif', mod: { id: 'b', name: 'Beta Tweaks' } }]), view: null });
    const without = seeWhy.forCrash({ run, ev: ev([]), view: null });
    assert.deepStrictEqual(with1.named, [{ name: 'A model from Beta Tweaks', plugin: 'meshes\\sample\\rock.nif', gameFile: true }]);
    assert.deepStrictEqual(with1.more[0].saw, ['The crash report names its file rock.nif.']);
    assert.deepStrictEqual(with1.more[0].popups['crash-report'].technical.records, ['Game file: meshes\\sample\\rock.nif (from Beta Tweaks)']);
    assert.strictEqual(with1.more[0].mark, without.more[0].mark);
    assert.deepStrictEqual(without.named, []);
});

test('See why: a model being loaded names its mod, and one with no certain mod is only its path', () => {
    const run = { id: 'r1', result: 'crashed', start: T0, end: T0 + MIN };
    const row = (loadingModels, assets) => seeWhy.forCrash({ run, view: null, ev: {
        crash: { sources: [], error: null, records: [], stacks: {}, assets, time: T0, reportDetails: { gameState: [], access: [], loadingModels, missingMasters: [] } },
        suspects: [], like: { crashes: [] }, other: { overlays: [], windows: [] },
    } }).other[0];
    const rock = { file: 'meshes\\sample\\rock.nif', mod: { id: 'b', name: 'Beta Tweaks' } };
    // The report leaves out "meshes\" and keeps its own capitals; the row keeps the report's words.
    assert.strictEqual(row(['Sample\\Rock.nif'], [rock]).detail, 'Sample\\Rock.nif (from Beta Tweaks)');
    assert.deepStrictEqual(row(['Sample\\Rock.nif', 'meshes\\other.nif'], [rock]).list, ['Sample\\Rock.nif (from Beta Tweaks)', 'meshes\\other.nif']);
    assert.strictEqual(row(['Sample\\Rock.nif'], []).detail, 'Sample\\Rock.nif');
});
