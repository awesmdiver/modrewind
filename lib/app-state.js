'use strict';
// Puts it all together every few seconds: reads what is new from the Bridge, reads the run files, finds crash records
// for runs that need them, judges each run, and builds Screen 1. The page asks for /api/state with the version it has;
// the version only moves when something it shows changed, so the page redraws only then (ModPacer's poll, ported).

const crypto = require('crypto');
const historyStore = require('./history-store');
const runFiles = require('./run-files');
const crashRecords = require('./crash-records');
const runSignals = require('./run-signals');
const runResult = require('./run-result');
const marks = require('./marks');
const timeline = require('./timeline');
const crashLine = require('./crash-line');
const paths = require('./paths');
const nativePlugins = require('./native-plugins');
const storage = require('./storage');

const REFRESH_MS = 5000;

let current = { version: 0, hash: '', view: null };
let pictureFetched = false;
let lastBridge = { state: 'down', version: null, gameId: null };
let running = null;
let timer = null;
let lastContext = null; // what the last refresh read, for the crash evidence (lib/evidence/index.js)
let snapshotting = null;
let missingHelpers = []; // lib/helpers-present.js, asked once as the app starts (server.js)
function setMissingHelpers(list) { missingHelpers = list; }

// Keeps a copy of Vortex's deployment record each time it deploys, so a crash is matched to the mods deployed then
// (lib/evidence/files-to-mods.js). In the background: a 200 MB record takes a few seconds and must not hold up the page.
function snapshotDeployments(runs, log) {
    if (snapshotting || process.env.MODREWIND_NO_DEPLOYMENT_SNAPSHOTS === '1') return;
    const newest = [...runs].reverse().find((r) => r.gamePath);
    if (!newest) return;
    const gameDir = require('path').dirname(newest.gamePath);
    snapshotting = require('./evidence/files-to-mods').recordSnapshots(gameDir, { log })
        .catch((e) => log(`deployment snapshot failed: ${e.message}`))
        .finally(() => { snapshotting = null; });
}

function context() { return lastContext; }

// The crash line under each crashed run (lib/crash-line.js). Reading every crash takes a while (crash data, crash
// reports), so it runs in the background and only when a crashed run or its records changed; until it's done, the
// line keeps its space empty. setCrashLineSource(fn(runId, ctx) -> evidence): stand-in evidence for the screenshots.
let lines = { key: null, byRun: {} };
let linesRunning = null;
let lineSource = null;
function setCrashLineSource(fn) { lineSource = fn; lines = { key: null, byRun: {} }; }
function crashLinesIdle() { return linesRunning || Promise.resolve(); }
function updateCrashLines(ctx, log) {
    const ids = ctx.runs.filter((r) => r.judgement && ['crashed', 'crashedClosing'].includes(r.judgement.result)).map((r) => r.id);
    const key = JSON.stringify([ids, ids.map((id) => ((ctx.signals[id] || {}).records || []).map((x) => [x.source, x.file || null, x.time])), ctx.entries.length]);
    if (linesRunning || key === lines.key) return;
    linesRunning = (async () => {
        const evs = {};
        if (lineSource) { for (const id of ids) evs[id] = await lineSource(id, ctx); }
        else if (ids.length) Object.assign(evs, await require('./evidence').forRuns(ctx, ids));
        const byRun = {};
        for (const id of ids) byRun[id] = crashLine.summarize(evs[id]) || { kind: 'crash', leads: [], more: 0, source: null, marks: {} };
        lines = { key, byRun };
    })().catch((e) => log(`crash lines: ${e.message}`)).finally(() => { linesRunning = null; });
}

