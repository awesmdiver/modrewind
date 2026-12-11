'use strict';
// Freeze clues (lib/freeze-clues): the marks over one freeze's checks, the See why words, other mods' freeze reports, and
// one live look with the real freeze reader at the stand-in frozen game (helper/freeze-reader/stand-in; skipped when
// `npm run build:helper` has not built them). Made-up mod names; never a real game.

const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { analyse } = require('../lib/freeze-clues/analyse');
const freezeClues = require('../lib/freeze-clues');
const otherReports = require('../lib/freeze-clues/other-reports');
const seeWhy = require('../lib/see-why');

const T = Date.parse('2026-12-01T19:57:00Z');

const MODS = {
    'lockmod.dll': { id: 'lock-mod-1', name: 'Lock Mod' },
    'physicsmod.dll': { id: 'physics-mod-2', name: 'Physics Mod' },
    'settingsmod.dll': { id: 'settings-mod-3', name: 'Settings Mod' },
    'standinlockmod.dll': { id: 'stand-in-lock', name: 'Stand-in Lock Mod' },
    'standinphysicsmod.dll': { id: 'stand-in-physics', name: 'Stand-in Physics Mod' },
};
const owner = (file) => (MODS[String(file).toLowerCase()] ? { file, mod: MODS[String(file).toLowerCase()] } : { file, mod: null, notFromMod: true });

const f = (module, offset = '0x1000') => ({ module, offset });
function check(i, { main, holder = null, status = 'blocked' } = {}) {
    const nodes = [{ type: 'thread', status, pid: 100, tid: 1 }];
    const stacks = [{ tid: 1, role: 'main', walk: main, scan: [] }];
    if (holder) {
        nodes.push({ type: 'criticalSection', status: 'owned' }, { type: 'thread', status: 'blocked', pid: 100, tid: 2 });
        stacks.push({ tid: 2, role: 'inChain', walk: holder, scan: [] });
    }
    return { i, t: T + 10000 + i * 1000, ms: 200, mainChain: { ok: true, cycle: false, nodes }, cycles: [], stacks, modules: [] };
}
const MAIN = [f('ntdll.dll'), f('ntdll.dll', '0x2000'), f('LockMod.dll'), f('SkyrimSE.exe'), f('SettingsMod.dll'), f('SkyrimSE.exe', '0x5000')];
const HOLDER = [f('ntdll.dll'), f('KERNELBASE.dll'), f('PhysicsMod.dll'), f('KERNEL32.DLL')];
const capture = (n, opts) => ({ stopAt: T, startedAt: T + 10000, checks: Array.from({ length: n }, (_, i) => check(i, opts)) });

test('a mod the main thread waits inside at every check is Likely; the lock holder and the path are Possible', () => {
    const a = analyse(capture(12, { main: MAIN, holder: HOLDER }), { owner, pid: 100 });
    assert.strictEqual(a.checks, 12);
    const by = Object.fromEntries(a.suspects.map((s) => [s.module, s]));
    assert.deepStrictEqual([by['LockMod.dll'].mark, by['LockMod.dll'].role, by['LockMod.dll'].state, by['LockMod.dll'].seenIn], ['Likely', 'lead', 'blocked', 12]);
    assert.deepStrictEqual([by['PhysicsMod.dll'].mark, by['PhysicsMod.dll'].role], ['Possible', 'holder']);
    assert.deepStrictEqual([by['SettingsMod.dll'].mark, by['SettingsMod.dll'].role], ['Possible', 'path']);
    assert.strictEqual(a.suspects[0].module, 'LockMod.dll');
});

test('fewer than every check, too few checks, a framework, or checks after the game moved again: Possible at most', () => {
    const mixed = capture(6, { main: MAIN });
    mixed.checks[5] = check(5, { main: [f('ntdll.dll'), f('SkyrimSE.exe')] });
    assert.strictEqual(analyse(mixed, { owner, pid: 100 }).suspects.find((s) => s.module === 'LockMod.dll').mark, 'Possible');
    assert.strictEqual(analyse(capture(2, { main: MAIN }), { owner, pid: 100 }).suspects[0].mark, 'Possible');
    const fw = analyse(capture(5, { main: [f('ntdll.dll'), f('po3_Tweaks.dll'), f('SkyrimSE.exe')] }), { owner: (file) => ({ file, mod: { id: 'tweaks', name: 'Tweaks' } }), pid: 100 });
    assert.strictEqual(fw.suspects[0].mark, 'Possible');
    // The game moved again 3.5 s after it stopped: only the checks before that count.
    const moved = analyse(capture(12, { main: MAIN }), { owner, pid: 100, stop: { at: T + 10000, endedMs: 3500 } });
    assert.strictEqual(moved.checks, 4);
});

