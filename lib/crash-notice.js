'use strict';
// Tells the player once that Skyrim crashed, with a See why button, in the same small window as the freeze notice
// (lib/freeze-notice.js, helper/freeze-notice). The page's own pop-up (web/public/see-why.js) is only seen by someone
// looking at ModRewind; this one is on top of whatever they went to after the crash.
//
// From lib/app-state.js after each refresh. Told: the newest run, when it is judged crashed (or crashed while closing)
// and it ended while this app was open: the app saw it running, or it started after the app did. So an old crash is
// never brought up again, a restart of the app included, and nothing is kept on disk. Not told: any other result (a
// normal quit, a freeze, unknown), or a crash whose See why was already opened.
// settled(): the runs the page's own pop-up leaves alone: announced by this window, or See why already opened. A run
// whose window couldn't be shown (no helper) is not one of them, so the page still says it.
// The window stays until its x or its button, See why for that run is opened, the next game starts, or the app ends.
// pending() is that crash for as long as the tray's icon shows it (lib/tray-link.js): the same, without the x.
// MODREWIND_NO_FREEZE_NOTICE=1 turns it off along with the freeze notice (the tests set it).

const freezeNotice = require('./freeze-notice');

const CRASHED = new Set(['crashed', 'crashedClosing']);

const TITLE = 'Skyrim crashed';

function words() {
    return { title: TITLE, lines: ['ModRewind has a look at what happened.'], button: 'See why' };
}

// address: ModRewind's own page, "http://127.0.0.1:<port>/".
function create({ address, show = freezeNotice.showWindow, openedAt = Date.now() }) {
    const sawRunning = new Set(); // run ids
    const told = new Set(); // run ids tried here, or already looked at
    const done = new Set(); // run ids the page need not say: a window was shown, or See why was opened
    let open = null; // { id, window }
    let unseen = null; // the crash told about, until See why for it or the next game

    function close() {
        if (open && open.window) open.window.close();
        open = null;
    }

    // runs: oldest first, each with its judgement.
    function watch(runs, { log = () => {} } = {}) {
        const list = runs || [];
        const result = (run) => (run && run.judgement ? run.judgement.result : null);
        for (const run of list) if (result(run) === 'running') sawRunning.add(run.id);
        const newest = list[list.length - 1];
        const crashed = CRASHED.has(result(newest));
        if (open && !(crashed && newest.id === open.id)) close();
        if (unseen && !(crashed && newest.id === unseen)) unseen = null;
        if (!crashed || told.has(newest.id)) return;
        if (!sawRunning.has(newest.id) && !(newest.start >= openedAt)) return;
        told.add(newest.id);
        close();
        const onFail = () => done.delete(newest.id); // not shown after all: the page says it
        const window = show(null, { ...words(), url: `${address}#why/${encodeURIComponent(newest.id)}` }, { log, onFail });
        open = { id: newest.id, window };
        unseen = newest.id;
        if (window) done.add(newest.id);
        log(`crash notice: ${newest.id}${window ? '' : ' (the notice helper is not built)'}`);
    }

    function seen(id) {
        told.add(id);
        if (unseen === id) unseen = null;
        done.add(id);
        if (open && open.id === id) close();
    }

    return { watch, seen, close, pending: () => unseen, settled: () => [...done] };
}

// Nothing is told until the server is listening and has said where (server.js).
let live = null;

function start(address) { live = create({ address }); }

function watch(runs, opts) {
    if (!live || process.env.MODREWIND_NO_FREEZE_NOTICE === '1') return;
    live.watch(runs, opts);
}

function seen(id) { if (live) live.seen(id); }

function pending() { return live ? live.pending() : null; }
function close() { if (live) live.close(); }
function settled() { return live ? live.settled() : []; }

module.exports = { start, watch, seen, pending, settled, close, create, words };
