'use strict';
// The crash records Windows and Skyrim leave behind, read only, matched to a run by process id and time:
//   crash-report        Skyrim's crash report (Crash Logger SSE / Trainwreck: crash-*.log in the SKSE folders). Crash
//                       Logger writes the process id and the crash time inside, and those are used; a report without
//                       an id (Trainwreck) is matched by time alone, from the run's start to the next run's.
//   windows-crash-data  SkyrimSE.exe.<pid>.dmp in %LOCALAPPDATA%\CrashDumps or the folder Windows' settings name
//                       (lib/windows-dumps.js), which Windows may or may not have written.
//   windows-crash-event Windows' Application log, event 1000 ("Application Error"), with the process id.
//   windows-hang-event  Windows' Application log, event 1002 ("Application Hang"): the game stopped responding and was
//                       closed. Kept as a raw signal; it does not by itself make a label (see lib/run-result.js).
// Nothing here decides a result; lib/run-result.js does. Item 4 (crash evidence) reads the contents of these records.
//
// MODREWIND_EVENTS_FILE (a JSON array of the same shape) replaces the Windows log for tests and the screenshot, and
// MODREWIND_NO_WINDOWS_EVENTS=1 turns it off, so no test asks the real Windows log.

const fs = require('fs');
const path = require('path');
const runHidden = require('./run-hidden');
const paths = require('./paths');
const dumpReader = require('./evidence/dump-reader');
const windowsDumps = require('./windows-dumps');
const crashReport = require('./evidence/crash-report');

const GAME_EXE = /^(SkyrimSE|SkyrimVR|SkyrimSELauncher)\.exe$/i;
const EVENTS_EVERY_MS = 60 * 1000;
const AFTER_RUN_MS = 5 * 60 * 1000; // a crash record written up to 5 minutes after the run's last line still belongs to it
const CLOCK_MS = 1000; // a report's own crash time is written in whole seconds

function listFiles(dir, re) {
    try {
        return fs.readdirSync(dir).filter((n) => re.test(n)).map((n) => {
            const full = path.join(dir, n);
            try { const st = fs.statSync(full); return { name: n, full, size: st.size, mtimeMs: st.mtimeMs }; } catch { return null; }
        }).filter(Boolean);
    } catch { return []; }
}

// What a report says about itself, read once per version of the file: { pid, time } (null when it doesn't say).
const reportHeads = new Map();
function reportHead(f) {
    const key = `${f.size}|${f.mtimeMs}`;
    const hit = reportHeads.get(f.full);
    if (hit && hit.key === key) return hit;
    let parsed;
    try { parsed = crashReport.parse(fs.readFileSync(f.full, 'utf8')); } catch { return { pid: null, time: null }; }
    const head = { key, pid: parsed.processId || null, time: crashReport.crashTimeMs(parsed) };
    reportHeads.set(f.full, head);
    return head;
}

function crashReports(folders = paths.crashReportFolders()) {
    const out = [];
    for (const dir of folders) {
        for (const f of listFiles(dir, /^crash-.*\.log$/i)) {
            const head = reportHead(f);
            // The time inside the report: the file is finished some seconds later, and a copied file has its own.
            out.push({ source: 'crash-report', file: f.name, path: f.full, time: head.time || f.mtimeMs, pid: head.pid });
        }
    }
    return out;
}

const DUMP_NAME = /^Skyrim(SE|VR)\.exe\.\d+\.dmp$/i;

// The dumps Windows still has, and the ones it has since deleted that ModRewind had already read (its kept answer
// stands in: lib/evidence/dump-reader.js).
function crashDumps(folders = paths.crashDumpsFolder()) {
    const list = [].concat(folders);
    const record = (name, full, time) => ({ source: 'windows-crash-data', file: name, path: full, time, pid: Number(/\.(\d+)\.dmp$/i.exec(name)[1]) });
    const out = list.flatMap((folder) => listFiles(folder, DUMP_NAME)).map((f) => record(f.name, f.full, f.mtimeMs));
    for (const k of dumpReader.kept()) {
        if (!DUMP_NAME.test(k.name) || out.some((r) => r.file === k.name && Math.abs(r.time - k.time) < 2000)) continue;
        out.push(record(k.name, path.join(list[0], k.name), k.time));
    }
    return out;
}

