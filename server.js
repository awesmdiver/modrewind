'use strict';
// ModRewind: a small local web app. The same shape as ModPacer (server.js there): Express on 127.0.0.1 only, every
// request through the local guard first, a strict page policy, the browser opened once the server is really listening,
// and a second copy that finds the port taken opens the running one instead of failing.

// First of all: an installed copy ignores the MODREWIND_* test switches (lib/installed-guard.js).
const ignoredSwitches = require('./lib/installed-guard').scrub();
const express = require('express');
const path = require('path');
const http = require('http');
const { ensureDataDir, dataDir } = require('./lib/data-dir');
const dataLayout = require('./lib/data-layout');
const storage = require('./lib/storage');
const appState = require('./lib/app-state');
const marks = require('./lib/marks');
const evidence = require('./lib/evidence');
const seeWhy = require('./lib/see-why');
const runClues = require('./lib/run-clues');
const loadHistory = require('./lib/load-history');
const windowsDumps = require('./lib/windows-dumps');
const pcWatch = require('./lib/pc-watch');
const watched = require('./lib/watched');
const undo = require('./lib/undo');
const turnOff = require('./lib/turn-off');
const freezeClues = require('./lib/freeze-clues');
const otherReports = require('./lib/freeze-clues/other-reports');
const loggerRecords = require('./lib/freeze-clues/crashlogger-records');
const runHidden = require('./lib/run-hidden');
const crashNotice = require('./lib/crash-notice');
const trayLink = require('./lib/tray-link');
const pageOpen = require('./lib/page-open');
const freezeNotice = require('./lib/freeze-notice');
const appLog = require('./lib/app-log');
const sendLogs = require('./lib/send-logs');
const { APP_VERSION } = require('./lib/app-version');

const PORT = Number(process.env.PORT) || 47830;
const LISTEN_HOST = '127.0.0.1';

