'use strict';
// The facts of one crash, from every source that has it: Skyrim's crash report (Crash Logger), Windows' crash data (a
// .dmp, read by helper/dump-reader) and Windows' records. Pure: takes what was read, returns facts, decides no marks
// (lib/evidence/suspects.js does, across crashes).
//
// Each stack is turned into entries of { place, module, offset, kind, mod, notFromMod }, with "place" counted from 1
// in that source's own order. The first module that is not where damage usually only shows up (the game, SKSE and the
// hook frameworks, Crash Logger, Windows, drivers: see module-kinds.js) is that source's "first module", the crash's
// lead. A file no mod installed is still a lead, named as "not from a mod".

const kinds = require('./module-kinds');
const gameFunctions = require('./game-functions');
const passAlong = require('./pass-along');

const CODES = {
    EXCEPTION_ACCESS_VIOLATION: 0xC0000005,
    EXCEPTION_STACK_BUFFER_OVERRUN: 0xC0000409,
    STATUS_STACK_BUFFER_OVERRUN: 0xC0000409,
    EXCEPTION_BREAKPOINT: 0x80000003,
    EXCEPTION_ILLEGAL_INSTRUCTION: 0xC000001D,
    EXCEPTION_INT_DIVIDE_BY_ZERO: 0xC0000094,
    EXCEPTION_STACK_OVERFLOW: 0xC00000FD,
    STATUS_HEAP_CORRUPTION: 0xC0000374,
    EXCEPTION_IN_PAGE_ERROR: 0xC0000006,
    EXCEPTION_PRIV_INSTRUCTION: 0xC0000096,
};
const FAST_FAIL = { 2: 'stack cookie check failed', 5: 'invalid argument', 7: 'fatal app exit', 10: 'invalid buffer access', 13: 'unhandled C++ exception' };

const FIRST_ENTRIES = 10;

// The error as one key, the same whichever source named it: the exception code, plus Windows' fast-fail code.
function errorKey(err) {
    if (!err) return 'unknown';
    let code = err.code !== undefined && err.code !== null ? Number(err.code) : null;
    if (code === null && err.name) code = CODES[err.name] ?? null;
    const base = code !== null ? `0x${code.toString(16).toUpperCase()}` : String(err.name || 'unknown');
    return err.fastFail !== undefined && err.fastFail !== null ? `${base}/${err.fastFail}` : base;
}

// A line found by searching the stack's memory, which can hold leftovers of earlier calls.
const scanned = (how) => how === 'scan' || how === 'scan-unchecked';

// A stack as entries: consecutive lines in the same module are one entry (the place where that module was running),
// so "the first 10 entries" means the first 10 modules in the order the source gives, as the mockup's "mods running at
// that moment, last one first" reads. Each entry keeps its first line's offset and how many lines it covers. An entry
// whose every line only passed a call on (pass-along.js) says so: it is never the lead.
function entries(frames, owner, modulePaths = new Map()) {
    const out = [];
    let place = 0;
    for (const f of frames) {
        const prev = out[out.length - 1];
        if (prev && f.module && prev.module && prev.module.toLowerCase() === f.module.toLowerCase()) {
            prev.lines++;
            if (!f.passedOn) prev.passedOn = undefined;
            // A scanned line's name never joins an entry read as a call: it would pass for code that was running.
            if (f.fn && (!scanned(f.how) || scanned(prev.how))) (prev.fns = prev.fns || []).push(f.fn);
            continue;
        }
        place++;
        if (!f.module) { out.push({ place, module: null, offset: null, kind: 'unknown', mod: null, lines: 1, how: f.how || undefined }); continue; }
        const known = modulePaths.get(f.module.toLowerCase()) || '';
        const o = owner ? owner(f.module, known || null) : { mod: null, unknown: true };
        const kind = kinds.kindOf(f.module, known || (o.mod ? '' : kinds.systemPath(f.module) || ''));
        out.push({
            place, module: f.module, offset: f.offset, lines: 1, kind, how: f.how || undefined,
            mod: o.mod, notFromMod: !!o.notFromMod || undefined, ownerUnknown: !!o.unknown || undefined,
            uncertain: o.uncertain || undefined, basis: o.basis || undefined,
            fns: f.fn ? [f.fn] : undefined,
            passedOn: f.passedOn || undefined,
        });
    }
    return out;
}