// The Windows Application log, through PowerShell (hidden), at most once a minute.
const EVENTS_SCRIPT = [
    "$ErrorActionPreference='SilentlyContinue';",
    "$since=(Get-Date).AddDays(-30);",
    "$ev=Get-WinEvent -FilterHashtable @{LogName='Application'; Id=1000,1002; StartTime=$since}",
    "$out=foreach($e in $ev){ $p=$e.Properties; if($p.Count -lt 3){continue}; $exe=[string]$p[0].Value;",
    "if($exe -notmatch '^Skyrim(SE|VR)\\.exe$'){continue};",
    "$pidRaw= if($e.Id -eq 1000){$p[8].Value}else{$p[2].Value};", // as Windows holds it, number or text (parsePid)
    "[pscustomobject]@{id=$e.Id; time=$e.TimeCreated.ToUniversalTime().ToString('o'); exe=$exe; pid=$pidRaw;",
    "module= if($e.Id -eq 1000){[string]$p[3].Value}else{$null}; moduleVersion= if($e.Id -eq 1000){[string]$p[4].Value}else{$null};",
    "code= if($e.Id -eq 1000){[string]$p[6].Value}else{$null}; offset= if($e.Id -eq 1000){[string]$p[7].Value}else{$null}} }",
    "ConvertTo-Json -Compress -InputObject @($out)",
].join('\n'); // one statement or hashtable line per element: PowerShell needs the line breaks

// goodAt: when the last query that answered was started. failed: queries in a row that did not.
let eventsCache = { at: 0, list: [], goodAt: 0, failed: 0 };
let eventsRunning = null;

// The process id as Windows holds it differs by Windows version:
//   a number   where the event's own template types it (Windows 11 here: win:HexInt32);
//   text       in the older events, where event 1000 writes it in hex with no 0x ("4ed0"; the 0x is only in the
//              message). Samples: learn.microsoft.com/answers/a/1492318 and .../questions/649861.
// No sample of an older event 1002 was found, so there only text that can't be decimal is read as hex.
function parsePid(raw, id = null) {
    if (Number.isInteger(raw)) return raw > 0 ? raw : null;
    const s = String(raw || '').trim();
    if (!/^(0x)?[0-9a-f]+$/i.test(s)) return null;
    const decimal = /^\d+$/.test(s) && id !== 1000;
    return parseInt(s, decimal ? 10 : 16) || null;
}

function shapeEvents(arr) {
    return (Array.isArray(arr) ? arr : []).map((e) => ({
        source: e.id === 1002 ? 'windows-hang-event' : 'windows-crash-event',
        time: Date.parse(e.time),
        pid: parsePid(e.pid, e.id),
        exe: e.exe || null,
        module: e.module || null,
        code: e.code || null,
        offset: e.offset || null,
        moduleVersion: e.moduleVersion || null,
        id: e.id === 1002 ? 1002 : 1000,
    })).filter((e) => Number.isFinite(e.time));
}

