'use strict';
// Crash evidence for See why: for one crash, its facts from every source, the marks across crashes like it, known
// crashes from Crash Fix Compendium's catalogue, and other findings (overlays and capture tools loaded in the game,
// Windows' records near the crash, how many times the game crashed that day). No screens here; the See why item draws
// it. Every file is read, never written; the app keeps only its own copies (snapshots, read results) in its data folder.
//
// A "crash" is one game process that crashed, counted once however many sources report it:
//   - each run the app judged Crashed or Crashed while closing, with the records kept for it;
//   - and records no run claims (the game ran without the ModRewind plugin), grouped by process id.

const fs = require('fs');
const path = require('path');
const crashRecords = require('../crash-records');
const paths = require('../paths');
const crashReport = require('./crash-report');
const crashFacts = require('./crash-facts');
const suspects = require('./suspects');
const timeline = require('../timeline');
const filesToMods = require('./files-to-mods');
const assetFiles = require('./asset-files');
const dumpReader = require('./dump-reader');
const knownCrashes = require('./known-crashes');
const modCrashes = require('./mod-crashes');
const addressLibrary = require('./address-library');
const passAlong = require('./pass-along');
const windowsRecords = require('./windows-records');
const kinds = require('./module-kinds');
const crashTypes = require('./crash-type');
const fileChanges = require('./file-changes');

const CRASHED = new Set(['crashed', 'crashedClosing']);

// Reading a crash report once per file version (one entry a file, so old versions are let go).
const reportCache = new Map();
function readReport(file) {
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    const key = `${st.size}|${st.mtimeMs}`;
    let hit = reportCache.get(file);
    if (!hit || hit.key !== key) {
        let text = '';
        try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
        reportCache.set(file, hit = { key, text, parsed: crashReport.parse(text) });
    }
    return hit;
}

function recordPath(r) {
    if (r.path) return r.path;
    if (r.source === 'crash-report') {
        for (const d of paths.crashReportFolders()) if (fs.existsSync(path.join(d, r.file))) return path.join(d, r.file);
    }
    if (r.source === 'windows-crash-data') return path.join(paths.crashDumpsFolder(), r.file);
    return null;
}

// The crashes: judged runs first, then records no run claims, grouped by process id.
async function collect({ runs = [], signals = {} } = {}) {
    const units = [];
    const claimed = [];
    for (const run of runs) {
        if (!run.judgement || !CRASHED.has(run.judgement.result)) continue;
        const recs = (signals[run.id] && signals[run.id].records) || [];
        claimed.push(...recs);
        units.push({ id: run.id, run, pid: run.pid, time: crashTime(recs, run), gameVersion: run.gameVersion || null, gameDir: run.gamePath ? path.dirname(run.gamePath) : null, records: recs, runStart: run.start });
    }
    const all = await crashRecords.allRecords();
    // A dump's name is only its process id, which Windows reuses: the time has to agree too.
    const isClaimed = (r) => claimed.some((c) => (r.file
        ? c.file === r.file && (r.source !== 'windows-crash-data' || Math.abs(c.time - r.time) <= dumpReader.SAME_DUMP_MS)
        : !c.file && c.source === r.source && c.time === r.time));
    const orphans = [];
    for (const r of all) {
        if (r.source === 'windows-hang-event') continue;
        if (isClaimed(r)) continue;
        const pid = r.pid ?? null;
        if (runs.some((run) => run.pid === pid && r.time >= run.start - 60000 && r.time <= (run.end || run.lastWrite || run.start) + 5 * 60000)) continue;
        const key = pid !== null ? `pid${pid}` : `t${Math.round(r.time / 60000)}`;
        // One id days apart is two crashes.
        let o = orphans.find((x) => x.key === key && x.records.some((y) => Math.abs(y.time - r.time) <= crashRecords.AFTER_RUN_MS));
        if (!o) orphans.push(o = { key, id: `crash-${key}-${Math.round(r.time / 1000)}`, pid, records: [] });
        o.records.push(r);
    }
    for (const { key, ...o } of orphans) {
        o.time = crashTime(o.records, null);
        units.push(o);
    }
    return units.sort((a, b) => a.time - b.time);
}

