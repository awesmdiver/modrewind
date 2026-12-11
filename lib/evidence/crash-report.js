'use strict';
// Reads Skyrim's crash report as Crash Logger SSE/AE or Trainwreck writes it (crash-*.log under
// Documents\My Games\<game>\SKSE).
// Takes out the facts only: the error, the process id, the call stack (module and offset, whether Crash Logger marks
// the line probable or found by a stack scan, the function it resolved), the registers and the objects it names (a record and its plugin, such as
// "Forsworn" from Madmen.esp), the loaded modules and the plugin list. Interprets nothing.
// Older Crash Logger versions ("PROBABLE CALL STACK:", no [P]/[S]) read the same way. Other loggers
// (NetScriptFramework) give { readable: false }.
// Trainwreck's layout (read from v1.4.0 reports players posted publicly, 2026-12-10; our own code) is indented with
// spaces and holds no crash time, process id, plugin (.esp) list or record names, so those stay empty.

const MODULE = String.raw`(.+?\.(?:[dD][lL][lL]|[eE][xX][eE]|[aA][sS][iI]))\+(?:0x)?([0-9A-Fa-f]+)`; // KERNEL32.DLL comes in capitals

// The function Crash Logger resolved for a call-stack line, without its source path (that holds the mod author's own
// folders), return type, parameters or decorated name: "SKSEConfig::RegisterTwoPartObjectMenu::OnMenuEvent". The text
// after the line's first "|" reads "<source path>:<line> <signature> [<decorated name>] ... | params: ...". null when
// the line has none (the game's own lines give an Address Library id instead).
const FN_MAX = 160;
function functionName(body) {
    const bar = body.indexOf('|');
    if (bar === -1) return null;
    let s = body.slice(bar + 1).split(/\s\|\s/)[0].trim();
    const src = /^.*?:\d+\s+/.exec(s); // the source path and line (a drive letter's colon has no digits after it)
    if (src) s = s.slice(src[0].length);
    if (!s) return null;
    // The signature stops at its parameters, or at the decorated name when there are none.
    let depth = 0;
    let stop = s.length;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '<') depth++;
        else if (ch === '>' && s[i - 1] !== '-') depth = Math.max(0, depth - 1);
        else if (depth === 0 && ch === '(' && !/operator\s*$/.test(s.slice(0, i))) { stop = i; break; }
        else if (depth === 0 && ch === '[' && /\s$/.test(s.slice(0, i))) { stop = i; break; }
    }
    // The name is the last word outside <...>: "static void Hooks::thunk" gives "Hooks::thunk"; "operator new" stays whole.
    const words = [];
    let cur = '';
    depth = 0;
    for (const ch of s.slice(0, stop).trim()) {
        if (ch === '<') depth++;
        else if (ch === '>') depth = Math.max(0, depth - 1);
        if (ch === ' ' && depth === 0) { if (cur) words.push(cur); cur = ''; } else cur += ch;
    }
    if (cur) words.push(cur);
    if (!words.length) return null;
    let name = words[words.length - 1];
    if (words.length >= 2 && /(^|::)operator$/.test(words[words.length - 2])) name = `${words[words.length - 2]} ${name}`;
    if (/[\\/]|^[A-Za-z]:/.test(name)) return null; // never a path
    if (/^(\?+|<unknown>)$/i.test(name)) return null; // a placeholder is not a name
    return name.length > FN_MAX? `${name.slice(0, FN_MAX - 1)}…` : name;
}
// A section header: "REGISTERS:", "CALL STACK ([P]robable / [S]tack scan):"
const SECTION = /^([A-Z][A-Z0-9 ]*?)(?: \(.*\))?:\s*$/;

// A name Crash Logger read from freed memory is junk: control characters or unreadable bytes.
const cleanName = (s) => (s && !/[\u0000-\u001f�]/.test(s) ? s : null);