// A busy Vortex is not a Vortex that isn't answering (director, 2026-12-03). Vortex stops answering for a while when it
// starts, deploys, installs or sorts (USING-THE-BRIDGE.md: a busy Vortex times out, a closed one refuses). Ported from
// ModPacer's starting window (vortex-update.js applyStartingWindow, 90 s) and its Vortex.exe check: while Vortex is open
// and the Bridge has been silent for less than QUIET_MS, the state is 'waiting' and the page says nothing. 2 minutes:
// longer than ModPacer's 90 s start-up window, shorter than its 3-minute patience before a deploy gives up. Any answer
// (however slow) resets the clock. Vortex not running at all is said at once: nothing will answer.
const QUIET_MS = 2 * 60 * 1000;
let silentSince = null;
function bridgeQuiet(state, vortexRunning, now = Date.now(), quietMs = QUIET_MS) {
    if (state !== 'down' && state !== 'busy') { silentSince = null; return state; }
    if (!vortexRunning) { silentSince = null; return 'down'; }
    if (silentSince === null) silentSince = now;
    return now - silentSince < quietMs ? 'waiting' : 'down';
}
// Whether Vortex is open is asked at most once a minute while the Bridge is silent, and not again while a game is being
// played (nobody is reading the warning line then).
const VORTEX_ASK_MS = 60 * 1000;
async function shownBridgeState(state, gameLive) {
    const vortex = require('./vortex-process');
    if (state !== 'down' && state !== 'busy') { vortex.forget(); return bridgeQuiet(state, true); }
    return bridgeQuiet(state, await vortex.isVortexRunning({ maxAgeMs: gameLive ? Infinity : VORTEX_ASK_MS }));
}

function addonsNow(runs) {
    try {
        const pkg = require('./bridge-package');
        return require('./addons').look({
            runs,
            answered: !!(lastBridge && ['ok', 'old', 'no-history'].includes(lastBridge.state)) || pkg.answered(),
            vortex: pkg.vortexInstalled(),
            reportFolders: require('./paths').crashReportFolders(),
        });
    } catch { return null; }
}

// The Bridge zip that ships with ModRewind (lib/bridge-package.js): bridgeZip = there is one to show; bridgeUpdate = the
// version inside it, when the Bridge that answered is older (VCT's rule; no version reported = old). Only for a Bridge
// that answers ('ok', or 'old' / 'no-history', which have their own line); never for a closed Vortex.
function bridgeZipChecks(b) {
    const pkg = require('./bridge-package');
    const shipped = pkg.getShippedBridge();
    const answered = b && ['ok', 'old', 'no-history'].includes(b.state);
    if (b && !['down', 'busy'].includes(b.state)) pkg.noteAnswered();
    return {
        // Never heard from, with Vortex here: the first-install steps instead of "Open Vortex".
        bridgeNew: !answered && pkg.vortexInstalled() && !pkg.answered(),
        // Where the zip is, for the steps' words (lib/shipped-files.js).
        bridgeZipInPlugins: require('path').basename(require('path').dirname(shipped.zipPath)) === 'plugins',
        bridgeZip: !!shipped.version,
        bridgeUpdate: answered && pkg.isOutOfDate(b.version, shipped.version) ? shipped.version : null,
    };
}

// The history as the page shows it, built again only when something in it changed. A running game's last line moves with
// every heartbeat and is shown nowhere, so it does not count.
let built = { parts: [], view: null };
function timelineFor(input, byRun) {
    const { entries, picture, runs, marks: markList, undos, turnOffs, stutterBusy } = input;
    const parts = [entries, picture, byRun, JSON.stringify([markList, undos, turnOffs])];
    for (const r of runs) {
        const j = r.judgement || {};
        const s = r.stutters || [];
        parts.push(r.id, r.beforeHistory, JSON.stringify(r.lastSave || null), r.start, j.result === 'running' ? null : r.end, r.doing, r.pid, j.result, j.label, j.dot, j.why, s.length, stutterBusy[r.id] || null);
    }
    if (built.view && parts.length === built.parts.length && parts.every((p, i) => p === built.parts[i])) return built.view;
    const view = timeline.build(input);
    crashLine.annotate(view, byRun);
    built = { parts, view };
    return view;
}

