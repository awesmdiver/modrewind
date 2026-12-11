'use strict';
// "Closed normally" rows show the last save the run made (director, 2026-12-11). Read only: the saves folders' file
// names and times, and the first bytes of the newest matching .ess file (its header; the compressed body is never read).
//
// The header layout is the public one on the UESP wiki's "Save File Format" page: "TESV_SAVEGAME", a uint32 header
// size, then the header: uint32 version, uint32 save number, a string (uint16 length, then the bytes) for the player's
// name, uint32 level, a string for the location. Our own small reader; nothing taken from another project.
//
// A save counts for a run when its file was written between the run's start and end, a few seconds either side.
// Mod Organizer 2's per-profile saves are not read: ModRewind does not yet know which profile a player uses (lib/mo2.js).

const fs = require('fs');
const path = require('path');
const paths = require('./paths');

const MAGIC = 'TESV_SAVEGAME';
const SLACK_MS = 5000;
const MAX_HEADER = 1024; // bytes read from the front of a save, never more
const MAX_FIELD = 256;

// A string in the header: uint16 length, then the bytes (UTF-8 in newer saves, Windows-1252 in older ones).
function readString(buf, at) {
    if (at + 2 > buf.length) return null;
    const len = buf.readUInt16LE(at);
    if (len > MAX_FIELD || at + 2 + len > buf.length) return null;
    const bytes = buf.subarray(at + 2, at + 2 + len);
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = bytes.toString('latin1'); }
    return { text: text.replace(/\0+$/, '').trim(), next: at + 2 + len };
}

// -> { number, name, level, location } with empty parts left out, or null when the header can't be read.
function readHeader(file) {
    let fd = null;
    try {
        fd = fs.openSync(file, 'r');
        const buf = Buffer.alloc(MAX_HEADER);
        const n = fs.readSync(fd, buf, 0, MAX_HEADER, 0);
        const b = buf.subarray(0, n);
        if (n < MAGIC.length + 4 || b.toString('latin1', 0, MAGIC.length) !== MAGIC) return null;
        let at = MAGIC.length + 4; // past the magic and the header size
        if (at + 8 > b.length) return null;
        const number = b.readUInt32LE(at + 4); // version first, then the save number
        at += 8;
        const name = readString(b, at);
        if (!name) return null;
        at = name.next;
        if (at + 4 > b.length) return null;
        const level = b.readUInt32LE(at);
        const location = readString(b, at + 4);
        const out = {};
        if (number > 0) out.number = number;
        if (name.text) out.name = name.text;
        if (level > 0 && level < 1000) out.level = level;
        if (location && location.text) out.location = location.text;
        return out;
    } catch {
        return null;
    } finally {
        if (fd !== null) try { fs.closeSync(fd); } catch { /* nothing to close */ }
    }
}

// The folder a game keeps its saves in: SLocalSavePath from the game's own Skyrim.ini ([General], relative to the game's
// My Games folder, either slash, trailing slash or not). null when it is not set.
function savePathSetting(gameFolder) {
    let text;
    try { text = fs.readFileSync(path.join(gameFolder, 'Skyrim.ini'), 'utf8'); } catch { return null; }
    let inGeneral = false;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/^﻿/, '').trim();
        const sec = /^\[(.+)\]$/.exec(line);
        if (sec) { inGeneral = sec[1].trim().toLowerCase() === 'general'; continue; }
        if (!inGeneral) continue;
        const m = /^SLocalSavePath\s*=\s*(.*)$/i.exec(line);
        if (m) {
            const rel = m[1].split(/\s[;#]/)[0].trim().replace(/[\\/]+$/, '');
            if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) return null;
            return path.join(gameFolder, ...rel.split(/[\\/]+/));
        }
    }
    return null;
}

// Each game's saves folder under Documents\My Games: the one Skyrim.ini names, then plain Saves. A folder that can't be
// read counts as no save.
function savesFolders() {
    try {
        const out = [];
        for (const g of paths.myGamesFolders()) {
            const own = savePathSetting(g);
            if (own) out.push(own);
            out.push(path.join(g, 'Saves'));
        }
        return out.filter((d, i) => out.indexOf(d) === i);
    } catch { return []; }
}

// The newest save written during the run: { file, at, ...header } or null.
function lastSaveOf(run, folders = savesFolders()) {
    if (!run || !Number.isFinite(run.start)) return null;
    const from = run.start - SLACK_MS;
    const to = (Number.isFinite(run.end) ? run.end : run.start) + SLACK_MS;
    let best = null;
    for (const dir of folders) {
        let names;
        try { names = fs.readdirSync(dir); } catch { continue; }
        for (const f of names) {
            if (!/^Save.*\.ess$/i.test(f)) continue; // a save, not a side file
            let st;
            try { st = fs.statSync(path.join(dir, f)); } catch { continue; }
            if (!st.isFile() || st.mtimeMs < from || st.mtimeMs > to) continue;
            if (!best || st.mtimeMs > best.at) best = { file: f, at: Math.round(st.mtimeMs), dir };
        }
    }
    if (!best) return null;
    const head = readHeader(path.join(best.dir, best.file)) || {};
    return { file: best.file, at: best.at, ...head };
}

// Finished runs don't change, so each is looked up once (a run is looked up again only while it is not a Closed normally).
const known = new Map();
function annotate(runs) {
    for (const run of runs) {
        if (!run.judgement || run.judgement.result !== 'closed') continue;
        const key = `${run.id}|${run.start}|${run.end}`;
        if (!known.has(key)) known.set(key, lastSaveOf(run));
        run.lastSave = known.get(key);
    }
}
function forget() { known.clear(); }

module.exports = { readHeader, lastSaveOf, annotate, forget, savesFolders, savePathSetting, SLACK_MS };
