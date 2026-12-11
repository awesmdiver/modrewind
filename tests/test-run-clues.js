'use strict';
// The extra clues: what a run's logs say (lib/run-clues.js), files only an archive holds (lib/evidence/archives.js,
// asset-files.js), the graphics records, and the Other findings rows made of them.
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const fx = require('./fixtures/evidence/crashes');
const runClues = require('../lib/run-clues');
const archives = require('../lib/evidence/archives');
const assetFiles = require('../lib/evidence/asset-files');
const filesToMods = require('../lib/evidence/files-to-mods');
const windowsRecords = require('../lib/evidence/windows-records');
const crashType = require('../lib/evidence/crash-type');
const seeWhy = require('../lib/see-why');

const T0 = Date.parse('2026-11-20T18:00:00Z');
const MIN = 60000;

// A plugin file: its TES4 record with one MAST (and DATA) field a master.
function plugin(masters) {
    const fields = masters.map((m) => {
        const name = Buffer.from(`${m}\0`, 'latin1');
        const head = Buffer.alloc(6);
        head.write('MAST');
        head.writeUInt16LE(name.length, 4);
        const data = Buffer.alloc(14);
        data.write('DATA');
        data.writeUInt16LE(8, 4);
        return Buffer.concat([head, name, data]);
    });
    const body = Buffer.concat(fields);
    const head = Buffer.alloc(24);
    head.write('TES4');
    head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body]);
}

// An archive's header and file table, version 105. folders: [[folder, [file names]]]
function bsa(folders) {
    const files = folders.flatMap((f) => f[1]);
    const names = Buffer.from(files.map((n) => `${n}\0`).join(''), 'latin1');
    const head = Buffer.alloc(36);
    head.write('BSA\0');
    [105, 36, 3, folders.length, files.length, folders.reduce((n, f) => n + f[0].length + 1, 0), names.length, 0].forEach((v, i) => head.writeUInt32LE(v, 4 + i * 4));
    const records = folders.map((f) => { const r = Buffer.alloc(24); r.writeUInt32LE(f[1].length, 8); return r; });
    const blocks = folders.map(([folder, list]) => Buffer.concat([Buffer.from([folder.length + 1]), Buffer.from(`${folder}\0`), Buffer.alloc(16 * list.length)]));
    return Buffer.concat([head, ...records, ...blocks, names]);
}

test("SKSE's log: only the plugins it turned off or couldn't load, never an ordinary DLL", () => {
    const found = runClues.skseFailures([
        'plugin msdia140.dll (00000000  00000000) no version data 0 (handle 0)',
        'plugin Good.dll (00000001 Good 01050000) loaded correctly (handle 90)',
        'plugin Old.dll (00000001 Old 01000000) disabled, address library needs to be updated 0 (handle 0)',
        "couldn't load plugin C:\\Games\\Data\\SKSE\\Plugins\\Broken.dll (Error 0000007E)",
    ].join('\r\n'));
    assert.deepStrictEqual(found, [
        { dll: 'Old.dll', reason: 'disabled, address library needs to be updated' },
        { dll: 'Broken.dll', reason: "couldn't load plugin (0000007E)" },
    ]);
});

test("the script log: a save's freeze is not trouble; a dump of piled-up scripts is", () => {
    assert.strictEqual(runClues.scriptDumps('[12/10/2026 - 01:30:45AM] VM is freezing...\n[12/10/2026 - 01:30:45AM] VM is frozen\n'), 0);
    assert.strictEqual(runClues.scriptDumps('[12/10/2026 - 01:34:28AM] Suspended stack count is over our warning threshold, dumping stacks:\n'), 1);
});

