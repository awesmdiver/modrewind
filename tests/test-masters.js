'use strict';
// Missing masters (lib/masters.js): absent or disabled, which mod and what the history knows, the words, See why's lead
// and the look at things as they are now. Made-up plugins in a stand-in game folder.

const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const fx = require('./fixtures/evidence/crashes');
const filesToMods = require('../lib/evidence/files-to-mods');
const masters = require('../lib/masters');
const seeWhy = require('../lib/see-why');

const T0 = Date.UTC(2026, 11, 1, 20, 0, 0);
const MIN = 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

function plugin(list, flags = 0) {
    const body = Buffer.concat(list.map((m) => {
        const name = Buffer.from(`${m}\0`, 'latin1');
        const head = Buffer.alloc(6);
        head.write('MAST');
        head.writeUInt16LE(name.length, 4);
        return Buffer.concat([head, name]);
    }));
    const head = Buffer.alloc(24);
    head.write('TES4');
    head.writeUInt32LE(body.length, 4);
    head.writeUInt32LE(flags, 8);
    return Buffer.concat([head, body]);
}

const game = path.join(dirs.root, 'masters-game');
const data = path.join(game, 'Data');
const local = path.join(dirs.root, 'masters-local');
const gamePath = path.join(game, 'SkyrimSE.exe');
const pluginsTxt = path.join(local, 'Skyrim Special Edition', 'plugins.txt');
fs.mkdirSync(data, { recursive: true });
fs.mkdirSync(path.dirname(pluginsTxt), { recursive: true });
process.env.MODREWIND_LOCALAPPDATA = local;
fs.writeFileSync(path.join(data, 'vortex.deployment.json'), '{}');
const put = (name, list, flags) => fs.writeFileSync(path.join(data, name), plugin(list, flags));
const listed = (lines) => fs.writeFileSync(pluginsTxt, `# list\r\n${lines.join('\r\n')}\r\n`);

test('absent, disabled and ghosted masters; the game\'s own unlisted files count as enabled', async () => {
    put('Skyrim.esm', []);
    put('Base.esm', []);
    fs.writeFileSync(path.join(data, 'Ghost.esp.ghost'), plugin([]));
    put('Café.esp', []);
    put('Patch.esp', ['Skyrim.esm', 'base.esm', 'Gone.esm', 'Ghost.esp', 'Café.esp']);
    put('Second.esp', ['Base.esm']);
    put('Unused.esp', ['Nothing.esp']);
    put('Packed.esp', ['Nothing.esp'], 0x00040000);
    listed(['*Base.esm', '*Café.esp', '*Patch.esp', '*Second.esp', 'Unused.esp', '*Packed.esp']);
    assert.deepStrictEqual(await masters.forGame(gamePath).then((l) => l.map((m) => [m.missing, m.off, m.neededBy])),
        [['Ghost.esp', true, ['Patch.esp']], ['Gone.esm', false, ['Patch.esp']]]);

    listed(['Base.esm', '*Patch.esp', '*Second.esp', '*Café.esp']);
    const base = (await masters.forGame(gamePath)).find((m) => m.missing === 'Base.esm');
    assert.deepStrictEqual([base.off, base.neededBy], [true, ['Patch.esp', 'Second.esp']]);
});

test('the mod and what changed it, and the words for each case', async () => {
    const snaps = path.join(dirs.root, 'masters-snapshots');
    fs.writeFileSync(path.join(data, 'vortex.deployment.json'), fx.deployment({ time: T0, files: [['Gone.esm', 'big-mod'], ['Patch.esp', 'patch-mod'], ['Off.esp', 'off-mod']] }));
    await filesToMods.recordSnapshots(game, { dir: snaps });
    const entries = [
        { seq: 1, kind: 'removed', modId: 'big-mod', modName: 'Big Mod', time: iso(T0 + MIN) },
        { seq: 2, kind: 'pluginDisabled', plugin: 'Off.esp', time: iso(T0 + 2 * MIN) },
    ];
    const list = masters.explain([
        { missing: 'Gone.esm', off: false, neededBy: ['Patch.esp'] },
        { missing: 'Off.esp', off: true, neededBy: ['Patch.esp', 'Other.esp'] },
    ], { entries, at: T0 + 5 * MIN, dir: snaps });
    assert.deepStrictEqual([list[0].mod, list[0].neededByMods, list[0].change.what], [{ id: 'big-mod', name: 'Big Mod' }, ['patch-mod'], 'removed']);
    const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    assert.deepStrictEqual(list.map(masters.words), [
        { name: 'Missing master: Gone.esm', detail: `Patch.esp needs it, and Big Mod was removed at ${clock(T0 + MIN)}. Reinstall Big Mod, or disable Patch.esp.` },
        { name: 'Missing master: Off.esp', detail: `Patch.esp and Other.esp need it, and it's disabled. Enable Off.esp on Vortex's Plugins page, then deploy. It's from off-mod. It was disabled at ${clock(T0 + 2 * MIN)}.` },
    ]);
    assert.strictEqual(masters.words({ missing: 'Gone.esm', off: false, neededBy: ['Patch.esp'] }).detail,
        "Patch.esp needs it, and it isn't installed. Install the mod that has Gone.esm, or disable Patch.esp.");
    assert.match(masters.words({ ...list[0], change: { what: 'disabled', time: T0 } }).detail, /Big Mod was disabled at .*Enable Big Mod in Vortex, then deploy, or disable Patch\.esp\./);
});

