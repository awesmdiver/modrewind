'use strict';
// Required first by every test: points every folder ModRewind reads or writes at a fresh scratch folder under
// MODREWIND_TEST_DIR (else a modrewind-tests folder in the system temp folder), before any app module loads. No test ever reads the
// real Vortex history, the real runs folder, the real crash folders or the Windows log.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { story } = require('./fixtures/story');

const base = process.env.MODREWIND_TEST_DIR || path.join(os.tmpdir(), 'modrewind-tests');
const root = path.join(base, 'app-tests', `${process.pid}-${Date.now()}`);
fs.mkdirSync(root, { recursive: true });

const dirs = {
    root,
    data: path.join(root, 'data'),
    runs: path.join(root, 'runs'),
    crashReports: path.join(root, 'skse'),
    crashDumps: path.join(root, 'CrashDumps'),
    events: path.join(root, 'events.json'),
};
for (const d of [dirs.data, dirs.runs, dirs.crashReports, dirs.crashDumps]) fs.mkdirSync(d, { recursive: true });

process.env.MODREWIND_DATA_DIR = dirs.data;
process.env.MODREWIND_RUNS_DIR = dirs.runs;
process.env.MODREWIND_CRASH_REPORT_DIR = dirs.crashReports;
process.env.MODREWIND_CRASHDUMPS_DIR = dirs.crashDumps;
process.env.MODREWIND_EVENTS_FILE = dirs.events;
process.env.MODREWIND_DOCUMENTS = root;
process.env.MODREWIND_NO_BROWSER = '1';
process.env.MODREWIND_QUIET = '1';
process.env.MODREWIND_ALIVE_PIDS = '';
process.env.MODREWIND_NO_DEPLOYMENT_SNAPSHOTS = '1'; // the app's background copy of Vortex's deployment record
process.env.MODREWIND_NO_FREEZE_CLUES = '1'; // never look at a real process; tests/test-freeze-clues.js calls capture() itself
process.env.MODREWIND_NO_FREEZE_NOTICE = '1'; // never put a window on the screen; tests/test-stuck-load.js and test-crash-notice.js call their parts themselves
process.env.MODREWIND_NO_PC_WATCH = '1'; // never start the busy-programs helper; tests/test-stutters.js calls its parts itself
process.env.MODREWIND_BLACKBOX_DIR = path.join(root, 'BlackBox');
process.env.MODREWIND_TULLIUS_DIR = path.join(root, 'Tullius Ctd Logs');
process.env.MODREWIND_NO_WINDOWS_EVENTS = process.env.MODREWIND_NO_WINDOWS_EVENTS || '1';
process.env.MODREWIND_NO_REGISTRY = '1'; // never this PC's crash data settings; tests/test-windows-dumps.js uses stand-ins
process.env.MODREWIND_VORTEX_RUNNING = process.env.MODREWIND_VORTEX_RUNNING || '0'; // no test reads the real process list: Vortex counts as closed
process.env.MODREWIND_VORTEX_DATA = path.join(root, 'no-vortex'); // never this PC's Vortex
process.env.MODREWIND_BRIDGE_URL = 'http://127.0.0.1:1'; // nothing listens there: "the Bridge is not running" unless a test starts a stand-in

// Writes the story's run files, crash data and Windows events into the scratch folders. Returns the story.
function writeStory(s = story()) {
    for (const r of s.runs) fs.writeFileSync(path.join(dirs.runs, r.name), r.text);
    for (const d of s.dumps) {
        const f = path.join(dirs.crashDumps, d.name);
        fs.writeFileSync(f, 'stand-in');
        fs.utimesSync(f, new Date(d.time), new Date(d.time));
    }
    fs.writeFileSync(dirs.events, JSON.stringify(s.events));
    return s;
}

module.exports = { dirs, writeStory, story };
