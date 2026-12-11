'use strict';
// The on/off flips of plugins the game always loads (Vortex's "native" plugins) are left out of ModRewind's saved
// history on read, a batch of only those is not shown, and an undo never turns one back on or off.
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const historyStore = require('../lib/history-store');
const nativePlugins = require('../lib/native-plugins');
const timeline = require('../lib/timeline');
const plans = require('../lib/undo/plan');
const { appendText, readText, writeJsonAtomic } = require('../lib/data-dir');

const T0 = Date.parse('2026-12-03T00:00:00Z');
const at = (min) => new Date(T0 + min * 60000).toISOString();
const base = { game: 'skyrimse', profileId: 'prof-a', profileName: 'Main', source: 'unknown' };
const flip = (seq, plugin, on, batch) => ({ ...base, seq, time: at(seq), kind: on ? 'pluginEnabled' : 'pluginDisabled', modId: null, modName: null, plugin, pluginId: plugin.toLowerCase(), before: { enabled: !on }, after: { enabled: on }, batch });

// seq 1 to 6: a start-up batch of nothing but always-loaded plugins (one from each source). 5: a real plugin turned
// off. 8: a mod turned on.
const entries = [
    flip(1, 'Skyrim.esm', true, 'startup-1'),
    flip(2, 'Update.esm', true, 'startup-1'),
    flip(3, 'Dawnguard.esm', true, 'startup-1'),
    flip(4, 'ccVSVSSE001-Winter.esl', true, 'startup-1'),
    flip(5, 'ccBGSSSE001-Fish.esm', true, 'startup-1'),
    flip(6, '_ResourcePack.esl', true, 'startup-1'),
    flip(7, '1WR.esl', false, null),
    { ...base, seq: 8, time: at(8), kind: 'enabled', modId: 'smoothcam', modName: 'Smooth Camera Plus', plugin: null, before: { enabled: false }, after: { enabled: true }, batch: null },
];
const picture = {
    format: 1, gameId: 'skyrimse', takenAt: at(0), seq: 0, activeProfileId: 'prof-a',
    profiles: { 'prof-a': { name: 'Main', enabled: {} } },
    mods: { smoothcam: { name: 'Smooth Camera Plus', version: '1.2' } },
    plugins: { profileId: 'prof-a', entries: {
        'skyrim.esm': { name: 'Skyrim.esm', enabled: false, loadOrder: 0 },
        'ccvsvsse001-winter.esl': { name: 'ccVSVSSE001-Winter.esl', enabled: false, loadOrder: 1 },
        'ccbgssse001-fish.esm': { name: 'ccBGSSSE001-Fish.esm', enabled: false, loadOrder: 2 },
        '_resourcepack.esl': { name: '_ResourcePack.esl', enabled: false, loadOrder: 3 },
        '1wr.esl': { name: '1WR.esl', enabled: true, loadOrder: 4 },
    } },
};

const f = historyStore.files('skyrimse');
const raw = entries.map((e) => JSON.stringify(e)).join('\n') + '\n';
appendText(f.entries, raw);
writeJsonAtomic(f.picture, picture);

// The game folder (from a run file) with its Creation Club list; the Bridge's answer for the plugin neither covers.
const gameDir = path.join(dirs.root, 'game');
fs.mkdirSync(gameDir, { recursive: true });
fs.writeFileSync(path.join(gameDir, 'Skyrim.ccc'), 'ccVSVSSE001-Winter.esl\r\n_ResourcePack.esl\r\n');
const asked = [];
const fakeBridge = { reads: { plugin: async (name) => {
    asked.push(name);
    const flags = { 'ccbgssse001-fish.esm': ['native'], '1wr.esl': ['light'] }[name.toLowerCase()];
    return { ok: true, data: { pluginName: name, found: true, flags: flags || null } };
} } };

test('filter: always-loaded plugins come from Vortex\'s list, Skyrim.ccc and the Bridge; only their on/off flips go', async () => {
    assert.deepStrictEqual(historyStore.readEntries('skyrimse').map((e) => e.seq), [4, 5, 6, 7, 8], 'only the built-in list known yet');

    nativePlugins.rememberGameDir([{ gamePath: path.join(gameDir, 'SkyrimSE.exe') }]);
    assert.deepStrictEqual(historyStore.readEntries('skyrimse').map((e) => e.seq), [5, 7, 8], 'Skyrim.ccc read from the game folder');

    await nativePlugins.learnFromBridge('skyrimse', historyStore.readEntries('skyrimse'), fakeBridge);
    assert.deepStrictEqual(asked.sort(), ['1WR.esl', 'ccBGSSSE001-Fish.esm'], 'asked only about what nothing else settled');
    assert.deepStrictEqual(historyStore.readEntries('skyrimse').map((e) => e.seq), [7, 8], 'a real plugin and a mod stay');

    asked.length = 0;
    await nativePlugins.learnFromBridge('skyrimse', historyStore.readEntries('skyrimse'), fakeBridge);
    assert.deepStrictEqual(asked, [], 'what was learned is kept');
    assert.strictEqual(readText(f.entries), raw, 'the saved copy is never rewritten');
});

test('timeline: a batch left with nothing in it is not shown', () => {
    const view = timeline.build({ entries: historyStore.readEntries('skyrimse'), picture: historyStore.readPicture('skyrimse') });
    const all = [...(view.pending || []), ...(view.runs || []).flatMap((r) => r.rows || [])];
    assert.ok(!all.some((r) => r.type === 'batch'), 'no "changed while ModRewind wasn\'t watching" group');
    assert.deepStrictEqual(all.map((r) => r.name).sort(), ['1WR.esl', 'Smooth Camera Plus']);

    const before = timeline.build({ entries, picture });
    const rowsBefore = [...(before.pending || []), ...(before.runs || []).flatMap((r) => r.rows || [])];
    assert.ok(rowsBefore.some((r) => r.type === 'batch' && r.rows.length === 6), 'the raw entries fold into a batch of 6');
});

test('undo: never turns an always-loaded plugin back on or off', () => {
    const e = historyStore.readEntries('skyrimse');
    const p = historyStore.readPicture('skyrimse');
    assert.strictEqual(p.plugins.entries['skyrim.esm'].enabled, true, 'reads as on, as Bridge 0.36.0 writes it');
    assert.strictEqual(p.plugins.entries['1wr.esl'].enabled, true, 'any other plugin as saved');

    const back = plans.toGoodRun({ entries: e, picture: p, goodSeq: 0 });
    const names = back.lines.map((l) => `${l.name} — ${l.action}`);
    assert.deepStrictEqual(names.sort(), ['1WR.esl — enable plugin', 'Smooth Camera Plus — disable'].sort());
    assert.ok(!back.steps.some((s) => s.kind === 'plugin' && s.plugin !== '1WR.esl'));

    const raw0 = plans.toGoodRun({ entries, picture, goodSeq: 0 });
    assert.ok(raw0.lines.some((l) => l.name === 'Skyrim.esm'), 'without the filter the plan would have touched Skyrim.esm');
});
