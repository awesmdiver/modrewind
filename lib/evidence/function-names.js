'use strict';
// A mod's own name for the function a crash walked through, read from the mod's DLL: no symbol files. Mods that log
// through spdlog keep each function's qualified name (__FUNCTION__) as text, and the function's code points at it. The
// function's bounds come from the DLL's unwind table (.pdata).
//
// Only the very build the dump loaded is read (the file header's time and image size), and a name is given only when it
// is unambiguous: one qualified name is pointed at by that function, and no other function points at that text. Anything
// else (inlined helpers bring their own names along) is a list of candidates, for Technical details only. Read only.

const fs = require('fs');
const kinds = require('./module-kinds');

const MAX_FILE = 256 * 1024 * 1024;
const MAX_CANDIDATES = 6;
const VERSION = 1; // of the answer kept with a dump (dump-reader.js)

// A qualified C++ name and nothing else: A::B, with template arguments, lambdas and anonymous namespaces.
const PART = "(?:[A-Za-z_]\\w*(?:<[\\w:, *&]*>)?|<lambda_\\w+>|`anonymous[- ]namespace')";
const NAME = new RegExp(`^(?:${PART}::)+(?:~?${PART}|operator ?\\(\\))$`);
// Libraries a mod is built with: their names are never the mod's function.
const LIBRARIES = new Set(['std', 'stdext', 'spdlog', 'fmt', 'nlohmann', 'boost', 'RE', 'REL', 'REX', 'SKSE', 'stl', 'glm', 'asio', 'httplib', 'google',
    'detail', 'winrt', 'Microsoft', 'Concurrency', 'concurrency', 'toml', 'YAML', 'Json', 'ImGui', 'srell', 'xbyak', 'Xbyak']);

// The header, sections and unwind table of a 64-bit program file; null when it is not one.
function open(buf) {
    try {
        const pe = buf.readUInt32LE(0x3C);
        if (buf.readUInt16LE(0) !== 0x5A4D || buf.readUInt32LE(pe) !== 0x4550) return null;
        const count = buf.readUInt16LE(pe + 6);
        const optional = pe + 24;
        if (buf.readUInt16LE(optional) !== 0x20B) return null;
        const sections = [];
        for (let i = 0, at = optional + buf.readUInt16LE(pe + 20); i < count; i++, at += 40) {
            const size = buf.readUInt32LE(at + 16);
            sections.push({ rva: buf.readUInt32LE(at + 12), size: Math.min(size, buf.readUInt32LE(at + 8) || size), file: buf.readUInt32LE(at + 20), code: !!(buf.readUInt32LE(at + 36) & 0x20000000) });
        }
        const exceptions = buf.readUInt32LE(optional + 108) > 3 ? { rva: buf.readUInt32LE(optional + 112 + 24), size: buf.readUInt32LE(optional + 112 + 28) } : { rva: 0, size: 0 };
        return { buf, timestamp: buf.readUInt32LE(pe + 8), imageSize: buf.readUInt32LE(optional + 56), sections, exceptions };
    } catch { return null; }
}

const sectionOf = (pe, rva) => pe.sections.find((s) => rva >= s.rva && rva < s.rva + s.size);
const fileAt = (pe, rva) => { const s = sectionOf(pe, rva); return s ? s.file + (rva - s.rva) : null; };

// The unwind table's entries as [begin, end, unwind], in address order.
function table(pe) {
    const at = fileAt(pe, pe.exceptions.rva);
    const out = [];
    if (at === null) return out;
    for (let i = 0; i + 12 <= pe.exceptions.size && at + i + 12 <= pe.buf.length; i += 12) {
        const begin = pe.buf.readUInt32LE(at + i);
        if (begin) out.push([begin, pe.buf.readUInt32LE(at + i + 4), pe.buf.readUInt32LE(at + i + 8)]);
    }
    return out.sort((a, b) => a[0] - b[0]);
}

function entryAt(entries, rva) {
    let lo = 0;
    let hi = entries.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (rva < entries[mid][0]) hi = mid - 1;
        else if (rva >= entries[mid][1]) lo = mid + 1;
        else return entries[mid];
    }
    return null;
}

// Where the function an entry belongs to starts: a function split into several ranges chains each back to the first.
function rootOf(pe, entry) {
    let [begin, , unwind] = entry;
    for (let i = 0; i < 32; i++) {
        let parent = null;
        if (unwind & 1) parent = fileAt(pe, unwind - 1);
        else {
            const info = fileAt(pe, unwind);
            if (info === null || !((pe.buf[info] >> 3) & 4)) break;
            parent = info + 4 + 2 * ((pe.buf[info + 2] + 1) & ~1);
        }
        if (parent === null || parent + 12 > pe.buf.length) break;
        begin = pe.buf.readUInt32LE(parent);
        unwind = pe.buf.readUInt32LE(parent + 8);
    }
    return begin;
}

