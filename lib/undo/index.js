'use strict';
// The undo, as the page uses it:
//   plan({ to: 'good' } | { seq } | { seqs } | { batch })
//                                                 -> the confirm's contents (kept here by id for a few minutes);
//                                                    { seqs }: a folded row's steps (an update, a burst of sorting)
//   start(planId)                                 -> blocked (Close Skyrim first, Vortex busy...) or started
//   finish(undoId)                                -> the same, for a stopped or cut-off undo
//   status()                                      -> the running undo, or the last one's ending
//   records()                                     -> every undo, for the history (lib/timeline.js)
//
// The undo itself is recorded: its journal (lib/undo/journal.js) stays in the app's data folder, the history shows it
// as its own header ("5 changes undone"), and the changes it made are in the Bridge's history like any other.

const historyStore = require('../history-store');
const plans = require('./plan');
const journal = require('./journal');
const runner = require('./runner');
const model = require('./state-model');
const spans = require('./spans');
const { insideSpan } = require('../timeline');
const { withoutUnchangedRules } = require('../rule-key');
const { exclusive } = require('./exclusive');

const PLAN_TTL_MS = 30 * 60 * 1000;
const kept = new Map(); // plan id -> { plan, at }
let last = null;        // the id of the newest undo this process started or finished

const plural = (n) => `${n} change${n === 1 ? '' : 's'}`;

// The history ModRewind already has (synced by lib/app-state.js), and its game.
function history() {
    const game = historyStore.currentGame();
    return { game, entries: game ? historyStore.readEntries(game) : [], picture: game ? historyStore.readPicture(game) : null };
}

// The changes made by earlier undos are not the player's: they are never offered or counted as undone again.
function undoSeqs(entries) {
    const mine = records().flatMap((u) => u.spans);
    return new Set(entries.filter((e) => e && mine.some((s) => insideSpan(e, s))).map((e) => e.seq));
}

function shapeForPage(p, extra) {
    const count = p.lines.length;
    return {
        id: p.id, count,
        title: `Undo ${plural(count)}?`,
        button: `Undo ${plural(count)}`,
        lines: p.lines.map((l) => ({ name: l.name, action: l.action })),
        later: p.later || [],
        // An older archive may be fetched from Nexus into Vortex's downloads folder (lib/undo/archives.js): the confirm says so
        // and names the folder (server.js adds it; security review S3).
        mayDownload: (p.steps || []).some((s) => s.kind === 'replace' || s.kind === 'reinstall'),
        ...extra,
    };
}

