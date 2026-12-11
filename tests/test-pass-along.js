'use strict';
// A hook that only passes a request along is not blamed (lib/evidence/pass-along.js, suspects.js settle), the C
// runtime's empty value (runtime-argument.js, against a small stand-in program file), and what the run was doing.

const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crashFacts = require('../lib/evidence/crash-facts');
const suspects = require('../lib/evidence/suspects');
const passAlong = require('../lib/evidence/pass-along');
const runtimeArgument = require('../lib/evidence/runtime-argument');
const runFiles = require('../lib/run-files');

// The shape of the real recurring crash: the C runtime, the game reading a description, hooks, then the thread's own mod.
const IDS = { 0x1DBDD6: { id: 14552, delta: 0x116 }, 0x1C9156: { id: 14018, delta: 0x46 } };
const gameIds = () => (offset) => IDS[offset] || { id: 1, delta: 0x10 };
const PATH = [['ucrtbase.dll', '11858'], ['SkyrimSE.exe', '1C9156'], ['SkyrimSE.exe', '1C54DE'], ['SkyrimSE.exe', '1C7C84'], ['SkyrimSE.exe', '1DBDD6']];
const END = [['SkyrimNet.dll', '36DC93'], ['kernel32.dll', '2DDA7'], ['ntdll.dll', 'C9C6C']];
const walkOf = (...hooks) => [...PATH, ...hooks.map((m) => [m, '1000']), ...END];

function facts(walk, { id = 'c', version = '1.6.1170.0', hookLog = null, scan = [], loaded = null, missing = [] } = {}) {
    const lines = (list) => list.map(([module, offset]) => ({ module, offset: `0x${offset}`, afterCall: true }));
    const names = loaded || ['SkyrimSE.exe', ...walk.map((w) => w[0])];
    const dump = { ok: true, exception: { code: '0xC0000409', fastFail: 5, at: { module: 'ucrtbase.dll', offset: '0x11858' } },
        modules: names.map((name) => ({ name, path: `C:\\Games\\Skyrim\\${name}`, version })).map((m) => (/^(ucrtbase|kernel32|ntdll)/.test(m.name) ? { ...m, path: `C:\\Windows\\System32\\${m.name}` } : m)),
        walk: lines(walk), scan: lines(scan), missing: missing.map((name) => ({ name })) };
    const owner = (m) => (/^(skyrimse|ucrtbase|kernel32|ntdll)/i.test(m) ? { mod: null } : { mod: { id: m, name: m } });
    return crashFacts.build({ id, pid: 1, time: 1, dump: { parsed: dump, file: `${id}.dmp` }, owner, gameIds, hookLog });
}

const says = (...modules) => (module, fn) => (modules.includes(module) && fn.id === 14552 ? `${module.replace('.dll', '')}.log` : null);
const markOf = (rated, module) => rated.suspects.find((s) => s.module === module);

test('with nothing to tell them apart, the file nearest the game leads, whatever it is called', () => {
    const f = facts(walkOf('SeverActionsNative.dll'));
    assert.strictEqual(f.lead.module, 'SeverActionsNative.dll');
    assert.strictEqual(f.threadOwner, 'SkyrimNet.dll');
    assert.deepStrictEqual(f.passAlong, []);
});

test('its own log saying it hooked that function, on another mod\'s thread, passes a hook over; it stays listed', () => {
    const f = facts(walkOf('NewHook.dll'), { hookLog: says('NewHook.dll') });
    assert.strictEqual(f.lead.module, 'SkyrimNet.dll');
    assert.deepStrictEqual(f.passAlong.map((p) => [p.module, p.basis, p.log, p.askedBy]), [['NewHook.dll', 'own-log', 'NewHook.log', 'SkyrimNet.dll']]);
    const listed = markOf(suspects.rate(f, [f]), 'NewHook.dll');
    assert.deepStrictEqual([listed.role, listed.mark], ['involved', 'Possible']);

    // Not on the game's own thread (nobody is known to have asked), not from a stack search.
    const main = facts([...PATH, ['NewHook.dll', '1000'], ['SkyrimNet.dll', '36DC93'], ['SkyrimSE.exe', '2038168'], ['ntdll.dll', 'C9C6C']], { hookLog: says('NewHook.dll') });
    assert.strictEqual(main.threadOwner, null);
    assert.strictEqual(main.lead.module, 'NewHook.dll');
    const scanned = facts([['ucrtbase.dll', '11858']], { scan: walkOf('NewHook.dll'), hookLog: says('NewHook.dll') });
    assert.strictEqual(scanned.lead.module, 'NewHook.dll');
    // The thread's own mod is never passed over, whatever its log says.
    assert.strictEqual(facts(walkOf(), { hookLog: says('SkyrimNet.dll') }).lead.module, 'SkyrimNet.dll');
});