async function windowsEvents({ force = false } = {}) {
    if (process.env.MODREWIND_EVENTS_FILE) {
        try { return shapeEvents(JSON.parse(fs.readFileSync(process.env.MODREWIND_EVENTS_FILE, 'utf8'))); } catch { return []; }
    }
    if (process.env.MODREWIND_NO_WINDOWS_EVENTS === '1' || process.platform !== 'win32') return [];
    if (!force && Date.now() - eventsCache.at < windowsDumps.retryMs(eventsCache.failed, EVENTS_EVERY_MS)) return eventsCache.list;
    if (!eventsRunning) {
        const asked = Date.now();
        eventsRunning = runHidden.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', EVENTS_SCRIPT], { timeout: 30000, maxBuffer: 8 * 1024 * 1024 })
            .then((r) => {
                let list = eventsCache.list;
                let answered = false;
                if (r.ok) {
                    try { list = shapeEvents(JSON.parse(r.stdout.trim() || '[]')); answered = true; } catch { /* keep the last list */ }
                }
                eventsCache = { at: asked, list, goodAt: answered ? asked : eventsCache.goodAt, failed: answered ? 0 : eventsCache.failed + 1 };
                return list;
            })
            .finally(() => { eventsRunning = null; });
    }
    return eventsRunning;
}

// The records that belong to one run. nextStart / nextPid: the run after it.
// A record that names its process belongs to that process, even when it is finished after the next game started. One
// that doesn't (a report without an id) is only this run's from its start to the next run's, and is never counted
// against a run that quit cleanly.
function recordsForRun(run, all, nextStart = null, nextPid = null) {
    if (!run || run.start === null) return [];
    // seenAliveAt: a frozen game that stopped writing was still seen running then (lib/run-signals.js).
    const until = Math.max(run.end || run.start, run.lastWrite || 0, run.seenAliveAt || 0) + AFTER_RUN_MS;
    const isNexts = (r) => nextStart !== null && r.time >= nextStart;
    return all.filter((r) => {
        if (r.time > until) return false;
        if (r.pid !== null && r.pid !== undefined) {
            if (r.pid !== run.pid || r.time < run.start - 60 * 1000) return false;
            return !(nextPid === run.pid && isNexts(r)); // Windows gave the next game the same id
        }
        if (r.source !== 'crash-report' || run.cleanQuit) return false;
        return r.time >= run.start - CLOCK_MS && !isNexts(r);
    });
}

// The reports already kept for a run, checked again against what each says now: one that turns out to be another
// process's (kept by an earlier version, which matched by time, or read before it was finished) is let go.
function stillTheirs(kept, run, all) {
    const now = new Map(all.filter((r) => r.source === 'crash-report').map((r) => [r.path, r]));
    const out = [];
    const seen = new Set();
    for (const k of kept) {
        if (k.source !== 'crash-report') { out.push(k); continue; }
        const r = now.get(k.path) || k;
        const theirs = r.pid !== null && r.pid !== undefined ? r.pid === run.pid : r.time >= run.start - CLOCK_MS;
        if (!theirs || seen.has(r.path || r.file)) continue;
        seen.add(r.path || r.file);
        out.push(r);
    }
    return out;
}

// Whether Windows' log is asked at all (a stand-in file or the switch off: the answer is as fresh as now).
const asksWindows = () => !process.env.MODREWIND_EVENTS_FILE && process.env.MODREWIND_NO_WINDOWS_EVENTS !== '1' && process.platform === 'win32';

// Every record there is. .asOf: Windows' own answers in it are at least this fresh. .triedAsOf: the same, counting a
// source that has stopped answering as done with (lib/run-signals.js note).
async function allRecords() {
    const [settings, events] = await Promise.all([windowsDumps.read(), windowsEvents()]);
    const now = Date.now();
    const out = [...crashReports(), ...crashDumps(windowsDumps.dumpFolders(settings)), ...events];
    const sources = [windowsDumps.freshness(now), asksWindows() ? windowsDumps.freshnessOf(eventsCache) : { asOf: now, triedAsOf: now }];
    out.asOf = Math.min(...sources.map((s) => s.asOf));
    out.triedAsOf = Math.min(...sources.map((s) => s.triedAsOf));
    return out;
}

module.exports = { crashReports, crashDumps, windowsEvents, recordsForRun, stillTheirs, allRecords, parsePid, shapeEvents, GAME_EXE, AFTER_RUN_MS };