function crashTime(records, run) {
    const t = records.filter((r) => r.source !== 'windows-hang-event').map((r) => r.time).sort((a, b) => a - b)[0];
    if (Number.isFinite(t)) return t;
    return run ? (run.end || run.lastWrite || run.start) : Date.now();
}

// The facts of one crash: reads its crash report and crash data, and matches files to mods as deployed then.
async function factsFor(unit, { entries = [], picture = null } = {}) {
    let report = null;
    let reportText = null;
    let dump = null;
    const events = [];
    for (const r of unit.records) {
        if (r.source === 'crash-report' && !report) {
            const rep = readReport(recordPath(r));
            if (!rep || !rep.parsed.readable) continue;
            const pidOk = unit.pid !== null && rep.parsed.processId === unit.pid;
            if (rep.parsed.processId && unit.pid !== null && !pidOk) continue; // another process's report
            report = { parsed: rep.parsed, file: r.file, path: recordPath(r), matchedBy: pidOk ? 'process id' : 'time' };
            reportText = rep.text;
        } else if (r.source === 'windows-crash-data' && !dump) {
            const parsed = await dumpReader.read(recordPath(r), { time: r.time });
            dump = { parsed, file: r.file };
        } else if (r.source === 'windows-crash-event' || r.source === 'windows-hang-event') {
            events.push(r);
        }
    }
    let gameDir = unit.gameDir || null;
    if (!gameDir && dump && dump.parsed.ok) {
        const exe = (dump.parsed.modules || []).find((m) => kinds.kindOf(m.name) === 'game');
        if (exe && exe.path) gameDir = path.dirname(exe.path);
    }
    // The files the game loaded are the ones deployed when it started, not when it crashed.
    const owner = filesToMods.ownersAt(unit.runStart || unit.time, { entries, picture });
    const gameIds = (version) => {
        const db = addressLibrary.forVersion(pluginsFolder(gameDir), version);
        return db ? (offset) => db.idAt(offset) : null;
    };
    const hookLog = passAlong.hookLogs(paths.crashReportFolders());
    const facts = crashFacts.build({ id: unit.id, pid: unit.pid, time: unit.time, gameVersion: unit.gameVersion, report, dump, events, owner, gameIds, hookLog });
    facts.gameDir = gameDir;
    facts.runStage = runStage(unit.run, unit.time);
    // Game files the report names, with the mod whose copy won (asset-files.js). Clues only: the marks never see them.
    facts.assets = reportText ? assetFiles.ownersOf(assetFiles.named(reportText), unit.runStart || unit.time, { entries, picture }) : [];
    facts.reportPath = report ? report.path : null;
    facts.reportTextLength = reportText ? reportText.length : 0;
    facts._reportText = reportText;
    facts.memory = report ? report.parsed.memory || null : null; // crash-report.js: how full memory was at the crash
    return facts;
}

// What the run was doing when the game crashed, from its run file: facts only, in milliseconds before the crash.
// null for a crash no run claims.
function runStage(run, time) {
    if (!run) return null;
    const ago = (at) => (Number.isFinite(at) && time >= at ? Math.round(time - at) : null);
    return {
        doing: run.doing || null,
        stage: run.stage || null,
        busy: run.busy || null, // the plugin file being read or the SKSE mod handling a message, at the crash
        slowItems: run.slowItems && run.slowItems.length ? run.slowItems : null,
        loadingScreen: !!run.loadingOpen,
        loadingForMs: run.loadingOpen && run.openLoad ? ago(run.openLoad.at) : null,
        sinceNewGameMs: ago(run.newGameAt),
        sinceSaveLoadedMs: ago(run.saveLoadedAt),
        runningMs: ago(run.start),
    };
}

// Where Address Library's files are.
const pluginsFolder = (gameDir) => process.env.MODREWIND_ADDRLIB_DIR || (gameDir ? path.join(gameDir, 'Data', 'SKSE', 'Plugins') : null);