test('a hook a crash like this one did without is passed over; one present in every crash is not', () => {
    const now = facts(walkOf('Strings.dll', 'Letters.dll'), { id: 'now' });
    const earlier = facts(walkOf('Letters.dll'), { id: 'earlier' });
    assert.strictEqual(now.lead.module, 'Strings.dll');
    suspects.settle([earlier, now]);
    assert.strictEqual(now.lead.module, 'Letters.dll', 'Letters was in both, so nothing says it only passed it on');
    assert.deepStrictEqual(now.passAlong.map((p) => [p.module, p.basis, p.absentIn]), [['Strings.dll', 'absent', 1]]);
    assert.strictEqual(earlier.lead.module, 'Letters.dll');
    assert.strictEqual(markOf(suspects.rate(now, [earlier, now]), 'Strings.dll').mark, 'Possible');

    // Loaded but not on the path is not "did without it".
    const a = facts(walkOf('Strings.dll'), { id: 'a' });
    const b = facts(walkOf(), { id: 'b', loaded: ['SkyrimSE.exe', 'SkyrimNet.dll', 'Strings.dll', 'ucrtbase.dll', 'kernel32.dll', 'ntdll.dll'] });
    suspects.settle([a, b]);
    assert.strictEqual(a.lead.module, 'Strings.dll');
});

test('a log line has to say a hook went in, and name the function or its address', () => {
    const fn = { id: 14552, start: 0x1DBCC0, name: 'TESDescription::GetDescription' };
    const yes = (line) => assert.ok(passAlong.logSaysHooked(line, fn), line);
    const no = (line) => assert.ok(!passAlong.logSaysHooked(line, fn), line);
    yes('[I] LetterDescHook: installed at 0x7FF6D854BCC0 (pool base B4165663)');
    yes('[info] TESDescription::GetDescription hook installed (target=0x00007FF73078BCC0)');
    no('[info] Hook::InstallHooks done!');
    no('[I] LetterDescHook: installed at 0x7FF6D854BDBB');
    no('[error] TESDescription::GetDescription hook failed to install');
    no('[info] TESDescription::GetDescription hook is not installed');
    no('[info] loaded from 0x7FF6D854BCC0');

    const dir = fs.mkdtempSync(path.join(dirs.root, 'logs-'));
    fs.writeFileSync(path.join(dir, 'NewHook.log'), 'LetterDescHook: installed at 0x7FF6D854BCC0\n');
    const logs = passAlong.hookLogs([dir]);
    assert.strictEqual(logs('NewHook.dll', fn), 'NewHook.log');
    assert.strictEqual(logs('Other.dll', fn), null);
    assert.strictEqual(logs('SkyrimSE.exe', fn), null);
});

test('the other threads are kept as counts, walked apart from searched', () => {
    const d = { ok: true, modules: [{ name: 'SkyrimSE.exe', path: 'C:\\S\\SkyrimSE.exe', version: '1.6.1170.0' }], walk: [],
        threads: { total: 500, looked: 500, cutShort: false, inGame: [{ module: 'SkyrimSE.exe', offset: '0x1DBDD6', walked: 3, scanned: 1, with: { 'SkyrimNet.dll': 3 } }] } };
    const f = crashFacts.build({ id: 'c', time: 1, dump: { parsed: d, file: 'c.dmp' }, gameIds });
    assert.deepStrictEqual(f.otherThreads.inGame.map((t) => [t.name, t.walked, t.scanned]), [['TESDescription::GetDescription', 3, 1]]);
});

// A walk that stops among the hooks, in a file changed since (nothing to walk out of it).
function cutAt(hooks, { id = 'cut', scan = [['SkyrimNet.dll', '36DC93']], missing = true, after = [] } = {}) {
    const walk = [...PATH, ...hooks.map((m) => [m, '1000'])];
    const loaded = ['SkyrimSE.exe', 'ucrtbase.dll', 'kernel32.dll', 'ntdll.dll', 'SkyrimNet.dll', ...hooks];
    return facts([...walk, ...after], { id, scan, loaded, missing: missing ? [hooks[hooks.length - 1]] : [] });
}

