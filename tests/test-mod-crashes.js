'use strict';
// A crash that has been worked out (lib/evidence/mod-crashes.js) and the mods' own function names
// (lib/evidence/function-names.js). Stand-in facts and a made-up program file; no real dump or mod is read.

require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const modCrashes = require('../lib/evidence/mod-crashes');
const functionNames = require('../lib/evidence/function-names');
const seeWhy = require('../lib/see-why');

const T = Date.parse('2026-12-10T15:37:00Z');
const run = () => ({ id: 'r1', result: 'crashed', label: 'Crashed', dot: 'r', start: T - 60000, end: T, doing: 'loading a save' });
const view = { runs: [], lastGoodRunId: null };
const NAME = 'SkyrimNet::Skyrim::Utils::GetAllMessages';

const facts = (change = {}) => ({
    time: T, records: [], assets: [], sources: [{ kind: 'crash-data' }], passAlong: [],
    error: { from: 'crash-data', code: 0xC0000409, fastFail: 5 },
    dumpModules: [{ name: 'SkyrimNet.dll', timestamp: 1796577072, size: 75104256 }],
    walked: [{ module: 'SkyrimNet.dll', offset: '0x36DC93' }, { module: 'SkyrimNet.dll', offset: '0x36250F' }],
    asker: { module: 'SkyrimNet.dll', fn: 14552 },
    gameFunctions: [{ id: 14552, how: 'walk' }],
    otherThreads: { inGame: [{ id: 14552, walked: 3, with: { 'SkyrimNet.dll': 3 } }] },
    runtimeArgument: { function: 'fread', argument: 'buffer' },
    functionNames: { [functionNames.key('SkyrimNet.dll', '0x36DC93')]: { name: NAME } },
    stacks: { 'crash-data': [{ place: 1, module: 'SkyrimNet.dll', offset: '0x36DC93', mod: { id: 'sn', name: 'SkyrimNet' } }] },
    ...change,
});

const suspect = { module: 'SkyrimNet.dll', mod: { id: 'sn', name: 'SkyrimNet' }, mark: 'Likely', why: 'one-crash', role: 'lead', sources: ['crash-data'],
    places: { 'crash-data': { place: 1, offset: '0x36DC93' } }, seenIn: 1, of: 1, notLoadedIn: 0, changed: [] };
const page = (crash) => seeWhy.forCrash({ run: run(), view, now: T, ev: { crash, suspects: [suspect], known: { matches: [] }, other: {}, full: { crashData: { file: 'x.dmp' } }, modCrash: modCrashes.match(crash) } });

test('the known crash matches only when everything holds', () => {
    const hit = modCrashes.match(facts());
    assert.strictEqual(hit.threads, 4);
    assert.strictEqual(hit.address, 'SkyrimNet.dll+0x36DC93');
    assert.strictEqual(hit.emptyBuffer, true);
    const not = {
        'another exception': { error: { from: 'crash-data', code: 0xC0000005, fastFail: null } },
        'another fast-fail code': { error: { from: 'crash-data', code: 0xC0000409, fastFail: 7 } },
        'another build of the mod': { dumpModules: [{ name: 'SkyrimNet.dll', timestamp: 1796577073, size: 75104256 }] },
        'another path through it': { walked: [{ module: 'SkyrimNet.dll', offset: '0x36250F' }] },
        'someone else asked': { asker: { module: 'Other.dll', fn: 14552 } },
        'who asked is not shown': { asker: null },
        'only this thread': { otherThreads: { inGame: [{ id: 14552, walked: 0, with: {} }] } },
        'the others are another mod\'s': { otherThreads: { inGame: [{ id: 14552, walked: 2, with: { 'Other.dll': 2 } }] } },
        'no crash data': { error: { from: 'crash-report', code: 0xC0000409 } },
    };
    for (const [why, change] of Object.entries(not)) assert.strictEqual(modCrashes.match(facts(change)), null, why);
    assert.strictEqual(modCrashes.match(facts({ runtimeArgument: null })).emptyBuffer, false);
});