// Crash Fix Compendium: the catalogue match, with the player's own fix state when CrashFixCompendium.log exists.
function knownFor(facts) {
    const pluginsDir = pluginsFolder(facts.gameDir);
    const db = addressLibrary.forVersion(pluginsDir, facts.gameVersion);
    const faults = [];
    if (facts.error && facts.error.module) faults.push({ module: facts.error.module, offset: facts.error.offset });
    if (facts.error && facts.error.alsoFromDump && facts.error.alsoFromDump.module) faults.push({ module: facts.error.alsoFromDump.module, offset: facts.error.alsoFromDump.offset });
    const top = facts.stacks['crash-report'] && facts.stacks['crash-report'][0];
    if (top && top.module && top.how === 'probable') faults.push({ module: top.module, offset: top.offset });
    for (const s of facts.sources) if (s.kind === 'windows' && s.module && s.offset) faults.push({ module: s.module, offset: s.offset });
    const matches = knownCrashes.match({
        gameVersion: facts.gameVersion, faults, registers: facts.registers || null,
        exceptionName: facts.error ? facts.error.name : null, reportText: facts._reportText || null,
    }, { db });
    const logFile = knownCrashes.fixLogFiles(paths.crashReportFolders())[0];
    let fixLog = null;
    if (logFile) { try { fixLog = knownCrashes.readFixLog(fs.readFileSync(logFile, 'utf8')); } catch { /* unreadable */ } }
    return {
        matches: knownCrashes.withFixState(matches, fixLog),
        playerHasIt: !!fixLog,
        firedFixes: fixLog ? Object.entries(fixLog).filter(([, f]) => f.fired > 0).map(([key, f]) => ({ key, fired: f.fired, state: f.state })) : [],
        catalogue: { source: knownCrashes.CATALOGUE.source, commit: knownCrashes.CATALOGUE.commit, takenOn: knownCrashes.CATALOGUE.takenOn },
        addressLibrary: db ? db.version : null,
    };
}

