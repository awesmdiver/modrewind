'use strict';
// The undo's plan, its fetch-first check and its journal. Stand-in data only (tests/fixtures/undo-story.js).
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

delete process.env.NEXUS_API_KEY;
process.env.MODREWIND_NEXUS_URL = 'http://127.0.0.1:1'; // never the real Nexus

const plans = require('../lib/undo/plan');
const archives = require('../lib/undo/archives');
const journal = require('../lib/undo/journal');
const { story, vortexNow, md5 } = require('./fixtures/undo-story');
const { exists } = require('../lib/data-dir');

const s = story();
const lineText = (p) => p.lines.map((l) => `${l.name} — ${l.action}`);

test('plan: back to the good run is worked out from the target state, one line per change', () => {
    const p = plans.toGoodRun({ entries: s.entries, picture: s.picture, goodSeq: 1 });
    assert.deepStrictEqual(lineText(p), [
        'Alpha Shaders — back to 2.0.0',
        'Bravo Camera — enable',
        'Charlie Presets — remove',
        'Delta Pipeline 0.4.2 — reinstall',
        'Echo Weaver — back to 0.10.0',
        'Bravo.esp — enable plugin',
        'Load order — back as it was',
    ]);
    assert.deepStrictEqual(p.steps.map((x) => x.kind), ['remove', 'replace', 'replace', 'reinstall', 'enable', 'rules', 'deploy', 'plugin', 'order']);
    assert.strictEqual(p.steps.filter((x) => x.kind === 'deploy').length, 1, 'one deploy, at the end of the mod steps');
    const delta = p.steps.find((x) => x.kind === 'reinstall');
    assert.deepStrictEqual(delta.enable, { default: true });
    assert.strictEqual(delta.archiveId, 'dl-delta-042');
    assert.deepStrictEqual(p.undone, [2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.deepStrictEqual(p.steps.find((x) => x.kind === 'order').order, ['Alpha.esp', 'Bravo.esp', 'Delta.esp']);
});

test('plan: the changes an earlier undo made are not counted as undone again', () => {
    const p = plans.toGoodRun({ entries: s.entries, picture: s.picture, goodSeq: 1, skipSeqs: new Set([9, 10]) });
    assert.deepStrictEqual(p.undone, [2, 3, 4, 5, 6, 7, 8]);
});

test('plan: Undo this with a later change to the same mod includes it and says so', () => {
    const p = plans.undoThis({ entries: s.entries, picture: s.picture, seqs: [4] });
    assert.deepStrictEqual(lineText(p), ['Charlie Presets — remove']);
    assert.deepStrictEqual(p.later.map((l) => [l.seq, l.kind, l.name]), [[8, 'ruleAdded', 'Charlie Presets']]);
    assert.deepStrictEqual(p.undone, [4, 8]);
});

test('plan: Undo this on one change leaves every other change alone', () => {
    const p = plans.undoThis({ entries: s.entries, picture: s.picture, seqs: [3] });
    assert.deepStrictEqual(lineText(p), ['Bravo Camera — enable']);
    assert.deepStrictEqual(p.later, []);
    assert.deepStrictEqual(p.steps.map((x) => x.kind), ['enable', 'deploy']);
});

test('plan: Undo this on a plugin move puts only that plugin back', () => {
    const p = plans.undoThis({ entries: s.entries, picture: s.picture, seqs: [10] });
    assert.deepStrictEqual(lineText(p), ['Load order — back as it was']);
});

test('plan: a collection whose members differ gets one line per mod, named by the mod; other rules stay one line', () => {
    const req = (id) => ({ type: 'requires', reference: { id } });
    const mod = (name, rules) => ({ name, version: '1', rules });
    const base = { enabled: { default: {} }, profiles: { default: 'Default' }, active: 'default', plugins: null };
    const now = { ...base, mods: { vortex_collection_x: mod('My Mods', [req('a'), req('b')]), a: mod('Alpha', []), b: mod('Bravo', []), c: mod('Charlie', [{ type: 'after', reference: { id: 'a' } }]) } };
    const target = { ...base, mods: { vortex_collection_x: mod('My Mods', [req('b'), req('gone')]), a: mod('Alpha', []), b: mod('Bravo', []), c: mod('Charlie', []) } };
    const { lines } = plans.diff(now, target);
    assert.deepStrictEqual(lines.map((l) => `${l.name} — ${l.action}`), [
        'Charlie — rules back as they were',
        'Alpha — take it out of My Mods',
        'gone — put it back in My Mods',
    ]);
});

const steps = () => plans.toGoodRun({ entries: s.entries, picture: s.picture, goodSeq: 1 }).steps;

function folder(name, opts) {
    const root = path.join(dirs.root, name);
    const v = vortexNow(root, opts);
    return { v, live: { downloads: v.downloads, downloadFolder: v.paths.downloadFolder, mods: v.mods, newId: () => 'new-id' } };
}

test('fetch first: every archive found in the downloads and checked', async () => {
    const { live } = folder('fetch-ok');
    const r = await archives.fetchAll(steps(), live);
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(Object.values(r.found).map((f) => f.archiveId).sort(), ['dl-alpha-200', 'dl-delta-042', 'dl-echo-010']);
});

test('fetch first: a file Vortex lost track of is found in the folder and registered later', async () => {
    const { v, live } = folder('fetch-unregistered');
    delete v.downloads['dl-echo-010'];
    const r = await archives.fetchAll(steps(), live);
    assert.strictEqual(r.ok, true);
    const echo = Object.values(r.found).find((f) => f.register);
    assert.strictEqual(echo.register.fileName, 'Echo Weaver 0.10.0.7z');
});

test('fetch first: a download whose checksum does not match is never used; no Nexus key gives the Nexus page', async () => {
    const { v, live } = folder('fetch-mismatch');
    v.downloads['dl-echo-010'].fileMD5 = md5('something else');
    const r = await archives.fetchAll(steps(), live);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'manual');
    assert.strictEqual(r.line, "Echo Weaver 0.10.0 couldn't be downloaded: it's no longer in your downloads. Download it from its Nexus page with Vortex, then try again.");
    assert.strictEqual(r.link, 'https://www.nexusmods.com/skyrimspecialedition/mods/15?tab=files&file_id=10');
});

test('fetch first: a mod that did not come from Nexus and is gone stops the undo', async () => {
    const { live } = folder('fetch-not-nexus', { leaveOut: ['dl-charlie-10'] });
    const p = plans.undoThis({ entries: [...s.entries, { ...s.entries[s.entries.length - 1], seq: 11, kind: 'removed', modId: 'charlie', modName: 'Charlie Presets', before: s.entries[3].after, plugin: null, pluginId: null }], picture: s.picture, seqs: [11] });
    const r = await archives.fetchAll(p.steps, live);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.line, "Charlie Presets 1.0 couldn't be downloaded: it's no longer in your downloads, and it didn't come from Nexus, so ModRewind can't fetch it again.");
});

