'use strict';
// How long one x64 instruction is, and which parts it has: enough to read a function from its start without mistaking
// bytes inside one instruction for another. It knows the instructions compilers ordinarily write; anything else (and
// every VEX/EVEX one) is null, and the caller proves nothing. Written for ModRewind from the processor makers' public
// opcode tables.

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

// One-byte opcodes by what follows them. imm: 1, 2, 4 bytes, or 'z' (2 with the 66 prefix, else 4).
const ONE = new Map();
const add = (map, codes, modrm, imm = 0) => { for (const c of codes) map.set(c, { modrm, imm }); };
for (let base = 0x00; base <= 0x38; base += 8) { // add, or, adc, sbb, and, sub, xor, cmp
    add(ONE, range(base, base + 3), true);
    add(ONE, [base + 4], false, 1);
    add(ONE, [base + 5], false, 'z');
}
add(ONE, [0x63, ...range(0x84, 0x8F), ...range(0xD0, 0xD3), 0xFE, 0xFF], true);
add(ONE, [0x69, 0x81, 0xC7], true, 'z');
add(ONE, [0x6B, 0x80, 0x83, 0xC0, 0xC1, 0xC6], true, 1);
add(ONE, [...range(0x50, 0x5F), ...range(0x90, 0x99), ...range(0x9B, 0x9F), ...range(0xA4, 0xA7), ...range(0xAA, 0xAF), 0xC3, 0xC9, 0xCB, 0xCC, 0xF4, 0xF5, ...range(0xF8, 0xFD)], false);
add(ONE, [0x6A, 0xA8, ...range(0x70, 0x7F), ...range(0xB0, 0xB7), 0xCD, ...range(0xE0, 0xE3), 0xEB], false, 1);
add(ONE, [0xC2], false, 2);
add(ONE, [0x68, 0xA9, 0xE8, 0xE9], false, 'z');
add(ONE, range(0xB8, 0xBF), false, 'v'); // mov reg, imm: 8 bytes with REX.W
add(ONE, [0xF6, 0xF7], true, 'group'); // an immediate only for "test"

// The same after 0F.
const TWO = new Map();
add(TWO, [0x05, 0x0B, 0x31, 0xA2, ...range(0xC8, 0xCF)], false);
add(TWO, range(0x80, 0x8F), false, 4);
add(TWO, [0x0D, ...range(0x10, 0x17), ...range(0x18, 0x1F), ...range(0x28, 0x2F), ...range(0x40, 0x6F), ...range(0x74, 0x76), 0x7E, 0x7F,
    ...range(0x90, 0x9F), 0xA3, 0xA5, 0xAB, 0xAD, 0xAE, 0xAF, ...range(0xB0, 0xB8), ...range(0xBB, 0xBF), 0xC0, 0xC1, 0xC3, ...range(0xD0, 0xFE)], true);
add(TWO, [...range(0x70, 0x73), 0xA4, 0xAC, 0xBA, 0xC2, 0xC4, 0xC5, 0xC6], true, 1);

const PREFIXES = new Set([0x66, 0x67, 0xF0, 0xF2, 0xF3, 0x2E, 0x36, 0x3E, 0x26, 0x64, 0x65]);

// The instruction at bytes[at]: { length, two, op, rex, mod, reg, rm } or null. reg and rm are full register numbers
// (REX included); mod is null without a ModRM byte.
function decode(bytes, at) {
    let i = at;
    let short = false;
    while (PREFIXES.has(bytes[i])) {
        if (bytes[i] === 0x66) short = true;
        if (bytes[i] === 0x67) return null;
        i++;
    }
    let rex = 0;
    if ((bytes[i] & 0xF0) === 0x40) rex = bytes[i++];
    const two = bytes[i] === 0x0F;
    if (two) i++;
    const op = bytes[i++];
    const kind = (two ? TWO : ONE).get(op);
    if (!kind) return null;
    let mod = null;
    let reg = null;
    let rm = null;
    if (kind.modrm) {
        const m = bytes[i++];
        mod = m >> 6;
        reg = ((m >> 3) & 7) | ((rex & 4) << 1);
        rm = (m & 7) | ((rex & 1) << 3);
        let base = m & 7;
        if (mod !== 3 && base === 4) base = bytes[i++] & 7; // SIB
        if (mod === 1) i += 1;
        else if (mod === 2 || (mod === 0 && base === 5)) i += 4;
    }
    let imm = kind.imm;
    if (imm === 'z') imm = short ? 2 : 4;
    else if (imm === 'v') imm = rex & 8 ? 8 : short ? 2 : 4;
    else if (imm === 'group') imm = (reg & 7) > 1 ? 0 : op === 0xF6 ? 1 : short ? 2 : 4;
    i += imm;
    return i <= bytes.length ? { length: i - at, two, op, rex, mod, reg, rm } : null;
}

// The instructions from the start of `bytes` up to `end` (an offset that must fall between two of them), or null.
function upTo(bytes, end) {
    const out = [];
    for (let i = 0; i < end;) {
        const x = decode(bytes, i);
        if (!x || i + x.length > end) return null;
        out.push({ at: i, ...x });
        i += x.length;
    }
    return out;
}

module.exports = { decode, upTo };