// Every "load the address of" (lea reg, [rip+x]) in the code: calls back with (where it is, where it points).
function eachLoad(pe, visit) {
    for (const s of pe.sections) {
        if (!s.code) continue;
        const end = Math.min(s.file + s.size, pe.buf.length);
        for (let i = pe.buf.indexOf(0x8D, s.file + 1); i >= 0 && i + 6 <= end; i = pe.buf.indexOf(0x8D, i + 1)) {
            if ((pe.buf[i - 1] & 0xFB) !== 0x48 || (pe.buf[i + 1] & 0xC7) !== 0x05) continue;
            const at = s.rva + (i - 1 - s.file);
            visit(at, at + 7 + pe.buf.readInt32LE(i + 2));
        }
    }
}

// The text at a place in the data, when it is a qualified name of the mod's own.
function nameAt(pe, rva) {
    const s = sectionOf(pe, rva);
    if (!s || s.code) return null;
    const at = s.file + (rva - s.rva);
    if (at > 0 && pe.buf[at - 1] !== 0) return null; // the middle of a longer text
    const end = pe.buf.indexOf(0, at);
    if (end < 0 || end - at < 4 || end - at > 200) return null;
    const text = pe.buf.toString('latin1', at, end);
    if (!NAME.test(text) || LIBRARIES.has(text.slice(0, text.indexOf('::')))) return null;
    return text;
}

// offsets: places in the file's code (return addresses). -> Map offset -> { name } | { candidates } (nothing when the
// function points at no name).
function namesIn(pe, offsets) {
    const entries = table(pe);
    const wanted = new Map(); // function start -> offsets in it
    for (const offset of offsets) {
        const e = entryAt(entries, offset - 1); // the call is before the return address
        if (!e) continue;
        const root = rootOf(pe, e);
        wanted.set(root, [...(wanted.get(root) || []), offset]);
    }
    const out = new Map();
    if (!wanted.size) return out;
    const roots = new Map(); // entry start -> root
    const functionOf = (rva) => {
        const e = entryAt(entries, rva);
        if (!e) return null;
        if (!roots.has(e[0])) roots.set(e[0], rootOf(pe, e));
        return roots.get(e[0]);
    };
    const found = new Map([...wanted.keys()].map((r) => [r, new Set()])); // function -> names it points at
    const users = new Map(); // name -> every function pointing at it
    eachLoad(pe, (at, target) => {
        const name = nameAt(pe, target);
        if (!name) return;
        const f = functionOf(at);
        if (!users.has(name)) users.set(name, new Set());
        users.get(name).add(f);
        if (found.has(f)) found.get(f).add(name);
    });
    for (const [root, names] of found) {
        if (!names.size) continue;
        const list = [...names];
        const answer = list.length === 1 && users.get(list[0]).size === 1
            ? { name: list[0] }
            : { candidates: list.slice(0, MAX_CANDIDATES) };
        for (const offset of wanted.get(root)) out.set(offset, answer);
    }
    return out;
}

const key = (module, offset) => `${String(module).toLowerCase()}+${String(offset).toLowerCase()}`;

const isMod = (m) => { const k = kinds.kindOf(m.name, m.path); return !kinds.isVictimKind(k) && k !== 'overlay' && !kinds.isOurs(m.name); };

// The names for a dump's walked lines in mod files: { "module+offset": { name } | { candidates } }. `dump` is the
// reader's answer. A file that is gone or is another build gives nothing.
function find(dump, { read = fs.readFileSync, size = (f) => fs.statSync(f).size } = {}) {
    const modules = new Map(((dump && dump.modules) || []).map((m) => [m.name.toLowerCase(), m]));
    const wanted = new Map(); // module -> offsets
    for (const f of (dump && dump.walk) || []) {
        const m = f.module && modules.get(f.module.toLowerCase());
        if (!m || !f.offset || !/\.dll$/i.test(m.name) || !m.path || !isMod(m)) continue;
        if (!wanted.has(m)) wanted.set(m, new Set());
        wanted.get(m).add(f.offset);
    }
    const out = {};
    for (const [m, offsets] of wanted) {
        try {
            if (size(m.path) > MAX_FILE) continue;
            const pe = open(read(m.path));
            if (!pe || pe.timestamp !== m.timestamp || pe.imageSize !== m.size) continue;
            const names = namesIn(pe, [...offsets].map((o) => parseInt(o, 16)));
            for (const o of offsets) {
                const answer = names.get(parseInt(o, 16));
                if (answer) out[key(m.name, o)] = answer;
            }
        } catch { /* unreadable: no name */ }
    }
    return out;
}

module.exports = { find, open, namesIn, key, NAME, VERSION };