async function compute({ log = () => {} } = {}) {
    // Note that ModRewind is running now (lib/watched.js).
    try { require('./watched').beat(); } catch (e) { log(`watched: ${e.message}`); }
    await paths.findDocuments();
    // 1. History: what is new from the Bridge; the stored copy when the Bridge is not there.
    let game = null;
    try {
        const r = await historyStore.sync({ wantPicture: !pictureFetched, log });
        lastBridge = r.status;
        if (r.status.state === 'ok') { pictureFetched = true; game = r.game; }
    } catch (e) {
        log(`history sync failed: ${e.message}`);
    }
    if (!game) game = historyStore.currentGame();
    const runs = runFiles.readRuns(paths.runsFolders());

    // Which plugins the game always loads (their on/off flips are left out): the game folder from the run files, and
    // the Bridge's own answer for the plugins that settles nothing else.
    try {
        nativePlugins.rememberGameDir(runs);
        if (game && lastBridge.state === 'ok') await nativePlugins.learnFromBridge(game, historyStore.readEntries(game), require('./bridge-client'));
    } catch (e) {
        log(`always-loaded plugins: ${e.message}`);
    }
    let entries = game ? historyStore.readEntries(game) : historyStore.NO_ENTRIES;
    const picture = game ? historyStore.readPicture(game) : null;
    // A run from before this history began: what changed since it can't be known, so nothing is compared with it.
    const historyFrom = (game && historyStore.loadState(game).startedAt) || null;
    for (const run of runs) run.beforeHistory = !!historyFrom && run.start < historyFrom;

    // The game plugin's version on its own mod in Vortex (lib/plugin-version.js), only while the Bridge answers.
    try {
        const pluginVersion = require('./plugin-version');
        if (lastBridge.state !== 'ok') pluginVersion.forget();
        const set = game && lastBridge.state === 'ok' ? await pluginVersion.stampIfChanged({ client: require('./bridge-client'), entries, picture, runs, log }) : [];
        if (set.length) entries = historyStore.readEntries(game);
    } catch (e) {
        log(`plugin version: ${e.message}`);
    }

    // 2. Runs, their signals and their results.
    const signals = runSignals.load();
    const markList = marks.load();
    const now = Date.now();
    let records = null;
    let changed = false; // something new to save in run-signals.json
    for (let i = 0; i < runs.length; i++) {
        const run = runs[i];
        run.seenAliveAt = (signals[run.id] || {}).seenAliveAt || null;
        const alive = await runSignals.isAlive(run, now, undefined, { newest: i === runs.length - 1 });
        if (runSignals.noteSeen(signals, run, alive, now)) { run.seenAliveAt = now; changed = true; }
        if (!alive && runSignals.needsRecords(run, signals[run.id]) && runSignals.stillLooking(signals, run)) {
            if (records === null) records = await crashRecords.allRecords();
            const next = runs[i + 1] || null;
            if (runSignals.note(signals, run, crashRecords.recordsForRun(run, records, next && next.start, next && next.pid), records, now)) changed = true;
        }
        const kept = signals[run.id] ? signals[run.id].records : [];
        const ended = runSignals.hasEnded(run, alive, now);
        run.judgement = runResult.judge(run, { alive, ended, records: kept, cutOffAt: (signals[run.id] || {}).cutOffAt }, (markList[run.id] || {}).mark || null);
    }
    if (changed) runSignals.save(signals);
    // A Closed normally run shows the last save it made (lib/last-save.js).
    try { require('./last-save').annotate(runs); } catch (e) { log(`last save: ${e.message}`); }

    // How long each finished run took to load, kept for good (lib/load-history).
    try { require('./load-history').record(runs, { entries, picture, from: historyFrom }); } catch (e) { log(`load times: ${e.message}`); }

    // A run that just ended badly: keep what its logs say before the next launch writes over them (lib/run-clues).
    const newest = runs[runs.length - 1];
    if (newest && newest.judgement && !['good', 'running'].includes(newest.judgement.result)) {
        require('./run-clues').remember(newest, { entries, picture }).catch((e) => log(`run clues: ${e.message}`));
    }

    // While a run is live, keep what walking its crash data would need (lib/evidence/dump-reader.js): once it has
    // closed, a runtime swapper or a mod update may have replaced the files it loaded.
    try { require('./evidence/dump-reader').watch(runs, { log }); } catch (e) { log(`unwind tables: ${e.message}`); }

    // A run that is frozen right now: look at it from outside, once per stop, in the background (lib/freeze-clues).
    try { require('./freeze-clues').watch(runs, { log }); } catch (e) { log(`freeze clues: ${e.message}`); }
    // And tell the player, in a small window over the game (lib/freeze-notice). After the look, so it can say so.
    try { require('./freeze-notice').watch(runs, { log }); } catch (e) { log(`freeze notice: ${e.message}`); }
    // While a run is live, note what else is busy on the PC, for its stutters (lib/pc-watch).
    let stutterBusy = {};
    try { const pcWatch = require('./pc-watch'); pcWatch.watch(runs, { log }); stutterBusy = pcWatch.busyFor(runs); } catch (e) { log(`pc watch: ${e.message}`); }

    storage.sweepSoon(runs, { log, now });

    lastContext = { runs, entries, picture, signals, marks: markList, game, at: now };
    snapshotDeployments(runs, log);
    const input = { entries, picture, runs, marks: markList, undos: require('./undo').records(), turnOffs: require('./turn-off').shown(), stutterBusy };
    updateCrashLines(lastContext, log);
    const view = { ...timelineFor(input, lines.byRun) };
    view.game = game;
    view.checks = {
        bridge: await shownBridgeState(lastBridge.state, runs.some((r) => r.judgement && r.judgement.result === 'running')),
        bridgeVersion: lastBridge.version,
        minBridgeVersion: require('./bridge-client').MIN_HISTORY_VERSION,
        noRuns: runs.length === 0,
        pluginZip: (runs.length === 0 && require('./game-plugin').zipName()) || false, // its file name: the line and the Show the plugin button
        ...bridgeZipChecks(lastBridge),
        missingHelpers,
        // The Help pop-up's dots (lib/addons.js), and whether the game plugin's zip is there to show.
        addons: addonsNow(runs),
        pluginZipHelp: !!require('./game-plugin').zipName(),
        repaired: storage.repaired(), // the database was restored from a backup, or started anew (lib/storage.js)
        diaryElsewhere: !!storage.diaryElsewhere(runs),
        tray: require('./tray-link').on(), // how to say "start it again"
        // Enabled plugins whose master is absent or disabled, as things are now (lib/masters.js).
        masters: require('./masters').now(runs, { entries, picture }),
    };
    view.undo = require('./undo').status();
    return view;
}

