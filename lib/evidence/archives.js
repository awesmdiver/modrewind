'use strict';
// Which game files sit inside Skyrim's archives (.bsa), read from each archive's own file table: names only, nothing is
// unpacked and nothing is written. Layout (version 104, and 105 for Special Edition): a 36 byte header; one record a
// folder (16 bytes, 24 in 105); then for each folder its name (a length byte, the name, a zero) and one 16 byte record a
// file; then every file name, zero terminated, in the same order. Checked against the real archives on a PC, 2026-12-10.

const fs = require('fs');

const WITH_NAMES = 0x3; // archive flags: folder names and file names are included
const MAX_TABLE = 64 * 1024 * 1024;

// -> the wanted paths (lower case, from Data) that the archive holds, or null when it can't be read.
async function holds(file, wanted) {
    let handle;
    try {
        handle = await fs.promises.open(file, 'r');
        const head = Buffer.alloc(36);
        if ((await handle.read(head, 0, 36, 0)).bytesRead !== 36 || head.toString('latin1', 0, 4) !== 'BSA\0') return null;
        const version = head.readUInt32LE(4);
        if (version !== 104 && version !== 105) return null;
        const flags = head.readUInt32LE(12);
        const folders = head.readUInt32LE(16);
        const files = head.readUInt32LE(20);
        const folderNames = head.readUInt32LE(24);
        const fileNames = head.readUInt32LE(28);
        if ((flags & WITH_NAMES) !== WITH_NAMES) return null;
        const start = 36 + folders * (version === 105 ? 24 : 16);
        const size = folderNames + folders + files * 16 + fileNames; // each folder name has its length byte
        if (size > MAX_TABLE) return null;
        const table = Buffer.alloc(size);
        if ((await handle.read(table, 0, size, start)).bytesRead !== size) return null;

        // Only the wanted file names are looked for, then matched to their folder by their place in the list.
        const bases = new Set(wanted.map((p) => p.slice(p.lastIndexOf('\\') + 1)));
        const names = table.toString('latin1', size - fileNames).toLowerCase().split('\0');
        const at = new Map(); // file number -> name
        for (let i = 0; i < files; i++) if (bases.has(names[i])) at.set(i, names[i]);
        const out = [];
        if (!at.size) return out;
        const want = new Set(wanted);
        const folderCounts = Buffer.alloc(start - 36);
        if ((await handle.read(folderCounts, 0, folderCounts.length, 36)).bytesRead !== folderCounts.length) return null;
        let pos = 0;
        let number = 0;
        for (let f = 0; f < folders; f++) {
            const count = folderCounts.readUInt32LE(f * (version === 105 ? 24 : 16) + 8);
            const len = table.readUInt8(pos);
            const folder = table.toString('latin1', pos + 1, pos + len).toLowerCase();
            pos += 1 + len + count * 16;
            for (const [i, name] of at) {
                if (i >= number && i < number + count && want.has(`${folder}\\${name}`)) out.push(`${folder}\\${name}`);
            }
            number += count;
        }
        return out;
    } catch { return null; } finally { if (handle) await handle.close(); }
}

module.exports = { holds };
