'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const crashReport = require('../lib/evidence/crash-report');
const crashFacts = require('../lib/evidence/crash-facts');
const crashLine = require('../lib/crash-line');
const kinds = require('../lib/evidence/module-kinds');

// Made up, in Trainwreck 1.4.0's layout. Never a copy of anyone's report.
const REPORT = [
    'SkyrimSE v1.6.1170',
    'trainwreck v1.4.0',
    '',
    'Unhandled exception "EXCEPTION_ACCESS_VIOLATION" at 0x7FF700A0D789 SkyrimSE.exe+0A0D789',
    '',
    'SYSTEM SPECS:',
    '    OS: Microsoft Windows 11 Pro 24H2',
    '    CPU: Example CPU            ',
    '    GPU #1: Example GPU',
    '    RAM: 12.50 GiB/31.90 GiB',
    '    PAGE FILE: 20.00 GiB/40.00 GiB',
    '',
    'PROBABLE CALL STACK:',
    '    [0 ] 0x7FF700A0D789          SkyrimSE.exe+0A0D789',
    '        movups xmm0,[rax+r10]',
    '    [1 ] 0x7FF800012345   Example Mod.dll+0012345 Example::Hooks::thunk',
    '        [D:\\build\\example\\src\\Hooks.cpp:91]',
    '        mov r14,rax',
    '    [2 ] 0x7FF800099999     usvfs_x64.dll+0009999 ?hook_Thing@usvfs@@YAHPEB_W@Z',
    '        mov edi,eax',
    '    [10] 0x000012345678',
    '',
    'REGISTERS:',
    '    RAX 0x0                (size_t)',
    '    R8  0x1D203CDB600      (void*)',
    '    RDX 0x27811AC5A80      (TESNPC*)',
    '',
    'STACK:',
    '    [RSP+0   ] 0x2781166E680      (void*)',
    '    [RSP+8   ] 0x7FF849DA2BF2     (void* -> Other.dll+0082BF2)',
    '        mov r11,[9211Eh]',
    '',
    'MODULES:',
    '    Example Mod.dll',
    '        Address: 0x7FF800000000',
    '        SHA: 00AA11BB',
    '        Version: v1.2.0',
    '    SkyrimSE.exe',
    '        Address: 0x7FF700000000',
    '        SHA: 22CC33DD',
    '',
    'SCRIPT EXTENDER PLUGINS:',
    '    Example Mod.dll   v1.2.0',
    '    NoVersion.dll     ',
    '    trainwreck.dll    v1.4.0',
    '',
].join('\r\n');

test('Trainwreck: the error, call stack, registers, modules and SKSE plugins come out in Crash Logger\'s shape', () => {
    const r = crashReport.parse(REPORT);
    assert.strictEqual(r.readable, true);
    assert.strictEqual(r.logger, 'Trainwreck 1.4.0');
    assert.strictEqual(r.gameVersion, '1.6.1170');
    assert.deepStrictEqual(r.error, { name: 'EXCEPTION_ACCESS_VIOLATION', address: '0x7FF700A0D789', module: 'SkyrimSE.exe', offset: '0xA0D789', detail: null });
    assert.deepStrictEqual(r.frames.map((f) => [f.index, f.how, f.module, f.offset, f.fn]), [
        [0, 'stack', 'SkyrimSE.exe', '0xA0D789', null],
        [1, 'stack', 'Example Mod.dll', '0x12345', 'Example::Hooks::thunk'],
        [2, 'stack', 'usvfs_x64.dll', '0x9999', null], // a decorated name is left out
        [10, 'stack', null, null, null],
    ]);
    assert.strictEqual(r.registers.RAX.value, '0x0');
    assert.strictEqual(r.registers.R8.value, '0x1D203CDB600');
    assert.strictEqual(r.registers.RDX.object.type, 'TESNPC');
    assert.deepStrictEqual(r.modules, [{ name: 'Example Mod.dll', base: '0x7FF800000000' }, { name: 'SkyrimSE.exe', base: '0x7FF700000000' }]);
    assert.deepStrictEqual(r.sksePlugins, [
        { name: 'Example Mod.dll', version: '1.2.0' }, { name: 'NoVersion.dll', version: null }, { name: 'trainwreck.dll', version: '1.4.0' },
    ]);
    assert.deepStrictEqual(r.memory, { pcUsedGB: 12.5, pcTotalGB: 31.9 });
    // Not in a Trainwreck report.
    assert.deepStrictEqual([r.crashTime, r.processId, r.plugins, r.objects], [null, null, [], []]);
});

test('Trainwreck: an exception line with no module, and a report cut off before its stack', () => {
    const noModule = crashReport.parse(REPORT.replace(' SkyrimSE.exe+0A0D789\r\n', '\r\n'));
    assert.deepStrictEqual([noModule.readable, noModule.error.module, noModule.error.offset], [true, null, null]);
    const cut = REPORT.slice(0, REPORT.indexOf('PROBABLE'));
    assert.strictEqual(crashReport.parse(cut).readable, false);
    assert.strictEqual(crashReport.loggerOf(cut), 'Trainwreck');
});

test('Trainwreck: the crash\'s facts name the first mod, and the line says Trainwreck, matched by time', () => {
    const owner = (m) => (m === 'Example Mod.dll' ? { mod: { id: 'ex', name: 'Example Mod' } } : { mod: null, notFromMod: true });
    const facts = crashFacts.build({ id: 'c1', time: Date.now(), report: { parsed: crashReport.parse(REPORT), file: 'crash-x.log', matchedBy: 'time' }, owner });
    assert.strictEqual(facts.lead.module, 'Example Mod.dll');
    assert.strictEqual(facts.lead.ownCode, false); // matched by time only: never raised by itself
    assert.deepStrictEqual(facts.loaded, ['Example Mod.dll', 'SkyrimSE.exe']);
    assert.deepStrictEqual(crashLine.sourceWords(facts.sources), { source: 'Trainwreck', matchedByTime: true });
    assert.strictEqual(kinds.kindOf('Trainwreck.dll'), 'framework');
});
