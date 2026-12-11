'use strict';
// "Closed normally" shows the last save the run made (lib/last-save.js, web/public/history-groups.js saveWords).
// Made-up save files in a stand-in My Games folder; never a real save.
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const lastSave = require('../lib/last-save');
const timeline = require('../lib/timeline');
const groups = require('../web/public/history-groups');

const saves = path.join(dirs.root, 'My Games', 'Skyrim Special Edition', 'Saves');
fs.mkdirSync(saves, { recursive: true });

const str = (s) => { const b = Buffer.from(s, 'utf8'); const l = Buffer.alloc(2); l.writeUInt16LE(b.length); return Buffer.concat([l, b]); };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
function save(name, { number = 4, who = 'Rowan', level = 12, where = 'Riverwood', at }) {
    const header = Buffer.concat([u32(12), u32(number), str(who), u32(level), str(where), str('0.0.0'), str('NordRace')]);
    const file = path.join(saves, name);
    fs.writeFileSync(file, Buffer.concat([Buffer.from('TESV_SAVEGAME'), u32(header.length), header, Buffer.from('compressed body that is never read')]));
    fs.utimesSync(file, new Date(at), new Date(at));
    return file;
}

const T0 = Date.parse('2026-12-10T22:00:00Z');
const run = { id: 'r1', start: T0, end: T0 + 7 * 60000, judgement: { result: 'closed' } };

test('reads the name, level, location and number from the header only', () => {
    const f = save('Save4_A_0_B_Riverwood_000001_20261210_1_1.ess', { at: T0 + 60000 });
    assert.deepStrictEqual(lastSave.readHeader(f), { number: 4, name: 'Rowan', level: 12, location: 'Riverwood' });
});

test('non-English names decode, and an empty part is left out', () => {
    const f = save('Save_b.ess', { who: 'Ástrid Ñoël', where: '', at: T0 + 60000 });
    assert.deepStrictEqual(lastSave.readHeader(f), { number: 4, name: 'Ástrid Ñoël', level: 12 });
});

test('a file that is not a save, or is cut short, cannot be read', () => {
    const bad = path.join(saves, 'Save_bad.ess');
    fs.writeFileSync(bad, 'not a save at all, just words');
    assert.strictEqual(lastSave.readHeader(bad), null);
    fs.writeFileSync(bad, Buffer.concat([Buffer.from('TESV_SAVEGAME'), u32(500), u32(12), u32(1), u32(60000)]));
    assert.strictEqual(lastSave.readHeader(bad), null);
    assert.strictEqual(lastSave.readHeader(path.join(saves, 'missing.ess')), null);
});

test('the last save written during the run counts; saves before or after it do not', () => {
    for (const f of fs.readdirSync(saves)) fs.unlinkSync(path.join(saves, f));
    save('Save_before.ess', { number: 1, at: T0 - 60000 });
    save('Save_first.ess', { number: 2, at: T0 + 2 * 60000 });
    save('Save_last.ess', { number: 3, who: 'Rowan', at: T0 + 6 * 60000 });
    save('Save_after.ess', { number: 9, at: T0 + 7 * 60000 + 30000 });
    fs.writeFileSync(path.join(saves, 'Save_last.skse'), 'cosave');
    const s = lastSave.lastSaveOf(run, [saves]);
    assert.strictEqual(s.file, 'Save_last.ess');
    assert.strictEqual(s.number, 3);
    assert.strictEqual(s.at, T0 + 6 * 60000);
    assert.strictEqual(lastSave.lastSaveOf({ ...run, start: T0 + 3600000, end: T0 + 3660000 }, [saves]), null);
});

test('a few seconds of slack either side; a folder that is not there is no save', () => {
    for (const f of fs.readdirSync(saves)) fs.unlinkSync(path.join(saves, f));
    save('Save_edge.ess', { at: T0 + 7 * 60000 + 3000 });
    assert.strictEqual(lastSave.lastSaveOf(run, [saves]).file, 'Save_edge.ess');
    assert.strictEqual(lastSave.lastSaveOf(run, [path.join(dirs.root, 'nope')]), null);
});