test('a lead known only from the scan of return addresses stays Possible, with nothing to try', () => {
    const scanned = (n, walk = [f('ntdll.dll')]) => {
        const cap = capture(n, { main: [] });
        for (const c of cap.checks) c.stacks[0] = { tid: 1, role: 'main', walk, scan: MAIN };
        return cap;
    };
    const lead = (cap) => analyse(cap, { owner, pid: 100 }).suspects.find((s) => s.module === 'LockMod.dll');
    assert.deepStrictEqual([lead(scanned(12)).mark, lead(scanned(12)).why, lead(scanned(12)).seenIn], ['Possible', 'rough-reading', 12]);
    assert.strictEqual(lead(scanned(2)).why, 'rough-reading', 'never "too few checks": more would not help');
    // One scanned check among walked ones is enough; a lead the short walk itself reached is walked.
    const mixed = capture(12, { main: MAIN });
    mixed.checks[3] = scanned(4).checks[3];
    assert.deepStrictEqual([lead(mixed).mark, lead(mixed).why], ['Possible', 'rough-reading']);
    assert.strictEqual(lead(scanned(12, [f('ntdll.dll'), f('LockMod.dll')])).mark, 'Likely');

    const m = seeWhy.forFreeze({ run: { id: 'run-s', result: 'froze' }, raw: null, view: null, clues: analyse(scanned(12), { owner, pid: 100 }) });
    assert.deepStrictEqual([m.noClearCause, m.tryStep, m.card], [true, null, null]);
    assert.strictEqual(m.more[0].popups['freeze-checks'].rows[3].text,
        "This was a rough reading of Skyrim's main task, which can include code left over from earlier, so it stays Possible.");
});

test('a running (not blocked) main thread is said to be running the code, and no lock holder is claimed', () => {
    const a = analyse(capture(4, { main: MAIN, holder: HOLDER, status: 'running' }), { owner, pid: 100 });
    const lead = a.suspects.find((s) => s.role === 'lead');
    assert.strictEqual(lead.state, 'running');
    assert.ok(!a.suspects.some((s) => s.role === 'holder'));
});

test('threads caught in a deadlock, and threads busy at half the checks or more, are Possible clues', () => {
    const chain = (tids) => ({ ok: true, cycle: true, nodes: tids.map((tid) => ({ type: 'thread', status: 'blocked', pid: 100, tid })) });
    const cap = capture(5, { main: [f('ntdll.dll'), f('SkyrimSE.exe')] });
    for (const c of cap.checks) {
        c.cycles = [{ tid: 7, chain: chain([7, 8, 7]) }];
        c.stacks.push({ tid: 7, role: 'cycle', walk: [f('ntdll.dll'), f('LockMod.dll')], scan: [] },
            { tid: 8, role: 'cycle', walk: [f('ntdll.dll'), f('PhysicsMod.dll')], scan: [] });
        if (c.i > 0 && c.i < 3) c.stacks.push({ tid: 9, role: 'busy', walk: [f('SettingsMod.dll')], scan: [] });
        if (c.i === 4) c.stacks.push({ tid: 10, role: 'busy', walk: [f('OnceMod.dll')], scan: [] });
        c.stacks.push({ tid: 11, role: 'busy', walk: [f('ModRewindRunRecorder.dll')], scan: [] });
    }
    const a = analyse(cap, { owner, pid: 100 });
    assert.deepStrictEqual(a.suspects.map((s) => [s.module, s.role, s.mark, s.seenIn]),
        [['LockMod.dll', 'deadlock', 'Possible', 5], ['PhysicsMod.dll', 'deadlock', 'Possible', 5], ['SettingsMod.dll', 'busy', 'Possible', 2]]);
    const m = seeWhy.forFreeze({ run: { id: 'run-d', result: 'froze' }, raw: null, view: null, clues: a });
    assert.deepStrictEqual(m.more.map((r) => r.saw[0]), ["A task caught in a deadlock was in this mod's code",
        "A task caught in a deadlock was in this mod's code", "A task that was busy during the freeze was in this mod's code"]);
    assert.match(m.more[2].popups['freeze-checks'].rows[0].text, /^At 2 of 5 checks, another task that was busy while Skyrim was frozen/);
});