function parseObject(text) {
    // `(TESNPC*) "Forsworn" [0xFE14B0B5] ("Madmen.esp")`; the trailing quoted name repeats the first.
    const m = /^\((`?[^)]*?)\*?\)\s*(?:"([^"]*)")?\s*(?:\[(0x[0-9A-Fa-f]+)\])?\s*(?:\("([^"]+\.(?:esp|esm|esl))"\))?/i.exec(text.trim());
    if (!m) return null;
    const type = m[1].replace(/\*$/, '');
    if (/->|^void$|^size_t$|^char$/.test(type)) return null; // a plain pointer or number, not an object
    return { type, name: cleanName(m[2]), formId: m[3] || null, plugin: m[4] || null };
}

const hexOffset = (s) => `0x${s.replace(/^0+(?=.)/, '').toUpperCase()}`;
const EXCEPTION = /^Unhandled exception "([^"]+)" at (0x[0-9A-Fa-f]+)(?:\s+(.+?\.(?:dll|exe|asi))\+(?:0x)?([0-9A-Fa-f]+))?/i;
// A register line; some have nothing after the value.
const REGISTER = /^(R[A-Z0-9]{1,3})\s+(0x[0-9A-Fa-f]+)(?:\s+(.*))?$/;
const registerFrom = (r) => ({ value: r[2], text: (r[3] || '').trim(), object: parseObject(r[3] || '') });

const errorFrom = (ex) => ({ name: ex[1], address: ex[2], module: ex[3] || null, offset: ex[4] ? hexOffset(ex[4]) : null, detail: null });

// Trainwreck names itself on the report's second line.
const TRAINWRECK = /^trainwreck v(\d+(?:\.\d+)*)\s*$/im;
const isTrainwreck = (text) => TRAINWRECK.test(text.slice(0, 300));

// Sections start at the left edge; their lines are indented 4 spaces, details under a line 8. A frame's details (the
// source file, the instruction) are not read: the source path holds the mod author's own folders.
function parseTrainwreck(text, out) {
    out.logger = `Trainwreck ${TRAINWRECK.exec(text)[1]}`;
    let section = null;
    let module = null;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/\s+$/, '');
        if (!line) continue;
        if (!line.startsWith(' ')) {
            const g = /^Skyrim(?:SE|VR)? v(\d+\.\d+\.\d+)/i.exec(line);
            const ex = EXCEPTION.exec(line);
            const sec = SECTION.exec(line);
            if (g && !out.gameVersion) out.gameVersion = g[1];
            else if (ex) out.error = errorFrom(ex);
            else if (sec) { section = sec[1]; module = null; }
            continue;
        }
        const detail = /^ {8}/.test(line);
        const body = line.trim();
        if (section === 'MODULES') {
            if (!detail) { module = { name: body, base: null }; out.modules.push(module); continue; }
            const a = /^Address:\s*(0x[0-9A-Fa-f]+)/.exec(body);
            if (a && module) module.base = a[1];
            continue;
        }
        if (detail) continue;
        if (section === 'PROBABLE CALL STACK') {
            const f = new RegExp(String.raw`^\[\s*(\d+)\s*\]\s*(0x[0-9A-Fa-f]+)(?:\s+${MODULE}(?:\s+(.+))?)?`).exec(body);
            if (!f) continue;
            const symbol = f[5] && !f[5].startsWith('?') ? f[5] : null; // a decorated C++ name says nothing to a reader
            out.frames.push({
                index: Number(f[1]), how: 'stack', address: f[2],
                module: f[3] ? f[3].trim() : null, offset: f[4] ? hexOffset(f[4]) : null,
                fn: symbol ? functionName(`|${symbol}`) : null,
            });
        } else if (section === 'REGISTERS') {
            const r = REGISTER.exec(body);
            if (r) out.registers[r[1]] = registerFrom(r);
        } else if (section === 'SYSTEM SPECS') {
            const ram = /^RAM:\s*([\d.]+)\s*GiB\s*\/\s*([\d.]+)\s*GiB/i.exec(body); // used / installed
            if (ram) out.memory = { pcUsedGB: Number(ram[1]), pcTotalGB: Number(ram[2]) };
        } else if (section === 'SCRIPT EXTENDER PLUGINS') {
            const m = /^(.+?\.dll)(?:\s+v(\S+))?$/i.exec(body);
            if (m) out.sksePlugins.push({ name: m[1], version: m[2] || null });
        }
    }
    out.readable = !!(out.error && out.frames.length);
    return out;
}

function parse(text) {
    const out = {
        readable: false, crashTime: null, gameVersion: null, logger: null,
        error: null, processId: null, threadId: null, uptimeMs: null,
        frames: [], registers: {}, objects: [], modules: [], sksePlugins: [], plugins: [],
        memory: null,
        // Newer Crash Logger sections (empty in older reports).
        gameState: [], access: [], loadingModels: [], missingMasters: [],
    };
    if (typeof text !== 'string') return out;
    if (isTrainwreck(text)) return parseTrainwreck(text, out);
    const lines = text.split(/\r?\n/);
    let section = null;
    let lastReg = null;
    let bare = false; // the register line names no record: Crash Logger before 1.20.1 writes it on the lines below
    let modelPart = null;
    for (const raw of lines) {
        const line = raw.replace(/\s+$/, '');
        if (!out.crashTime) {
            const t = /^CRASH TIME:\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(line);
            if (t) { out.crashTime = t[1]; continue; }
        }
        if (!out.gameVersion) {
            const g = /^Skyrim ?(?:SSE|SE|AE|VR)? ?v(\d+\.\d+\.\d+)/i.exec(line);
            if (g) { out.gameVersion = g[1]; continue; }
        }
        if (!out.logger) {
            const l = /^(CrashLogger\S*) v?(\d[0-9.-]*)/i.exec(line);
            if (l) { out.logger = `${l[1]} ${l[2]}`; continue; }
        }
        const ex = EXCEPTION.exec(line);
        if (ex) {
            out.error = errorFrom(ex);
            continue;
        }
        if (out.error && !out.error.detail && /^(Access Violation|Tried to|Fast fail|Exception Code)/i.test(line)) out.error.detail = line.trim();
        const sec = SECTION.exec(line);
        if (sec && !line.startsWith('\t')) {
            section = sec[1];
            lastReg = null;
            continue;
        }
        if (!line.startsWith('\t')) continue;
        const body = line.slice(1);
        if (/CALL STACK/.test(section || '')) {
            const f = new RegExp(String.raw`^\[\s*(\d+)\s*\]\s*(?:\[([PS])\]\s*)?(0x[0-9A-Fa-f]+)(?:\s+${MODULE})?`).exec(body);
            if (f) {
                out.frames.push({
                    index: Number(f[1]),
                    how: f[2] === 'P' ? 'probable' : f[2] === 'S' ? 'scan' : 'stack',
                    address: f[3],
                    module: f[4] ? f[4].trim() : null,
                    offset: f[5] ? `0x${f[5].replace(/^0+(?=.)/, '').toUpperCase()}` : null,
                    fn: functionName(body),
                });
            }
        } else if (section === 'REGISTERS') {
            const r = REGISTER.exec(body);
            if (r) {
                lastReg = r[1];
                const reg = out.registers[r[1]] = registerFrom(r);
                bare = !!(reg.object && !reg.object.plugin && !reg.object.formId);
            } else if (lastReg && /^\t/.test(body)) {
                const obj = out.registers[lastReg].object;
                if (!obj) continue;
                const fn = /GetFullName:\s*"([^"]*)"/.exec(body);
                if (fn && !obj.name) obj.name = cleanName(fn[1]);
                // The record's own lines are one step in; deeper ones are about the place it sits in.
                const own = bare ? /^\t(File|FormID|Name):\s*(.+)$/.exec(body) : null;
                if (!own) continue;
                const quoted = /^"([^"]*)"$/.exec(own[2]);
                if (own[1] === 'File' && quoted && /\.(esp|esm|esl)$/i.test(quoted[1])) obj.plugin = obj.plugin || quoted[1];
                else if (own[1] === 'FormID' && /^0x[0-9A-Fa-f]+$/.test(own[2])) obj.formId = obj.formId || own[2];
                else if (own[1] === 'Name' && quoted) obj.name = obj.name || cleanName(quoted[1]);
            }
        } else if (section === 'POSSIBLE RELEVANT OBJECTS') {
            const o = /^(R[A-Z0-9]{1,3}|RSP\+(?:0x)?[0-9A-Fa-f]+):\s+(.*)$/.exec(body);
            if (o) {
                const obj = parseObject(o[2]);
                if (obj) out.objects.push({ where: o[1], ...obj });
            }
        } else if (section === 'PROCESS INFO') {
            const p = /^Process ID:\s*(\d+)/.exec(body);
            if (p) out.processId = Number(p[1]);
            const th = /^Crash Thread ID:\s*(\d+)/.exec(body);
            if (th) out.threadId = Number(th[1]);
            const up = /^Process Uptime:.*\((\d+)ms\)/.exec(body);
            if (up) out.uptimeMs = Number(up[1]);
        } else if (section === 'SYSTEM SPECS') {
            // How full memory was at the crash (See why's "What else was running"): the PC's memory, Skyrim's own
            // (its working set, as Task Manager counts it) and the graphics card's.
            const mem = () => (out.memory = out.memory || {});
            const pm = /^PHYSICAL MEMORY:\s*([\d.]+)\s*GB\s*\/\s*([\d.]+)\s*GB/i.exec(body);
            if (pm) Object.assign(mem(), { pcUsedGB: Number(pm[1]), pcTotalGB: Number(pm[2]) });
            const ws = /^PROCESS MEMORY:.*Working Set:\s*([\d.]+)\s*MB/i.exec(body);
            if (ws) mem().skyrimMB = Number(ws[1]);
            const gm = /^GPU MEMORY:\s*([\d.]+)\s*\/\s*([\d.]+)\s*GB/i.exec(body);
            if (gm) Object.assign(mem(), { gpuUsedGB: Number(gm[1]), gpuTotalGB: Number(gm[2]) });
        } else if (section === 'GAME STATE') {
            out.gameState.push(body.trim());
        } else if (section === 'ACCESS VIOLATION ANALYSIS') {
            if (/^(RIP =|Instruction:|Base Register:|Computed Address:|Fault Address:)/.test(body)) out.access.push(body.trim().replace(/\s{2,}/g, ' '));
        } else if (section === 'MODEL LOADING') {
            // "loading now" and a Demand still "(in progress)" are the model being loaded; the other recent requests
            // are only recent, so they are left alone.
            if (!body.startsWith('\t')) { modelPart = /^loading now/.test(body) ? 'now' : 'demand'; continue; }
            const m = modelPart === 'now' ? /^\t\[RSP\+0x[0-9A-Fa-f]+\]\s+(.+)$/.exec(body) : /^\t\s*[\d.]+ ms ago\s+(.+?)\s+\(in progress\)$/.exec(body);
            if (m && !out.loadingModels.some((x) => x.toLowerCase() === m[1].toLowerCase())) out.loadingModels.push(m[1]);
        } else if (section === 'MISSING MASTERS') {
            // "A.esp -> B.esp -> C.esm: NOT FOUND": the last file is missing, the one before it needs it.
            const m = /^(.+): NOT FOUND$/.exec(body);
            const chain = m ? m[1].split(' -> ') : [];
            if (chain.length < 2) continue;
            const missing = chain[chain.length - 1];
            let hit = out.missingMasters.find((x) => x.missing.toLowerCase() === missing.toLowerCase());
            if (!hit) out.missingMasters.push(hit = { missing, neededBy: [] });
            if (!hit.neededBy.includes(chain[chain.length - 2])) hit.neededBy.push(chain[chain.length - 2]);
        } else if (section === 'MODULES') {
            const m = /^(.+?)\s+(0x[0-9A-Fa-f]+)\s*$/.exec(body);
            if (m) out.modules.push({ name: m[1].trim(), base: m[2] });
        } else if (section === 'SKSE PLUGINS') {
            const m = /^(.+?\.dll)(?:\s+v(\S+))?(?:\s+md5:\S*)?\s*$/i.exec(body); // 1.29.0 adds the md5
            if (m) out.sksePlugins.push({ name: m[1], version: m[2] || null });
        } else if (section === 'PLUGINS') {
            // Light plugins read "[FE:  0]".
            const m = /^\[\s*([0-9A-Fa-f]+(?:[:\s]+[0-9A-Fa-f]+)?)\s*\]\s+(.+\.(?:esp|esm|esl))\s*$/i.exec(body);
            if (m) out.plugins.push({ index: m[1].replace(/[:\s]+/, ':'), name: m[2] });
        }
    }
    out.readable = !!(out.error && (out.frames.length || out.crashTime));
    return out;
}

// The crash time as written (local time, no zone) to ms, read as this PC's local time.
function crashTimeMs(report) {
    if (!report || !report.crashTime) return null;
    const [d, t] = report.crashTime.split(' ');
    const [y, mo, da] = d.split('-').map(Number);
    const [h, mi, s] = t.split(':').map(Number);
    return new Date(y, mo - 1, da, h, mi, s).getTime();
}

// Which logger wrote a crash report this reader can't read, from words those loggers put in their reports; null when
// none says. Only for saying "found, but ModRewind can't read this kind yet": nothing else is taken from it.
function loggerOf(text) {
    const s = String(text || '').slice(0, 4000);
    if (/trainwreck/i.test(s)) return 'Trainwreck';
    if (/NetScriptFramework|Unhandled native exception occurred/i.test(s)) return 'NetScriptFramework';
    if (/^CrashLogger/im.test(s)) return 'Crash Logger';
    return null;
}

module.exports = { parse, parseObject, functionName, crashTimeMs, loggerOf };
