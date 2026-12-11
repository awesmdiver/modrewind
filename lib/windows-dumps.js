'use strict';
// Whether Windows keeps a crash dump for Skyrim, and where. Read only: ModRewind never writes a Windows setting.
// Microsoft, "Collecting user-mode dumps" (learn.microsoft.com/windows/win32/wer/collecting-user-mode-dumps):
//   HKLM\SOFTWARE\Microsoft\Windows\Windows Error Reporting\LocalDumps   settings for every program
//   ...\LocalDumps\<program>.exe                                         that program's own, over the ones above, value by value
//   DumpFolder (default %LOCALAPPDATA%\CrashDumps), DumpCount (default 10), DumpType (default 1, a mini dump)
// Not enabled by default; turning it on needs administrator rights.
// The page does not say what a LocalDumps key without values does. It counts as on: on a PC where another program had
// made only its own key under LocalDumps, Windows was saving Skyrim's dumps (2026-12-10).
//
// MODREWIND_LOCALDUMPS_FILE (JSON, the shape SCRIPT prints) replaces the registry for tests, and
// MODREWIND_NO_REGISTRY=1 turns the read off, so no test depends on this PC's settings.

const fs = require('fs');
const path = require('path');
const runHidden = require('./run-hidden');
const paths = require('./paths');

const EXES = ['SkyrimSE.exe', 'SkyrimVR.exe'];
const EVERY_MS = 60 * 1000;

// The 64-bit view: Skyrim is a 64-bit program. A key that can't be opened throws, and the answer stays "not known".
const SCRIPT = [
    "$ErrorActionPreference='Stop';",
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8;',
    "$root=[Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine','Registry64');",
    "$k=$root.OpenSubKey('SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting\\LocalDumps');",
    "function Get-Vals($key){ $o=@{}; foreach($n in 'DumpFolder','DumpCount','DumpType'){",
    "$v=$key.GetValue($n,$null,'DoNotExpandEnvironmentNames'); if($null -ne $v){$o[$n]=$v} }; $o }",
    "if($null -eq $k){ '{\"exists\":false}' } else {",
    `$apps=@{}; foreach($exe in ${EXES.map((e) => `'${e}'`).join(',')}){ $s=$k.OpenSubKey($exe); if($null -ne $s){$apps[$exe]=Get-Vals $s} };`,
    'ConvertTo-Json -Compress -Depth 4 -InputObject @{exists=$true; values=(Get-Vals $k); apps=$apps} }',
].join('\n');

const valid = (r) => (r && typeof r.exists === 'boolean' ? r : null);

let cache = { at: 0, value: null, goodAt: 0, failed: 0 };

// A question Windows will not answer is asked less and less often (up to every 30 minutes), not every minute for ever.
const GIVE_UP_AFTER = 3;
const retryMs = (failed, everyMs) => Math.min(everyMs * 2 ** Math.max(0, failed - 1), 30 * everyMs);
const freshnessOf = (c) => ({ asOf: c.goodAt, triedAsOf: c.failed >= GIVE_UP_AFTER ? c.at : c.goodAt });
let running = null;

// -> { exists, values, apps } or null when it isn't known.
async function read() {
    if (process.env.MODREWIND_LOCALDUMPS_FILE) {
        try { return valid(JSON.parse(fs.readFileSync(process.env.MODREWIND_LOCALDUMPS_FILE, 'utf8'))); } catch { return null; }
    }
    if (process.env.MODREWIND_NO_REGISTRY === '1' || process.platform !== 'win32') return null;
    if (Date.now() - cache.at < retryMs(cache.failed, EVERY_MS)) return cache.value;
    if (!running) {
        const asked = Date.now();
        running = runHidden.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { timeout: 20000 })
            .then((r) => {
                let value = cache.value;
                let answered = false;
                if (r.ok) {
                    try { value = valid(JSON.parse(r.stdout.trim())); answered = value !== null; } catch { /* keep the last answer */ }
                }
                cache = { at: asked, value, goodAt: answered ? asked : cache.goodAt, failed: answered ? 0 : cache.failed + 1 };
                return value;
            })
            .finally(() => { running = null; });
    }
    return running;
}

// How fresh the last answer is (lib/crash-records.js allRecords). Not asked at all counts as now.
function freshness(now = Date.now()) {
    if (process.env.MODREWIND_LOCALDUMPS_FILE || process.env.MODREWIND_NO_REGISTRY === '1' || process.platform !== 'win32') return { asOf: now, triedAsOf: now };
    return freshnessOf(cache);
}

// %NAME% filled in from ModRewind's own environment (it runs as the same user as the game). null when a name is unknown
// or the result is not a full path.
function expand(folder, env = process.env) {
    let known = true;
    const out = String(folder).replace(/%([^%]+)%/g, (all, name) => {
        const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
        if (key === undefined) { known = false; return all; }
        return env[key];
    });
    return known && path.isAbsolute(out) ? out : null;
}

// One program's settings: its own values over the ones for every program. -> { on, folder } or null when not known.
function settingsFor(reg, exe = EXES[0]) {
    if (!reg) return null;
    if (!reg.exists) return { on: false, folder: paths.crashDumpsFolder() };
    const name = Object.keys(reg.apps || {}).find((k) => k.toLowerCase() === exe.toLowerCase());
    const v = { ...(reg.values || {}), ...(name ? reg.apps[name] : {}) };
    const custom = v.DumpFolder ? expand(v.DumpFolder) : null;
    return { on: v.DumpCount !== 0, folder: custom || paths.crashDumpsFolder() }; // a count of 0 keeps no files
}

// Every folder Skyrim's dumps can be in: Windows' usual one (always, for dumps saved before a change), then any other
// folder the settings name.
function dumpFolders(reg) {
    const out = [paths.crashDumpsFolder()];
    for (const exe of EXES) {
        const s = settingsFor(reg, exe);
        if (s && !out.some((f) => path.resolve(f).toLowerCase() === path.resolve(s.folder).toLowerCase())) out.push(s.folder);
    }
    return out;
}

module.exports = { read, freshness, freshnessOf, retryMs, settingsFor, dumpFolders, expand, EXES };