// Our own plugin found only by a stack scan is a leftover address (module-kinds.js isOurs).
const leftover = (e) => kinds.isOurs(e.module) && /^scan/.test(e.how || '');

// The lead: the first entry that is not where damage usually only shows up.
function lead(list) {
    if (!list) return null;
    for (const e of list) {
        if (!e.module || kinds.isVictimKind(e.kind) || e.kind === 'overlay' || leftover(e) || e.passedOn) continue;
        if (e.mod && kinds.frameworkReason(e.module)) continue;
        return e;
    }
    return null;
}

// Our plugin times loading by standing between the game and what it calls. A line of ours with the game or a mod below
// it only handed that call on; with nothing or Windows below it, our own code was at work and it stays like any other.
function ourHandOns(lines, what) {
    return lines.map((l, i) => {
        if (!l.module || !kinds.isOurs(l.module)) return l;
        let j = i - 1;
        while (j >= 0 && lines[j].module && kinds.isOurs(lines[j].module)) j--;
        return j >= 0 && lines[j].module && !what.isWindows(lines[j].module) ? { ...l, passedOn: true } : l;
    });
}

// Crash Logger's stack: lines it marks probable ([P]) or that an older version lists plainly come first; lines it
// found by scanning the stack ([S]) follow in its order. Nothing is dropped.
function reportFrames(report) {
    return report.frames.map((f) => ({ module: f.module, offset: f.offset, how: f.how, fn: f.fn || null }));
}

// Who called the lead, from the crash report's probable lines only (never the stack scan, which can be stale): the
// entry right after the lead's, when it is a different mod's file (or a file no mod installed) and not the game,
// Windows or a driver. null otherwise.
function callerOf(list, leadPlace) {
    if (!list || !leadPlace) return null;
    const i = list.findIndex((e) => e.place === leadPlace);
    const L = list[i];
    const next = list[i + 1];
    if (!L || !next || !next.module || L.how === 'scan' || next.how === 'scan') return null;
    if (!next.mod && !next.notFromMod) return null;
    if (['game', 'windows', 'driver', 'unknown', 'overlay'].includes(next.kind)) return null;
    if (L.mod && next.mod && L.mod.id === next.mod.id) return null; // the same mod's other file
    return { module: next.module, mod: next.mod || null, notFromMod: !!next.notFromMod || undefined };
}

// The lead's own code was running at the crash: the crash report is matched to the crash by process id (never by time
// alone), the lead is the first mod in its probable lines (only the game, Windows and frameworks above it, all probable
// too), and Crash Logger resolved a function name in it from the mod's own symbols (so the code is the mod's, not a
// stack-scan guess). Never a hook framework. suspects.js turns this into Likely, even on a first crash.
function ownCodeAt(facts, leadPlace) {
    const rep = facts.sources.find((s) => s.kind === 'crash-report');
    if (!rep || rep.matchedBy !== 'process id') return false;
    const list = facts.stacks['crash-report'] || [];
    const i = list.findIndex((e) => e.place === leadPlace);
    if (i < 0 || list.slice(0, i + 1).some((e) => e.how !== 'probable')) return false;
    const L = list[i];
    return !!(L.fns && L.fns.some(Boolean)) && !kinds.frameworkReason(L.module);
}

// A mod's own file, not where damage usually only shows up.
function isModFile(module, modulePaths) {
    const kind = kinds.kindOf(module, modulePaths.get(module.toLowerCase()) || '');
    return !kinds.isVictimKind(kind) && kind !== 'overlay';
}

// The walked lines of Windows' crash data, ending at the first file with nothing to walk out of it ("missing"): what an
// older reader listed after that was a guess.
function walkedLines(dump) {
    const walk = (dump && dump.walk) || [];
    const missing = new Set(((dump && dump.missing) || []).map((m) => String(m.name).toLowerCase()));
    const i = walk.findIndex((f) => f.module && missing.has(f.module.toLowerCase()));
    return i < 0 ? walk : walk.slice(0, i + 1);
}

// Where a walk stopped short before showing who asked: { module (the last one read), fn (the game function the mods
// were reached through; null when it stopped before any mod) }, or null.
function cutShort(dump, { idAt, isGame, isMod }) {
    const walk = walkedLines(dump);
    const last = walk[walk.length - 1];
    const missing = ((dump && dump.missing) || []).map((m) => String(m.name).toLowerCase());
    if (!last || !last.module || !missing.includes(last.module.toLowerCase())) return null;
    if (!walk.some((f) => f.module && isMod(f.module))) return { fn: null, module: last.module };
    let i = walk.length - 1;
    while (i >= 0 && walk[i].module && isMod(walk[i].module)) i--;
    if (i < 0 || i === walk.length - 1 || !walk[i].module || !isGame(walk[i].module)) return null;
    const fn = passAlong.functionAt(idAt, walk[i]);
    return fn ? { fn: fn.id, module: last.module } : null;
}

