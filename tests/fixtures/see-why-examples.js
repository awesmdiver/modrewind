'use strict';
// Made-up crash evidence in the shape GET /api/crashes/:id/evidence answers (lib/evidence/index.js), for See why's
// tests and screenshots. The shapes of the mockup's Examples A, B and D with invented mods and files; no real names or
// paths.
//
//   A  Windows crash data only, fast-fail 5; Likely lead in 6 of 6 crashes like it, five Possible (one a framework,
//      one changed since the last good run), two overlays, 9 crashes that day; a known crash with a fix.
//   B  Skyrim crash report and Windows crash data; Strong lead in 3 of 3; a framework as Possible; a named record.
//   D  Windows crash data only, one crash: nothing above Possible.

const MIN = 60000;

const mod = (id, name) => ({ id, name });
const e = (place, module, kind, m, extra) => ({ place, module, offset: `0x${(place * 4099).toString(16).toUpperCase()}`, lines: 1, kind, mod: m || null, ...(extra || {}) });

function exampleA(time) {
    const weaver = mod('string-weaver-2', 'String Weaver');
    const story = mod('story-engine-11', 'Story Engine');
    const voice = mod('voice-bridge-3', 'Voice Bridge');
    const hearth = mod('hearth-actions-1', 'Hearth Actions');
    const patches = mod('engine-patches-7', 'Engine Patches');
    const steps = mod('quiet-steps-1', 'Quiet Footsteps');
    const stack = [
        e(1, 'ucrtbase.dll', 'windows'), e(2, 'SkyrimSE.exe', 'game'), e(3, 'StringWeaver.dll', 'mod', weaver),
        e(4, 'StoryEngine.dll', 'mod', story), e(5, 'VoiceBridge.dll', 'mod', voice), e(6, 'HearthActionsNative.dll', 'mod', hearth),
        e(7, 'EnginePatches.dll', 'mod', patches), e(8, 'QuietFootsteps.dll', 'mod', steps),
    ];
    const like = Array.from({ length: 6 }, (_, i) => ({ id: `crash-a${i}`, time: time - (5 - i) * 37 * MIN }));
    const sus = (s, mark, why, seenIn, extra) => ({
        mark, why, role: why === 'one-source-repeated' ? 'lead' : 'involved', module: s.module, mod: s.mod,
        sources: ['crash-data'], tightSources: ['crash-data'], places: { 'crash-data': { place: s.place, offset: s.offset } },
        seenIn, of: 6, bothSourcesIn: 0, changed: [], ...(extra || {}),
    });
    return {
        format: 1,
        crash: {
            id: 'run-a', pid: 4101, time, gameVersion: '1.6.1170.0',
            sources: [{ kind: 'crash-data', file: 'SkyrimSE.exe.4101.dmp', memory: 'partial' }, { kind: 'windows', id: 1000, time, module: 'ucrtbase.dll', offset: '0x11858', code: 'c0000409' }],
            error: { name: 'STATUS_STACK_BUFFER_OVERRUN', code: 0xC0000409, fastFail: 5, detail: 'fast-fail 5 (invalid argument)', module: 'ucrtbase.dll', offset: '0x11858', from: 'crash-data' },
            stacks: { 'crash-data': stack }, records: [], loaded: ['SkyrimSE.exe', 'GameOverlayRenderer64.dll', 'nvspcap64.dll'],
        },
        like: { count: 6, crashes: like },
        suspects: [
            sus(stack[2], 'Likely', 'one-source-repeated', 6),
            sus(stack[3], 'Possible', 'in-first-entries', 1, { changed: [{ seq: 40, time: new Date(time - 300 * MIN).toISOString(), kind: 'updated', before: { version: '0.10.0' }, after: { version: '0.11.0' } }] }),
            sus(stack[4], 'Possible', 'in-first-entries', 6),
            sus(stack[5], 'Possible', 'in-first-entries', 6),
            sus(stack[6], 'Possible', 'in-first-entries', 6, { framework: 'Broad engine function patches' }),
            sus(stack[7], 'Possible', 'in-first-entries', 2, { uncertain: 'This mod was installed, updated or removed after the run, so it may not have owned this file then.' }),
        ],
        known: { matches: [{ key: 'SampleQueueFix', line: 'A queue the game empties while another part still reads it.', link: 'https://example.invalid/SampleQueueFix', at: 'SkyrimSE.exe+0x70A2EE', how: 'address and signs', fix: 'not installed' }], playerHasIt: false },
        other: {
            overlays: [{ name: "Steam's overlay", file: 'GameOverlayRenderer64.dll' }, { name: "NVIDIA's capture", file: 'nvspcap64.dll' }],
            windows: [{ kind: 'driver-reset', time: time - 2 * MIN, minutesFromCrash: -2 }],
            crashesThatDay: 9, sameKindThatDay: 6,
        },
        full: { crashReport: null, windows: [{ kind: 'windows', id: 1000, time, module: 'ucrtbase.dll', offset: '0x11858', code: 'c0000409' }], crashData: { kind: 'crash-data', file: 'SkyrimSE.exe.4101.dmp' } },
    };
}

