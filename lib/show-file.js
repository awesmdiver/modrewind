'use strict';
// The one way ModRewind shows a person a file: its folder opens with the file selected, in front of the browser
// (Show the plugin, Show the Bridge, the report to send). Our server is a background program, which Windows does not
// let put a window in front, so the work is ModRewind.exe --show-file (helper/tray/show.cpp). It answers whether the
// window got there; when it did not, the page says where the file is.
// MODREWIND_NO_EXPLORER: tests, no window at all. MODREWIND_SHOW_EXE: another program to ask.

const fs = require('fs');
const path = require('path');
const runHidden = require('./run-hidden');
const { safeForExplorer } = require('./safe-input');

// helper/tray/show.h
const IN_FRONT = 10;
const BEHIND = 12;
const TIMEOUT_MS = 15000;

// The installed copy has the program beside server.js; run from the source, it is where the helpers are built.
function programPath() {
    if (process.env.MODREWIND_SHOW_EXE) return process.env.MODREWIND_SHOW_EXE;
    const root = path.join(__dirname, '..');
    return [path.join(root, 'ModRewind.exe'), path.join(root, 'helper', 'bin', 'ModRewind.exe')].find((p) => fs.existsSync(p)) || null;
}

// -> the program's exit code, or null when it could not be run or did not answer in time.
function run(exe, args) {
    return new Promise((resolve) => {
        let child;
        try {
            child = runHidden.spawn(exe, args, { visible: 'opens Explorer on a file, in front', timeout: TIMEOUT_MS });
        } catch { resolve(null); return; }
        child.on('error', () => resolve(null));
        child.on('exit', (code) => resolve(code));
    });
}

// Explorer asked the plain way: the folder opens, maybe only on the taskbar.
function plain(file) {
    // explorer wants /select,"path" with the quotes around the path only.
    const child = runHidden.spawn('explorer.exe', [`/select,"${file}"`], { visible: 'opens Explorer on a file', windowsVerbatimArguments: true, detached: true, stdio: 'ignore' });
    child.on('error', () => { /* no Explorer: the page says where the file is */ });
    child.unref();
}

// -> { inFront, path }. path is only given when the person has to find the file themselves.
async function show(file, { ask = run, open = plain, exe = programPath() } = {}) {
    if (process.env.MODREWIND_NO_EXPLORER) return { inFront: true };
    const code = exe ? await ask(exe, ['--show-file', file]) : null;
    if (code === IN_FRONT) return { inFront: true };
    if (code !== BEHIND && safeForExplorer(file)) open(file);
    return { inFront: false, path: file };
}

// The window whose title holds this text, brought to the front (ModRewind's own page, marked: lib/page-open.js).
// -> true only when it really is in front.
async function front(title, { ask = run, exe = programPath() } = {}) {
    if (process.env.MODREWIND_NO_EXPLORER || !exe) return false;
    return await ask(exe, ['--front-title', title]) === IN_FRONT;
}

module.exports = { show, front, programPath };
