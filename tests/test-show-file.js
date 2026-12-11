'use strict';
// Showing a file (lib/show-file.js): what each answer from ModRewind.exe --show-file leads to. The window itself is
// Windows' business and is checked by looking at it, not here.

const test = require('node:test');
const assert = require('node:assert');
const showFile = require('../lib/show-file');

delete process.env.MODREWIND_NO_EXPLORER;
const FILE = "F:\\a folder\\O'Brien & co.zip";

async function run(code, exe = 'ModRewind.exe') {
    const asked = [];
    const opened = [];
    const answer = await showFile.show(FILE, { exe, ask: async (e, args) => { asked.push([e, ...args]); return code; }, open: (f) => opened.push(f) });
    return { answer, asked, opened };
}

test('in front: nothing more to say, and the path is an argument of its own', async () => {
    const r = await run(10);
    assert.deepStrictEqual(r.answer, { inFront: true });
    assert.deepStrictEqual(r.asked, [['ModRewind.exe', '--show-file', FILE]]);
    assert.deepStrictEqual(r.opened, []);
});

test('opened but kept behind: the path for the page, and no second window', async () => {
    const r = await run(12);
    assert.deepStrictEqual(r.answer, { inFront: false, path: FILE });
    assert.deepStrictEqual(r.opened, []);
});

test('could not be done, an older program (0), or none at all: Explorer the plain way, and the path', async () => {
    for (const r of [await run(11), await run(null), await run(0), await run(10, null)]) {
        assert.deepStrictEqual(r.answer, { inFront: false, path: FILE });
        assert.deepStrictEqual(r.opened, [FILE]);
    }
});

test('a program that is not there is an answer, not an error', async () => {
    const opened = [];
    const answer = await showFile.show(FILE, { exe: 'F:\\no such folder\\ModRewind.exe', open: (f) => opened.push(f) });
    assert.deepStrictEqual(answer, { inFront: false, path: FILE });
    assert.deepStrictEqual(opened, [FILE]);
});
