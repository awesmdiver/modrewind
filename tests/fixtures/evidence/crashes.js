'use strict';
// Made-up crash evidence for the unit tests: Crash Logger style crash reports, dump reader answers and a Vortex
// deployment record, with invented mods (Alpha Hooks, Beta Tweaks, Gamma Core, Sample Plugin). No real names or paths.

const GAME = 'C:\\Games\\Skyrim';
const DATA = `${GAME}\\Data`;

// A Crash Logger SSE crash report. frames: [[how 'P'|'S', module, offset hex without 0x]], objects: [[where, text]]
function report({ pid, time = '2026-11-20 18:30:00', error = 'EXCEPTION_ACCESS_VIOLATION', at = null, frames, objects = [], registers = {} }) {
    const lines = [
        `CRASH TIME: ${time}`,
        'Skyrim SSE v1.6.1170',
        'CrashLoggerSSE v1-27-0-0 Oct 25 2026 06:20:14',
        '',
        `Unhandled exception "${error}" at 0x7FF700001000${at ? ` ${at}` : ''}`,
        'Exception Flags: 0x00000000',
        'Access Violation: Tried to read memory at 0x000000000028',
        '',
        'POSSIBLE RELEVANT OBJECTS:',
        ...objects.map(([w, t]) => `\t${w}: ${t}`),
        '',
        'PROCESS INFO:',
        `\tProcess ID: ${pid}`,
        '\tCrash Thread ID: 4242',
        '\tProcess Uptime: 00:03:00 (180000ms)',
        '',
        'CALL STACK ([P]robable / [S]tack scan):',
        ...frames.map(([how, mod, off], i) => `\t[${String(i).padStart(2)}][${how}] 0x7FF7000${String(i).padStart(5, '0')}      ${mod}+${off}\tnop`),
        '',
        'REGISTERS:',
        ...Object.entries(registers).map(([r, v]) => `\t${r.padEnd(4)}${v}      (size_t) [0]`),
        '',
        'MODULES:',
        '\tSkyrimSE.exe                                     0x7FF7BE390000',
        '\tAlphaHooks.dll                                   0x7FFA10000000',
        '\tGameOverlayRenderer64.dll                        0x7FFA20000000',
        '',
        'PLUGINS:',
        '\t[ 0]     Skyrim.esm',
        '\t[FE:001] Sample.esp',
        '',
    ];
    return lines.join('\n');
}

// The dump reader's answer (helper/dump-reader) for one crash. walk: [[module, offset hex]]
function dump({ pid, code = '0xC0000005', codeName = 'EXCEPTION_ACCESS_VIOLATION', fastFail, walk, registers = {} }) {
    const at = walk[0];
    return {
        format: 1, ok: true, dumpTime: 1795000000, memory: 'partial', processId: pid,
        exception: { code, codeName, threadId: 4242, at: { address: '0x1', module: at[0], offset: `0x${at[1]}` }, params: [], ...(fastFail !== undefined ? { fastFail } : {}) },
        registers: { RAX: '0x0', ...registers },
        modules: [
            { name: 'SkyrimSE.exe', path: `${GAME}\\SkyrimSE.exe`, base: '0x7FF7BE390000', size: 1, timestamp: 1, version: '1.6.1170.0' },
            { name: 'ucrtbase.dll', path: 'C:\\Windows\\System32\\ucrtbase.dll', base: '0x7FFB85020000', size: 1, timestamp: 1, version: '10.0.1' },
            { name: 'AlphaHooks.dll', path: `${DATA}\\SKSE\\Plugins\\AlphaHooks.dll`, base: '0x7FFA10000000', size: 1, timestamp: 1, version: null },
            { name: 'BetaTweaks.dll', path: `${DATA}\\SKSE\\Plugins\\BetaTweaks.dll`, base: '0x7FFA11000000', size: 1, timestamp: 1, version: null },
            { name: 'nvspcap64.dll', path: 'C:\\Program Files\\NVIDIA Corporation\\nvspcap64.dll', base: '0x7FFA30000000', size: 1, timestamp: 1, version: null },
        ],
        walk: walk.map(([m, o]) => ({ address: '0x1', module: m, offset: `0x${o}` })),
        scan: [],
        codeFromDisk: 0,
    };
}

// A Vortex deployment record, indented the way Vortex writes it.
function deployment({ time, files }) {
    return JSON.stringify({
        instance: 'test-instance', version: 1, deploymentMethod: 'hardlink_activator', gameId: 'skyrimse', deploymentTime: time,
        stagingPath: 'C:\\Mods\\skyrimse', targetPath: DATA,
        files: files.map(([relPath, source]) => ({ relPath, source, target: '', time: 1700000000000 })),
    }, null, 2);
}

const DEPLOY_1 = [
    ['SKSE\\Plugins\\AlphaHooks.dll', 'alpha-hooks-1.0'],
    ['SKSE\\Plugins\\AlphaHooks.ini', 'alpha-hooks-1.0'],
    ['SKSE\\Plugins\\BetaTweaks.dll', 'beta-tweaks-2.0'],
    ['SKSE\\Plugins\\GammaCore.dll', 'gamma-core-0.5'],
    ['SKSE\\Plugins\\EngineFixes.dll', 'engine-fixes-7'],
    ['Sample.esp', 'sample-plugin-1'],
    ['textures\\sample\\rock.dds', 'sample-plugin-1'],
];
const DEPLOY_2 = DEPLOY_1.map(([rel, src]) => [rel, src === 'beta-tweaks-2.0' ? 'beta-tweaks-2.1' : src]);

module.exports = { report, dump, deployment, DEPLOY_1, DEPLOY_2, GAME, DATA };