test('fetch first: installer choices that cannot be repeated stop the undo', async () => {
    const { live } = folder('fetch-choices');
    const st = steps();
    st.find((x) => x.kind === 'reinstall').installerChoices = { type: 'bain', options: [] };
    const r = await archives.fetchAll(st, live);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.line, "Delta Pipeline 0.4.2 can't be put back: its installer choices can't be repeated.");
});

test('journal: every step is written down, and the counts come from the lines', () => {
    const p = plans.toGoodRun({ entries: s.entries, picture: s.picture, goodSeq: 1 });
    const j = journal.create(p);
    assert.ok(journal.validId(j.id));
    assert.ok(exists(path.join(journal.dir(), `${j.id}.json`)));
    assert.deepStrictEqual(journal.counts(j), { done: 0, total: 7, left: j.lines.map((l) => ({ name: l.name, action: l.action })) });
    journal.markStep(j, 's1', 'done');
    const back = journal.load(j.id);
    assert.strictEqual(back.steps.find((x) => x.id === 's1').status, 'done');
    assert.strictEqual(journal.counts(back).done, 1, 'Charlie Presets — remove is done');
    assert.strictEqual(journal.load('../settings'), null, 'only undo ids are read');
    assert.ok(journal.list().some((x) => x.id === j.id));
});
