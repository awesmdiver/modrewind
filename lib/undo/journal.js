'use strict';
// The undo journal: one file per undo in the app's data folder, written before and after every step, so an undo that
// stops (a step fails, ModRewind or Vortex closes, the PC restarts) can be shown as it is and finished later.
//
//   data/undo/<id>.json  {
//     format, id, kind ('toGood' | 'one'), state, game, startedAt, finishedAt, fromSeq, endSeq, endBy,
//     more: [{ startedAt, fromSeq, endSeq, endBy, finishedAt }], firstFinishedAt,   // one per Finish
//     lines: [{ name, action, steps: [stepId] }],      // what the confirm showed: one line per change
//     steps: [{ id, kind, ..., status: 'todo' | 'running' | 'done' | 'failed', result, error, at }],
//     found: { stepId: { archiveId } | { register } }, // the archives the fetch-first check found
//     undone: [seq], line, link                        // the original changes it undoes; the stop reason
//   }
//
// state: 'fetching' (getting the archives; nothing changed yet), 'running', 'done', 'stopped' (a step failed),
// 'abandoned' (stopped before any change: nothing to show in the history). A file left at 'fetching' or 'running' by a
// process that is gone was cut off.

const fs = require('fs');
const path = require('path');
const { dataPath, writeJsonAtomic, readJson, readJsonCached, listStores } = require('../data-dir');

const dir = () => dataPath('undo');
const fileOf = (id) => path.join(dir(), `${id}.json`);
const validId = (id) => typeof id === 'string' && /^undo-[0-9]{13}-[a-z0-9]{4,8}$/.test(id);

function create(plan, { now = Date.now() } = {}) {
    const id = `undo-${now}-${Math.random().toString(36).slice(2, 8)}`;
    const j = {
        format: 1, id, kind: plan.kind, state: 'fetching', startedAt: now, finishedAt: null, pid: process.pid,
        game: plan.game || null, fromSeq: plan.fromSeq, endSeq: null, more: [], goodRun: plan.goodRun || null,
        lines: plan.lines.map((l) => ({ name: l.name, action: l.action, steps: l.steps.slice() })),
        steps: plan.steps.map((s) => ({ ...s, status: 'todo', result: null, error: null, at: null })),
        found: {}, undone: plan.undone.slice(), line: null, link: null,
    };
    save(j);
    return j;
}

function save(j) { writeJsonAtomic(fileOf(j.id), j); }

function load(id) { return validId(id) ? readJson(fileOf(id), null) : null; }

// Every journal, each read again only when its file changed. load() gives one of your own to change.
function list() {
    const names = listStores('undo').map((s) => s.name).filter((n) => /^undo-.*\.json$/.test(n));
    return names.map((n) => readJsonCached(path.join(dir(), n), null)).filter((j) => j && j.format === 1).sort((a, b) => a.startedAt - b.startedAt);
}

function markStep(j, stepId, status, extra = {}) {
    const s = j.steps.find((x) => x.id === stepId);
    if (!s) return;
    Object.assign(s, { status, at: Date.now() }, extra);
    save(j);
}

// The lines whose steps are all done, and all the lines that count as changes.
function counts(j) {
    const done = (l) => l.steps.every((id) => { const s = j.steps.find((x) => x.id === id); return !s || s.status === 'done'; });
    return { done: j.lines.filter(done).length, total: j.lines.length, left: j.lines.filter((l) => !done(l)).map((l) => ({ name: l.name, action: l.action })) };
}

module.exports = { create, save, load, list, markStep, counts, validId, dir };
