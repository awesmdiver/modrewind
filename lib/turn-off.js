'use strict';
// See why's Turn off: turns off the mod What to try names, and the mods that need it, in one go, then deploys, the way the undo does.
//
//   * Vortex: through the Bridge (POST /profiles/mods/set-enabled on the active profile), then ONE full deploy and the
//     "deploy still needed?" check, exactly the undo's own deploy (lib/undo/runner.js deploy(), recipe 9). Never relies
//     on Vortex's "deploy automatically" setting. A deploy that didn't finish, or after which Vortex still says a deploy
//     is needed (a waiting dialog, a rule cycle), is Partial, never done.
//   * Skyrim must be closed; Vortex stays open (the Bridge works inside it). Before anything is sent, the undo's own
//     full check runs (runner.ready()).
//   * The change lands in the history like any other (the Bridge's recorder writes it); this record says which history
//     entries were its own (fromSeq..endSeq), so the history shows ONE row for it, and one Undo of that row (the undo's
//     { seqs } path) turns every one of those mods back on.
//   * Mod Organizer 2: lib/mo2.js has the file path (MO2 closed); the page doesn't offer it yet (see that file).
//
//   * Interrupted: a record still "running" that no run in this process owns was cut off (ModRewind closed); it reads
//     as Partial. A switch that fails after another one worked is Partial too, never Failed. `unfinished` says not every
//     mod is confirmed switched: its button finishes the switches, then deploys.
//
// Records: data/turn-offs.json, newest last: { id, runId, crashTime, mods: [{id, name}], manager, profileId, state,
// game, startedAt, finishedAt, fromSeq, endSeq, line, switched: [mod id], unfinished, at (last progress), endBy (where
// the run's own history stops), more: [{ startedAt, fromSeq, endSeq, finishedAt, endBy }] (each Finish / Retry deploy) }.
// state: running | done | partial | failed.

const { dataPath, writeJsonAtomic, readJsonCached } = require('./data-dir');
const bridge = require('./bridge-client');
const runner = require('./undo/runner');
const historyStore = require('./history-store');
const spans = require('./undo/spans');
const { turnOffSpans, insideSpan } = require('./timeline');
const { exclusive } = require('./undo/exclusive');

const PARTIAL_CHECK_MS = 15000; // how often a Partial turn-off asks Vortex whether a deploy is still needed
const { CUT_OFF_WINDOW_MS } = spans;
const file = () => dataPath('turn-offs.json');

// A run nobody saw the end of: Partial, and its stretch of the history closed off in time so the player's later
// changes are never taken for its own.
function cutOff(r) {
    const open = turnOffSpans(r).reverse().find((s) => !Number.isInteger(s.endSeq));
    if (open) open.endBy = Math.min(Date.now(), (r.at || r.startedAt || 0) + CUT_OFF_WINDOW_MS);
    r.unfinished = r.unfinished !== false;
    r.state = 'partial';
    r.line = r.unfinished ? 'ModRewind closed before it finished.' : 'ModRewind closed before Vortex finished deploying.';
}

function list() {
    const cached = readJsonCached(file(), []);
    if (!Array.isArray(cached)) return [];
    const l = structuredClone(cached); // records are changed in place
    const lost = l.filter((r) => r.state === 'running' && !(current && current.id === r.id));
    if (lost.length) {
        lost.forEach(cutOff);
        writeJsonAtomic(file(), l);
    }
    return l;
}
function save(rec) {
    const all = list().filter((r) => r.id !== rec.id);
    all.push(rec);
    writeJsonAtomic(file(), all);
}
function load(id) { return list().find((r) => r.id === id) || null; }

// A record as the history may use it: a stretch noted before the history started again, or for the other game, points
// at nothing now. A copy: never saved.
function numbered(r, now = spans.numbering()) {
    const live = (s) => (spans.sameNumbers(r, s.startedAt || r.startedAt, now) ? s : { ...s, fromSeq: null });
    return { ...live(r), more: (r.more || []).map(live) };
}
const shown = () => { const now = spans.numbering(); return list().map((r) => numbered(r, now)); };

let current = null; // { id, phase: 'turning' | 'deploying' } while one runs in this process
const lastPartialCheck = new Map();

function isRunning() { return !!current; }
function phase(id) { return current && current.id === id ? current.phase : null; }

const LINES = {
    skyrim: "Close Skyrim first. Mods can't be changed while Skyrim is running.",
    'vortex-closed': 'Open Vortex first. ModRewind changes mods through Vortex, so Vortex stays right.',
    'mo2-open': 'Close Mod Organizer 2 first. It rewrites its files when it closes, which would undo this.',
};

