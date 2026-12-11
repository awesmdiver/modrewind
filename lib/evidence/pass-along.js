'use strict';
// Telling a hook that only passes a request along from the mod that asked. No list of mods: only what a crash and the
// mod itself show. A crash's stack lines are { module, offset, how }, innermost first; only lines read as calls count (a
// scan's order says nothing about who called whom).
//
// The shape: a game function, then two or more mods' lines before anything else. The outermost of them asked; the ones
// between it and the game are on the way. Being on the way is not enough (a hook that damages what it passes looks
// the same, and so does a mod that does the asking for another), so one of them is passed over only when:
//   absent   a crash like this one reached the same game function without that file loaded (suspects.js settle), or
//   own log  the mod's own SKSE log says it hooked that very function, and another mod further out started the thread.
// Passed over means it is not the lead. It stays on the list.

const fs = require('fs');
const path = require('path');

const FURTHEST = 0x2000; // further past an id's start than this is some other function the library does not list
const MAX_LOG = 4 * 1024 * 1024;

const called = (line) => !!line && !!line.module && !/^scan/.test(line.how || '');
const lower = (s) => String(s || '').toLowerCase();

// Which game function a line is in, by Address Library: { id, start, into } or null. idAt: address-library.js, for the
// game's version.
function functionAt(idAt, line) {
    if (!idAt || !line.offset) return null;
    const at = parseInt(line.offset, 16);
    const hit = idAt(at);
    return hit && hit.delta >= 0 && hit.delta < FURTHEST ? { id: hit.id, start: at - hit.delta, into: hit.delta } : null;
}

// Every place in the lines where a game function was reached through two or more mods: { fn, mods (innermost first,
// the last one asked), lines (their indexes) }. isGame, isMod: say what a module is.
function chains(lines, { idAt, isGame, isMod }) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        if (!called(lines[i]) || !isGame(lines[i].module)) continue;
        const mods = [];
        const at = [];
        for (let j = i + 1; called(lines[j]) && isMod(lines[j].module); j++) {
            at.push(j);
            if (!mods.some((m) => lower(m) === lower(lines[j].module))) mods.push(lines[j].module);
        }
        const fn = mods.length > 1 ? functionAt(idAt, lines[i]) : null;
        if (fn) out.push({ fn, mods, lines: at });
    }
    return out;
}

// The mod that started the crashing thread: the walk reached Windows' thread start, and the first thing inside it that
// is not Windows is a mod's file. null on the game's own threads, or when the walk stopped short.
function threadOwner(walk, { isWindows, isMod }) {
    const last = walk[walk.length - 1];
    if (!last || lower(last.module) !== 'ntdll.dll') return null;
    for (let i = walk.length - 1; i >= 0; i--) {
        const m = walk[i].module;
        if (m && !isWindows(m)) return isMod(m) ? m : null;
    }
    return null;
}

// Does the mod's own log say it hooked this function? { start, name }: where it starts in the game's file, and its name
// when known. A line has to speak of a hook being put in, and name the function or its address (the game is loaded at a
// whole 64 KB, so an address's last four digits are the function's own).
const SAYS_HOOK = /hook|detour/i;
const SAYS_DONE = /install|hooked|attached/i;
const SAYS_NOT = /fail|\bnot\b|unable|couldn|can't|cannot|error|skip|disabl|uninstall|remov/i;
const ADDRESS = /(?<![0-9A-Fa-f])(?:0x)?0{0,4}(7FF[0-9A-F]{9})(?![0-9A-Fa-f])/gi;

function logSaysHooked(text, { start, name = null }) {
    for (const line of String(text).split(/\r?\n/)) {
        if (!SAYS_HOOK.test(line) || !SAYS_DONE.test(line) || SAYS_NOT.test(line)) continue;
        if (name && line.includes(name)) return true;
        for (const m of line.matchAll(ADDRESS)) if (parseInt(m[1].slice(-4), 16) === (start & 0xFFFF)) return true;
    }
    return false;
}

// The log of one plugin among these folders: <its file name>.log. Read only; nothing of it is kept.
const cache = new Map(); // file -> { key, text }
function ownLog(module, folders) {
    const base = path.basename(String(module)).replace(/\.dll$/i, '');
    if (!base || base === String(module)) return null; // only a .dll has a log of its own
    for (const dir of folders) {
        const file = path.join(dir, `${base}.log`);
        let st;
        try { st = fs.statSync(file); } catch { continue; }
        const key = `${st.size}|${st.mtimeMs}`;
        let hit = cache.get(file);
        if (!hit || hit.key !== key) {
            // Hooks go in as the game starts: the start of a long log is enough.
            const buffer = Buffer.alloc(Math.min(st.size, MAX_LOG));
            let fd = null;
            try {
                fd = fs.openSync(file, 'r');
                fs.readSync(fd, buffer, 0, buffer.length, 0);
            } catch { continue; } finally { if (fd !== null) fs.closeSync(fd); }
            cache.set(file, hit = { key, text: buffer.toString('utf8') });
        }
        return { file: path.basename(file), text: hit.text };
    }
    return null;
}

// (module, fn) -> the log's file name when that module's log says it hooked fn, else null.
const hookLogs = (folders) => (module, fn) => {
    const log = ownLog(module, folders);
    return log && logSaysHooked(log.text, fn) ? log.file : null;
};

module.exports = { chains, threadOwner, functionAt, logSaysHooked, hookLogs };