// ModPacer's page policy (its security round two, S3): no inline script, nothing from another site, no framing.
const PAGE_CSP = [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "style-src-attr 'unsafe-inline'", "img-src 'self' data:",
    "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');
function pageSecurityHeaders(req, res, next) {
    res.setHeader('Content-Security-Policy', PAGE_CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
}

const INDEX_FILE = path.join(__dirname, 'web', 'public', 'index.html');
const VERSION_SLOT = '<span class="app-version" id="appVersion"></span>';
// Read each time (a small file) so an edited page shows without a restart; the version is escaped though it is our own.
function pageWithVersion() {
    const html = require('fs').readFileSync(INDEX_FILE, 'utf8');
    const v = String(APP_VERSION).replace(/[^0-9A-Za-z.+-]/g, '');
    return html.replace(VERSION_SLOT, `<span class="app-version" id="appVersion">v${v}</span>`);
}

function log(line) {
    appLog.write(line); // kept for Send logs, quiet or not
    if (process.env.MODREWIND_QUIET) return;
    // Under the tray this goes to a log file: dated, one line, and never a key.
    if (trayLink.on()) return console.log(`${new Date().toISOString()} ${require('./lib/ai-report').cleanKeys(String(line)).replace(/[\r\n]+/g, ' ')}`);
    console.log(`[modrewind] ${line}`);
}

// opts.evidenceFor(id, ctx): another source of crash evidence (the screenshot's stand-in examples). Default: lib/evidence.
// opts.freezeCluesFor(raw, ctx): another source of freeze clues (the same). Default: lib/freeze-clues.
// opts.identity: the names Send logs takes out (lib/scrub.js), for tests. Default: this PC's own.
function buildApp(opts = {}) {
    const evidenceFor = opts.evidenceFor || ((id, ctx) => evidence.evidence(id, ctx));
    const freezeCluesFor = opts.freezeCluesFor || ((raw, ctx) => freezeClues.forRun(raw, ctx));
    const app = express();
    app.disable('x-powered-by');
    app.use(require('./lib/local-guard').localGuard(log)); // first of all: only ModRewind's own page may talk to this server
    app.use(pageSecurityHeaders);
    app.use(express.json({ limit: '16kb' })); // the page only ever sends a mark or a short note
    // The page with the version already in the heading (package.json is the one source), so nothing shifts as it loads.
    app.get(['/', '/index.html'], (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.type('html').send(pageWithVersion());
    });
    app.use(express.static(path.join(__dirname, 'web', 'public')));

    app.get('/api/ping', (req, res) => res.json({ app: 'modrewind', ok: true, version: APP_VERSION }));

    // One page, however ModRewind is asked for (lib/page-open.js). The page's line is open to it at once; the ask comes
    // from a second start of ModRewind or a notice's button, and answers handled: false when the caller should open one.
    const pages = pageOpen.create({ file: path.join(dataDir(), 'page-open.txt'), front: (title) => require('./lib/show-file').front(title) });
    app.locals.pages = pages;
    app.get('/api/page/line', (req, res) => pages.line(req, res));
    app.post('/api/page/open', async (req, res, next) => {
        try {
            const result = await pages.open(String((req.body && req.body.part) || ''));
            // Open but behind: only the tray can say so. Without it the caller opens another, so the click is answered.
            if (result === 'behind' && trayLink.on()) trayLink.say('page behind');
            res.json({ handled: result === 'shown' || (result === 'behind' && trayLink.on()) });
        } catch (e) { next(e); }
    });

    // Every answer with the history's version also says which runs the page's pop-up leaves alone (lib/crash-notice,
    // lib/freeze-notice), an unchanged one too: See why can be opened in another tab or from the Windows notice.
    // The app's own start: nothing but the ping is answered until the data has been looked after.
    if (opts.ready) app.use('/api', (req, res, next) => (req.path === '/ping' ? next() : opts.ready.then(() => next())));
    app.use('/api', (req, res, next) => {
        const json = res.json.bind(res);
        res.json = (body) => json(body && typeof body.version === 'number' ? { ...body, crashSettled: [...crashNotice.settled(), ...freezeNotice.settled()] } : body);
        next();
    });

    // A request that only reads never starts the first look at the history: in the running app that is begun by its own
    // start, and the request waits for it. Without opts.ready (the tests, which
    // never call start) it still starts one itself.
    const firstView = () => (opts.ready ? appState.waitFirst() : appState.join({ log }));

    // The page sends the version it already has; the answer is small when nothing changed.
    app.get('/api/state', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        let cur = appState.get();
        if (!cur.view) cur = await firstView();
        const have = Number(req.query.have);
        if (have === cur.version) return res.json({ version: cur.version, same: true });
        res.json({ version: cur.version, view: cur.view });
    });

    app.post('/api/runs/:id/mark', async (req, res) => {
        const mark = req.body && Object.prototype.hasOwnProperty.call(req.body, 'mark') ? req.body.mark : undefined;
        if (!marks.validRunId(req.params.id) || !marks.MARKS.includes(mark)) return res.status(400).json({ error: "ModRewind couldn't read that request." });
        marks.setMark(req.params.id, mark);
        const cur = await appState.refresh({ log });
        res.json({ version: cur.version, view: cur.view });
    });

    app.post('/api/runs/:id/note', async (req, res) => {
        const note = req.body ? req.body.note : undefined;
        if (!marks.validRunId(req.params.id) || !(note === null || typeof note === 'string')) return res.status(400).json({ error: "ModRewind couldn't read that request." });
        marks.setNote(req.params.id, note);
        const cur = await appState.refresh({ log });
        res.json({ version: cur.version, view: cur.view });
    });

    // Crash evidence for See why (lib/evidence): the facts, marks, known crashes and other findings of one crash, and
    // its raw crash report as it is. A run id, or a crash-... id for a crash no run claims. Read only.
    const validCrashId = (id) => marks.validRunId(id) || /^crash-[A-Za-z0-9_-]{1,80}$/.test(id);
    const evidenceContext = async () => {
        if (!appState.context()) await appState.join({ log });
        return appState.context() || {};
    };
    app.get('/api/crashes/:id/evidence', async (req, res, next) => {
        try {
            res.setHeader('Cache-Control', 'no-store');
            if (!validCrashId(req.params.id)) return res.status(400).json({ error: "ModRewind couldn't read that request." });
            const ev = await evidenceFor(req.params.id, await evidenceContext());
            if (!ev) return res.status(404).json({ error: 'Not found.' });
            res.json(ev);
        } catch (e) { next(e); }
    });
    app.get('/api/crashes/:id/crash-report', async (req, res, next) => {
        try {
            res.setHeader('Cache-Control', 'no-store');
            if (!validCrashId(req.params.id)) return res.status(400).json({ error: "ModRewind couldn't read that request." });
            const raw = await evidence.rawReport(req.params.id, await evidenceContext());
            if (!raw) return res.status(404).json({ error: 'Not found.' });
            res.json(raw); // JSON, so the page shows it as text, never as a page of its own
        } catch (e) { next(e); }
    });

    // A froze run's See why: the run file, the freeze clues ModRewind captured (if it was open then) and other mods'
    // freeze reports for that run.
    const freezeModel = async (run, ctx, view, current = null) => {
        const raw = (ctx.runs || []).find((r) => r.id === run.id) || null;
        let clues = null;
        try { clues = freezeCluesFor(raw, ctx); } catch (e) { log(`see why: the freeze clues for ${run.id} couldn't be read: ${e.message}`); }
        let reports = [];
        let records = null;
        let olderLogger = null;
        if (raw) {
            const next = (ctx.runs || []).map((r) => r.start).filter((t) => t > raw.start).sort((a, b) => a - b)[0];
            reports = loggerRecords.duringFreeze(raw, otherReports.forRun(raw, { nextStart: next ?? null }));
            try { records = loggerRecords.forRun(raw, ctx, reports); } catch (e) { log(`see why: Crash Logger's freeze record for ${run.id} couldn't be read: ${e.message}`); }
            olderLogger = loggerRecords.olderVersion(raw);
        }
        const stops = ((raw && raw.stops) || []).filter((s) => !s.minimised && !s.loading);
        const windowsRecords = require('./lib/evidence/windows-records');
        const windows = stops.length ? windowsRecords.near(await windowsRecords.systemRecords(), stops[stops.length - 1].at) : [];
        return seeWhy.forFreeze({ run, raw, view, current, clues, reports, records, olderLogger, atCrash: pcWatch.atCrash(run.id), atFreeze: freezeClues.pcAt(run.id), refused: freezeClues.refused(raw), logs: runClues.forRun(run.id), windows, watched: watched.forRun(raw, ctx) });
    };

    const watchedFor = (runId, ctx) => watched.forRun((ctx.runs || []).find((r) => r.id === runId), ctx);

    // Another mod's freeze report for a froze run, as text (lib/freeze-clues/other-reports.js). Read only.
    app.get('/api/runs/:id/freeze-report', async (req, res, next) => {
        try {
            res.setHeader('Cache-Control', 'no-store');
            const source = String(req.query.source || '');
            const file = String(req.query.file || '');
            const def = otherReports.SOURCES[source];
            if (!marks.validRunId(req.params.id) || !def || !Object.prototype.hasOwnProperty.call(otherReports.SOURCES, source) || !def.pattern.test(file) || /[\\/]/.test(file)) return res.status(400).json({ error: "ModRewind couldn't read that request." });
            const ctx = await evidenceContext();
            const raw = (ctx.runs || []).find((r) => r.id === req.params.id) || null;
            const text = raw ? otherReports.read(raw, source, file) : null;
            if (text === null) return res.status(404).json({ error: 'Not found.' });
            res.json({ text }); // JSON, so the page shows it as text, never as a page of its own
        } catch (e) { next(e); }
    });

    // See why for one run (lib/see-why.js): a crashed run's evidence worded for the page, or what is known of a freeze.
    app.get('/api/runs/:id/see-why', async (req, res, next) => {
        try {
            res.setHeader('Cache-Control', 'no-store');
            if (!marks.validRunId(req.params.id)) return res.status(400).json({ error: "ModRewind couldn't read that request." });
            let cur = appState.get();
            if (!cur.view) cur = await firstView();
            const run = (cur.view.runs || []).find((r) => r.id === req.params.id && r.type !== 'undo');
            if (!run || !run.seeWhy) return res.status(404).json({ error: 'Not found.' });
            const ctx = await evidenceContext();
            const current = await seeWhyCurrent(run.id, cur.view);
            if (run.result === 'froze') return res.json(await freezeModel(run, ctx, cur.view, current));
            let ev = null;
            try { ev = await evidenceFor(run.id, ctx); } catch (e) { log(`see why: the evidence for ${run.id} couldn't be read: ${e.message}`); }
            res.json(seeWhy.forCrash({ run, ev, view: cur.view, current, leftOn: leftOnFor(run.id, cur.view), atCrash: pcWatch.atCrash(run.id), dumpsOff: await dumpsOffFor(run, ev, ctx), logs: runClues.forRun(run.id), watched: watchedFor(run.id, ctx) }));
        } catch (e) { next(e); }
    });

    // The page opened See why for this run: its crash notice has nothing left to say. A POST, because it changes something.
    app.post('/api/runs/:id/seen', (req, res) => {
        if (!marks.validRunId(req.params.id)) return res.status(400).json({ error: "ModRewind couldn't read that request." });
        crashNotice.seen(req.params.id);
        res.json({ ok: true });
    });

    // See why's model for one run, for the texts that leave the app (Copy summary, Ask your AI, Save a report).
    // -> { run, ctx, model } or null when the run has no See why.
    async function textModel(runId) {
        let cur = appState.get();
        if (!cur.view) cur = await appState.join({ log });
        const run = (cur.view.runs || []).find((r) => r.id === runId && r.type !== 'undo');
        if (!run || !run.seeWhy) return null;
        const ctx = await evidenceContext();
        // What is on now, as the page has it: a mod already off is not suggested again.
        const current = await seeWhyCurrent(run.id, cur.view);
        // This run's load times beside the usual ones, for the texts only.
        let loadTimeLines = [];
        try { loadTimeLines = loadHistory.linesFor((ctx.runs || []).find((r) => r.id === run.id)); } catch (e) { log(`load times: ${e.message}`); }
        const done = (model) => ({ run, ctx, model: { ...model, loadTimeLines } });
        if (run.result === 'froze') return done(await freezeModel(run, ctx, cur.view, current));
        let ev = null;
        try { ev = await evidenceFor(run.id, ctx); } catch { ev = null; }
        return done(seeWhy.forCrash({ run, ev, view: cur.view, current, leftOn: leftOnFor(run.id, cur.view), atCrash: pcWatch.atCrash(run.id), logs: runClues.forRun(run.id), watched: watchedFor(run.id, ctx) }));
    }

    // Only for a crash that left no crash report and no dump: { exe } when Windows keeps no dumps for the game
    // (lib/windows-dumps.js, read only), else null. Not known counts as null: nothing is said.
    async function dumpsOffFor(run, ev, ctx) {
        if (!ev || !ev.left || ev.left.report || ev.left.dump) return null;
        const raw = (ctx.runs || []).find((r) => r.id === run.id);
        const exe = raw && /SkyrimVR\.exe$/i.test(raw.gamePath || '') ? 'SkyrimVR.exe' : 'SkyrimSE.exe';
        const settings = windowsDumps.settingsFor(await windowsDumps.read(), exe);
        return settings && !settings.on ? { exe } : null;
    }

    // Copy summary: plain text for a Nexus or Discord post, with only keys left out (lib/see-why.js).
    app.get('/api/runs/:id/summary', async (req, res, next) => {
        try {
            res.setHeader('Cache-Control', 'no-store');
            if (!marks.validRunId(req.params.id)) return res.status(400).json({ error: "ModRewind couldn't read that request." });
            const t = await textModel(req.params.id);
            if (!t) return res.status(404).json({ error: 'Not found.' });
            res.json({ text: seeWhy.summaryText(t.model) });
        } catch (e) { next(e); }
    });

    // Ask your AI (?for=ai) and Save a report (?for=report): the one file about this run (lib/ai-report.js), its name,
    // and what's in it for the pop-up. Only keys are left out. The page saves it through the browser's Save dialog.
    app.get('/api/runs/:id/report', async (req, res, next) => {
        try {
            res.setHeader('Cache-Control', 'no-store');
            const forAI = req.query.for === 'ai';
            if (!marks.validRunId(req.params.id) || !(forAI || req.query.for === 'report')) return res.status(400).json({ error: "ModRewind couldn't read that request." });
            const t = await textModel(req.params.id);
            if (!t) return res.status(404).json({ error: 'Not found.' });
            const { raw, report, records, modList } = await reportParts(t);
            const aiReport = require('./lib/ai-report');
            res.json({
                text: aiReport.build({ model: t.model, report, records, raw, modList, forAI, appVersion: APP_VERSION }),
                fileName: aiReport.fileName(t.model, forAI),
                note: forAI ? aiReport.noteFor(t.model, records) : null,
                contents: aiReport.contents({ model: t.model, report, records, modList }),
            });
        } catch (e) { next(e); }
    });

    // What goes into a report file beside See why's model: the run file, the crash report, and for a freeze Crash
    // Logger's records of it (the same ones See why lists, as they were written), and the mod list.
    async function reportParts(t) {
        const raw = (t.ctx.runs || []).find((r) => r.id === t.run.id) || null;
        let report = null;
        if (t.model.kind !== 'freeze') {
            try {
                const r = await evidence.rawReport(t.run.id, t.ctx);
                if (r) report = { file: r.file, text: r.text, logger: require('./lib/evidence/crash-report').loggerOf(r.text) };
            } catch (e) { log(`report: the crash report for ${t.run.id} couldn't be read: ${e.message}`); }
        }
        const records = [];
        if (t.model.kind === 'freeze' && raw) {
            for (const r of t.model.reports.filter((x) => x.source === 'crashlogger')) {
                const text = otherReports.read(raw, r.source, r.file);
                if (text !== null) records.push({ file: r.file, text });
            }
        }
        return { raw, report, records, modList: reportModList(t.ctx, t.run) };
    }

    // Send logs (lib/send-logs.js): makes the report and the address of the new GitHub issue. A run id from See why;
    // none from the history's link, which takes the newest run. Nothing is sent anywhere from here.
    app.post('/api/send-logs', async (req, res, next) => {
        try {
            res.setHeader('Cache-Control', 'no-store');
            const runId = (req.body && req.body.runId) || null;
            if (runId !== null && !marks.validRunId(runId)) return res.status(400).json({ error: "ModRewind couldn't read that request." });
            let cur = appState.get();
            if (!cur.view) cur = await appState.join({ log });
            const runs = (cur.view.runs || []).filter((r) => r.type !== 'undo');
            const run = runId ? runs.find((r) => r.id === runId) : runs[0] || null;
            if (runId && !run) return res.status(404).json({ error: 'Not found.' });
            const ctx = await evidenceContext();
            const t = run && run.seeWhy ? await textModel(run.id) : null;
            const parts = t ? await reportParts(t) : {
                raw: (run && (ctx.runs || []).find((r) => r.id === run.id)) || null,
                modList: reportModList(ctx, run || {}),
            };
            const model = t ? t.model : null;
            const text = sendLogs.build({ ...parts, model, run, view: cur.view, appVersion: APP_VERSION, appLog: appLog.read(), who: opts.identity });
            const when = run ? run.end || run.start : Date.now();
            const fileName = require('./lib/ai-report').fileName(model || { end: when }, false);
            const id = sendLogs.keep({ text, fileName });
            res.json({ id, text, fileName, url: sendLogs.issueUrl({ model, appVersion: APP_VERSION }) });
        } catch (e) { next(e); }
    });
    // Open GitHub: the report goes into ModRewind's reports folder, which opens with the file selected. The page
    // opens the issue itself.
    app.post('/api/send-logs/open', async (req, res, next) => {
        try {
            const id = req.body && req.body.id;
            if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) return res.status(400).json({ error: "ModRewind couldn't read that request." });
            const file = sendLogs.save(id);
            if (!file) return res.status(404).json({ error: 'Not found.' });
            res.json({ ok: true, ...await require('./lib/show-file').show(file) });
        } catch (e) { next(e); }
    });

    // The mod list and load order as they were when the run started: Vortex's picture moved to the last change before
    // it. (Mod Organizer 2: lib/mo2.js readProfile reads a profile, but ModRewind doesn't know the player's MO2 profile
    // yet, so it isn't asked here.)
    function reportModList(ctx, run) {
        try {
            const stateModel = require('./lib/undo/state-model');
            const entries = ctx.entries || [];
            if (!ctx.picture || run.beforeHistory) return null;
            const at = run.start || run.end || Date.now();
            const seq = entries.reduce((m, e) => (e && Number.isInteger(e.seq) && e.seq > m && Date.parse(e.time) <= at ? e.seq : m), 0);
            return require('./lib/ai-report').modListFromVortex(stateModel.stateAt(seq, { picture: ctx.picture, entries }));
        } catch (e) { log(`report: the mod list couldn't be worked out: ${e.message}`); return null; }
    }

    // What See why needs about now: the mods as they are (for the What to try card and the mods that need the named
    // one), this run's Turn off (settled by itself once Vortex says no deploy is needed), and the undo count.
    async function seeWhyCurrent(runId, view) {
        const historyStore = require('./lib/history-store');
        const stateModel = require('./lib/undo/state-model');
        const game = historyStore.currentGame();
        const entries = game ? historyStore.readEntries(game) : [];
        const picture = game ? historyStore.readPicture(game) : null;
        let state = null;
        try { state = picture ? stateModel.stateAt(stateModel.lastSeq(entries), { picture, entries }) : null; } catch { state = null; }
        let rec = turnOff.forRun(runId, undo.records());
        if (rec && rec.state === 'partial') rec = await turnOff.settlePartial(rec);
        const row = rec ? findTurnOffRow(view, rec.id) : null;
        let undoCount = 0;
        try { undoCount = undo.countToGood(view); } catch { undoCount = 0; }
        let on = turnOff.forRun(runId, undo.records(), { action: 'on' });
        if (on && on.state === 'partial') on = await turnOff.settlePartial(on);
        const onRow = on ? findTurnOffRow(view, on.id) : null;
        return { state, turnOff: rec, phase: rec ? turnOff.phase(rec.id) : null, turnOffSeqs: row ? row.seqs : [], undoCount,
            turnOn: on, turnOnPhase: on ? turnOff.phase(on.id) : null, turnOnSeqs: onRow ? onRow.seqs : [] };
    }

    // See why's "patch left on without its mod" (lib/left-on.js): read from ModRewind's own history and deployment
    // snapshots only. Vortex only for now; [] on anything unexpected.
    function leftOnFor(runId, view) {
        try {
            const historyStore = require('./lib/history-store');
            const game = historyStore.currentGame();
            if (!game) return [];
            return require('./lib/left-on').forRun(view, runId, { entries: historyStore.readEntries(game), picture: historyStore.readPicture(game) });
        } catch (e) { log(`see why: the patch check for ${runId} couldn't run: ${e.message}`); return []; }
    }
    function findTurnOffRow(view, id) {
        for (const r of [...(view.pending || []), ...(view.runs || []).flatMap((x) => x.rows || [])]) {
            const list = r.type === 'batch' ? r.rows : [r];
            const hit = list.find((x) => x.fold === 'turnOff' && x.turnOffId === id);
            if (hit) return hit;
        }
        return null;
    }

    // See why's Turn off (lib/turn-off.js). check: the card's reserved warning line (Skyrim open, Vortex closed).
    app.get('/api/turn-off/check', async (req, res, next) => {
        try { res.setHeader('Cache-Control', 'no-store'); res.json(await turnOff.canGo()); } catch (e) { next(e); }
    });
    app.post('/api/turn-off/start', async (req, res, next) => {
        try {
            const b = req.body || {};
            if (!marks.validRunId(b.runId)) return res.status(400).json({ error: "ModRewind couldn't read that request." });
            const cur = await appState.refresh({ log });
            const run = (cur.view.runs || []).find((r) => r.id === b.runId && r.type !== 'undo');
            if (!run) return res.status(404).json({ error: 'Not found.' });
            // The mods come from ModRewind's own See why, never from the page: the named mod and the mods that need it.
            const ctx = await evidenceContext();
            let m;
            if (run.result === 'froze') {
                m = await freezeModel(run, ctx, cur.view, await seeWhyCurrent(run.id, cur.view));
            } else {
                let ev = null;
                try { ev = await evidenceFor(run.id, ctx); } catch { ev = null; }
                m = seeWhy.forCrash({ run, ev, view: cur.view, current: await seeWhyCurrent(run.id, cur.view), leftOn: leftOnFor(run.id, cur.view), atCrash: pcWatch.atCrash(run.id) });
            }
            const c = m.card;
            if (!c || c.already || c.gone || (c.turnOff && c.turnOff.state !== 'failed')) return res.status(409).json({ error: 'Nothing to disable here.' });
            // A patch left on without its mod (lib/left-on.js): the card turns that mod back on, through the same path.
            const r = c.action === 'on'
                ? await turnOff.start({ runId: run.id, crashTime: m.crashTime || run.end || null, mods: [c.mod], action: 'on' }, { sync })
                : await turnOff.start({ runId: run.id, crashTime: m.crashTime || run.end || null, mods: [c.mod, ...c.needs] }, { sync });
            res.json({ ...r, ...(await viewNow()) });
        } catch (e) { next(e); }
    });
    app.post('/api/turn-off/retry-deploy', async (req, res, next) => {
        try {
            const id = req.body && req.body.id;
            if (typeof id !== 'string' || !/^turnoff-[0-9]{13}-[a-z0-9]{4,8}$/.test(id)) return res.status(400).json({ error: "ModRewind couldn't read that request." });
            const r = await turnOff.retryDeploy(id, { sync });
            res.json({ ...r, ...(await viewNow()) });
        } catch (e) { next(e); }
    });

    // The undo (lib/undo): work out the plan for the confirm, start it, finish a stopped one, and follow it. Each
    // answer carries the fresh view, so the page shows the undo's own header as soon as it exists.
    const viewNow = async () => { const cur = await appState.refresh({ log }); return { version: cur.version, view: cur.view }; };
    const sync = () => appState.refresh({ log });
    async function downloadsFolderNamed() {
        try {
            const bridgeClient = require('./lib/bridge-client');
            const who = await bridgeClient.health();
            if (!who.ok || !bridgeClient.isBridge(who.data)) return null;
            const p = await bridgeClient.reads.paths();
            const f = p.ok && p.data && p.data.downloadFolder;
            return typeof f === 'string' && path.isAbsolute(f) ? f : null;
        } catch { return null; }
    }
    app.post('/api/undo/plan', async (req, res, next) => {
        try {
            const b = req.body || {};
            const seqsOk = Array.isArray(b.seqs) && b.seqs.length > 0 && b.seqs.length <= 1000 && b.seqs.every(Number.isInteger);
            const ask = b.to === 'good' ? { to: 'good' } : Number.isInteger(b.seq) ? { seq: b.seq } : seqsOk ? { seqs: b.seqs }
                : typeof b.batch === 'string' && b.batch.length < 200 ? { batch: b.batch } : null;
            if (!ask) return res.status(400).json({ error: "ModRewind couldn't read that request." });
            const cur = await appState.refresh({ log });
            const answer = undo.plan(ask, cur.view);
            // The folder an older archive could be downloaded into is Vortex's, read from the Bridge once it is known to be the Bridge.
            if (answer.plan && answer.plan.mayDownload) answer.plan.downloadFolder = await downloadsFolderNamed();
            res.json(answer);
        } catch (e) { next(e); }
    });
    app.post('/api/undo/start', async (req, res, next) => {
        try {
            const id = req.body && req.body.planId;
            if (typeof id !== 'string' || !/^plan-[0-9]{13}-[a-z0-9]{4,8}$/.test(id)) return res.status(400).json({ error: "ModRewind couldn't read that request." });
            const r = await undo.start(id, { sync });
            res.json({ ...r, ...(await viewNow()) });
        } catch (e) { next(e); }
    });
    app.post('/api/undo/finish', async (req, res, next) => {
        try {
            const id = req.body && req.body.id;
            if (!require('./lib/undo/journal').validId(id)) return res.status(400).json({ error: "ModRewind couldn't read that request." });
            const r = await undo.finish(id, { sync });
            res.json({ ...r, ...(await viewNow()) });
        } catch (e) { next(e); }
    });
    app.get('/api/undo/status', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.json(undo.status());
    });

    // Show the plugin (no game runs yet): Explorer opens on the game plugin's zip (lib/game-plugin). Nothing is copied.
    app.post('/api/game-plugin/show', async (req, res) => {
        try {
            const shown = await require('./lib/game-plugin').show();
            if (!shown) return res.status(404).json({ error: 'Not found.' });
            res.json({ ok: true, ...shown });
        } catch (e) { log(`show the plugin: ${e.message}`); res.status(500).json({ error: "ModRewind couldn't open that folder." }); }
    });

    // Show the Bridge (an older Vortex Bridge): Explorer opens on vortex-bridge.zip (lib/bridge-package). Nothing is copied.
    app.post('/api/bridge-zip/show', async (req, res) => {
        try {
            const shown = await require('./lib/bridge-package').show();
            if (!shown) return res.status(404).json({ error: 'Not found.' });
            res.json({ ok: true, ...shown });
        } catch (e) { log(`show the Bridge: ${e.message}`); res.status(500).json({ error: "ModRewind couldn't open that folder." }); }
    });

    // Anything else under /api is not a route; a broken request body is a plain refusal, never a stack trace.
    app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
    // eslint-disable-next-line no-unused-vars
    app.use((err, req, res, next) => {
        log(`request failed: ${err && err.message}`);
        res.status(err && err.status && err.status < 500 ? err.status : 500).json({ error: 'Something went wrong inside ModRewind. Try again.' });
    });
    return app;
}

