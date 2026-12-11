'use strict';
// The application a program belongs to (lib/program-names.js), the helper's names and graphics memory as they are read
// (lib/pc-watch.js) and shown (lib/see-why.js, lib/stutters.js). The file details are what Windows 11 gave on the dev
// PC (2026-12-10).
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const names = require('../lib/program-names');
const pcWatch = require('../lib/pc-watch');
const seeWhy = require('../lib/see-why');
const stutters = require('../lib/stutters');

const WINDOWS = 'Microsoft® Windows® Operating System';
const app = (name, product, desc, owner) => names.appFor({ name, product, desc, owner });

test('the name is the file\'s product name, else its description; the file name again is no name', () => {
    assert.strictEqual(app('AWCC.UCSubAgent.exe', 'Alienware Command Center', 'AWCC.UCSubAgent'), 'Alienware Command Center');
    assert.strictEqual(names.label({ name: 'AWCC.UCSubAgent.exe', app: 'Alienware Command Center' }), 'Alienware Command Center (AWCC.UCSubAgent.exe)');
    assert.strictEqual(app('AWPerformance.SCSubAgent.exe', 'AWPerformance.SCSubAgent', 'AWPerformance.SCSubAgent'), null);
    assert.strictEqual(app('Discord.exe', 'Discord', 'Discord'), null);
    assert.strictEqual(names.label({ name: 'Discord.exe' }), 'Discord.exe');
    assert.strictEqual(app('chrome.exe', 'Google Chrome', 'Google Chrome'), 'Google Chrome');
    assert.strictEqual(app('Dell.TechHub.exe', 'Dell Tech Hub', 'Dell.TechHub'), 'Dell Tech Hub');
    assert.strictEqual(app('WidgetService.exe', '', 'WidgetService.exe'), null);
    assert.strictEqual(app('Dell.Update.SubAgent.exe', '', '  '), null);
    assert.strictEqual(app('MicrosoftStartFeedProvider.exe', 'Microsoft\\MicrosoftStartFeedProvider', ''), null);
    assert.strictEqual(app('vctip.exe', 'Microsoft® Visual Studio®', ''), 'Microsoft Visual Studio');
    assert.strictEqual(app('x.exe', 'A'.repeat(200), '').length, 80);
});

test('Windows\' own: its parts say what they are, and a short list covers the rest', () => {
    assert.strictEqual(app('dwm.exe', WINDOWS, 'Desktop Window Manager'), 'Desktop Window Manager');
    assert.strictEqual(app('SearchHost.exe', WINDOWS, ''), 'Windows');
    assert.strictEqual(app('MsMpEng.exe', WINDOWS, 'Microsoft Defender Antimalware Service'), 'Windows Defender');
    for (const n of ['System', 'Memory Compression', 'Registry', 'Secure System']) assert.strictEqual(app(n), 'Windows', n);
    assert.strictEqual(app('unknown.exe'), null, 'nothing else is guessed');
});

test('a shared engine is named for whoever started it, else for itself', () => {
    const engine = (owner) => app('msedgewebview2.exe', 'Microsoft Edge WebView2', 'Microsoft Edge WebView2', owner);
    assert.strictEqual(engine({ name: 'olk.exe', product: 'Outlook', desc: 'Microsoft Outlook' }), 'Outlook');
    assert.strictEqual(engine({ name: 'OneDrive.exe', product: 'Microsoft OneDrive' }), 'Microsoft OneDrive');
    assert.strictEqual(engine({ name: 'Slack.exe', product: 'Slack' }), 'Slack');
    assert.strictEqual(engine({ name: 'host.exe' }), 'Microsoft Edge WebView2', 'an owner with no name');
    assert.strictEqual(engine(undefined), 'Microsoft Edge WebView2');
});

const LINE = JSON.stringify({
    t: 5000, cpu: 30, memFreeMB: 6000, memTotalMB: 64978,
    top: [
        { name: 'msedgewebview2.exe', pct: 9, product: 'Microsoft Edge WebView2', owner: { name: 'olk.exe', product: 'Outlook' } },
        { name: 'msedgewebview2.exe', pct: 2, product: 'Microsoft Edge WebView2', owner: { name: 'OneDrive.exe', product: 'Microsoft OneDrive' } },
        { name: 'MsMpEng.exe', pct: 1 },
    ],
    topMem: [{ name: 'AWCC.UCSubAgent.exe', mb: 900, product: 'Alienware Command Center' }, { name: 'Discord.exe', mb: 800, product: 'Discord' }],
    gameMB: 28848, gpu: { usedMB: 19954, totalMB: 32187, gameMB: 12902 },
});