// The mod the walk shows asking: it started the thread (pass-along.js threadOwner), and the walk shows a game function
// reached through it. { module, fn (that function's id, or null) }, the innermost one; null on any other thread.
function askerOf(walk, owner, { idAt, isGame, isMod }) {
    if (!owner) return null;
    for (let i = 0; i < walk.length; i++) {
        if (!walk[i].module || !isGame(walk[i].module)) continue;
        for (let j = i + 1; j < walk.length && walk[j].module && isMod(walk[j].module); j++) {
            if (walk[j].module.toLowerCase() !== owner.toLowerCase()) continue;
            const fn = passAlong.functionAt(idAt, walk[i]);
            return { module: owner, fn: fn ? fn.id : null };
        }
    }
    return null;
}

// Windows' crash data: the walked stack when the walk got past the first frame, otherwise the stack scan. A walk that
// stopped before reaching any mod (only the game, Windows, frameworks or unknown places) keeps its named lines and takes
// the mods after them from the scan: otherwise the same crash reads as having no mod in it at all.
function dumpFrames(dump, modulePaths = new Map()) {
    const isMod = (f) => !!f.module && isModFile(f.module, modulePaths);
    const walk = walkedLines(dump).map((f) => ({ module: f.module, offset: f.offset, how: 'walk' }));
    const scan = (dump.scan || []).map((f) => ({ module: f.module, offset: f.offset, how: f.afterCall ? 'scan' : 'scan-unchecked' }));
    if (walk.length < 2) return scan;
    if (walk.some(isMod)) return walk;
    return [...walk.filter((f) => f.module), ...scan.filter(isMod)];
}

// The crash's path through the game's own code, for telling whether two crashes are the same one when a different mod
// is first (suspects.js alike): where it stopped, the game version, and the game places near the top of the stack.
const PATH_PLACES = 10;
const placeKey = (module, offset) => (module && offset ? `${module.toLowerCase()}+${parseInt(String(offset).replace(/^0x/i, ''), 16).toString(16)}` : null);
function pathOf(facts, stackLists) {
    const at = facts.error ? placeKey(facts.error.module, facts.error.offset) : null;
    const game = new Set();
    for (const list of stackLists) {
        const here = new Set();
        for (const f of list) {
            if (here.size >= PATH_PLACES) break;
            if (!f.module || kinds.kindOf(f.module) !== 'game') continue;
            const k = placeKey(f.module, f.offset);
            if (k && k !== at) here.add(k);
        }
        for (const k of here) game.add(k);
    }
    const exe = (facts.dumpModules || []).find((m) => kinds.kindOf(m.name) === 'game');
    const version = String(facts.gameVersion || (exe && exe.version) || '').split(/[.-]/).slice(0, 3).join('.') || null;
    return { at, version, game: [...game] };
}