let queued = null; // the one follow-up every refresh() asked for during a compute waits on

function run(opts) {
    running = (async () => {
        try {
            const view = await compute(opts);
            // The same history as last time and the same lines around it: nothing to compare in full.
            const rest = (v) => JSON.stringify([v.game, v.checks, v.undo]);
            if (!current.view || view.runs !== current.view.runs || view.pending !== current.view.pending || rest(view) !== rest(current.view)) {
                const hash = crypto.createHash('sha1').update(JSON.stringify(view)).digest('hex');
                if (hash !== current.hash) current = { version: current.version + 1, hash, view };
                else current = { ...current, view };
            }
            // Tell the player about a crash (lib/crash-notice). Only now, so its See why button finds the run.
            try { require('./crash-notice').watch(lastContext.runs, opts); } catch (e) { if (opts && opts.log) opts.log(`crash notice: ${e.message}`); }
        } finally {
            running = null;
        }
        return current;
    })();
    return running;
}

// Whatever is being worked out now, or a new look: for the timer and the first page load.
function join(opts) { return running || run(opts); }

// A view read after this call: what the caller just changed (a mark, a note, mods) is in it. A compute already under
// way may have read past that, so it is waited for and one more is run, shared by everyone who asked meanwhile.
function refresh(opts) {
    if (!running) return run(opts);
    if (!queued) queued = running.catch(() => {}).then(() => { queued = null; return running || run(opts); });
    return queued;
}

function get() { return current; }

// A request that only reads waits for the first look the app's own start began (start() below); it never starts one
// itself, so a stray request can't trigger it. Gives up with an error after ms.
async function waitFirst(ms = 60000) {
    const until = Date.now() + ms;
    while (!current.view) {
        if (Date.now() >= until) throw new Error("ModRewind is still starting.");
        await new Promise((r) => setTimeout(r, 100));
    }
    return current;
}

function start(opts) {
    const tick = () => join(opts).catch((e) => (opts && opts.log ? opts.log(`refresh failed: ${e.message}`) : null));
    tick();
    timer = setInterval(tick, REFRESH_MS);
    timer.unref();
}

function stop() { if (timer) clearInterval(timer); timer = null; }

module.exports = { compute, refresh, join, get, waitFirst, context, start, stop, setMissingHelpers, REFRESH_MS, bridgeQuiet, QUIET_MS, setCrashLineSource, crashLinesIdle };