test('See why says it in place of the best guess, and the texts carry what the author needs', () => {
    const m = page(facts());
    assert.deepStrictEqual(m.best, { title: 'Possible issue with SkyrimNet 1.4.2.', text: 'It builds its list of in-game messages in several places at once, and that can crash the game. Check for a newer SkyrimNet.', known: true });
    assert.strictEqual(m.rows[0].mark, 'Likely', "today's mark");
    assert.strictEqual(m.rows[0].inIts, NAME);
    const lines = [`Function: ${NAME}`, 'Address: SkyrimNet.dll+0x36DC93', 'fread was given an empty buffer', '4 threads on the same path at once'];
    assert.deepStrictEqual(m.full.crashData.technical.author, lines);
    assert.strictEqual(m.full.crashData.technical.steps[0].fn, NAME);
    const shows = (model) => Object.values(model.rows[0].popups).map((p) => (p.rows.find((r) => r.label === 'What the records show') || {}).text);
    for (const t of shows(m)) assert.ok(t.endsWith("Possible issue with SkyrimNet 1.4.2.") && !t.includes("doesn't say what caused"), t);
    assert.ok(shows(page(facts({ dumpModules: [] }))).every((t) => t.endsWith("The data doesn't say what caused the crash.")), 'any other crash as before');
    for (const text of [seeWhy.summaryText(m), require('../lib/ai-report').build({ model: m })]) {
        assert.ok(!text.includes("doesn't say what caused"), 'the texts never say both');
        for (const w of [m.best.title, NAME, ...lines]) assert.ok(text.includes(w), w);
        assert.ok(!/Best guess|turn(ed|ing)? (it )?(on|off)/i.test(m.best.title + m.best.text));
    }
});

test('another build gets the usual words; a file that only passed the call on gets no name', () => {
    const m = page(facts({ dumpModules: [{ name: 'SkyrimNet.dll', timestamp: 1, size: 2 }] }));
    assert.match(m.best.title, /^Best guess/);
    assert.strictEqual(m.author, null);
    assert.strictEqual(m.rows[0].inIts, NAME, 'the function is still named: that holds for any crash');
    assert.strictEqual(page(facts({ passAlong: [{ module: 'SkyrimNet.dll', basis: 'own-log' }] })).rows.concat(page(facts({ passAlong: [{ module: 'SkyrimNet.dll' }] })).more).filter((r) => r.inIts).length, 0);
    const two = page(facts({ functionNames: { [functionNames.key('SkyrimNet.dll', '0x36DC93')]: { candidates: ['A::one', 'B::two'] } } }));
    assert.strictEqual(two.rows[0].inIts, null, 'two names: neither is given');
    assert.strictEqual(two.full.crashData.technical.steps[0].fn, 'possible names: A::one, B::two');
});