test('a new version of a mod is not told as its removal', async () => {
    const snaps = path.join(dirs.root, 'masters-snapshots');
    const nexus = (version) => ({ name: 'Big Mod', version, source: { type: 'nexus', modId: 7 } });
    const entries = [
        { seq: 1, kind: 'installed', modId: 'big-mod-2', modName: 'Big Mod', time: iso(T0 + MIN), after: nexus('2.0') },
        { seq: 2, kind: 'enabled', modId: 'big-mod-2', profileId: 'p', time: iso(T0 + MIN), after: { enabled: true } },
        { seq: 3, kind: 'removed', modId: 'big-mod', modName: 'Big Mod', time: iso(T0 + MIN), before: nexus('1.0') },
    ];
    const picture = { seq: 0, activeProfileId: 'p', mods: { 'big-mod': nexus('1.0') }, profiles: { p: { name: 'Main', enabled: { 'big-mod': true } } } };
    const [m] = masters.explain([{ missing: 'Gone.esm', off: false, neededBy: ['Patch.esp'] }], { entries, picture, at: T0 + 5 * MIN, dir: snaps });
    assert.strictEqual(m.change, null);
});

test('See why leads with a missing master at startup, and shows one row for the same two mods', () => {
    const found = { missing: 'Gone.esm', off: false, neededBy: ['Patch.esp'], mod: { id: 'big-mod', name: 'Big Mod' }, neededByMods: ['patch-mod'], change: { what: 'removed', time: T0 } };
    const leftOn = [{ mod: { id: 'big-mod', name: 'Big Mod' }, patch: { id: 'patch-mod', name: 'Patch Mod' }, kind: 'removed', time: T0, files: [] }];
    const why = (doing, logs) => seeWhy.forCrash({ run: { id: 'r', label: 'Crashed', dot: 'r', start: T0, end: T0 + MIN, doing }, ev: { crash: { time: T0 + MIN, sources: [], stacks: {}, reportDetails: null }, suspects: [], other: {} }, view: { runs: [] }, leftOn, logs, now: T0 + MIN });

    const startup = why('starting up', { masters: [found] });
    assert.strictEqual(startup.best.title, 'Missing master: Gone.esm.');
    assert.deepStrictEqual([startup.other, startup.patchesLeftOn, startup.tryStep, startup.noClearCause], [[], [], null, false]);
    assert.match(seeWhy.summaryText(startup), /Missing master: Gone\.esm\. Patch\.esp needs it/);

    const playing = why('playing', { masters: [found] });
    assert.strictEqual(playing.best, null);
    assert.deepStrictEqual(playing.other.map((o) => o.name), ['Missing master: Gone.esm']);

    assert.deepStrictEqual(why('starting up', null).other.map((o) => o.name), ['Big Mod was removed, but Patch Mod needs it']);
});

test('as things are now: it shows before a game is started and clears once fixed', async () => {
    fs.writeFileSync(path.join(data, 'vortex.deployment.json'), '{}');
    for (const f of fs.readdirSync(data)) if (f !== 'vortex.deployment.json') fs.rmSync(path.join(data, f));
    put('Master.esp', []);
    put('Patch.esp', ['Master.esp']);
    listed(['Master.esp', '*Patch.esp']);
    const runs = [{ gamePath }];
    const look = async () => { masters.now(runs); await masters.settled(); return masters.now(runs); };
    assert.deepStrictEqual((await look()).map((m) => [m.name, m.files]), [['Missing master: Master.esp', ['Master.esp', 'Patch.esp']]]);
    listed(['*Master.esp', '*Patch.esp', '']);
    assert.deepStrictEqual(await look(), []);

    fs.rmSync(path.join(data, 'vortex.deployment.json'));
    listed(['Master.esp', '*Patch.esp']);
    assert.deepStrictEqual(await look(), [], 'not a Vortex setup: nothing is claimed');
});