test('only a Closed normally run is looked up, and the view carries it', () => {
    lastSave.forget();
    const crashed = { id: 'r2', start: T0, end: T0 + 7 * 60000, judgement: { result: 'crashed' } };
    const runs = [{ ...run }, crashed];
    process.env.MODREWIND_DOCUMENTS = path.join(dirs.root);
    lastSave.annotate(runs);
    assert.strictEqual(runs[0].lastSave.file, 'Save_edge.ess');
    assert.strictEqual(runs[1].lastSave, undefined);
    const view = timeline.build({ runs: [{ ...runs[0], judgement: { result: 'closed', label: 'Closed normally', dot: 'n' } }] });
    assert.strictEqual(view.runs[0].lastSave.file, 'Save_edge.ess');
});

test('the words: head, then only the parts the header has, then the time; nothing without a save', () => {
    const at = Date.parse('2026-12-10T22:52:00');
    const t = new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    assert.strictEqual(groups.saveWords({ name: 'Rowan', level: 12, location: 'Riverwood', number: 4, at }), `Last save: Rowan, level 12, Riverwood, save 4, ${t}`);
    assert.strictEqual(groups.saveWords({ name: 'Rowan', at }), `Last save: Rowan, ${t}`);
    assert.strictEqual(groups.saveWords({ at }), `Last save, ${t}`);
    assert.strictEqual(groups.saveWords(null), '');
});

test('the folder Skyrim.ini names is used (either slash, trailing or not); plain Saves is the fallback; side files are skipped', () => {
    const game = path.join(dirs.root, 'My Games', 'Skyrim Special Edition');
    const deep = path.join(game, 'Saves', 'Profile_X');
    fs.mkdirSync(deep, { recursive: true });
    for (const value of ['Saves\\Profile_X\\', 'Saves/Profile_X', 'Saves\\Profile_X']) {
        fs.writeFileSync(path.join(game, 'Skyrim.ini'), `[Display]\r\nSLocalSavePath=Wrong\r\n[General]\r\nSLocalSavePath=${value}\r\n`);
        assert.strictEqual(lastSave.savePathSetting(game), deep);
    }
    fs.writeFileSync(path.join(game, 'Skyrim.ini'), '[General]\r\nsLanguage=ENGLISH\r\n');
    assert.strictEqual(lastSave.savePathSetting(game), null);
    assert.strictEqual(lastSave.savePathSetting(path.join(dirs.root, 'no folder')), null);

    fs.writeFileSync(path.join(game, 'Skyrim.ini'), '[General]\r\nSLocalSavePath=Saves\\Profile_X\\\r\n');
    const put = (name, at, body) => { const f = path.join(deep, name); fs.writeFileSync(f, body); fs.utimesSync(f, new Date(at), new Date(at)); };
    const real = Buffer.concat([Buffer.from('TESV_SAVEGAME'), u32(40), u32(12), u32(9), str('Rowan'), u32(7), str('Whiterun'), str('x'), str('y')]);
    put('Save9_X_0_B_Whiterun_000001_20261210_1_1.ess', T0 + 60000, real);
    put('Save9_X_0_B_Whiterun_000001_20261210_1_1_edited_1_1.ess', T0 + 30000, real);
    put('notasave.ess', T0 + 120000, 'x');
    put('Save9_X_0_B_Whiterun_000001_20261210_1_1.skse', T0 + 130000, 'x');
    process.env.MODREWIND_DOCUMENTS = dirs.root;
    const folders = lastSave.savesFolders();
    assert.ok(folders.includes(deep));
    assert.ok(folders.includes(path.join(game, 'Saves')));
    const found = lastSave.lastSaveOf(run, [deep]);
    assert.strictEqual(found.file, 'Save9_X_0_B_Whiterun_000001_20261210_1_1.ess');
    assert.strictEqual(found.number, 9);
    assert.strictEqual(found.location, 'Whiterun');
    put('Save9_X_0_B_Whiterun_000001_20261210_1_1.ess', T0 - 99999999, real);
    assert.ok(lastSave.lastSaveOf(run, [deep]).file.includes('edited'));
});