function exampleB(time) {
    const zones = mod('zone-encounters-4', 'Zone Encounters');
    const patches = mod('engine-patches-7', 'Engine Patches');
    const outlaws = mod('outlaws-2', 'Outlaws Expanded');
    const report = [e(1, 'SkyrimSE.exe', 'game'), e(2, 'EnginePatches.dll', 'mod', patches), e(3, 'SkyrimSE.exe', 'game'), e(4, 'ZoneEncounters.dll', 'mod', zones)];
    const dump = [e(1, 'SkyrimSE.exe', 'game'), e(2, 'ZoneEncounters.dll', 'mod', zones), e(3, 'EnginePatches.dll', 'mod', patches)];
    return {
        format: 1,
        crash: {
            id: 'run-b', pid: 4202, time, gameVersion: '1.6.1170.0',
            sources: [{ kind: 'crash-report', file: 'crash-2026-11-20-17-51-00.log', matchedBy: 'process id', loose: false }, { kind: 'crash-data', file: 'SkyrimSE.exe.4202.dmp' }],
            error: { name: 'EXCEPTION_ACCESS_VIOLATION', code: 0xC0000005, detail: null, module: 'SkyrimSE.exe', offset: '0x1D11D6', from: 'crash-report' },
            stacks: { 'crash-report': report, 'crash-data': dump },
            records: [{ where: 'RBX', type: 'TESNPC*', name: 'Bandit Chief', formId: '0xFE01A0B5', plugin: 'Outlaws.esp', mod: outlaws, text: 'Bandit Chief (Outlaws.esp)' }],
            loaded: ['SkyrimSE.exe'],
        },
        like: { count: 3, crashes: [{ id: 'b1', time: time - 94 * MIN }, { id: 'b2', time: time - 83 * MIN }, { id: 'run-b', time }] },
        suspects: [
            { mark: 'Strong', why: 'both-sources-repeated', role: 'lead', module: 'ZoneEncounters.dll', mod: zones, sources: ['crash-report', 'crash-data'], tightSources: ['crash-report', 'crash-data'],
                places: { 'crash-report': { place: 4, offset: '0x3313F' }, 'crash-data': { place: 2, offset: '0x3313F' } }, seenIn: 3, of: 3, bothSourcesIn: 3, changed: [] },
            { mark: 'Possible', why: 'in-first-entries', role: 'involved', module: 'EnginePatches.dll', mod: patches, framework: 'Broad engine function patches', sources: ['crash-report', 'crash-data'],
                places: { 'crash-report': { place: 2, offset: '0xF0E05' }, 'crash-data': { place: 3, offset: '0xF0E05' } }, seenIn: 3, of: 3, changed: [] },
        ],
        known: { matches: [], playerHasIt: true },
        other: { overlays: [], windows: [], crashesThatDay: 3, sameKindThatDay: 3 },
        full: { crashReport: { file: 'crash-2026-11-20-17-51-00.log', size: 4000 }, windows: [], crashData: { kind: 'crash-data', file: 'SkyrimSE.exe.4202.dmp' } },
    };
}