// A 64-bit program file with an unwind table, code and text, as little as the reader needs. functions: [{ start, end,
// loads: [text index], chain (the start of the function this range belongs to) }].
function programFile(texts, functions, { timestamp = 111 } = {}) {
    const CODE = 0x1000;
    const DATA = 0x2000;
    const buf = Buffer.alloc(0x2600);
    buf.writeUInt16LE(0x5A4D, 0);
    buf.writeUInt32LE(0x40, 0x3C);
    buf.writeUInt32LE(0x4550, 0x40);
    buf.writeUInt16LE(2, 0x46);
    buf.writeUInt32LE(timestamp, 0x48);
    buf.writeUInt16LE(240, 0x54);
    const opt = 0x58;
    buf.writeUInt16LE(0x20B, opt);
    buf.writeUInt32LE(0x4000, opt + 56);
    buf.writeUInt32LE(16, opt + 108);
    const section = (at, rva, file, size, flags) => { buf.writeUInt32LE(size, at + 8); buf.writeUInt32LE(rva, at + 12); buf.writeUInt32LE(size, at + 16); buf.writeUInt32LE(file, at + 20); buf.writeUInt32LE(flags, at + 36); };
    section(opt + 240, CODE, 0x600, 0x1000, 0x60000020);
    section(opt + 280, DATA, 0x1600, 0x1000, 0x40000040);
    const fileOf = (rva) => (rva >= DATA ? 0x1600 + rva - DATA : 0x600 + rva - CODE);
    const textAt = [];
    let at = DATA + 0x10;
    for (const t of texts) { textAt.push(at); buf.write(`${t}\0`, fileOf(at), 'latin1'); at += t.length + 2; }
    const pdata = DATA + 0x800;
    const unwind = DATA + 0x900;
    functions.forEach((f, i) => {
        const e = fileOf(pdata) + i * 12;
        const u = fileOf(unwind) + i * 32;
        buf.writeUInt32LE(f.start, e); buf.writeUInt32LE(f.end, e + 4); buf.writeUInt32LE(unwind + i * 32, e + 8);
        buf[u] = 1 | (f.chain ? 4 << 3 : 0);
        if (f.chain) { const p = functions.findIndex((x) => x.start === f.chain); buf.writeUInt32LE(f.chain, u + 4); buf.writeUInt32LE(functions[p].end, u + 8); buf.writeUInt32LE(unwind + p * 32, u + 12); }
        (f.loads || []).forEach((t, n) => {
            const rva = f.start + n * 8;
            const o = fileOf(rva);
            buf[o] = 0x48; buf[o + 1] = 0x8D; buf[o + 2] = 0x0D;
            buf.writeInt32LE(textAt[t] - (rva + 7), o + 3);
        });
    });
    buf.writeUInt32LE(pdata, opt + 112 + 24);
    buf.writeUInt32LE(functions.length * 12, opt + 112 + 28);
    return buf;
}

test('a name is read from the function that holds the place, only when it is the one and only', () => {
    const texts = ['Mod::Cache::Build', 'std::vector<int>::push_back', 'Cache not built: Mod::Cache', 'Mod::Log::Inlined', 'Mod::Other::Own'];
    const file = programFile(texts, [
        { start: 0x1000, end: 0x1040, loads: [1, 2] },
        { start: 0x1040, end: 0x1080, loads: [0], chain: 0x1000 }, // the same function's second range
        { start: 0x1080, end: 0x10C0, loads: [3, 4] }, // two names
        { start: 0x10C0, end: 0x1100, loads: [3] }, // one name, but another function points at it too
        { start: 0x1100, end: 0x1140 },
    ]);
    const got = functionNames.namesIn(functionNames.open(file), [0x1020, 0x1090, 0x10D0, 0x1110, 0x9000]);
    assert.deepStrictEqual(got.get(0x1020), { name: 'Mod::Cache::Build' }, 'across its ranges; library names and sentences are not names');
    assert.deepStrictEqual(got.get(0x1090), { candidates: ['Mod::Log::Inlined', 'Mod::Other::Own'] });
    assert.deepStrictEqual(got.get(0x10D0), { candidates: ['Mod::Log::Inlined'] });
    assert.strictEqual(got.get(0x1110), undefined);
    assert.strictEqual(got.get(0x9000), undefined);
});

test('only the very build the dump loaded is read', () => {
    const file = programFile(['Mod::Cache::Build'], [{ start: 0x1000, end: 0x1040, loads: [0] }]);
    const dump = (timestamp) => ({ modules: [{ name: 'Mod.dll', path: 'F:\\stand-in\\Data\\SKSE\\Plugins\\Mod.dll', timestamp, size: 0x4000 }], walk: [{ module: 'Mod.dll', offset: '0x1010' }] });
    const io = { read: () => file, size: () => file.length };
    assert.deepStrictEqual(functionNames.find(dump(111), io), { 'mod.dll+0x1010': { name: 'Mod::Cache::Build' } });
    assert.deepStrictEqual(functionNames.find(dump(112), io), {}, 'updated since: nothing is said');
    assert.deepStrictEqual(functionNames.find(dump(111), { read: () => { throw new Error('gone'); }, size: () => 1 }), {});
});
