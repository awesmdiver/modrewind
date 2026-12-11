'use strict';
// Known crashes: matches one crash against Crash Fix Compendium's catalogue (lib/evidence/data/crash-fix-compendium.json,
// by Yuof, GPL-3.0-or-later; refreshed with tools/refresh-crash-catalogue.js) and reads the player's own
// CrashFixCompendium.log, when they run it, for which fixes are on and how often each fired.
//
// A match needs the crash's faulting place (module and offset) to be one of the page's addresses. The game's own
// addresses are for 1.6.1170; for another AE version the same place is found through Address Library (the id the
// catalogue stores, plus the same distance). Then the page's other signs are checked where this crash can show them:
// the registers (from the crash report or Windows' crash data), the exception, and the game's own names in the crash
// report's text. When a sign can be checked and none holds, it is not a match. When nothing else can be checked (no
// crash report), the match says so ("address only"). An address too common to mean one crash (the game's read lock)
// carries `needs`: it counts only when the crash report's text holds one of those, so never without a report.

const fs = require('fs');
const path = require('path');

const CATALOGUE = require('./data/crash-fix-compendium.json');

const hex = (v) => (v === null || v === undefined ? null : Number(v));
const isGameExe = (m) => /^skyrim(se|vr)?\.exe$/i.test(String(m || ''));

// A register's value, all 64 bits of it; null when it is not a number.
const value = (v) => { try { return BigInt(v); } catch { return null; } };

// The catalogue's ids are Address Library's ids for the 1.6 game. 1.5.97 numbers its places differently, so the same id
// there is some other place.
const hasSameIds = (version) => /^1\.6\./.test(String(version || ''));

// The offset of a catalogue address in this player's game version; null when it cannot be worked out.
function offsetFor(addr, gameVersion, db) {
    if (!isGameExe(addr.module)) return hex(addr.offset);
    if (gameVersion === '1.6.1170' || gameVersion === '1.6.1170.0') return hex(addr.offset);
    if (db && addr.id !== undefined && hasSameIds(gameVersion)) {
        const base = db.offsetOf(addr.id);
        if (base !== null) return base + hex(addr.idDelta || 0);
    }
    return null;
}

// crash: { gameVersion, fault: {module, offset}, faults?: [{module, offset}], registers: {RAX: '0x0', ...},
//          exceptionName, reportText }   db: the Address Library database for crash.gameVersion (or null)
function match(crash, { db = null, catalogue = CATALOGUE } = {}) {
    const faults = (crash.faults || [crash.fault]).filter((f) => f && f.module && f.offset !== null && f.offset !== undefined);
    if (!faults.length) return [];
    const out = [];
    for (const fix of catalogue.fixes) {
        let hit = null;
        let untranslatable = false;
        for (const a of fix.faults) {
            if (a.needs && !(crash.reportText && a.needs.some((n) => crash.reportText.includes(n)))) continue;
            const want = offsetFor(a, crash.gameVersion, db);
            if (want === null) { untranslatable = true; continue; }
            if (faults.some((f) => f.module.toLowerCase() === a.module.toLowerCase() && hex(f.offset) === want)) { hit = a; break; }
        }
        if (!hit) continue;
        const signs = [];
        const regs = crash.registers || null;
        for (const r of fix.registers || []) {
            if (!regs || regs[r.register] === undefined) continue;
            const have = value(regs[r.register]);
            signs.push({ sign: `${r.register} = ${r.value}`, held: have !== null && have === value(r.value) });
        }
        if ((fix.exceptions || []).length && crash.exceptionName) {
            signs.push({ sign: fix.exceptions.join(' or '), held: fix.exceptions.includes(crash.exceptionName), common: true });
        }
        if (crash.reportText) {
            for (const n of fix.names || []) signs.push({ sign: n, held: crash.reportText.includes(n) });
        }
        // The exception is shared by most crashes: when there is a register or a name to check, one of those must hold.
        const own = signs.filter((s) => !s.common);
        if (signs.length && !(own.length ? own : signs).some((s) => s.held)) continue;
        out.push({
            key: fix.key,
            line: fix.line,
            link: fix.link,
            at: `${hit.module}+${hit.offset}`,
            how: signs.length ? 'address and signs' : 'address only',
            signsHeld: signs.filter((s) => s.held).map((s) => s.sign),
            signsNotSeen: signs.filter((s) => !s.held).map((s) => s.sign),
            otherVersionsUnknown: untranslatable || undefined,
        });
    }
    return out;
}

// CrashFixCompendium.log (written fresh each time the game starts): which fixes are on and how often each fired.
//   [SandboxLocation] active: ...                      -> on
//   [X] not needed: ... / off by default ... / disabled by ... / failed: ...
//   [SandboxLocation] cleared a freed ... (10 so far)  -> fired 10 times (the log writes at 1, 10, 100 and so on)
function readFixLog(text) {
    const fixes = {};
    for (const line of String(text || '').split(/\r?\n/)) {
        // "[date] [info] [Key] message": the key is the bracket that is not the date or the log level.
        const m = /\[(?!(?:trace|debug|info|warning|warn|error|critical)\])([A-Za-z][A-Za-z0-9]*)\]\s+(.*)$/.exec(line);
        if (!m) continue;
        const key = m[1];
        const rest = m[2];
        const f = fixes[key] || (fixes[key] = { state: null, fired: 0 });
        if (/^active:/.test(rest)) f.state = 'on';
        else if (/^not needed:/.test(rest)) f.state = 'not needed';
        else if (/^off by default/.test(rest)) f.state = 'off';
        else if (/^disabled by/.test(rest)) f.state = 'off';
        else if (/^failed/.test(rest)) f.state = 'failed';
        const n = /\((\d+) so far/.exec(rest);
        if (n) f.fired = Math.max(f.fired, Number(n[1]));
    }
    return fixes;
}

function fixLogFiles(folders) {
    return folders.map((d) => path.join(d, 'CrashFixCompendium.log')).filter((f) => fs.existsSync(f));
}

// Adds the player's own state to each match: the fix is on (then this crash is something else), off, or not installed.
function withFixState(matches, fixLog) {
    return matches.map((m) => {
        if (!fixLog) return { ...m, fix: 'not installed' };
        const f = fixLog[m.key];
        if (!f || !f.state) return { ...m, fix: 'not in your version' };
        return { ...m, fix: f.state, fired: f.fired || 0 };
    });
}

module.exports = { match, readFixLog, fixLogFiles, withFixState, offsetFor, CATALOGUE };