test('a run keeps what its logs said; a log from another launch is not its own', async () => {
    const game = path.join(dirs.root, 'game');
    const data = path.join(game, 'Data');
    const local = path.join(dirs.root, 'local');
    const skse = path.join(dirs.root, 'My Games', 'Skyrim Special Edition', 'SKSE');
    for (const d of [data, skse, path.join(local, 'Skyrim Special Edition')]) fs.mkdirSync(d, { recursive: true });
    process.env.MODREWIND_LOCALAPPDATA = local;
    fs.writeFileSync(path.join(data, 'vortex.deployment.json'), '{}');
    fs.writeFileSync(path.join(data, 'Patch.esp'), plugin(['Skyrim.esm', 'Gone.esp']));
    fs.writeFileSync(path.join(data, 'Skyrim.esm'), plugin([]));
    fs.writeFileSync(path.join(data, 'Off.esp'), plugin(['AlsoGone.esp']));
    fs.writeFileSync(path.join(local, 'Skyrim Special Edition', 'plugins.txt'), '# list\r\n*Patch.esp\r\nOff.esp\r\n');
    const log = path.join(skse, 'skse64.log');
    fs.writeFileSync(log, 'plugin Old.dll (00000001 Old 1) disabled, incompatible with current runtime version 0 (handle 0)\n');
    fs.utimesSync(log, new Date(T0 + MIN), new Date(T0 + MIN));

    const run = { id: 'run-clues', start: T0, end: T0 + 2 * MIN, gamePath: path.join(game, 'SkyrimSE.exe') };
    await runClues.remember(run);
    const kept = runClues.forRun(run.id);
    assert.deepStrictEqual(kept.skse.map((f) => f.dll), ['Old.dll']);
    assert.deepStrictEqual(kept.masters.map((m) => [m.missing, m.off, m.neededBy]), [['Gone.esp', false, ['Patch.esp']]], 'only plugins that are enabled');
    assert.strictEqual(kept.scripts, undefined, 'no script log');

    await runClues.remember({ ...run, id: 'run-earlier', start: T0 - 60 * MIN, end: T0 - 50 * MIN });
    assert.strictEqual(runClues.forRun('run-earlier').skse, undefined);

    const changed = await runClues.mastersFor(run, [{ kind: 'pluginEnabled', time: new Date(T0 + 5 * MIN).toISOString() }]);
    assert.deepStrictEqual(changed, [], 'plugins changed since the run: nothing is said');
});

test("a file only a mod's archive holds is named; one two archives hold is not", async () => {
    const game = path.join(dirs.root, 'archived');
    const data = path.join(game, 'Data');
    const snaps = path.join(dirs.root, 'snapshots');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'vortex.deployment.json'), fx.deployment({ time: T0, files: [['Sample.bsa', 'sample-plugin-1']] }));
    await filesToMods.recordSnapshots(game, { dir: snaps });
    fs.writeFileSync(path.join(data, 'Sample.bsa'), bsa([['meshes\\sample', ['only.nif', 'both.nif']], ['sound\\sample', ['hit.wav']]]));
    fs.writeFileSync(path.join(data, 'Skyrim - Meshes0.bsa'), bsa([['meshes\\sample', ['both.nif']]]));
    fs.utimesSync(path.join(data, 'Sample.bsa'), new Date(T0 - MIN), new Date(T0 - MIN));

    assert.deepStrictEqual(await archives.holds(path.join(data, 'Sample.bsa'), ['sound\\sample\\hit.wav', 'meshes\\sample\\hit.wav']), ['sound\\sample\\hit.wav']);
    const wanted = ['meshes\\sample\\only.nif', 'meshes\\sample\\both.nif'];
    const found = await assetFiles.fromArchives(wanted, [], T0 + MIN, { gameDir: game, dir: snaps });
    assert.deepStrictEqual(found.map((a) => [a.file, a.mod.id]), [['meshes\\sample\\only.nif', 'sample-plugin-1']]);
});

test("a mod's own folder called data stays part of the path; sounds and scripts are read", () => {
    assert.strictEqual(assetFiles.dataPathOf('meshes\\mod\\data\\rock.nif'), 'meshes\\mod\\data\\rock.nif');
    assert.strictEqual(assetFiles.dataPathOf('D:\\data\\Skyrim\\Data\\meshes\\mod\\data\\rock.nif'), 'meshes\\mod\\data\\rock.nif');
    assert.strictEqual(assetFiles.dataPathOf('Data\\Meshes\\a\\b.nif'), 'meshes\\a\\b.nif');
    assert.strictEqual(assetFiles.dataPathOf('fx\\hit.wav'), 'sound\\fx\\hit.wav');
    assert.strictEqual(assetFiles.dataPathOf('quests\\thing.pex'), 'scripts\\quests\\thing.pex');
});

