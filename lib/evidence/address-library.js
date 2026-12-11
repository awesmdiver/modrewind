'use strict';
// Reads Address Library for SKSE Plugins' database (Data\SKSE\Plugins\versionlib-<version>.bin for AE,
// version-<version>.bin for SE): a list of (id, offset) pairs for one game version, so an offset in the game's exe can
// be named by a stable id and the same place found in another version. Read only.
//
// The file layout is Address Library's own (its format 1 and 2 share the packed pair stream): a header (format, the
// four version numbers, a name, the pointer size, the number of pairs), then each pair packed as a type byte whose low
// four bits say how the id is stored and high four bits how the offset is stored, relative to the previous pair.

const fs = require('fs');
const path = require('path');

function readDatabase(buf) {
    let p = 0;
    const need = (n) => { if (p + n > buf.length) throw new Error('Address Library file is cut off'); };
    const i32 = () => { need(4); const v = buf.readInt32LE(p); p += 4; return v; };
    const u8 = () => { need(1); return buf[p++]; };
    const u16 = () => { need(2); const v = buf.readUInt16LE(p); p += 2; return v; };
    const u32 = () => { need(4); const v = buf.readUInt32LE(p); p += 4; return v; };
    const u64 = () => { need(8); const v = buf.readBigUInt64LE(p); p += 8; return Number(v); };

    const format = i32();
    if (format !== 1 && format !== 2) throw new Error(`Address Library format ${format} is not known`);
    const version = [i32(), i32(), i32(), i32()].join('.');
    const nameLen = i32();
    need(nameLen);
    p += nameLen;
    const ptrSize = i32();
    const count = i32();
    if (count < 0 || count > 10_000_000 || ptrSize <= 0) throw new Error('Address Library header is not valid');

    const ids = new Float64Array(count);
    const offsets = new Float64Array(count);
    let prevId = 0;
    let prevOffset = 0;
    for (let i = 0; i < count; i++) {
        const type = u8();
        const lo = type & 0xF;
        const hi = type >> 4;
        let id;
        switch (lo) {
            case 0: id = u64(); break;
            case 1: id = prevId + 1; break;
            case 2: id = prevId + u8(); break;
            case 3: id = prevId - u8(); break;
            case 4: id = prevId + u16(); break;
            case 5: id = prevId - u16(); break;
            case 6: id = u16(); break;
            case 7: id = u32(); break;
            default: throw new Error('Address Library file is damaged');
        }
        const base = (hi & 8) ? prevOffset / ptrSize : prevOffset;
        let offset;
        switch (hi & 7) {
            case 0: offset = u64(); break;
            case 1: offset = base + 1; break;
            case 2: offset = base + u8(); break;
            case 3: offset = base - u8(); break;
            case 4: offset = base + u16(); break;
            case 5: offset = base - u16(); break;
            case 6: offset = u16(); break;
            case 7: offset = u32(); break;
            default: throw new Error('Address Library file is damaged');
        }
        if (hi & 8) offset *= ptrSize;
        ids[i] = id;
        offsets[i] = offset;
        prevId = id;
        prevOffset = offset;
    }
    return makeDb(version, ids, offsets);
}

function makeDb(version, ids, offsets) {
    const byId = new Map();
    for (let i = 0; i < ids.length; i++) byId.set(ids[i], offsets[i]);
    const order = Array.from(offsets.keys()).sort((a, b) => offsets[a] - offsets[b]);
    const sortedOffsets = order.map((i) => offsets[i]);
    const sortedIds = order.map((i) => ids[i]);
    return {
        version,
        count: ids.length,
        offsetOf: (id) => (byId.has(id) ? byId.get(id) : null),
        // The id at or just before an offset and the distance from it, as Crash Logger shows it ("14194+0x50").
        idAt(offset) {
            let lo = 0;
            let hi = sortedOffsets.length - 1;
            let best = -1;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                if (sortedOffsets[mid] <= offset) { best = mid; lo = mid + 1; } else hi = mid - 1;
            }
            return best < 0 ? null : { id: sortedIds[best], delta: offset - sortedOffsets[best] };
        },
    };
}

// The database for a game version from a Data\SKSE\Plugins folder; null when it is not installed.
const cache = new Map();
function forVersion(pluginsDir, gameVersion) {
    if (!pluginsDir || !gameVersion) return null;
    const parts = String(gameVersion).split('.').concat(['0', '0', '0']).slice(0, 4).join('-');
    const key = `${pluginsDir}|${parts}`;
    if (cache.has(key)) return cache.get(key);
    let db = null;
    for (const name of [`versionlib-${parts}.bin`, `version-${parts}.bin`]) {
        try { db = readDatabase(fs.readFileSync(path.join(pluginsDir, name))); break; } catch { /* not this one */ }
    }
    if (db) cache.set(key, db); // not found is asked again: the player may install it while ModRewind is open
    return db;
}

module.exports = { readDatabase, forVersion, makeDb };