function sameLocalDay(a, b) {
    const x = new Date(a);
    const y = new Date(b);
    return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

async function otherFindings(facts, all) {
    const overlays = [];
    for (const name of facts.loaded || []) {
        const o = kinds.overlayName(name);
        if (o && !overlays.some((x) => x.name === o)) overlays.push({ name: o, file: name });
    }
    const system = windowsRecords.near(await windowsRecords.systemRecords(), facts.time);
    const hangs = facts.sources.filter((s) => s.kind === 'windows' && s.id === 1002);
    return {
        overlays,
        windows: [...system.map((r) => ({ kind: r.kind, time: r.time, minutesFromCrash: r.minutesFromCrash, ...(r.kind === 'hardware-error' ? { corrected: r.level === 3 } : {}) })),
            ...hangs.map((h) => ({ kind: 'hang', time: h.time, minutesFromCrash: Math.round((h.time - facts.time) / 60000) }))],
        memory: facts.memory || null,
        crashesThatDay: all.filter((c) => sameLocalDay(c.time, facts.time)).length,
        sameKindThatDay: all.filter((c) => sameLocalDay(c.time, facts.time) && suspects.alike(facts, c)).length,
    };
}

// The player's changes to a mod since the last good run before this crash.
function changesSinceGood(unit, runs, entries) {
    const good = runs.filter((r) => r.judgement && r.judgement.result === 'good' && (r.end || r.start) < unit.time).pop();
    // From when the good run started: a change made while it was open was not part of it.
    const from = good ? (good.start || good.end) : -Infinity;
    const to = unit.runStart || unit.time;
    // A mod added to or taken out of a collection can't affect the game: never a change that makes a suspect.
    return (modId) => entries.filter((e) => e.modId === modId && !timeline.isCollectionEntry(e) && Date.parse(e.time) > from && Date.parse(e.time) <= to)
        .map((e) => ({ seq: e.seq, time: e.time, kind: e.kind, before: e.before, after: e.after }));
}

// What kind of crash this is (crash-type.js) and, for the files it names, the change history's entries on them since
// the last good run (file-changes.js). Both are null / empty when the crash report does not say.
function typeFor(facts, unit, { runs, entries, picture }) {
    const type = crashTypes.detect({ reportText: facts._reportText || '', errorName: facts.error ? facts.error.name : null });
    if (!type) return { crashType: null, fileChanges: [] };
    const owner = filesToMods.ownersAt(unit.runStart || unit.time, { entries, picture });
    const changes = type.files.length ? fileChanges.forFiles(type.files, { entries, runs, unit, owner, picture }) : [];
    return { crashType: type, fileChanges: changes };
}

// Everything for one crash id (a run id, or a crash-... id for a crash no run claims). null when it is not a crash.
async function evidence(id, ctx) {
    const { runs = [], signals = {}, entries = [], picture = null } = ctx || {};
    const units = await collect({ runs, signals });
    const unit = units.find((u) => u.id === id);
    if (!unit) return null;
    const all = [];
    for (const u of units) all.push(await factsFor(u, { entries, picture }));
    suspects.settle(all);
    const facts = all.find((f) => f.id === id);
    const rated = suspects.rate(facts, all, { changes: changesSinceGood(unit, runs, entries) });
    const typed = typeFor(facts, unit, { runs, entries, picture }); // needs _reportText, so before it is dropped below
    // Files only an archive holds: looked up for the crash being shown, not for every crash.
    if (facts._reportText) {
        const named = assetFiles.named(facts._reportText);
        facts.assets = [...facts.assets, ...await assetFiles.fromArchives(named, facts.assets, unit.runStart || unit.time, { gameDir: facts.gameDir, entries, picture })];
    }
    const hints = crashTypes.hints(facts._reportText);
    const { _reportText, ...plain } = facts;
    return {
        format: 1,
        crash: plain,
        // Whether this crash left a crash report (readable or not) or a dump at all.
        left: { report: unit.records.some((r) => r.source === 'crash-report'), dump: unit.records.some((r) => r.source === 'windows-crash-data') },
        crashType: typed.crashType,
        fileChanges: typed.fileChanges,
        like: rated.like,
        suspects: rated.suspects,
        earlierLeads: rated.earlierLeads,
        known: knownFor(facts),
        modCrash: modCrashes.match(facts),
        other: { ...await otherFindings(facts, all), hints },
        full: {
            crashReport: facts.reportPath ? { file: path.basename(facts.reportPath), size: facts.reportTextLength } : null,
            windows: facts.sources.filter((s) => s.kind === 'windows'),
            crashData: facts.sources.find((s) => s.kind === 'crash-data') || null,
        },
    };
}

// A crash report among this crash's records that the reader can't read (another logger), or null.
function unreadableReport(unit) {
    for (const r of unit.records) {
        if (r.source !== 'crash-report') continue;
        const rep = readReport(recordPath(r));
        if (rep && !rep.parsed.readable) return { logger: crashReport.loggerOf(rep.text), file: r.file };
    }
    return null;
}

// For the history's crash line (lib/crash-line.js): several runs' evidence from one read of every crash, cut down to
// what the line uses: { runId: { crash: { sources }, suspects, unreadableReport } }.
async function forRuns(ctx, runIds) {
    const { runs = [], signals = {}, entries = [], picture = null } = ctx || {};
    const units = await collect({ runs, signals });
    const all = [];
    for (const u of units) all.push(await factsFor(u, { entries, picture }));
    suspects.settle(all);
    const out = {};
    for (const id of runIds) {
        const unit = units.find((u) => u.id === id);
        if (!unit) continue;
        const facts = all.find((f) => f.id === id);
        const rated = suspects.rate(facts, all, { changes: changesSinceGood(unit, runs, entries) });
        const typed = typeFor(facts, unit, { runs, entries, picture });
        out[id] = { crash: { sources: facts.sources }, suspects: rated.suspects, unreadableReport: unreadableReport(unit),
            crashType: typed.crashType, fileChanges: typed.fileChanges };
    }
    return out;
}

// The raw crash report of one crash, as it is (shown only inside the app).
async function rawReport(id, ctx) {
    const { runs = [], signals = {} } = ctx || {};
    const unit = (await collect({ runs, signals })).find((u) => u.id === id);
    if (!unit) return null;
    for (const r of unit.records) {
        if (r.source !== 'crash-report') continue;
        const rep = readReport(recordPath(r));
        if (rep && (!rep.parsed.processId || unit.pid === null || rep.parsed.processId === unit.pid)) return { file: r.file, text: rep.text };
    }
    return null;
}

module.exports = { collect, factsFor, evidence, forRuns, rawReport, knownFor, changesSinceGood };