test('graphics records: driver errors, and a hang timed by its dump, not by when Windows logged it again', () => {
    const list = windowsRecords.shape([
        { id: 153, provider: 'nvlddmkm', time: '2026-11-20T18:00:00Z' },
        { id: 1, provider: 'nvlddmkm', time: '2026-11-20T18:00:00Z' },
        { id: 1001, provider: 'LiveKernelEvent', watchdog: '20261119-2130' },
        { id: 1001, provider: 'LiveKernelEvent', time: '2026-11-20T18:00:00Z' },
        null,
    ]);
    assert.deepStrictEqual(list.map((r) => r.kind), ['driver-error', 'driver-hang']);
    assert.strictEqual(list[1].time, new Date(2026, 10, 19, 21, 30).getTime());
});

test('named game parts: only from the call stack and registers', () => {
    const report = 'PROBABLE CALL STACK:\n\t[0] x BSPathBuilder\nREGISTERS:\n\tRAX (BSLightingShaderProperty*)\nSTACK:\n\tNavMeshInfoArea\nMODULES:\n';
    assert.deepStrictEqual(crashType.hints(report), ['path-finding', 'model-lighting']);
    assert.deepStrictEqual(crashType.hints('STACK:\n\tBSPathBuilder\n'), []);
});

test('Other findings: one line each, and nothing when nothing is wrong', () => {
    const run = { id: 'run-x', label: 'Crashed', dot: 'r', start: T0, end: T0 + MIN, doing: 'playing' };
    const ev = (other) => ({ crash: { time: T0 + MIN, sources: [], stacks: {}, reportDetails: null }, suspects: [], other });
    const crash = (o, logs = null) => seeWhy.forCrash({ run, ev: ev(o), view: { runs: [] }, logs, now: T0 + MIN });
    assert.deepStrictEqual(crash({ memory: { gpuUsedGB: 8, gpuTotalGB: 12 } }, { skse: [], scripts: 0, masters: [] }).other, []);

    const m = crash({ memory: { gpuUsedGB: 11.8, gpuTotalGB: 12 }, hints: ['model-lighting'], windows: [{ kind: 'driver-error', minutesFromCrash: -1 }, { kind: 'driver-hang', minutesFromCrash: -2 }] },
        { skse: [{ dll: 'Old.dll', reason: 'disabled, address library needs to be updated', mod: 'Old Mod' }], scripts: 2, masters: [{ missing: 'Gone.esp', neededBy: ['A.esp', 'B.esp', 'C.esp', 'D.esp', 'E.esp'] }] });
    assert.deepStrictEqual(m.other.map((o) => `${o.name}: ${o.detail}`), [
        "Missing master: Gone.esp: A.esp, B.esp, C.esp and 2 more need it, and it isn't installed. Install the mod that has Gone.esp, or disable them.",
        "Old.dll didn't load: From Old Mod. SKSE's log says: disabled, address library needs to be updated",
        "Scripts were piling up: Skyrim's script log recorded it 2 times in this run",
        'The graphics card stopped responding: Windows recorded it 2 min before the crash',
        'Graphics memory was nearly full: 12 of 12 GB at the crash',
        "A model's lighting is named in the crash: A broken model (mesh) is one possible cause",
    ]);
    assert.match(seeWhy.summaryText(m), /Old\.dll didn't load/);

    const file = { file: 'scripts\\a.pex', mod: { id: 'a', name: 'Sample Mod' } };
    const named = seeWhy.forCrash({ run, ev: { ...ev({}), crash: { ...ev({}).crash, assets: [file] } }, view: { runs: [] } }).named;
    assert.strictEqual(named[0].name, 'A script from Sample Mod');

    const froze = seeWhy.forFreeze({ run: { ...run, result: 'froze' }, raw: null, view: { runs: [] }, logs: { scripts: 1 }, windows: [{ kind: 'driver-reset', minutesFromCrash: 0 }] });
    assert.deepStrictEqual(froze.other.map((o) => `${o.name}: ${o.detail}`), [
        'The graphics driver was reset: Windows recorded it at the time of the freeze',
        "Scripts were piling up: Skyrim's script log recorded it once in this run",
    ]);
});
