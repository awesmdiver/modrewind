'use strict';
// Windows' C runtime stops the game (fast-fail 5, "invalid argument") when it is handed a value it will not take. The
// code 5 is why it stopped, not the value. Which value was empty is said only when the runtime's own file on this PC,
// the very build in the dump (timestamp and size), proves it:
//   - the walk shows the runtime function that complained, at the call it complained from;
//   - exactly one jump leads into that complaint, nothing runs into it from above, and the jump is taken when the
//     function's first argument is zero;
//   - and the runtime function that called it had kept its own first argument in a register, passed that register on as
//     the first argument, and the register is still zero in the dump, untouched by the failing function.
// The code is read an instruction at a time (x64-length.js), so bytes inside one instruction never pass as another.
// Anything else gives the function's name only, or null. Reads that one file; never memory from the dump.
//
// Written by us, from reading crash dumps.

const fs = require('fs');
const x64 = require('./x64-length');

// What the first argument of these C functions is (the C standard's own order).
const FIRST_ARGUMENT = {
    fread: 'buffer', fread_s: 'buffer', _fread_nolock_s: 'buffer', fwrite: 'buffer', _fwrite_nolock: 'buffer',
    fclose: 'file', fseek: 'file', _fseeki64: 'file', ftell: 'file',
};
// The registers (by their number in an instruction) still as they were when the dump was written: the runtime's
// complaint handling uses RBX and RDI itself.
const KEPT = { R12: 12, R13: 13, R14: 14, R15: 15, RSI: 6 };
const RCX = 1;
const RSP = 4;
// How a function saves that register before using it: "push", or "mov [rsp+n], register". It must before changing it.
const SAVES = { R12: [[0x41, 0x54], [0x4C, 0x89, 0x64, 0x24]], R13: [[0x41, 0x55], [0x4C, 0x89, 0x6C, 0x24]],
    R14: [[0x41, 0x56], [0x4C, 0x89, 0x74, 0x24]], R15: [[0x41, 0x57], [0x4C, 0x89, 0x7C, 0x24]], RSI: [[0x56], [0x48, 0x89, 0x74, 0x24]] };

// The code and exported names of a 64-bit program file, only when it is the build asked for.
function image(file, { timestamp, size }) {
    let b;
    try { b = fs.readFileSync(file); } catch { return null; }
    try {
        const nt = b.readUInt32LE(0x3C);
        if (b.readUInt16LE(0) !== 0x5A4D || b.readUInt32LE(nt) !== 0x4550) return null;
        const opt = nt + 24;
        if (b.readUInt16LE(opt) !== 0x20B || b.readUInt32LE(nt + 8) !== timestamp || b.readUInt32LE(opt + 56) !== size) return null;
        const sections = [];
        for (let i = 0, at = opt + b.readUInt16LE(nt + 20); i < b.readUInt16LE(nt + 6); i++, at += 40) {
            sections.push({ rva: b.readUInt32LE(at + 12), length: b.readUInt32LE(at + 16), at: b.readUInt32LE(at + 20) });
        }
        const offset = (rva) => {
            const s = sections.find((x) => rva >= x.rva && rva < x.rva + x.length);
            return s ? s.at + (rva - s.rva) : -1;
        };
        const code = (rva, length) => {
            const at = offset(rva);
            return at >= 0 && at + length <= b.length ? b.subarray(at, at + length) : null;
        };
        const exports = [];
        const dir = offset(b.readUInt32LE(opt + 112));
        const [functions, names, ordinals] = [28, 32, 36].map((x) => offset(b.readUInt32LE(dir + x)));
        for (let i = 0; i < b.readUInt32LE(dir + 24); i++) {
            const name = offset(b.readUInt32LE(names + i * 4));
            exports.push({ rva: b.readUInt32LE(functions + b.readUInt16LE(ordinals + i * 2) * 4), name: b.toString('latin1', name, b.indexOf(0, name)) });
        }
        exports.sort((x, y) => x.rva - y.rva);
        return { code, exports };
    } catch { return null; }
}