// Is ModRewind already on that port? { version } or null for anything else. (ModPacer's pingModPacer.)
function pingModRewind(port) {
    return new Promise((resolve) => {
        const req = http.get({ host: LISTEN_HOST, port, path: '/api/ping', timeout: 2000 }, (res) => {
            let body = '';
            res.on('data', (d) => { body += d; });
            res.on('end', () => {
                try {
                    const j = JSON.parse(body);
                    resolve(j.app === 'modrewind' ? { version: typeof j.version === 'string' ? j.version.slice(0, 30) : null } : null);
                } catch { resolve(null); }
            });
        });
        req.on('timeout', () => req.destroy());
        req.on('error', () => resolve(null));
    });
}

function describePortConflict(port, isModRewind) {
    if (isModRewind) return { message: 'ModRewind is already running. Opening it.', openUrl: `http://127.0.0.1:${port}/`, exitCode: 0 };
    return { message: `Something else is using port ${port}, which ModRewind needs. Close that program, then start ModRewind again.`, openUrl: null, exitCode: 1 };
}

// Asks the ModRewind already on that port to show its open page. false: open one (an older ModRewind answers so too).
function askRunning(port) {
    return new Promise((resolve) => {
        const body = JSON.stringify({ part: '' });
        const req = http.request({ host: LISTEN_HOST, port, path: '/api/page/open', method: 'POST', timeout: 10000,
            headers: { 'X-ModRewind': '1', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
            let answer = '';
            res.on('data', (d) => { answer += d; });
            res.on('end', () => {
                try { resolve(JSON.parse(answer).handled === true); } catch { resolve(false); }
            });
        });
        req.on('timeout', () => req.destroy());
        req.on('error', () => resolve(false));
        req.end(body);
    });
}

function openBrowser(url) {
    if (process.env.MODREWIND_NO_BROWSER || trayLink.on()) return; // the tray opens the page itself
    if (!require('./lib/safe-input').isOwnPageUrl(url)) return;
    const child = runHidden.spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${url}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true });
    child.on('error', () => { /* no browser to open: the address is printed */ });
    child.unref();
}

