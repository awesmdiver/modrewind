'use strict';
// The history's short view of a crash: one line under a Crashed or Froze run,
// and the same mark on the history rows whose mod is a lead. Pure: the evidence comes in (lib/evidence/index.js
// forRuns(), or a stand-in), the words are drawn by the page.
//
//   * At most two leads, strongest first, each with its mark (Strong, Likely, Possible: the rules and words See why
//     already uses, lib/evidence/suspects.js), "+N more" for the rest, a separate "Changed since your last good run"
//     tag on a lead the player changed, and where it came from.
//   * A change never raises a mark: the tag is a separate fact.
//   * Row tint: Strong faint red, Likely fainter amber, Possible none (a first crash never paints a mod red).
//   * A freeze has no crash report, so no lead. A crash report from another logger (Trainwreck, NetScriptFramework)
//     is said to be there but not read yet.
//   * "Looks like": the kind of crash (lib/evidence/crash-type.js), its first named file and "and N more", and in amber
//     only the count of rule changes on that file since the last good run (lib/evidence/file-changes.js). When no type
//     matches the line says so and nothing else: nothing is invented.
//   * The line keeps its space (UX principle 19): a crashed run whose evidence isn't read yet, and the newest run
//     (whose result may still arrive), get an empty line of the same height, so the history never jumps.

const timeline = require('./timeline');
const { ruleChangeCount } = require('./evidence/file-changes');

const MARK_ORDER = { Strong: 0, Likely: 1, Possible: 2 };
const SHOW = 2;
const TINTS = { Strong: 'strong', Likely: 'likely' };
const CRASHED = new Set(['crashed', 'crashedClosing']);
// A run whose result can still arrive may turn into a crash; a good or normally closed run never can, so it reserves nothing.
const MAY_CRASH = new Set(['running', 'unknown']);
// A line not read yet keeps the height of what it most likely becomes: one lead and the "Looks like" row (30 px each).
const PENDING_ROWS = 2;

function tintFor(mark) { return TINTS[mark] || null; }

// Where the leads came from, in the line's own words.
function sourceWords(sources) {
    const kinds = new Set((sources || []).map((s) => s.kind));
    let words = null;
    if (kinds.has('crash-report') && kinds.has('crash-data')) words = 'crash report + Windows crash data';
    else if (kinds.has('crash-report')) words = (sources.find((s) => s.kind === 'crash-report').logger) || 'Crash Logger';
    else if (kinds.has('crash-data')) words = 'Windows crash data';
    else if (kinds.has('windows')) words = "Windows' records";
    const byTime = (sources || []).some((s) => s.kind === 'crash-report' && s.matchedBy === 'time');
    return { source: words, matchedByTime: byTime };
}

const nameOf = (s) => (s.mod && s.mod.name ? timeline.cleanModName(s.mod.name) : s.module);

// What the "Looks like" line says: { unknown: true } when no crash type matched.
function typeOf(ev) {
    const t = ev.crashType;
    if (!t) return { unknown: true };
    const files = t.files || [];
    return {
        technical: t.technical, short: t.short,
        file: files.length ? files[0].file : null, moreFiles: Math.max(0, files.length - 1),
        ruleChanges: files.length ? ruleChangeCount(ev.fileChanges) : 0,
    };
}

// ev: { crash: { sources }, suspects, unreadableReport? } (the evidence's shape). null when there is no evidence.
function summarize(ev) {
    if (!ev) return null;
    // A mod this crash has happened without (suspects.js) goes after the others of its mark.
    const spare = (s) => (s.notLoadedIn && s.mod ? 1 : 0);
    const list = (ev.suspects || []).slice().sort((a, b) => MARK_ORDER[a.mark] - MARK_ORDER[b.mark]
        || spare(a) - spare(b)
        || (a.role === 'lead' ? -1 : 0) - (b.role === 'lead' ? -1 : 0));
    const { source, matchedByTime } = sourceWords(ev.crash && ev.crash.sources);
    if (!list.length && ev.unreadableReport) {
        return { kind: 'unreadable', logger: ev.unreadableReport.logger || null, matchedByTime: true, leads: [], more: 0, marks: {}, rows: 1 };
    }
    const leads = list.slice(0, SHOW).map((s) => ({
        mark: s.mark, name: nameOf(s), modId: s.mod ? s.mod.id : null, changed: !!(s.changed && s.changed.length),
    }));
    // The best mark each mod has in this crash, for the history rows.
    const marks = {};
    for (const s of list) {
        if (!s.mod || !s.mod.id) continue;
        if (!marks[s.mod.id] || MARK_ORDER[s.mark] < MARK_ORDER[marks[s.mod.id]]) marks[s.mod.id] = s.mark;
    }
    return { kind: 'crash', leads, more: Math.max(0, list.length - leads.length), source, matchedByTime, marks, type: typeOf(ev),
        rows: Math.max(1, leads.length) + 1 };
}

// Puts the line on each run and the marks on the rows. lines: { runId: summarize(...) }. Changes the view in place.
function annotate(view, lines = {}) {
    const runs = (view && view.runs) || [];
    const newest = runs.find((r) => r.type !== 'undo');
    for (const r of runs) {
        if (r.type === 'undo') continue;
        if (CRASHED.has(r.result)) r.crashLine = lines[r.id] || { kind: 'pending', rows: PENDING_ROWS };
        else if (r.result === 'froze') r.crashLine = { kind: 'freeze', rows: 1 };
        else if (r === newest && MAY_CRASH.has(r.result)) r.crashLine = { kind: 'reserve', rows: PENDING_ROWS };
        else r.crashLine = null;
    }
    // A row under run k: the nearest crash at k or newer, with no good run between, that names its mod.
    const markRow = (row, k) => {
        if (!row.modId) return;
        for (let j = k; j >= 0; j--) {
            const r = runs[j];
            if (r.type === 'undo') continue;
            if (r.result === 'good') return;
            const line = r.crashLine;
            const mark = line && line.marks && line.marks[row.modId];
            if (mark) {
                row.crashMark = mark;
                row.tint = tintFor(mark);
                row.crashRun = r.id;
                return;
            }
        }
    };
    runs.forEach((r, k) => {
        for (const row of r.rows || []) {
            if (row.type === 'batch') row.rows.forEach((x) => markRow(x, k)); else markRow(row, k);
        }
    });
    return view;
}

module.exports = { summarize, annotate, tintFor, sourceWords, SHOW };