function exampleD(time) {
    const steps = mod('quiet-steps-1', 'Quiet Footsteps');
    const stack = [e(1, 'SkyrimSE.exe', 'game'), e(2, 'QuietFootsteps.dll', 'mod', steps)];
    return {
        format: 1,
        crash: {
            id: 'run-d', pid: 4303, time, gameVersion: '1.6.1170.0',
            sources: [{ kind: 'crash-data', file: 'SkyrimSE.exe.4303.dmp' }],
            error: { name: 'EXCEPTION_ACCESS_VIOLATION', code: 0xC0000005, module: 'SkyrimSE.exe', offset: '0x2A0B1', from: 'crash-data' },
            stacks: { 'crash-data': stack }, records: [], loaded: [],
        },
        like: { count: 1, crashes: [{ id: 'run-d', time }] },
        suspects: [{ mark: 'Possible', why: 'one-crash', role: 'lead', module: 'QuietFootsteps.dll', mod: steps, sources: ['crash-data'], tightSources: ['crash-data'],
            places: { 'crash-data': { place: 2, offset: '0x1001' } }, seenIn: 1, of: 1, bothSourcesIn: 0, changed: [] }],
        known: { matches: [], playerHasIt: false },
        other: { overlays: [], windows: [], crashesThatDay: 1, sameKindThatDay: 1 },
        full: { crashReport: null, windows: [], crashData: { kind: 'crash-data', file: 'SkyrimSE.exe.4303.dmp' } },
    };
}

// Example E: a crash with invented mods. Skyrim crash report only, one
// crash: eight mods all Possible (crash places 2, 4, 6, 8, 9, 10, 11, 12; one a framework, one changed), six named
// records (one a line of dialogue with no name), four programs loaded, 3 crashes today.
function exampleE(time) {
    const m = [
        ['papyrus-tools-1', 'Script Toolkit', 'ScriptToolkit.dll', 2, { framework: 'Script functions other mods call' }],
        ['wound-engine-2', 'Wound Engine', 'WoundEngine.dll', 4],
        ['free-move-3', 'Free Movement', 'FreeMovement.dll', 6, { changed: [{ seq: 41, time: new Date(time - 90 * MIN).toISOString(), kind: 'updated', before: { version: '2.2.6' }, after: { version: '2.2.8' } }] }],
        ['menu-fixes-4', 'Menu Fixes', 'MenuFixes.dll', 8],
        ['cloth-sim-5', 'Cloth Sim', 'ClothSim.dll', 9],
        ['live-tweaks-6', 'Live Tweaks', 'LiveTweaks.dll', 10],
        ['quiet-steps-1', 'Quiet Footsteps', 'QuietFootsteps.dll', 11],
        ['hearth-actions-1', 'Hearth Actions', 'HearthActionsNative.dll', 12],
    ];
    const stack = [];
    for (let p = 1; p <= 12; p++) {
        const x = m.find((r) => r[3] === p);
        stack.push(x ? e(p, x[2], 'mod', mod(x[0], x[1])) : e(p, 'SkyrimSE.exe', 'game'));
    }
    const rec = (where, type, name, formId, plugin) => ({ where, type, name, formId, plugin, mod: null, text: name ? `${name} (${plugin})` : plugin });
    return {
        format: 1,
        crash: {
            id: 'run-e', pid: 4404, time, gameVersion: '1.6.1170.0',
            sources: [{ kind: 'crash-report', file: 'crash-2026-11-20-23-10-00.log', matchedBy: 'process id', loose: false }],
            error: { name: 'EXCEPTION_ACCESS_VIOLATION', code: 0xC0000005, detail: null, module: 'SkyrimSE.exe', offset: '0x2B1C40', from: 'crash-report' },
            stacks: { 'crash-report': stack },
            records: [
                rec('RCX', 'Character*', 'Road Brawler', '0x0003A1F2', 'Skyrim.esm'),
                rec('RDX', 'TESNPC*', 'Velka', '0x05000D62', 'VelkaFollower.esp'),
                rec('R8', 'SpellItem*', 'Storm Cloak Drain', '0x05001A07', 'VelkaFollower.esp'),
                rec('R9', 'EffectSetting*', 'Sparks', '0x08000812', 'MoreMagic.esp'),
                rec('R10', 'BGSImpactDataSet*', 'Hit', '0x0A0011F0', 'Giant Steps.esp'),
                rec('R11', 'TESTopicInfo*', null, '0x0B000C41', 'Calm Words - Add-on.esp'),
            ],
            loaded: ['SkyrimSE.exe'],
        },
        like: { count: 1, crashes: [{ id: 'run-e', time }] },
        suspects: m.map(([id, name, file, place, extra], i) => ({
            mark: 'Possible', why: i === 0 ? 'one-crash' : 'in-first-entries', role: i === 1 ? 'lead' : 'involved', module: file, mod: mod(id, name),
            sources: ['crash-report'], tightSources: ['crash-report'], places: { 'crash-report': { place, offset: `0x${(place * 4099).toString(16).toUpperCase()}` } },
            seenIn: 1, of: 1, bothSourcesIn: 0, changed: [], ...(extra || {}),
        })),
        known: { matches: [], playerHasIt: false },
        other: {
            overlays: [{ name: "Steam's overlay", file: 'GameOverlayRenderer64.dll' }, { name: 'OBS Studio', file: 'graphics-hook64.dll' },
                { name: "NVIDIA's capture", file: 'nvspcap64.dll' }, { name: "NVIDIA's telemetry", file: 'NvTelemetry64.dll' }],
            windows: [], crashesThatDay: 3, sameKindThatDay: 1,
        },
        full: { crashReport: { file: 'crash-2026-11-20-23-10-00.log', size: 5000 }, windows: [], crashData: null },
    };
}