test('on a loading screen where the main thread still moved, nothing is more than Possible', () => {
    const a = analyse(capture(12, { main: MAIN, status: 'running' }), { owner, pid: 100, stop: { at: T, endedMs: null, longLoad: true } });
    assert.deepStrictEqual([a.suspects[0].module, a.suspects[0].mark, a.suspects[0].why], ['LockMod.dll', 'Possible', 'still-moving']);
});

test('See why words for a froze run with clues, and without', () => {
    const run = { id: 'run-f', result: 'froze', label: 'Froze', dot: 'a', start: T - 240000, end: T + 51000, doing: 'starting a new game' };
    const raw = { stops: [{ at: T, sinceMovedMs: 10000, minimised: false, loading: false, endedMs: null }], end: T + 51000 };
    const clues = analyse(capture(12, { main: MAIN, holder: HOLDER }), { owner, pid: 100 });
    const m = seeWhy.forFreeze({ run, raw, view: null, clues, reports: [] });
    assert.ok(m.looked);
    assert.strictEqual(m.noClearCause, false);
    assert.deepStrictEqual(m.rows.map((r) => [r.mark, r.name]), [['Likely', 'Lock Mod'], ['Possible', 'Physics Mod'], ['Possible', 'Settings Mod']]);
    assert.deepStrictEqual(m.rows[0].saw, ["Skyrim's main task was waiting inside this mod's code"]);
    assert.strictEqual(m.rows[0].same, '12 of 12 checks of this freeze');
    assert.deepStrictEqual(m.rows[1].saw, ["The task Skyrim was waiting on was in this mod's code"]);
    assert.deepStrictEqual(m.rows[2].saw, ["On that path: this mod's code was further down Skyrim's main task"]);
    const pop = m.rows[0].popups['freeze-checks'];
    assert.match(pop.rows[0].text, /^At 12 of 12 checks, Skyrim's main task was waiting inside this mod's code\. Windows saw it waiting on a lock held by another task in Physics Mod\./);
    assert.strictEqual(pop.rows[1].label, "Mods on Skyrim's main task, innermost first");
    assert.strictEqual(pop.rows[3].text, "Skyrim's main task was in this mod's code at every check of this freeze. One freeze can't earn more than Likely.");
    assert.deepStrictEqual(pop.rows[1].chain, ['Lock Mod', 'Settings Mod']);
    assert.match(pop.technical.error, /^Wait chain: main thread \(blocked\) → critical section \(owned\) → thread \(blocked\)$/);
    assert.match(m.tryStep, /^Try disabling Lock Mod, then start a new game\.$/);
    assert.match(seeWhy.summaryText(m, { userName: 'nobody' }), /- Likely: Lock Mod \(LockMod\.dll\) · Skyrim's main task was waiting inside this mod's code · 12 of 12 checks of this freeze/);

    const none = seeWhy.forFreeze({ run, raw, view: null });
    assert.strictEqual(none.looked, false);
    assert.deepStrictEqual(none.rows, []);
});

test("other mods' freeze reports are found by time and read as text", () => {
    const run = { start: T, end: T + 60000, gamePath: 'X:\\Game\\SkyrimSE.exe' };
    fs.mkdirSync(process.env.MODREWIND_BLACKBOX_DIR, { recursive: true });
    fs.mkdirSync(process.env.MODREWIND_TULLIUS_DIR, { recursive: true });
    const put = (dir, name, at) => { const p = path.join(dir, name); fs.writeFileSync(p, `report ${name}`); fs.utimesSync(p, new Date(at), new Date(at)); };
    put(process.env.MODREWIND_BLACKBOX_DIR, 'Hang_2026-12-01_19-58-00.txt', T + 70000);
    put(process.env.MODREWIND_BLACKBOX_DIR, 'Hang_2026-11-30_10-00-00.txt', T - 86400000); // another day
    put(process.env.MODREWIND_TULLIUS_DIR, 'SkyrimDiag_Hang_20261201_195800_SkyrimDiagReport.txt', T + 30000);
    put(process.env.MODREWIND_TULLIUS_DIR, 'SkyrimDiag_Crash_20261201_195800_SkyrimDiagReport.txt', T + 30000); // a crash, not a freeze
    const found = otherReports.forRun(run);
    assert.deepStrictEqual(found.map((r) => [r.source, r.file]), [
        ['tullius', 'SkyrimDiag_Hang_20261201_195800_SkyrimDiagReport.txt'],
        ['blackbox', 'Hang_2026-12-01_19-58-00.txt'],
    ]);
    assert.strictEqual(otherReports.read(run, 'blackbox', 'Hang_2026-12-01_19-58-00.txt'), 'report Hang_2026-12-01_19-58-00.txt');
    assert.strictEqual(otherReports.read(run, 'blackbox', 'Hang_2026-11-30_10-00-00.txt'), null);
});