// sources: { report?: {parsed, file, matchedBy: 'process id'|'time'}, dump?: {parsed, file}, events?: [windows records],
//   gameIds?: (version) => idAt | null, Address Library for that game version (game-functions.js),
//   hookLog?: (module, fn) => the log's name when that mod's own log says it hooked fn (pass-along.js hookLogs) }
function build(sources) {
    const { id, pid = null, time, gameVersion = null, report = null, dump = null, events = [], owner = null, gameIds = null, hookLog = null } = sources;
    const facts = { id, pid, time, gameVersion, sources: [], error: null, stacks: {}, leads: {}, records: [], loaded: [], uptimeMs: null };
    const paths = new Map();
    const stackLists = []; // every source's lines as read, for the crash's path through the game's code
    if (dump && dump.parsed && dump.parsed.ok) for (const m of dump.parsed.modules || []) paths.set(m.name.toLowerCase(), m.path);

    const exe = dump && dump.parsed && dump.parsed.ok ? (dump.parsed.modules || []).find((m) => kinds.kindOf(m.name) === 'game') : null;
    const version = String(gameVersion || (report && report.parsed && report.parsed.gameVersion) || (exe && exe.version) || '');
    const idAt = gameIds ? gameIds(version) : null;
    facts.gameFunctions = [];
    const kind = (m) => kinds.kindOf(m, paths.get(m.toLowerCase()) || '');
    const what = { idAt, isGame: (m) => kind(m) === 'game', isMod: (m) => isModFile(m, paths), isWindows: (m) => kind(m) === 'windows' };
    const parsedDump = dump && dump.parsed && dump.parsed.ok ? dump.parsed : null;
    facts.threadOwner = passAlong.threadOwner(walkedLines(parsedDump), what);
    facts.cutShort = cutShort(parsedDump, what);
    facts.asker = askerOf(walkedLines(parsedDump), facts.threadOwner, what);
    const sourceLines = {};
    const chains = [];
    const reached = new Set(); // every game function a source's lines show being called
    // One source's lines: its known game functions and the places a game function was reached through mods.
    const read = (source, read_) => {
        const lines = ourHandOns(read_, what);
        facts.gameFunctions.push(...gameFunctions.named(lines, source, idAt, version));
        sourceLines[source] = lines;
        for (const l of lines) {
            const fn = l.module && !scanned(l.how) && what.isGame(l.module) ? passAlong.functionAt(idAt, l) : null;
            if (fn) reached.add(fn.id);
        }
        for (const c of passAlong.chains(lines, what)) chains.push({ source, ...c, fn: { ...c.fn, name: gameFunctions.nameOf(c.fn.id, version) } });
        return entries(lines, owner, paths);
    };

    if (report && report.parsed && report.parsed.readable) {
        const r = report.parsed;
        facts.sources.push({ kind: 'crash-report', file: report.file, matchedBy: report.matchedBy, loose: report.matchedBy !== 'process id',
            logger: /^Trainwreck\b/.test(r.logger || '') ? 'Trainwreck' : 'Crash Logger' });
        facts.gameVersion = facts.gameVersion || r.gameVersion;
        facts.uptimeMs = r.uptimeMs;
        facts.error = { name: r.error.name, code: CODES[r.error.name] ?? null, detail: r.error.detail, module: r.error.module, offset: r.error.offset, from: 'crash-report' };
        facts.stacks['crash-report'] = read('crash-report', reportFrames(r));
        stackLists.push(r.frames);
        const regs = {};
        for (const [k, v] of Object.entries(r.registers)) regs[k] = v.value;
        facts.registers = regs;
        const seen = new Set();
        for (const o of [...Object.entries(r.registers).map(([k, v]) => (v.object ? { where: k, ...v.object } : null)).filter(Boolean), ...r.objects]) {
            if (!o.plugin || !o.formId) continue;
            const key = `${o.formId}|${o.plugin}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const pm = owner ? owner(o.plugin) : { mod: null };
            facts.records.push({ where: o.where, type: o.type, name: o.name, formId: o.formId, plugin: o.plugin, mod: pm.mod || null, notFromMod: !!pm.notFromMod || undefined,
                text: o.name ? `${o.name} (${o.plugin})` : o.plugin });
        }
        facts.loaded = r.modules.map((m) => m.name);
        const details = { gameState: r.gameState || [], access: r.access || [], loadingModels: r.loadingModels || [], missingMasters: r.missingMasters || [] };
        if (Object.values(details).some((x) => x.length)) facts.reportDetails = details;
    }
    if (dump && dump.parsed && dump.parsed.ok) {
        const d = dump.parsed;
        facts.sources.push({ kind: 'crash-data', file: dump.file, memory: d.memory });
        const ex = d.exception;
        if (ex) {
            const fromDump = { name: ex.codeName, code: Number(ex.code), fastFail: ex.fastFail ?? null, module: ex.at && ex.at.module, offset: ex.at && ex.at.offset, from: 'crash-data' };
            if (fromDump.fastFail !== null) fromDump.detail = `fast-fail ${fromDump.fastFail}${FAST_FAIL[fromDump.fastFail] ? ` (${FAST_FAIL[fromDump.fastFail]})` : ''}`;
            if (!facts.error) facts.error = fromDump;
            else {
                facts.error.alsoFromDump = fromDump;
                if (facts.error.fastFail === undefined) facts.error.fastFail = fromDump.fastFail;
                if (!facts.error.module && fromDump.module) { facts.error.module = fromDump.module; facts.error.offset = fromDump.offset; }
            }
        }
        facts.stacks['crash-data'] = read('crash-data', dumpFrames(d, paths));
        stackLists.push(walkedLines(d), d.scan || []);
        // Files found searching the stack: only to know a file left some trace here (suspects.js settle).
        facts.searched = [...new Set((d.scan || []).map((f) => f.module).filter(Boolean))];
        if (!facts.registers && d.registers) facts.registers = d.registers;
        if (!facts.loaded.length) facts.loaded = (d.modules || []).map((m) => m.name);
        facts.dumpModules = (d.modules || []).map((m) => ({ name: m.name, path: m.path, version: m.version, timestamp: m.timestamp, size: m.size }));
        // The walked lines in mod files, every one (a stack's entries keep only the first of a run), and the mods' own
        // names for the functions they are in (function-names.js).
        facts.walked = walkedLines(d).filter((f) => f.module && what.isMod(f.module)).map((f) => ({ module: f.module, offset: f.offset }));
        facts.functionNames = d.functions || {};
        facts.otherThreads = otherThreads(d.threads, idAt, version);
        // runtime-argument.js: the C runtime stopped the game over an empty value it was handed.
        facts.runtimeArgument = d.runtimeArgument || null;
    }
    for (const e of events) {
        facts.sources.push({ kind: 'windows', id: e.id || (e.source === 'windows-hang-event' ? 1002 : 1000), time: e.time, module: e.module || null, offset: e.offset || null, code: e.code || null });
        if (!facts.error && e.source === 'windows-crash-event') {
            const code = e.code ? parseInt(String(e.code).replace(/^0x/i, ''), 16) : null;
            facts.error = { name: null, code, module: e.module, offset: e.offset ? `0x${String(e.offset).replace(/^0x/i, '').replace(/^0+(?=.)/, '').toUpperCase()}` : null, from: 'windows' };
        }
    }
    facts.errorKey = errorKey(facts.error);
    facts.path = pathOf(facts, stackLists);
    if (facts.sources.some((s) => s.kind === 'crash-report' && s.loose)) withoutLoose(facts, build({ ...sources, report: null }));

    // Hooks known from their own log, with someone else's thread asking.
    const own = [];
    const logged = new Map();
    for (const c of chains) {
        const asker = c.mods.findIndex((m) => facts.threadOwner && m.toLowerCase() === facts.threadOwner.toLowerCase());
        for (const module of c.mods.slice(0, Math.max(asker, 0))) {
            const key = `${module.toLowerCase()}|${c.fn.id}`;
            if (!logged.has(key)) logged.set(key, hookLog ? hookLog(module, c.fn) : null);
            const log = logged.get(key);
            if (log && !own.some((p) => p.module.toLowerCase() === module.toLowerCase())) {
                own.push({ module, basis: 'own-log', log, fn: c.fn.id, fnName: c.fn.name, askedBy: facts.threadOwner });
            }
        }
    }
    facts.reached = [...reached];
    facts.chains = chains.map((c) => ({ source: c.source, fn: c.fn.id, mods: c.mods }));
    // Ranks the crash with these files passed over (their lines in the chains only). suspects.js adds those a crash like
    // this one happened without.
    const mark = (more = []) => {
        facts.passAlong = [...own, ...more.filter((p) => !own.some((o) => o.module.toLowerCase() === p.module.toLowerCase()))];
        const over = new Set(facts.passAlong.map((p) => p.module.toLowerCase()));
        for (const [source, lines] of Object.entries(sourceLines)) {
            const at = new Set(chains.filter((c) => c.source === source).flatMap((c) => c.lines));
            facts.stacks[source] = entries(lines.map((l, i) => (at.has(i) && over.has(l.module.toLowerCase()) ? { ...l, passedOn: true } : l)), owner, paths);
        }
        rank(facts);
    };
    Object.defineProperty(facts, 'mark', { value: mark });
    // Whose a file is at this crash, for one suspects.js brings in from a crash like it.
    Object.defineProperty(facts, 'ownerOf', { value: (module) => (owner ? owner(module, paths.get(module.toLowerCase()) || null) : { mod: null }) });
    mark();
    return facts;
}

// Each source's lead, the crash's lead, and what follows from it.
function rank(facts) {
    for (const [src, list] of Object.entries(facts.stacks)) {
        const l = lead(list);
        facts.leads[src] = l ? { module: l.module, place: l.place, mod: l.mod, notFromMod: l.notFromMod } : null;
    }
    facts.lead = pickLead(facts);
    const repLead = facts.leads['crash-report'];
    if (facts.lead && repLead && repLead.module.toLowerCase() === facts.lead.module.toLowerCase()) {
        facts.lead.calledBy = callerOf(facts.stacks['crash-report'], repLead.place);
        facts.lead.ownCode = ownCodeAt(facts, repLead.place);
    }
    // Only a source tied to this crash makes a signature; with no such lead there is none (suspects.js alike).
    const loose = facts.sources.some((s) => s.kind === 'crash-report' && s.loose);
    const firm = loose ? facts.leads['crash-data'] : facts.lead && facts.lead.tightlyNamedBy.length ? facts.lead : null;
    facts.signature = firm ? `${facts.errorKey}|${firm.module.toLowerCase()}` : null;
    facts.involved = involved(facts);
}

// For each game function the crashing thread was in: how many other threads were in it at that moment, as the reader
// counted them. "walked" were seen on their way through it; "scanned" were only found searching a stack, which can
// hold leftovers, and are never added together. "with" counts the walked ones by file.
function otherThreads(threads, idAt, version) {
    if (!threads || !Array.isArray(threads.inGame)) return null;
    return {
        total: threads.total, looked: threads.looked, cutShort: !!threads.cutShort,
        inGame: threads.inGame.map((t) => {
            const n = gameFunctions.nameAt(idAt, t, version);
            return { module: t.module, offset: t.offset, id: n ? n.id : undefined, name: n ? n.name : undefined,
                walked: t.walked, scanned: t.scanned, with: t.with };
        }),
    };
}

// A crash report matched only by time may be another crash's. It is still shown (its stack, lead and records), but what
// the other sources say comes first, and nothing that groups crashes (the error key, the path, and the signature: rank
// above) reads it.
function withoutLoose(facts, firm) {
    facts.error = firm.error || facts.error;
    facts.registers = firm.registers || facts.registers;
    if (firm.loaded.length) facts.loaded = firm.loaded;
    facts.errorKey = firm.errorKey;
    facts.path = firm.path;
}

// The crash's lead across sources: a tightly matched crash report and Windows' crash data both count; when they name
// different modules, the crash report's comes first (it is Skyrim's own record) and the other is kept.
function pickLead(facts) {
    const rep = facts.leads['crash-report'];
    const dmp = facts.leads['crash-data'];
    const loose = facts.sources.some((s) => s.kind === 'crash-report' && s.loose);
    const named = [];
    if (rep) named.push({ ...rep, source: 'crash-report', loose });
    if (dmp) named.push({ ...dmp, source: 'crash-data', loose: false });
    if (!named.length) return null;
    const first = named.find((n) => !n.loose) || named[0];
    const agree = named.filter((n) => n.module.toLowerCase() === first.module.toLowerCase());
    // Read as a call (walked, or on the crash report's own stack) by a source tied to this crash, not only by a scan.
    const walked = agree.some((n) => !n.loose && !scanned((facts.stacks[n.source].find((e) => e.place === n.place) || {}).how));
    return {
        module: first.module, mod: first.mod, notFromMod: first.notFromMod, walked,
        namedBy: agree.map((n) => n.source),
        tightlyNamedBy: agree.filter((n) => !n.loose).map((n) => n.source),
        otherLead: named.find((n) => n.module.toLowerCase() !== first.module.toLowerCase()) || null,
    };
}

// Every module (not where damage usually only shows up) in the first 10 entries of any stack, with its place in each.
function involved(facts) {
    const byModule = new Map();
    for (const [src, list] of Object.entries(facts.stacks)) {
        for (const e of list.slice(0, FIRST_ENTRIES)) {
            if (!e.module || leftover(e) || kinds.isVictimKind(e.kind) && !e.mod) continue;
            if (e.kind === 'game' || e.kind === 'windows' || e.kind === 'driver' || e.kind === 'overlay') continue;
            const k = e.module.toLowerCase();
            if (!byModule.has(k)) byModule.set(k, { module: e.module, mod: e.mod, notFromMod: e.notFromMod, uncertain: e.uncertain, framework: kinds.frameworkReason(e.module) || undefined, places: {} });
            const v = byModule.get(k);
            if (v.places[src] === undefined) v.places[src] = { place: e.place, offset: e.offset };
        }
    }
    return [...byModule.values()];
}

module.exports = { build, errorKey, lead, entries, callerOf, FIRST_ENTRIES, CODES, FAST_FAIL };
