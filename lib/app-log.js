'use strict';
// ModRewind's own log: the lines the server already prints, also kept in its data folder (logs\modrewind.log) so Send
// logs can include them. Two files at most, so it never grows without end; a line repeating every few seconds is
// counted, not written again. Writing it is never a reason for anything else to fail.

const fs = require('fs');
const path = require('path');
const { dataPath } = require('./data-dir');

const MAX_BYTES = 512 * 1024; // then the file becomes modrewind.log.1 and a new one starts

const logFile = () => dataPath('logs', 'modrewind.log');

let last = null; // { file, line, repeats }

const repeatWords = (n) => `    (the line above repeated ${n} more ${n === 1 ? 'time' : 'times'})\n`;

function append(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, `${file}.1`); } catch { /* no file yet */ }
    fs.appendFileSync(file, text);
}

function write(line, now = Date.now()) {
    try {
        const file = logFile();
        const text = require('./ai-report').cleanKeys(String(line)); // no key is ever written to disk
        if (last && last.file === file && last.line === text) { last.repeats++; return; }
        const before = last && last.file === file && last.repeats ? repeatWords(last.repeats) : '';
        last = { file, line: text, repeats: 0 };
        append(file, `${before}${new Date(now).toISOString()} ${text}\n`);
    } catch { /* a log that can't be written is left unwritten */ }
}

// The whole log, older file first.
function read() {
    const file = logFile();
    let out = '';
    for (const f of [`${file}.1`, file]) {
        try { out += fs.readFileSync(f, 'utf8'); } catch { /* not there */ }
    }
    if (last && last.file === file && last.repeats) out += repeatWords(last.repeats);
    return out;
}

module.exports = { write, read, logFile, MAX_BYTES };