// view: the page's current view (lib/timeline.js), for the last good run and its time.
function plan(req, view) {
    const { game, entries, picture } = history();
    if (!picture) return { error: "ModRewind hasn't seen your mods yet. Open Vortex, then try again." };
    let p;
    let extra = {};
    if (req && req.to === 'good') {
        const run = view && view.runs ? view.runs.find((r) => r.id === view.lastGoodRunId) : null;
        if (!run) return { error: 'No good run yet. A good run is one where you loaded a save, saved, and quit normally.' };
        p = plans.toGoodRun({ entries, picture, goodSeq: run.stateSeq || 0, goodRun: { id: run.id, end: run.end || run.start }, skipSeqs: undoSeqs(entries) });
        extra = { sub: 'Your mods go back to your last good run ({time}), including load order and mod rules.', time: run.end || run.start };
        if (!p.lines.length) return { nothing: 'Nothing to undo: your mods already match your last good run.' };
    } else {
        let seqs = [];
        if (req && Number.isInteger(req.seq)) seqs = [req.seq];
        // A folded row (an update's steps, a burst of sorting): its steps go back together, through the same plan.
        else if (req && Array.isArray(req.seqs)) seqs = req.seqs.filter((n) => Number.isInteger(n) && entries.some((e) => e.seq === n));
        // A batch's Undo puts back only its real changes: rules Vortex only re-saved are left out (lib/rule-key.js).
        else if (req && typeof req.batch === 'string') seqs = withoutUnchangedRules(entries).filter((e) => e.batch === req.batch).map((e) => e.seq);
        if (!seqs.length) return { error: "ModRewind couldn't find that change." };
        p = plans.undoThis({ entries, picture, seqs });
        if (p.error) return { error: "ModRewind couldn't find that change." };
        if (!p.lines.length) return { nothing: 'Nothing to undo: this change is already undone.' };
        extra = { sub: p.lines.length === 1 ? 'This puts it back the way it was before this change.' : 'These go back the way they were before this change.' };
    }
    p.game = game;
    p.id = `plan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    kept.set(p.id, { plan: p, at: Date.now() });
    for (const [k, v] of kept) if (Date.now() - v.at > PLAN_TTL_MS) kept.delete(k);
    return { plan: shapeForPage(p, extra) };
}

// How many changes "Undo to last good run" would undo now (the count on See why's footer button), worked out the same
// way as its confirm, without keeping a plan. 0 when there's no good run or nothing to undo.
function countToGood(view) {
    const { entries, picture } = history();
    if (!picture) return 0;
    const run = view && view.runs ? view.runs.find((r) => r.id === view.lastGoodRunId) : null;
    if (!run) return 0;
    const p = plans.toGoodRun({ entries, picture, goodSeq: run.stateSeq || 0, goodRun: { id: run.id, end: run.end || run.start }, skipSeqs: undoSeqs(entries) });
    return p.error ? 0 : p.lines.length;
}

// The stretch of the history the latest go writes into: the journal itself the first time, then one per Finish.
const latestSpan = (j) => (j.more && j.more.length ? j.more[j.more.length - 1] : j);
const isOpen = (s) => !Number.isInteger(s.endSeq) && !Number.isFinite(s.endBy);

function spansOf(j) {
    const more = j.more || [];
    const first = { startedAt: j.startedAt, fromSeq: j.fromSeq, endSeq: j.endSeq, endBy: j.endBy, finishedAt: more.length ? j.firstFinishedAt : j.finishedAt };
    return [first, ...more];
}

// A go nobody saw the end of (ModRewind closed): its stretch is closed off in time, so what the player changes later
// is never taken for the undo's. Only a slow step (a deploy, an install, a profile switch) gets the long window.
const SLOW_STEPS = new Set(['profile', 'replace', 'reinstall', 'deploy']);
function closeLost(j) {
    const s = latestSpan(j);
    const status = runner.status();
    if (!isOpen(s) || (status && status.id === j.id)) return;
    const heard = Math.max(s.startedAt || j.startedAt, j.finishedAt || 0, ...j.steps.map((x) => x.at || 0));
    const slow = j.steps.some((x) => x.status === 'running' && SLOW_STEPS.has(x.kind));
    s.endBy = Math.min(Date.now(), heard + (slow ? spans.CUT_OFF_WINDOW_MS : spans.LATE_MS));
    journal.save(j);
}

// After an undo ends: read what it changed into ModRewind's history copy, so the history shows it at once.
async function afterUndo(j, sync) {
    last = j.id;
    const span = latestSpan(j);
    if (span !== j) span.finishedAt = j.finishedAt;
    await spans.close(span, { finishedAt: j.finishedAt, game: j.game, sync });
    journal.save(j);
}

async function begin(j, { sync }) {
    last = j.id;
    runner.run(j, { onDone: (done) => afterUndo(done, sync) }).catch(() => { /* recorded in the journal */ });
    return { started: true, id: j.id };
}

const start = (planId, opts = {}) => exclusive(() => startNow(planId, opts));
const finish = (undoId, opts = {}) => exclusive(() => finishNow(undoId, opts));

async function startNow(planId, { sync }) {
    const k = kept.get(planId);
    if (!k) return { error: 'This undo is out of date. Close it and press Undo again.' };
    const r = await runner.ready();
    if (!r.ok) return { blocked: { kind: r.kind, line: r.line, requires: r.requires } };
    const other = spans.wrongGame(k.plan, r.gameId);
    if (other) return { blocked: other };
    // The history moved since the confirm was shown: the plan may be wrong now.
    const { entries } = history();
    if (model.lastSeq(entries) !== k.plan.fromSeq) {
        kept.delete(planId);
        return { error: 'Your mods changed since this was worked out. Close it and press Undo again.' };
    }
    kept.delete(planId);
    return begin(journal.create(k.plan), { sync });
}

async function finishNow(undoId, { sync }) {
    const j = journal.load(undoId);
    if (!j || !['stopped', 'running', 'fetching'].includes(j.state)) return { error: 'There is nothing left to finish.' };
    const r = await runner.ready();
    if (!r.ok) return { blocked: { kind: r.kind, line: r.line, requires: r.requires } };
    const other = spans.wrongGame(j, r.gameId);
    if (other) return { blocked: other };
    closeLost(j);
    try { if (sync) await sync(); } catch { /* read what we have */ }
    // This go gets a stretch of its own: what the player changed since the last one stays in the history.
    const again = journal.load(undoId);
    if (!again.more || !again.more.length) again.firstFinishedAt = again.finishedAt;
    again.more = [...(again.more || []), { startedAt: Date.now(), fromSeq: spans.lastSeqOf(again.game || undefined), endSeq: null, finishedAt: null }];
    journal.save(again);
    return begin(again, { sync });
}

function describe(j) {
    const c = journal.counts(j);
    const cutOff = (j.state === 'running' || j.state === 'fetching') && !(runner.status() && runner.status().id === j.id);
    return {
        id: j.id, kind: j.kind, state: cutOff ? 'cutOff' : j.state, startedAt: j.startedAt, finishedAt: j.finishedAt,
        done: c.done, total: c.total, left: c.left,
        line: cutOff ? 'The undo was cut off before it finished (ModRewind or Vortex closed).' : j.line, link: j.link,
        fromSeq: j.fromSeq, endSeq: j.endSeq, undone: j.undone,
    };
}

function status() {
    const s = runner.status();
    if (s) return { running: { ...s, index: Math.min(s.index, s.total || s.index) } };
    const j = last ? journal.list().find((x) => x.id === last) : null;
    return { last: j ? describe(j) : null };
}

// Every undo the history shows (not the ones that stopped before changing anything), with its stretches. Numbers
// noted before the history started again, or for the other game, no longer point at anything.
function records() {
    const now = spans.numbering();
    return journal.list().filter((j) => j.state !== 'abandoned').map((j) => {
        closeLost(j);
        const own = spansOf(j).filter((s) => spans.sameNumbers(j, s.startedAt, now));
        const undone = spans.sameNumbers(j, j.startedAt, now) ? j.undone : [];
        return { ...describe(j), undone, spans: own };
    });
}

module.exports = { plan, start, finish, status, records, describe, countToGood, shapeForPage };