// The card's reserved second line, checked every few seconds while it shows: only Skyrim, and whether Vortex answers.
// Nothing about deploys: an idle Vortex is not asked about them (USING-THE-BRIDGE.md, recipe 9).
async function canGo() {
    const game = await runner.skyrimRunning();
    if (game === null) return { ...runner.GAME_UNKNOWN };
    if (game) return { ok: false, kind: 'skyrim', line: LINES.skyrim };
    const h = await bridge.health();
    if (!h.ok && !h.timedOut) return { ok: false, kind: 'vortex-closed', line: LINES['vortex-closed'] };
    if (!h.ok) return { ok: false, kind: 'vortex-busy', line: "Vortex isn't answering right now. Wait a moment, then try again." };
    return { ok: true };
}

// The full check, right before anything is sent (the undo's own).
async function fullCheck() {
    const r = await runner.ready();
    if (r.ok) return r;
    return { ok: false, kind: r.kind, line: LINES[r.kind] || r.line };
}

async function deployInto(rec) {
    current.phase = 'deploying';
    try {
        await runner.deploy();
        rec.state = 'done';
        rec.line = null;
    } catch (e) {
        rec.state = 'partial';
        // The undo's own words, without "the undo" (this is a Turn off).
        rec.line = e instanceof runner.StepError
            ? e.line.replace(/ to finish the undo\.$/, '.').replace(/, then finish the undo\.$/, ', then press Retry deploy.')
            : "Vortex hasn't finished deploying.";
    }
}

/// Switches the record's mods (those still to do), then deploys. `finishing`: the second go at a Partial one.
// A switch that fails leaves Failed only when nothing at all was changed; otherwise Partial, never done.
async function switchAndDeploy(rec, { finishing = false } = {}) {
    const on = rec.action === 'on';
    const stopped = () => (finishing || rec.switched.length ? 'partial' : 'failed');
    try {
        if (rec.unfinished) {
            current.phase = 'turning';
            for (const m of rec.mods) {
                const r = await bridge.writes.setModEnabled(rec.profileId, m.id, on);
                let done = !!(r.ok && r.data && r.data.after && r.data.after.enabled === on);
                // Finishing a Turn off: a mod removed since has nothing left to turn off.
                if (!done && finishing && !on && r.status === 404 && /^No mod /.test(r.error || '')) done = true;
                // No answer is not a no: look. Not known either way counts as maybe changed.
                const silent = !done && !r.ok && !r.status && !r.refused;
                if (silent) {
                    const now = await bridge.reads.mod(m.id);
                    done = !!(now.ok && now.data && now.data.profileId === rec.profileId && now.data.enabled === on);
                }
                if (done) {
                    if (!rec.switched.includes(m.id)) rec.switched.push(m.id);
                    rec.at = Date.now();
                    save(rec);
                    continue;
                }
                rec.state = silent ? 'partial' : stopped();
                rec.line = r.refused ? 'Vortex closed before it was done. Open Vortex, then try again.' : `${m.name} couldn't be ${on ? 'enabled' : 'disabled'} in Vortex.`;
                return;
            }
            rec.unfinished = false;
        }
        rec.at = Date.now();
        save(rec);
        await deployInto(rec);
    } catch (e) {
        rec.state = stopped();
        rec.line = 'Something went wrong inside ModRewind. Try again.';
    }
}

// Runs it in this process: `span` is the stretch of the history this go writes into (the record itself the first time).
function carryOut(rec, span, { sync, finishing }) {
    return (async () => {
        try {
            await switchAndDeploy(rec, { finishing });
        } finally {
            span.finishedAt = Date.now();
            await spans.close(span, { finishedAt: span.finishedAt, game: rec.game, sync });
            save(rec);
            current = null;
        }
        return rec;
    })();
}