test('a crash read part way takes the asker its matching crashes show, as a guess; what it read stays listed', () => {
    const whole = facts(walkOf('Hook.dll'), { id: 'whole', hookLog: says('Hook.dll') });
    const part = cutAt(['Other.dll']);
    assert.deepStrictEqual([part.lead.module, part.cutShort.module, part.threadOwner], ['Other.dll', 'Other.dll', null]);
    suspects.settle([whole, part]);
    const rated = suspects.rate(part, [whole, part]);
    assert.deepStrictEqual(rated.suspects.map((s) => [s.module, s.mark, s.role]), [['SkyrimNet.dll', 'Possible', 'lead'], ['Other.dll', 'Possible', 'involved']]);
    assert.deepStrictEqual(rated.suspects[0].sources, [], 'this crash did not show it');
    assert.strictEqual(part.lead.module, 'Other.dll', 'what was measured is unchanged');
    assert.strictEqual(markOf(suspects.rate(whole, [whole, part]), 'SkyrimNet.dll').leadIn, 1, 'a guess is not evidence');

    // Stopped inside Windows, before any mod: the same guess, over what searching the stack found.
    const searched = facts([['ucrtbase.dll', '11858']], { id: 'short', scan: [...PATH, ['Other.dll', '1000'], ...END], loaded: ['SkyrimSE.exe', 'ucrtbase.dll', 'SkyrimNet.dll', 'Other.dll'], missing: ['ucrtbase.dll'] });
    suspects.settle([whole, searched]);
    assert.strictEqual(searched.guess && searched.guess.module, 'SkyrimNet.dll');

    const none = (c, others, why) => { suspects.settle([...others, c]); assert.strictEqual(c.guess, null, why); };
    none(cutAt(['Other.dll'], { scan: [] }), [whole], 'it left no trace here');
    none(cutAt(['Other.dll'], { missing: false }), [whole], 'the walk did not stop for a file it could not read');
    none(cutAt(['Other.dll']), [facts(walkOf('Other.dll'), { id: 'unsettled' })], 'the matching crash does not name the asker');
    none(cutAt(['Other.dll']), [cutAt(['More.dll'], { id: 'also-cut' })], 'no matching crash was read to the end');
});

test('a mod only the search found, an owner past where the walk stopped: neither reads as walked', () => {
    // What an older reader listed after a file it could not read: guesses, though they look like a whole walk.
    const part = cutAt(['Other.dll'], { after: END, scan: [['Searched.dll', '10']] });
    assert.strictEqual(part.threadOwner, null);
    assert.deepStrictEqual(part.stacks['crash-data'].map((e) => e.module), ['ucrtbase.dll', 'SkyrimSE.exe', 'Other.dll']);
    assert.deepStrictEqual(part.involved.map((i) => i.module), ['Other.dll']);
    assert.deepStrictEqual(part.chains, []);
});

