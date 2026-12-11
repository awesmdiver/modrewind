'use strict';
// Windows' own records that help explain a crash without naming a mod (idea from ZeroHook, written our own way):
//   driver-reset   System log, "Display" event 4101: the graphics driver stopped responding and was reset
//   low-memory     System log, Resource-Exhaustion-Detector event 2004: Windows ran low on memory
//   driver-error   System log, an error from the graphics driver itself: nvlddmkm 13, 14 or 153 (13 and 153 read from
//                  a real PC, 2026-12-10), or any error from AMD's amdkmdag / amdwddmg (no sample)
//   driver-hang    Application log, Windows Error Reporting 1001 "LiveKernelEvent" 141 or 117: the graphics card
//                  stopped answering. Windows logs the same report again for weeks, so the time is taken from the dump's
//                  own name (WATCHDOG-yyyymmdd-hhmm.dmp, local time), never from the event; one without it is left out.
//   disk-error     System log, an error or warning about a drive: disk 7, 11, 51, 153; Ntfs 55; storahci / stornvme 129
//   hardware-error System log, Windows Hardware Error Architecture (WHEA-Logger): critical, errors and warnings (the
//                  warnings are errors the hardware corrected; "level" says which)
// The game's own crash (1000) and hang (1002) events come from lib/crash-records.js. Read only, through PowerShell
// (hidden), the last 30 days, at most once every 5 minutes. MODREWIND_SYSTEM_EVENTS_FILE (a JSON array) replaces the
// Windows log for tests; MODREWIND_NO_WINDOWS_EVENTS=1 turns it off.

const fs = require('fs');
const runHidden = require('../run-hidden');

const EVERY_MS = 5 * 60 * 1000;
const NEAR_MS = 10 * 60 * 1000;

const SCRIPT = [
    "$ErrorActionPreference='SilentlyContinue'",
    "$since=(Get-Date).AddDays(-30)",
    "$a=@(Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='Display'; Id=4101; StartTime=$since})",
    "$b=@(Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='Microsoft-Windows-Resource-Exhaustion-Detector'; Id=2004; StartTime=$since})",
    "$c=@(foreach($n in 'nvlddmkm','amdkmdag','amdwddmg'){ Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName=$n; Level=1,2; StartTime=$since} -MaxEvents 200 })",
    "$d=@(foreach($f in @{ProviderName='disk'; Id=7,11,51,153}, @{ProviderName='Ntfs','Microsoft-Windows-Ntfs'; Id=55}, @{ProviderName='storahci','stornvme'; Id=129}, @{ProviderName='Microsoft-Windows-WHEA-Logger'; Level=1,2,3}){ foreach($p in @($f.ProviderName)){ $one=$f.Clone(); $one.ProviderName=$p; $one.LogName='System'; $one.StartTime=$since; Get-WinEvent -FilterHashtable $one -MaxEvents 500 } })",
    "$out=@(foreach($e in ($a+$b+$c+$d)){ [pscustomobject]@{id=$e.Id; provider=$e.ProviderName; level=$e.Level; time=$e.TimeCreated.ToUniversalTime().ToString('o');",
    "text=([string]$e.Message).Substring(0,[Math]::Min(400,([string]$e.Message).Length))} })",
    "$seen=@{}",
    "foreach($e in (Get-WinEvent -FilterHashtable @{LogName='Application'; ProviderName='Windows Error Reporting'; Id=1001; StartTime=$since})){ $p=$e.Properties; if($p.Count -lt 16){continue}; if($p[2].Value -ne 'LiveKernelEvent' -or $p[5].Value -notmatch '^(141|117)$'){continue}; if([string]$p[15].Value -match 'WATCHDOG-(\\d{8}-\\d{4})' -and -not $seen[$matches[1]]){ $seen[$matches[1]]=1; $out+=[pscustomobject]@{id=1001; provider='LiveKernelEvent'; watchdog=$matches[1]} } }",
    "ConvertTo-Json -Compress -InputObject @($out)",
].join('; ');

const NVIDIA_ERRORS = new Set([13, 14, 153]);
const DRIVE_EVENTS = { disk: [7, 11, 51, 153], ntfs: [55], 'microsoft-windows-ntfs': [55], storahci: [129], stornvme: [129] };
function kindOf(e) {
    const p = String(e.provider || '').toLowerCase();
    if (p === 'livekernelevent') return 'driver-hang';
    if (p === 'nvlddmkm') return NVIDIA_ERRORS.has(e.id) ? 'driver-error' : 'other';
    if (p === 'amdkmdag' || p === 'amdwddmg') return 'driver-error';
    if (p === 'microsoft-windows-whea-logger') return 'hardware-error';
    if (DRIVE_EVENTS[p]) return DRIVE_EVENTS[p].includes(e.id) ? 'disk-error' : 'other';
    return e.id === 4101 ? 'driver-reset' : e.id === 2004 ? 'low-memory' : 'other';
}

function watchdogTime(s) {
    const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(String(s || ''));
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() : NaN;
}

function shape(arr) {
    return (Array.isArray(arr) ? arr : []).filter(Boolean).map((e) => {
        const kind = kindOf(e);
        const time = kind === 'driver-hang' ? watchdogTime(e.watchdog) : Date.parse(e.time);
        return { kind, id: e.id, time, level: Number.isInteger(e.level) ? e.level : undefined, text: typeof e.text === 'string' ? e.text : null };
    }).filter((e) => Number.isFinite(e.time) && e.kind !== 'other');
}

let cache = { at: 0, list: [] };
let running = null;

async function systemRecords({ force = false } = {}) {
    if (process.env.MODREWIND_SYSTEM_EVENTS_FILE) {
        try { return shape(JSON.parse(fs.readFileSync(process.env.MODREWIND_SYSTEM_EVENTS_FILE, 'utf8'))); } catch { return []; }
    }
    if (process.env.MODREWIND_NO_WINDOWS_EVENTS === '1' || process.platform !== 'win32') return [];
    if (!force && Date.now() - cache.at < EVERY_MS) return cache.list;
    if (!running) {
        running = runHidden.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { timeout: 30000, maxBuffer: 4 * 1024 * 1024 })
            .then((r) => {
                let list = cache.list;
                if (r.ok) { try { list = shape(JSON.parse(r.stdout.trim() || '[]')); } catch { /* keep the last list */ } }
                cache = { at: Date.now(), list };
                return list;
            })
            .finally(() => { running = null; });
    }
    return running;
}

// The records within 10 minutes of a crash, nearest first, each with how long before or after it was.
function near(records, time, windowMs = NEAR_MS) {
    return records.filter((r) => Math.abs(r.time - time) <= windowMs)
        .map((r) => ({ ...r, minutesFromCrash: Math.round((r.time - time) / 60000) }))
        .sort((a, b) => Math.abs(a.time - time) - Math.abs(b.time - time));
}

module.exports = { systemRecords, near, shape, NEAR_MS };
