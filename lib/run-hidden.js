'use strict';
// The one way ModRewind starts a program for its own work, ported from ModPacer's lib/run-hidden.js: hidden by default
// (no console window flashing up), and a call that must show a window has to say why. ModPacer's per-name log line is
// left out: ModRewind has no update log yet.

const cp = require('child_process');

function withDefaults(opts, defaultStdio) {
    const { visible, ...rest } = opts || {};
    if (visible !== undefined && (typeof visible !== 'string' || !visible.trim())) throw new Error('A program that shows a window must say why: visible: "the reason".');
    const out = { ...rest };
    if (out.stdio === undefined) out.stdio = defaultStdio;
    out.windowsHide = !visible;
    return out;
}

function spawn(exe, args, opts) { return cp.spawn(exe, args || [], withDefaults(opts, 'ignore')); }
function execFileSync(exe, args, opts) { return cp.execFileSync(exe, args || [], withDefaults(opts, ['ignore', 'pipe', 'ignore'])); }
// onStdout: also hear the output as it arrives.
function execFile(exe, args, opts) {
    const { onStdout, ...rest } = opts || {};
    return new Promise((resolve) => {
        const child = cp.execFile(exe, args || [], withDefaults(rest, undefined), (err, stdout) => resolve({ ok: !err, stdout: String(stdout || '') }));
        if (onStdout && child.stdout) child.stdout.on('data', (d) => onStdout(String(d)));
    });
}

// A program that is not ended when ModRewind ends (Node ends an ordinary child with it), for one that must finish what
// it is doing: the freeze reader, which pauses game threads. It must set its own deadline. Answers like execFile.
function execOutliving(exe, args, { timeout, onStdout } = {}) {
    return new Promise((resolve) => {
        let stdout = '';
        const done = (ok) => resolve({ ok, stdout });
        try {
            const child = spawn(exe, args, { detached: true, stdio: ['ignore', 'pipe', 'ignore'], timeout });
            child.stdout.setEncoding('utf8');
            child.stdout.on('data', (d) => { stdout += d; if (onStdout) onStdout(d); });
            child.on('error', () => done(false));
            child.on('close', (code) => done(code === 0));
        } catch { done(false); }
    });
}

module.exports = { spawn, execFileSync, execFile, execOutliving };
