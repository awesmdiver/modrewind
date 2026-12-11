'use strict';
// The player's own marks and notes on runs (the ⋯ menu: Mark as good, Mark as a problem run, Add a note), kept in the
// app's data folder: data/marks.json  { "<run id>": { mark: 'good' | 'problem' | 'crashed' | null, note: string | null } }
// ('crashed': the Crashed button on a run bar whose result ModRewind couldn't tell)

const { dataPath, writeJsonAtomic, readJsonCached } = require('./data-dir');

const NOTE_MAX = 500;
const MARKS = [null, 'good', 'problem', 'crashed'];
const file = () => dataPath('marks.json');

function load() {
    const m = readJsonCached(file(), {});
    return m && typeof m === 'object' && !Array.isArray(m) ? { ...m } : {};
}

function validRunId(id) {
    return typeof id === 'string' && /^run-[A-Za-z0-9_-]{1,80}$/.test(id);
}

function setMark(runId, mark) {
    if (!validRunId(runId)) throw new Error('bad run id');
    if (!MARKS.includes(mark)) throw new Error('bad mark');
    const all = load();
    all[runId] = { ...(all[runId] || {}), mark };
    tidy(all, runId);
    writeJsonAtomic(file(), all);
    return all[runId] || { mark: null, note: null };
}

function setNote(runId, note) {
    if (!validRunId(runId)) throw new Error('bad run id');
    if (note !== null && typeof note !== 'string') throw new Error('bad note');
    const clean = note === null ? null : note.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, NOTE_MAX) || null;
    const all = load();
    all[runId] = { ...(all[runId] || {}), note: clean };
    tidy(all, runId);
    writeJsonAtomic(file(), all);
    return all[runId] || { mark: null, note: null };
}

function tidy(all, runId) {
    const e = all[runId];
    if (e && !e.mark && !e.note) delete all[runId];
}

module.exports = { load, setMark, setNote, validRunId, NOTE_MAX, MARKS };