test('the helper\'s line: each entry gets its name when it is read, and graphics memory only when all three are there', () => {
    const s = pcWatch.parseLine(LINE);
    assert.deepStrictEqual(s.top.map((p) => p.app), ['Outlook', 'Microsoft OneDrive', 'Windows Defender']);
    assert.deepStrictEqual(s.topMem, [{ name: 'AWCC.UCSubAgent.exe', app: 'Alienware Command Center', mb: 900 }, { name: 'Discord.exe', mb: 800 }]);
    assert.deepStrictEqual(s.gpu, { usedMB: 19954, totalMB: 32187, gameMB: 12902 });
    assert.deepStrictEqual(pcWatch.endSamples([s], {})[0].gpu, s.gpu, 'kept at a crash');
    for (const gpu of [undefined, { usedMB: 0, totalMB: 32187, gameMB: 1 }, { usedMB: 100, totalMB: 32187 }]) {
        assert.strictEqual('gpu' in pcWatch.parseLine(JSON.stringify({ t: 1, top: [], gpu })), false);
    }
});

test('What else was running: the graphics pair beside the memory pair, and the names', () => {
    const atCrash = { samples: [pcWatch.parseLine(LINE)] };
    const row = seeWhy.runningRow(atCrash, null);
    assert.deepStrictEqual(row.graphics, { warn: false, memory: 'Graphics memory was 62% full', skyrim: 'Skyrim was using 12.6 GB' });
    assert.deepStrictEqual(row.heavy[0], { name: 'AWCC.UCSubAgent.exe', app: 'Alienware Command Center', size: '900 MB' });
    assert.deepStrictEqual([row.programs.graphics, row.programs.graphicsSkyrim], ['19.5 of 31.4 GB', '12.6 GB']);
    assert.ok(row.line.includes('Graphics memory was 62% full (19.5 of 31.4 GB); Skyrim was using 12.6 GB'), row.line);
    assert.ok(row.line.includes('Alienware Command Center (AWCC.UCSubAgent.exe) 900 MB, Discord.exe 800 MB'), row.line);

    // Nearly full is the warning, as for the crash report's figure. The last reading lost it: the one before is used.
    const full = seeWhy.runningRow({ samples: [{ ...atCrash.samples[0], gpu: { usedMB: 31000, totalMB: 32187, gameMB: 20000 } }, { t: 10000, top: [], topMem: [] }] }, null);
    assert.strictEqual(full.graphics.memory, '⚠️ Graphics memory was 96% full');

    // No reading: nothing about graphics, not zero.
    const none = seeWhy.runningRow({ samples: [{ ...atCrash.samples[0], gpu: undefined }] }, null);
    assert.strictEqual(none.graphics, null);
    assert.strictEqual(none.programs.graphics, null);
    assert.ok(!/Graphics/.test(none.line));
});

test('stutters: the same engine for two programs is two programs, and "often busy" keeps its application', () => {
    const s = pcWatch.parseLine(LINE);
    const list = [{ at: 1000, ms: 1500, also: 0 }, { at: 2000, ms: 1500, also: 0 }, { at: 3000, ms: 1500, also: 0 }];
    const same = stutters.summarize(list, { 1000: s, 2000: s, 3000: { top: [s.top[1]] } });
    assert.deepStrictEqual([same.often, same.oftenApp], ['msedgewebview2.exe', 'Outlook']);
    const split = stutters.summarize(list, { 1000: s, 2000: { top: [s.top[1]] } });
    assert.deepStrictEqual([split.often, split.oftenApp], [null, null]);
    // An older record has no application: the file alone, as before.
    const old = { top: [{ name: 'obs64.exe', pct: 9 }] };
    assert.deepStrictEqual([stutters.summarize(list, { 1000: old, 2000: old }).oftenApp, stutters.summarize(list, { 1000: old, 2000: old }).often], [null, 'obs64.exe']);
});
