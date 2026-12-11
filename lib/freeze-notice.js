'use strict';
// Tells the player while Skyrim is frozen: a small window of our own (helper/freeze-notice), on top of the game, that
// never takes the keyboard or mouse from it and never draws into it or touches it.
//
// From lib/app-state.js each refresh (5 s), after the freeze clues. One window per freeze (a stop): it is closed when the
// game moves again or ends, and once the player closes it, it stays closed. The helper also ends on its own when this
// app or the game ends.
// settled(): the runs a window was shown for, so the page's own pop-up leaves them alone. A run whose window couldn't be
// shown (no helper), or that ended before it was, is not one of them.
// Each window shown is kept in data/freeze-notices.json, with how it ended, so false alarms can be counted:
//   [{ runId, stopAt, shownAt, recovered: null (not over) | true | false, afterMs (how long it stood still) }]
// MODREWIND_FREEZE_NOTICE points at another build; MODREWIND_NO_FREEZE_NOTICE=1 turns it off (the tests set it).

const fs = require('fs');
const path = require('path');
const runHidden = require('./run-hidden');
const freezeClues = require('./freeze-clues');
const crashLoggerHotkey = require('./crash-logger-hotkey');
const { dataPath, writeJsonAtomic, readJson } = require('./data-dir');

const STARTING_WAIT_MS = 15000; // how long to hold the window back for the first check, so it can say one was made

const TITLE = 'Skyrim looks frozen';
const KEEP_NOTICES = 200;

const noticesFile = () => dataPath('freeze-notices.json');
function notices() { const l = readJson(noticesFile(), []); return Array.isArray(l) ? l : []; }
function saveNotice(entry) {
    const rest = notices().filter((n) => !(n.runId === entry.runId && n.stopAt === entry.stopAt));
    writeJsonAtomic(noticesFile(), [...rest, entry].slice(-KEEP_NOTICES));
}

// How a warned stop ended, or null while it has not. A stuck load's stop is gone once its loading screen ends.
function outcome(notice, run) {
    const stop = (run.stops || []).find((s) => s.at === notice.stopAt);
    if (stop && stop.endedMs !== null && stop.endedMs !== undefined) return { recovered: true, afterMs: stop.endedMs };
    if (!stop && !run.loadingOpen) return { recovered: true, afterMs: Math.max(0, run.end - notice.stopAt) };
    if (run.judgement && run.judgement.result !== 'running') return { recovered: false, afterMs: Math.max(0, (run.end || run.lastWrite) - notice.stopAt) };
    return null;
}

// **bold** is drawn bold by the helper; each entry is one line.
function words({ checking, hotkey }) {
    const lines = [];
    if (checking) lines.push('ModRewind is checking it now.');
    if (hotkey) lines.push(`Press **${hotkey}** so Crash Logger saves its own record.`);
    lines.push(`${lines.length ? 'Then close' : 'Close'} Skyrim and open ModRewind to see what it found.`);
    return { title: TITLE, lines };
}

function helperPath() {
    if (process.env.MODREWIND_FREEZE_NOTICE) return process.env.MODREWIND_FREEZE_NOTICE;
    return path.join(__dirname, '..', 'helper', 'bin', 'modrewind-freeze-notice.exe');
}

// run: the running game the notice is about, or null when there is none (lib/crash-notice.js). button and url: one
// button that opens that page of ModRewind.
function helperArgs(run, { title, lines, button, url }) {
    return ['--parent', String(process.pid), ...(run ? ['--game', String(run.pid)] : []), '--title', title,
        ...lines.flatMap((l) => ['--line', l]), ...(button ? ['--button', button, '--open', url] : [])];
}

// Opens the window; returns { close() } or null when the helper isn't built. onFail: it turned out not to start.
function showWindow(run, text, { log = () => {}, onFail = () => {} } = {}) {
    const exe = helperPath();
    if (!fs.existsSync(exe)) return null;
    const child = runHidden.spawn(exe, helperArgs(run, text), { visible: 'the notice is a window the player has to see' });
    child.on('error', (e) => { log(`notice window: ${e.message}`); onFail(); });
    return { close() { try { child.kill(); } catch { /* already gone */ } } };
}

function create({ show = showWindow, checking = freezeClues.checking, hotkeyFor = crashLoggerHotkey.hotkeyFor } = {}) {
    const told = new Set(); // "run id|stop" already shown
    const waiting = new Map(); // the same, held back for the first check: -> since when
    const done = new Set(); // run ids a window was shown for
    let open = null; // { key, window }
    let unsettled = null; // notices not over yet, read once

    function close() {
        if (open && open.window) open.window.close();
        open = null;
    }

    function settle(runs, log) {
        if (unsettled === null) unsettled = notices().filter((n) => n.recovered === null);
        unsettled = unsettled.filter((n) => {
            const run = (runs || []).find((r) => r && r.id === n.runId);
            const end = run && run.judgement ? outcome(n, run) : null;
            if (!end) return true;
            try { saveNotice({ ...n, ...end }); } catch (e) { log(`freeze notice: ${e.message}`); return true; }
            log(`freeze notice: ${n.runId} ${end.recovered ? 'moving again' : 'ended without moving again'} after ${Math.round(end.afterMs / 1000)} s`);
            return false;
        });
    }

    function watch(runs, { log = () => {}, now = Date.now() } = {}) {
        settle(runs, log);
        const frozen = [];
        for (const run of runs || []) {
            if (!run || !run.pid || !run.judgement || run.judgement.result !== 'running') continue;
            const stop = freezeClues.openStop(run);
            if (stop) frozen.push({ run, stop, key: `${run.id}|${stop.at}` });
        }
        if (open && !frozen.some((f) => f.key === open.key)) close();
        const next = frozen[frozen.length - 1];
        if (!next || told.has(next.key)) return;
        const look = checking(next.run.id, next.stop.at);
        if (look === 'starting') {
            if (!waiting.has(next.key)) waiting.set(next.key, now);
            if (now - waiting.get(next.key) < STARTING_WAIT_MS) return;
        }
        waiting.delete(next.key);
        told.add(next.key);
        close();
        const before = done.has(next.run.id);
        const onFail = () => { if (!before) done.delete(next.run.id); }; // not shown after all: the page says it
        const window = show(next.run, words({ checking: look === 'yes', hotkey: hotkeyFor(next.run.gamePath) }), { log, onFail });
        open = { key: next.key, window };
        if (window) {
            done.add(next.run.id);
            const notice = { runId: next.run.id, stopAt: next.stop.at, shownAt: now, recovered: null, afterMs: null };
            unsettled.push(notice);
            try { saveNotice(notice); } catch (e) { log(`freeze notice: ${e.message}`); }
        }
        log(`freeze notice: ${next.run.id}${window ? '' : ' (the notice helper is not built)'}`);
    }

    return { watch, close, settled: () => [...done] };
}

const live = create();

function watch(runs, opts) {
    if (process.env.MODREWIND_NO_FREEZE_NOTICE === '1') return;
    live.watch(runs, opts);
}

function close() { live.close(); }

function settled() { return live.settled(); }

module.exports = { watch, close, settled, create, notices, words, helperPath, helperArgs, showWindow, STARTING_WAIT_MS };