// The exported function an address is in: the nearest one that starts at or before it.
function inside(pe, rva) {
    let best = null;
    for (const e of pe.exports) {
        if (e.rva > rva) break;
        best = e;
    }
    return best && rva - best.rva < 0x800 ? best : null;
}

const has = (bytes, from, to, pattern) => {
    for (let i = from; i + pattern.length <= to; i++) if (pattern.every((v, k) => bytes[i + k] === v)) return true;
    return false;
};

// "mov to, from" between two whole registers.
const moves = (x) => (!x.two && x.mod === 3 && x.rex & 8 ? (x.op === 0x8B ? { to: x.reg, from: x.rm } : x.op === 0x89 ? { to: x.rm, from: x.reg } : null) : null);

// An instruction a function opens with that leaves RCX as it came: a store, a push, making room on the stack, a copy
// into another register, a test, or a jump away when a test says so.
function leavesFirst(x) {
    if (x.two) return x.op >= 0x80 && x.op <= 0x8F;
    if ((x.op >= 0x50 && x.op <= 0x57) || (x.op >= 0x70 && x.op <= 0x7F) || x.op === 0x85) return true;
    if (x.op === 0x83) return x.mod === 3 && x.rm === RSP;
    if (x.op === 0x89) return x.mod !== 3 || x.rm !== RCX;
    return x.op === 0x8B && x.reg !== RCX;
}

// May this instruction change register r? Says yes whenever it is not clearly only reading it.
function mayChange(x, r) {
    if (!x.two && (x.op & 0xF8) === 0x58) return ((x.op & 7) | ((x.rex & 1) << 3)) === r; // pop
    if (!x.two && (x.op & 0xF8) === 0xB8) return ((x.op & 7) | ((x.rex & 1) << 3)) === r; // mov reg, number
    if (x.mod === null) return false;
    const reads = x.op === 0x85 || x.op === 0x39;
    if (x.reg === r && !(!x.two && (reads || x.op === 0x89))) return true;
    return x.mod === 3 && x.rm === r && !(!x.two && (reads || x.op === 0x8B || x.op === 0x3B));
}

// Which of the kept registers carries the caller's own first argument into the call returning to `back`: copied from
// RCX as the caller opened, not changed since, and put back into RCX by the instruction just before the call.
function carried(pe, caller, back, called) {
    const length = back - caller.rva;
    const body = length > 5 && length <= 0x800 ? pe.code(caller.rva, length) : null;
    const code = body && x64.upTo(body, length);
    if (!code || code.length < 3) return null;
    const call = code[code.length - 1];
    if (call.two || call.op !== 0xE8 || back + body.readInt32LE(call.at + 1) !== called) return null;
    const last = moves(code[code.length - 2]);
    if (!last || last.to !== RCX) return null;
    for (let i = 0; i < code.length - 2 && leavesFirst(code[i]); i++) {
        const m = moves(code[i]);
        if (m && m.from === RCX && m.to === last.from) {
            return code.slice(i + 1, -2).some((x) => mayChange(x, last.from)) ? null : last.from;
        }
    }
    return null;
}