// ---------------------------------------------------------------- live: the real reader on the stand-in frozen game

const BUILD = path.join(__dirname, '..', 'helper', 'build', 'freeze-reader', 'Release');
const READER = path.join(__dirname, '..', 'helper', 'bin', 'modrewind-freeze-reader.exe');
const STAND_IN = path.join(BUILD, 'modrewind-freeze-stand-in.exe');
const built = fs.existsSync(READER) && fs.existsSync(STAND_IN);

function startStandIn(mode) {
    return new Promise((resolve, reject) => {
        const child = cp.spawn(STAND_IN, [mode], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
        let out = '';
        const timer = setTimeout(() => { child.kill(); reject(new Error('the stand-in never got ready')); }, 10000);
        child.stdout.on('data', (d) => { out += d; if (out.includes('ready')) { clearTimeout(timer); resolve(child); } });
        child.on('error', reject);
    });
}

test('live: the freeze reader sees the stand-in stuck inside one mod, waiting on a lock another mod holds', { skip: !built && 'npm run build:helper has not built the reader and the stand-in', timeout: 60000 }, async () => {
    const child = await startStandIn('lock');
    try {
        const run = { id: 'run-stand-in', pid: child.pid, gamePath: STAND_IN, start: Date.now() };
        const rec = await freezeClues.capture(run, { at: run.start }, { exe: READER });
        assert.strictEqual(rec.error, null);
        assert.strictEqual(rec.checks.length, freezeClues.CHECKS);
        const a = analyse(rec, { owner, pid: child.pid });
        const by = Object.fromEntries(a.suspects.map((s) => [s.module, s]));
        assert.deepStrictEqual([by['StandInLockMod.dll'].mark, by['StandInLockMod.dll'].state], ['Likely', 'blocked']);
        assert.strictEqual(by['StandInPhysicsMod.dll'].role, 'holder');
        assert.match(seeWhy.forFreeze({ run: { id: run.id, result: 'froze' }, raw: null, view: null, clues: a }).rows[0].popups['freeze-checks'].rows[0].text,
            /lock held by another task in Stand-in Physics Mod/);
        assert.deepStrictEqual(freezeClues.load(run.id).captures.length, 1);
    } finally { child.kill(); }
});

test('live: with no lock owner to name, the freeze reader looks at the busy thread', { skip: !built && 'not built', timeout: 60000 }, async () => {
    const child = await startStandIn('busy');
    try {
        const run = { id: 'run-busy', pid: child.pid, gamePath: STAND_IN, start: Date.now() };
        const rec = await freezeClues.capture(run, { at: run.start }, { exe: READER });
        assert.strictEqual(rec.error, null);
        assert.ok(rec.checks.slice(1).every((c) => c.stacks.some((s) => s.role === 'busy' && !s.error)));
        const by = Object.fromEntries(analyse(rec, { owner, pid: child.pid }).suspects.map((s) => [s.module, s]));
        assert.deepStrictEqual([by['StandInPhysicsMod.dll'].role, by['StandInPhysicsMod.dll'].mark], ['busy', 'Possible']);
        assert.strictEqual(by['StandInLockMod.dll'].role, 'lead');
    } finally { child.kill(); }
});

test('live: a reused process id is refused (the process did not start with the run)', { skip: !built && 'not built', timeout: 30000 }, async () => {
    const child = await startStandIn('spin');
    try {
        const run = { id: 'run-old', pid: child.pid, gamePath: STAND_IN, start: Date.now() - 60 * 60 * 1000 };
        const rec = await freezeClues.capture(run, { at: Date.now() }, { exe: READER });
        assert.strictEqual(rec.error, 'that process did not start with this run');
        assert.strictEqual(rec.checks.length, 0);
    } finally { child.kill(); }
});

test.after(() => { void dirs; });