// A program file with just enough in it: exports, and the instructions of Windows' runtime around the complaint.
function standInRuntime({ secondWayIn = false, insideNumber = false, passedOn = [0x49, 0x8B, 0xCC] } = {}) {
    const b = Buffer.alloc(0x2400);
    const rva = 0x1000;
    const at = (r) => 0x400 + (r - rva);
    const put = (r, bytes) => Buffer.from(bytes).copy(b, at(r));
    const call = (from, to) => { put(from, [0xE8]); b.writeInt32LE(to - from - 5, at(from) + 1); };
    b.writeUInt16LE(0x5A4D, 0);
    b.writeUInt32LE(0x80, 0x3C);
    b.writeUInt32LE(0x4550, 0x80);
    b.writeUInt16LE(1, 0x86); // one section
    b.writeUInt32LE(1234, 0x88); // timestamp
    b.writeUInt16LE(0xF0, 0x94);
    const opt = 0x98;
    b.writeUInt16LE(0x20B, opt);
    b.writeUInt32LE(0x5000, opt + 56); // size of image
    const section = opt + 0xF0;
    b.writeUInt32LE(rva, section + 12);
    b.writeUInt32LE(0x2000, section + 16);
    b.writeUInt32LE(0x400, section + 20);

    const fns = { _invalid_parameter_noinfo: 0x1000, _invoke_watson: 0x1100, fread: 0x1200, fread_s: 0x1300, _fread_nolock_s: 0x1400 };
    const names = Object.keys(fns);
    const dir = 0x2800;
    b.writeUInt32LE(dir, opt + 112);
    b.writeUInt32LE(names.length, at(dir) + 24);
    b.writeUInt32LE(dir + 0x40, at(dir) + 28);
    b.writeUInt32LE(dir + 0x80, at(dir) + 32);
    b.writeUInt32LE(dir + 0xC0, at(dir) + 36);
    names.forEach((n, i) => {
        b.writeUInt32LE(fns[n], at(dir + 0x40) + i * 4);
        b.writeUInt32LE(dir + 0x100 + i * 0x20, at(dir + 0x80) + i * 4);
        b.writeUInt16LE(i, at(dir + 0xC0) + i * 2);
        put(dir + 0x100 + i * 0x20, `${n}\0`);
    });

    put(0x1300, [0x4C, 0x8B, 0xE1]); // fread_s: mov r12, rcx
    b.fill(0x90, at(0x1303), at(0x131B));
    put(0x1318, passedOn); // mov rcx, r12
    call(0x131B, 0x1400);
    b.fill(0x90, at(0x1400), at(0x1440));
    put(0x1400, [0x48, 0x85, 0xC9, 0x74, 0]); // _fread_nolock_s: test rcx, rcx; je complaint
    const complaint = 0x1440;
    b[at(0x1404)] = complaint - 0x1405;
    if (secondWayIn) put(0x1410, [0xEB, complaint - 0x1412]);
    // The same bytes as test and jump, but they are the number of a "mov eax": no instruction tests anything.
    if (insideNumber) {
        b.fill(0x90, at(0x1400), at(0x1405));
        put(0x1408, [0xB8, 0x48, 0x85, 0xC9, 0x74]);
        put(0x140D, [complaint - 0x140E]);
    }
    put(complaint - 1, [0xC3]);
    call(complaint, 0x1500);
    put(complaint + 5, [0xC7, 0x00, 0x16, 0x00, 0x00, 0x00]);
    call(complaint + 11, fns._invalid_parameter_noinfo);
    return b;
}

test('the empty value is named only when the very runtime file proves it', () => {
    const write = (name, bytes) => {
        const file = path.join(dirs.root, name);
        fs.writeFileSync(file, bytes);
        return file;
    };
    const dump = (registers, { timestamp = 1234, fastFail = 5 } = {}) => ({
        exception: { code: '0xC0000409', fastFail, at: { module: 'ucrtbase.dll', offset: '0x1108' } },
        modules: [{ name: 'ucrtbase.dll', timestamp, size: 0x5000 }],
        walk: [['ucrtbase.dll', '0x1108'], ['ucrtbase.dll', '0x1008'], ['ucrtbase.dll', '0x1450'], ['ucrtbase.dll', '0x1320'], ['ucrtbase.dll', '0x1210'], ['SkyrimSE.exe', '0xCE95EB']]
            .map(([module, offset]) => ({ module, offset })),
        registers,
    });
    const file = write('ucrtbase.dll', standInRuntime());
    assert.deepStrictEqual(runtimeArgument.find(dump({ R12: '0x0' }), { file }), { function: 'fread', argument: 'buffer', register: 'R12', from: 'SkyrimSE.exe' });
    assert.strictEqual(runtimeArgument.find(dump({ R12: '0x10' }), { file }).argument, null);
    assert.strictEqual(runtimeArgument.find(dump({ R12: '0x0' }), { file: write('two.dll', standInRuntime({ secondWayIn: true })) }).argument, null);
    assert.strictEqual(runtimeArgument.find(dump({ R12: '0x0' }), { file: write('num.dll', standInRuntime({ insideNumber: true })) }).argument, null, 'bytes inside a number');
    assert.strictEqual(runtimeArgument.find(dump({ R12: '0x0' }), { file: write('other.dll', standInRuntime({ passedOn: [0x49, 0x8B, 0xCD] })) }).argument, null, 'another value was passed on');
    assert.strictEqual(runtimeArgument.find(dump({ R12: '0x0' }, { timestamp: 99 }), { file }), null, 'another build of the file');
    assert.strictEqual(runtimeArgument.find(dump({ R12: '0x0' }, { fastFail: 7 }), { file }), null);
});

test('a run keeps when its new game started and its save loaded', () => {
    const line = (s, event) => ({ t: new Date(s * 1000).toISOString(), event, schema: 1 });
    const s = runFiles.summarise([line(1, 'run_started'), line(2, 'main_menu'), line(3, 'new_game'), line(4, 'save_loaded')], 'run-x.jsonl', null);
    assert.deepStrictEqual([s.newGameAt, s.saveLoadedAt], [3000, 4000]);
});