// The proof, for the failing function `fn` that complained from the call returning to `back`, called by `caller` at the
// call returning to `from`. -> the register that shows the empty first argument, or null.
function provedEmpty(pe, fn, back, caller, from, registers) {
    // The complaint: call _errno; mov dword ptr [rax], 22 (EINVAL); call _invalid_parameter_noinfo.
    const block = back - 16;
    const complaint = pe.code(block, 16);
    if (!complaint || complaint[0] !== 0xE8 || complaint.readUInt32LE(5) !== 0x001600C7 || complaint[11] !== 0xE8) return null;
    const length = 0x600;
    const body = pe.code(fn.rva, length);
    if (!body || block <= fn.rva || block >= fn.rva + length) return null;
    // Read from the function's start, the complaint begins an instruction, and what is above it ends there (ret).
    const code = x64.upTo(body, block - fn.rva);
    const above = code && code[code.length - 1];
    if (!above || above.two || above.op !== 0xC3) return null;
    // Every byte that could be a jump, so that none is missed; one inside another instruction only makes this stricter.
    const jumps = [];
    for (let i = 0; i + 6 <= length; i++) {
        const next = fn.rva + i;
        if (body[i] === 0x0F && (body[i + 1] & 0xF0) === 0x80) jumps.push({ i, to: next + 6 + body.readInt32LE(i + 2), zero: body[i + 1] === 0x84 });
        else if (body[i] === 0xE9) jumps.push({ i, to: next + 5 + body.readInt32LE(i + 1), zero: false });
        else if (body[i] === 0xEB || (body[i] & 0xF0) === 0x70) jumps.push({ i, to: next + 2 + body.readInt8(i + 1), zero: body[i] === 0x74 });
    }
    // One way in: a real instruction, taken when "test rcx, rcx" just before it found zero.
    const into = jumps.filter((j) => j.to === block);
    if (into.length !== 1 || !into[0].zero) return null;
    const j = code.findIndex((x) => x.at === into[0].i);
    const test = j > 0 ? code[j - 1] : null;
    if (!test || test.two || test.op !== 0x85 || !(test.rex & 8) || test.mod !== 3 || test.reg !== RCX || test.rm !== RCX) return null;
    // RCX is still the argument there, and nothing jumps in between the test and its jump.
    if (!code.slice(0, j - 1).every(leavesFirst) || jumps.some((x) => x.to === fn.rva + into[0].i)) return null;
    const kept = carried(pe, caller, from, fn.rva);
    const register = Object.keys(KEPT).find((r) => KEPT[r] === kept);
    if (!register || SAVES[register].some((p) => has(body, 0, into[0].i, p))) return null;
    return registers[register] !== undefined && Number(registers[register]) === 0 ? register : null;
}

// dump: the reader's answer. -> { function (the C function the game's side called), argument ('buffer' | 'file' |
// null: not proved), register, from (the file that called the runtime) } or null.
function find(dump, { file = null } = {}) {
    const ex = dump && dump.exception;
    if (!ex || Number(ex.code) !== 0xC0000409 || ex.fastFail !== 5) return null;
    const runtime = (dump.modules || []).find((m) => String(m.name).toLowerCase() === 'ucrtbase.dll');
    if (!runtime || !ex.at || String(ex.at.module).toLowerCase() !== 'ucrtbase.dll') return null;
    const pe = image(file || runtime.path, runtime);
    if (!pe) return null;
    const walk = dump.walk || [];
    const end = walk.findIndex((f) => String(f.module).toLowerCase() !== 'ucrtbase.dll');
    const frames = (end < 0 ? walk : walk.slice(0, end)).map((f) => ({ at: parseInt(f.offset, 16) }));
    for (const f of frames) f.fn = inside(pe, f.at);
    // The complaint's frames come first; the failing function is the one that called _invalid_parameter_noinfo.
    const complain = pe.exports.find((e) => e.name === '_invalid_parameter_noinfo');
    if (!complain) return null;
    const i = frames.findIndex((f) => f.fn && f.fn.rva === complain.rva);
    const failing = i >= 0 ? frames[i + 1] : null;
    if (!failing || !failing.fn) return null;
    const outer = frames[frames.length - 1].fn;
    if (!outer || !FIRST_ARGUMENT[outer.name]) return null;
    const caller = frames[i + 2] && frames[i + 2].fn;
    const call = pe.code(failing.at - 5, 5);
    const direct = call && call[0] === 0xE8 && failing.at + call.readInt32LE(1) === complain.rva;
    // The same first argument all the way out: fread -> fread_s -> _fread_nolock_s hand it straight on.
    const sameFirst = direct && caller && FIRST_ARGUMENT[failing.fn.name] && FIRST_ARGUMENT[failing.fn.name] === FIRST_ARGUMENT[outer.name];
    const register = sameFirst ? provedEmpty(pe, failing.fn, failing.at, caller, frames[i + 2].at, dump.registers || {}) : null;
    return {
        function: outer.name,
        argument: register ? FIRST_ARGUMENT[outer.name] : null,
        register: register || undefined,
        from: end >= 0 ? walk[end].module : null,
    };
}

module.exports = { find };