// Starts turning off `mods` ([{id, name}], the named mod first). sync(): reads the Bridge's history into ModRewind's
// copy (lib/app-state.js refresh). action 'on': turns them back ON instead (See why's "patch left on" card: the mod a
// patch still needs), with the same checks, deploy and one history row. -> { started, id } | { blocked: {kind, line} } |
// { busy: true } | { error }
const start = (what, opts = {}) => exclusive(() => startNow(what, opts));
async function startNow({ runId, crashTime, mods, action = 'off' }, { sync = async () => {}, wait = false }) {
    if (!Array.isArray(mods) || !mods.length) return { error: 'Nothing to disable.' };
    const ok = await fullCheck();
    if (!ok.ok) return { blocked: { kind: ok.kind, line: ok.line } };
    const p = await bridge.reads.profiles();
    const profileId = p.ok && p.data ? p.data.activeProfileId : null;
    if (!profileId) return { blocked: { kind: 'vortex-closed', line: LINES['vortex-closed'] } };
    try { await sync(); } catch { /* read what we have */ }
    const now = Date.now();
    const rec = {
        id: `turnoff-${now}-${Math.random().toString(36).slice(2, 8)}`,
        game: ok.gameId,
        runId, crashTime: crashTime || null, mods: mods.map((m) => ({ id: m.id, name: m.name })), manager: 'vortex', profileId,
        action: action === 'on' ? 'on' : 'off',
        state: 'running', startedAt: now, finishedAt: null, fromSeq: spans.lastSeqOf(), endSeq: null, line: null,
        switched: [], unfinished: true, at: now,
    };
    current = { id: rec.id, phase: 'turning' };
    try { save(rec); } catch (e) { current = null; throw e; }
    const work = carryOut(rec, rec, { sync, finishing: false });
    if (wait) await work;
    return { started: true, id: rec.id };
}

// Retry deploy, and Finish turning off: the second go at a Partial one.
const retryDeploy = (id, opts = {}) => exclusive(() => retryNow(id, opts));
async function retryNow(id, { sync = async () => {}, wait = false }) {
    const found = load(id);
    if (!found || found.state !== 'partial') return { error: 'There is nothing to deploy for this.' };
    const ok = await fullCheck();
    if (!ok.ok) return { blocked: { kind: ok.kind, line: ok.line } };
    const other = spans.wrongGame(found, ok.gameId);
    if (other) return { blocked: other };
    try { await sync(); } catch { /* read what we have */ }
    const rec = load(id);
    const span = { startedAt: Date.now(), fromSeq: spans.lastSeqOf(rec.game || undefined), endSeq: null, finishedAt: null };
    Object.assign(rec, { state: 'running', line: null, at: Date.now(), switched: rec.switched || [], more: [...(rec.more || []), span] });
    current = { id: rec.id, phase: rec.unfinished ? 'turning' : 'deploying' };
    try { save(rec); } catch (e) { current = null; throw e; }
    const work = carryOut(rec, span, { sync, finishing: true });
    if (wait) await work;
    return { started: true, id: rec.id };
}

// A Partial turn-off turns done by itself once Vortex says no deploy is needed (asked at most every 15 s, and only
// while that card is on screen: the page asks for its status). Not one with switches still to do.
async function settlePartial(rec, now = Date.now()) {
    if (!rec || rec.state !== 'partial' || rec.unfinished || current) return rec;
    if (now - (lastPartialCheck.get(rec.id) || 0) < PARTIAL_CHECK_MS) return rec;
    lastPartialCheck.set(rec.id, now);
    const h = await bridge.health();
    if (!h.ok || spans.wrongGame(rec, h.data && h.data.gameId)) return rec; // the other game's deploy says nothing
    const p = await bridge.reads.progress();
    if (!current && p.ok && p.data && !p.data.active && p.data.needToDeploy === false && !p.data.deployBlockedByCycles) {
        rec.state = 'done';
        rec.line = null;
        save(rec);
    }
    return rec;
}

// The newest turn-off for a run that an undo hasn't since undone. action 'on': the newest Turn back on instead (records
// from before there was one have no action and are turn-offs).
function forRun(runId, undos = [], { action = 'off' } = {}) {
    const undone = new Set(undos.filter((u) => u.state === 'done').flatMap((u) => u.undone || []));
    const own = action === 'on' ? 'enabled' : 'disabled';
    const mine = list().filter((r) => r.runId === runId && (r.action === 'on' ? 'on' : 'off') === action);
    for (let i = mine.length - 1; i >= 0; i--) {
        const r = mine[i];
        if (r.state === 'failed') return r;
        // Undone when every mod it turned off was turned back on by an undo that took its changes.
        const game = historyStore.currentGame();
        const entries = game ? historyStore.readEntries(game) : [];
        const mineSpans = turnOffSpans(numbered(r));
        const offs = entries.filter((e) => e.kind === own && r.mods.some((m) => m.id === e.modId) && mineSpans.some((s) => insideSpan(e, s)));
        if (offs.length && offs.every((e) => undone.has(e.seq))) return null;
        return r;
    }
    return null;
}

module.exports = { list, shown, load, start, retryDeploy, settlePartial, canGo, fullCheck, forRun, isRunning, phase, LINES, PARTIAL_CHECK_MS, CUT_OFF_WINDOW_MS };
