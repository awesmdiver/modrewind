'use strict';
// Where things are on this PC, found the way Windows reports them (never a typed path):
//   Documents   [Environment]::GetFolderPath('MyDocuments'): follows a moved or OneDrive Documents folder (the same call
//               the hang watchdog's watch-launch.ps1 uses). Asked once, then remembered. The refresh asks without
//               holding the server up (findDocuments); documentsFolder() asks and waits only if that has not happened.
//   CrashDumps  %LOCALAPPDATA%\CrashDumps, where Windows may keep a crash's data.
// Every one can be pointed elsewhere for tests and the stand-in screenshot (MODREWIND_DOCUMENTS, MODREWIND_RUNS_DIR,
// MODREWIND_CRASH_REPORT_DIR, MODREWIND_CRASHDUMPS_DIR), so a test never reads the real folders.

const path = require('path');
const os = require('os');
const runHidden = require('./run-hidden');
const { dataPath } = require('./data-dir');

// The folder names Skyrim itself uses under My Games (SE and AE share the first).
const GAME_FOLDERS = ['Skyrim Special Edition', 'Skyrim Special Edition GOG', 'Skyrim VR'];

const DOCUMENTS_SCRIPT = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Environment]::GetFolderPath('MyDocuments')";
const fallbackDocuments = () => path.join(os.homedir(), 'Documents');

let documentsCache = null;
let finding = null;
async function findDocuments() {
    if (process.env.MODREWIND_DOCUMENTS || documentsCache) return;
    if (!finding) {
        finding = runHidden.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', DOCUMENTS_SCRIPT], { encoding: 'utf8', timeout: 15000 })
            .then((r) => { if (!documentsCache) documentsCache = (r.ok && r.stdout.trim()) || fallbackDocuments(); })
            .finally(() => { finding = null; });
    }
    await finding;
}

function documentsFolder() {
    if (process.env.MODREWIND_DOCUMENTS) return process.env.MODREWIND_DOCUMENTS;
    if (documentsCache) return documentsCache;
    try {
        const out = runHidden.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', DOCUMENTS_SCRIPT], { encoding: 'utf8', timeout: 15000 });
        const p = String(out || '').trim();
        if (p) documentsCache = p;
    } catch { /* fall back below */ }
    if (!documentsCache) documentsCache = fallbackDocuments();
    return documentsCache;
}

// Plugins built on CommonLibSSE-NG 3.7.0 (the game plugin's first build among them) name their folder from a game
// address that reads "Skyrim.INI" on AE 1.6.1170, so they write to My Games\Skyrim.INI. Read there too, after the real
// folders, so runs and crash reports already written there still show (TECHNICAL.md, "Where the files go").
const MISNAMED_FOLDER = 'Skyrim.INI';

function myGamesFolders() {
    return [...GAME_FOLDERS, MISNAMED_FOLDER].map((g) => path.join(documentsFolder(), 'My Games', g));
}

// Where the ModRewind SKSE plugin writes its run files (skse/TECHNICAL.md, "Where the files go").
function runsFolders() {
    if (process.env.MODREWIND_RUNS_DIR) return [process.env.MODREWIND_RUNS_DIR];
    const games = myGamesFolders();
    // ModRewind's own folder first: where the plugin writes once the installed app has told it to (lib/storage.js).
    return [dataPath('runs'), ...games.map((g) => path.join(g, 'ModRewind', 'runs')), ...games.map((g) => path.join(g, OLD_APP_FOLDER, 'runs'))];
}

// The game plugin's folder under My Games before the rename to ModRewind (2026-12-03). Runs are not copied anywhere:
// the page shows what the run files say, so the runs the old plugin wrote stay readable from where they are, after
// the new folders (a missing folder reads as no runs). Nothing is ever moved out of My Games.
const OLD_APP_FOLDER = 'ModMender';

// Where Skyrim's crash report mods write their reports: Crash Logger SSE in the SKSE folder, Trainwreck in SKSE\Crashlogs.
function crashReportFolders() {
    if (process.env.MODREWIND_CRASH_REPORT_DIR) return [process.env.MODREWIND_CRASH_REPORT_DIR];
    const out = [];
    for (const g of myGamesFolders()) out.push(path.join(g, 'SKSE'), path.join(g, 'SKSE', 'Crashlogs'));
    return out;
}

function crashDumpsFolder() {
    if (process.env.MODREWIND_CRASHDUMPS_DIR) return process.env.MODREWIND_CRASHDUMPS_DIR;
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(local, 'CrashDumps');
}

module.exports = { findDocuments, documentsFolder, myGamesFolders, runsFolders, crashReportFolders, crashDumpsFolder, GAME_FOLDERS, MISNAMED_FOLDER };