// Example C: a freeze (lib/freeze-clues). A capture of 12 checks: the main thread blocked inside Quick Hands, on a lock
// held by a thread inside Cloth Physics, with Live Settings further down the main thread. owner() maps the files.
const C_MODS = { 'quickhands.dll': mod('quick-hands-501', 'Quick Hands'), 'clothphysics.dll': mod('cloth-physics-502', 'Cloth Physics'), 'livesettings.dll': mod('live-settings-503', 'Live Settings') };
function exampleCOwner(file) {
    const m = C_MODS[String(file).toLowerCase()];
    return m ? { file, mod: m } : { file, mod: null, notFromMod: true };
}
function exampleCCapture(stopAt) {
    const fr = (module, offset) => ({ module, offset });
    const main = [fr('ntdll.dll', '0x16A054'), fr('ntdll.dll', '0x1A61D'), fr('QuickHands.dll', '0x3D568'), fr('SkyrimSE.exe', '0x5E1F20'), fr('LiveSettings.dll', '0x2193F'), fr('SkyrimSE.exe', '0x5B2A10')];
    const holder = [fr('ntdll.dll', '0x166A64'), fr('KERNELBASE.dll', '0x8CCC1'), fr('ClothPhysics.dll', '0x4274E'), fr('KERNEL32.DLL', '0x2DDA7')];
    const checks = [];
    for (let i = 0; i < 12; i++) {
        checks.push({ i, t: stopAt + 12000 + i * 1000, ms: 200, cycles: [], modules: [],
            mainChain: { ok: true, cycle: false, nodes: [{ type: 'thread', status: 'blocked', pid: 1002, tid: 1 }, { type: 'criticalSection', status: 'owned' }, { type: 'thread', status: 'blocked', pid: 1002, tid: 2 }] },
            stacks: [{ tid: 1, role: 'main', walk: main, scan: [] }, { tid: 2, role: 'inChain', walk: holder, scan: [] }] });
    }
    return { stopAt, startedAt: stopAt + 12000, checks, end: { checks: 12 }, error: null };
}

module.exports = { exampleA, exampleB, exampleD, exampleE, exampleCCapture, exampleCOwner };