// The log gets the real reason; the tray, if it started us, says it on screen.
function cannotStart(e) {
    const newer = e instanceof require('./lib/db').NewerDatabase;
    log(newer ? dataLayout.NEWER_DATA : `${storage.NOT_STARTED}: ${e.message}`);
    if (trayLink.on()) trayLink.say(newer ? 'data-newer' : `cannot-start ${storage.whyNot(e)}`);
    process.exitCode = 1;
}

function start() {
    ensureDataDir();
    log(`ModRewind ${APP_VERSION} started`);
    if (ignoredSwitches.length) log(`ignored test switches in this installed copy: ${ignoredSwitches.join(', ')}`);
    process.on('uncaughtExceptionMonitor', (e) => appLog.write(`stopped by an error: ${(e && e.stack) || e}`));
    let ready;
    const app = buildApp({ ready: new Promise((resolve) => { ready = resolve; }) });
    const server = app.listen(PORT, LISTEN_HOST);
    // Not a callback passed to listen(): Express 5 calls that on errors too (ModPacer, 2026-10-01).
    server.on('listening', async () => {
        // The port is ours, so no other ModRewind is running: the data is looked after before anything reads it.
        try {
            await storage.start({ log });
        } catch (e) {
            cannotStart(e);
            server.close();
            setTimeout(() => process.exit(1), 200);
            return;
        }
        ready();
        console.log(`ModRewind running at http://127.0.0.1:${PORT}`);
        crashNotice.start(`http://127.0.0.1:${PORT}/`); // before the first refresh
        const missing = require('./lib/helpers-present').missing();
        for (const h of missing) log(`missing: ${h.file}, so ModRewind can't ${h.cannot}`);
        appState.setMissingHelpers(missing);
        appState.start({ log });
        // Under the tray it is the tray that asks for the page (lib/tray-link.js "open").
        if (trayLink.on()) trayLink.start({ server, port: PORT, log, pages: app.locals.pages });
        else if (!process.env.MODREWIND_NO_BROWSER) {
            app.locals.pages.open('').then((r) => { if (r !== 'shown') openBrowser(`http://127.0.0.1:${PORT}/`); })
                .catch((e) => log(`open the page: ${e.message}`));
        }
    });
    server.on('error', async (err) => {
        if (err.code !== 'EADDRINUSE') {
            console.error(err.message);
            process.exit(1);
        }
        const running = await pingModRewind(PORT);
        const outcome = describePortConflict(PORT, !!running);
        console.log(outcome.message);
        // A quiet start by the tray (with Windows) asks for no page.
        const wanted = !!outcome.openUrl && (!trayLink.on() || process.env.MODREWIND_TRAY_ASKED === '1');
        const handled = wanted && await askRunning(PORT);
        if (trayLink.on()) trayLink.say(running ? `port-modrewind ${PORT}${handled ? ' handled' : ''}` : `port-other ${PORT}`);
        if (wanted && !handled) openBrowser(outcome.openUrl);
        process.stdout.write('', () => process.exit(outcome.exitCode)); // after the line to the tray has gone
    });
}

if (require.main === module) {
    try {
        // Before anything is written: a newer ModRewind's data is left alone.
        if (dataLayout.claim()) start();
        else {
            console.log(dataLayout.NEWER_DATA);
            if (trayLink.on()) trayLink.say('data-newer');
            process.exitCode = 1;
        }
    } catch (e) {
        cannotStart(e); // the data folder itself refused
    }
}

module.exports = { buildApp, pingModRewind, describePortConflict, PAGE_CSP, LISTEN_HOST, PORT };
