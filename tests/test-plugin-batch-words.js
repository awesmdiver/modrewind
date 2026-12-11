'use strict';
// A batch of plugin changes says "plugins", not "mods" (lib/timeline.js batchCountText and describe). Stand-in rows only.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const timeline = require('../lib/timeline');

const rows = (kinds) => kinds.map((kind) => ({ kind }));
const many = (kind, n) => Array.from({ length: n }, () => kind);

test('a batch of plugin files turned on, off or moved counts plugins', () => {
    assert.strictEqual(timeline.batchCountText(rows(many('pluginEnabled', 80))), '80 plugins');
    assert.strictEqual(timeline.batchCountText(rows(['pluginDisabled'])), '1 plugin');
    assert.strictEqual(timeline.batchCountText(rows(['pluginEnabled', 'pluginDisabled', 'loadOrderMoved'])), '3 plugins');
});

test('a batch of mod changes still counts mods', () => {
    assert.strictEqual(timeline.batchCountText(rows(['enabled', 'disabled', 'installed', 'removed', 'updated'])), '5 mods');
    assert.strictEqual(timeline.batchCountText(rows(['installed'])), '1 mod');
});

test('a batch of rules says rules changed, and a mix says changes', () => {
    assert.strictEqual(timeline.batchCountText(rows(['ruleAdded', 'ruleRemoved'])), '2 rules changed');
    assert.strictEqual(timeline.batchCountText(rows(['pluginEnabled', 'enabled'])), '2 changes');
    assert.strictEqual(timeline.batchCountText(rows(['pluginEnabled', 'ruleAdded', 'enabled'])), '3 changes');
});

test('a single plugin row names the plugin file and never calls itself a mod', () => {
    const e = { seq: 2, time: '2026-12-04T10:00:00.000Z', kind: 'pluginEnabled', plugin: 'Skyrim Flora.esp', modId: null, modName: null, before: null, after: null };
    const r = timeline.describe(e, new Map());
    assert.strictEqual(r.what, 'Plugin enabled');
    assert.strictEqual(r.name, 'Skyrim Flora.esp');
    assert.ok(!/\bmods?\b/i.test(`${r.what} ${r.name} ${r.detail || ''}`));
});
