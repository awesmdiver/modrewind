'use strict';
// Carries out an undo plan through the Vortex Bridge, one step at a time, with Vortex open and Skyrim closed.
//
//   1. Ready?   Skyrim closed; Vortex open, on Skyrim, Bridge 0.34.0 or newer, and not busy (a deploy, an install, a
//               question waiting, external changes pending). Otherwise one plain line and nothing happens.
//   2. Fetch    every archive the undo needs, found or downloaded and checked (lib/undo/archives.js). If one can't be
//               had: "No changes were undone."
//   3. Change   each step, written to the journal before and after, its result read back from Vortex. A step that
//               fails stops the undo ("Undo stopped · N of M changes undone").
//   4. Deploy   once, followed to its end (ModPacer's lib/deploy-job.js, ported), then plugins and load order.
//
// Finishing a stopped or cut-off undo runs the same steps again: each one looks at Vortex first and does only what is
// still missing, so nothing is repeated blindly (a removal or an install is never sent twice).
//
// Ported rules (USING-THE-BRIDGE.md): a removal looks at the disk first (recipe 4: real files and the archive there,
// or record only) and is followed by reading Vortex, never resent; an install is never resent after a timeout
// (recipe 14); rules are read back and the missing ones sent once more (ModPacer's applyAndConfirmRules, recipe 7);
// the deploy's ending is read from the progress, never from the call (recipe 9).

const fs = require('fs');
const path = require('path');
const bridge = require('../bridge-client');
const runHidden = require('../run-hidden');
const journal = require('./journal');
const archives = require('./archives');
const model = require('./state-model');
const { within } = require('../safe-input');

const timing = { shortLookMs: 30000, lookMs: [500, 1000, 2000, 3000, 5000], lookForMs: 90000, pollMs: 1000, pollMaxMs: 15000, deployQuietMs: 5 * 60 * 1000, deployIdleMs: 15000, verifyTries: 3, verifyWaitMs: 1000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SKYRIM_EXES = ['skyrimse.exe', 'skyrimvr.exe', 'skse64_loader.exe', 'sksevr_loader.exe'];

class StepError extends Error {
    constructor(line, detail) { super(line); this.line = line; this.detail = detail || null; }
}

// ---------------------------------------------------------------- 1. ready?

// true | false | null when Windows' process list couldn't be read. Only false lets anything change.
async function skyrimRunning() {
    if (process.env.MODREWIND_GAME_RUNNING !== undefined) return process.env.MODREWIND_GAME_RUNNING === '1';
    if (process.platform !== 'win32') return false;
    const r = await runHidden.execFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { timeout: 15000 });
    if (!r.ok) return null;
    return r.stdout.split(/\r?\n/).some((l) => SKYRIM_EXES.includes((/^"([^"]+)"/.exec(l) || [])[1]?.toLowerCase()));
}

const GAME_UNKNOWN = { ok: false, kind: 'skyrim-unknown', line: "ModRewind couldn't check whether Skyrim is running. Try again in a moment." };

const NOT_BRIDGE = { ok: false, kind: 'not-bridge', line: "Another program is responding instead of Vortex Bridge. Close that program, then restart Vortex." };

// { ok: true } or { ok: false, kind, line }.
async function ready() {
    const game = await skyrimRunning();
    if (game === null) return { ...GAME_UNKNOWN };
    if (game) return { ok: false, kind: 'skyrim', line: "Mods can't be changed while Skyrim is running." };
    const h = await bridge.health();
    if (!h.ok) {
        return h.timedOut
            ? { ok: false, kind: 'vortex-busy', line: "Vortex isn't answering right now. Wait a moment, then try again." }
            : { ok: false, kind: 'vortex-closed', line: 'ModRewind undoes changes through Vortex, so Vortex needs to be open.' };
    }
    if (!bridge.isBridge(h.data)) return { ...NOT_BRIDGE };
    if (!bridge.versionAtLeast(h.data && h.data.version, bridge.MIN_UNDO_VERSION)) {
        return { ok: false, kind: 'bridge-old', requires: bridge.MIN_UNDO_VERSION, line: `Undo needs Vortex Bridge ${bridge.MIN_UNDO_VERSION} or newer.` };
    }
    if (h.data && h.data.gameId && !['skyrimse', 'skyrimvr'].includes(h.data.gameId)) {
        return { ok: false, kind: 'other-game', line: 'Vortex has another game open. Switch it to Skyrim, then try again.' };
    }
    const p = await bridge.reads.progress();
    if (!p.ok) return { ok: false, kind: 'vortex-busy', line: "Vortex isn't answering right now. Wait a moment, then try again." };
    if (p.data.active) return { ok: false, kind: 'vortex-busy', line: 'Vortex is deploying your mods. Try again when it has finished.' };
    if (Array.isArray(p.data.blockingDialogs) && p.data.blockingDialogs.length) return { ok: false, kind: 'vortex-busy', line: 'Vortex is waiting for you to answer a question. Answer it in Vortex, then try again.' };
    if (p.data.externalChangesPending) return { ok: false, kind: 'vortex-busy', line: 'Vortex found files changed outside it. Sort that out in Vortex, then try again.' };
    const m = await bridge.reads.mods();
    if (!m.ok) return { ok: false, kind: 'vortex-busy', line: "Vortex isn't answering right now. Wait a moment, then try again." };
    if (Object.values(m.data.mods || {}).some((x) => x && (x.state === 'installing' || x.state === 'downloading'))) {
        return { ok: false, kind: 'vortex-busy', line: 'Vortex is installing a mod. Try again when it has finished.' };
    }
    return { ok: true, gameId: (h.data && h.data.gameId) || null };
}

// ---------------------------------------------------------------- reading Vortex

async function readMods() {
    const r = await bridge.reads.mods();
    if (!r.ok) throw new StepError(r.refused ? 'Vortex closed during the undo. Open Vortex, then finish the undo.' : "Vortex stopped answering during the undo. Finish the undo once it's answering again.", r.error);
    return r.data;
}

async function readPaths() {
    const r = await bridge.reads.paths();
    return r.ok ? r.data : { stagingFolder: null, downloadFolder: null };
}

// Is the mod gone? true / false / null (Vortex did not answer).
async function modGone(id) {
    const r = await bridge.reads.mod(id);
    if (r.ok) return false;
    if (r.status === 404) return true;
    return null;
}

// Looks until `test` says yes or the time is up (a slow Vortex still does the work: never send it again).
async function lookUntil(test, forMs = timing.lookForMs) {
    const until = Date.now() + forMs;
    for (let i = 0; ; i++) {
        const v = await test();
        if (v) return v;
        if (Date.now() >= until) return null;
        await sleep(timing.lookMs[Math.min(i, timing.lookMs.length - 1)]);
    }
}

// VCT's stagingHasRealFiles: at least one real file, not just folders.
function stagingHasRealFiles(dirPath) {
    let entries;
    try { entries = fs.readdirSync(dirPath, { withFileTypes: true }); } catch { return false; }
    for (const e of entries) {
        if (e.isFile()) return true;
        if (e.isDirectory() && stagingHasRealFiles(path.join(dirPath, e.name))) return true;
    }
    return false;
}

const errLine = (r) => (r && r.refused ? 'Vortex closed during the undo. Open Vortex, then finish the undo.' : null);

// ---------------------------------------------------------------- 3. the steps

// Recipe 4: real removal when the staging folder has real files and the archive is there, else record only. Then
// Vortex is read until the mod is gone; a removal is never sent twice.
async function removeMod(modId, name, live, paths, downloads) {
    const gone = await modGone(modId);
    if (gone === true) return { alreadyGone: true };
    const mod = live.mods[modId];
    const staging = mod ? within(paths.stagingFolder, mod.installationPath) : null;
    const rec = mod && mod.archiveId && downloads ? downloads[mod.archiveId] : null;
    const archive = rec ? within(paths.downloadFolder, rec.localPath) : null;
    const archiveThere = !!(archive && fs.existsSync(archive));
    const real = !!(staging && stagingHasRealFiles(staging) && archiveThere);
    const r = real ? await bridge.writes.removeMods([modId]) : await bridge.writes.removeRecordOnly(modId);
    if (!r.ok && r.refused) throw new StepError(errLine(r));
    const ok = await lookUntil(async () => (await modGone(modId)) === true);
    if (!ok) throw new StepError(`${name} couldn't be removed: Vortex still lists it.`, r.error);
    return { real };
}

// Registers a file Vortex has no record of (recipe 8), once: after no answer, read the downloads before anything else.
async function registerArchive(reg) {
    const has = async () => { const d = await bridge.reads.downloads(); return d.ok && d.data.files && d.data.files[reg.id] ? true : null; };
    if (await has()) return reg.id;
    const r = await bridge.writes.registerLocal(reg.id, reg.fileName, reg.fileSize);
    if (!r.ok && r.refused) throw new StepError(errLine(r));
    if (!(await lookUntil(has, timing.shortLookMs))) throw new StepError(`Vortex didn't take the download ${reg.fileName}.`, r.error);
    return reg.id;
}

// An older version back, or a removed mod back: through Vortex's own installer with the stored installer choices.
async function putBack(j, step) {
    const label = step.version ? `${step.name} ${step.version}` : step.name;
    const found = j.found[step.id];
    if (!found) throw new StepError(`${label} couldn't be put back: its download wasn't found.`);
    let archiveId = found.archiveId;
    if (!archiveId && found.register) archiveId = await registerArchive(found.register);
    const holderOf = (live) => Object.keys(live.mods || {}).find((id) => live.mods[id] && live.mods[id].archiveId === archiveId);

    let live = await readMods();
    let newId = holderOf(live);
    // Same file, other installer choices: the mod holding the archive is still the one to replace.
    if (newId && step.reconfigure && !model.sameChoices(((live.mods[newId] || {}).attributes || {}).installerChoices, step.installerChoices)) newId = undefined;
    const result = { archiveId };
    if (!newId) {
        if (step.kind === 'replace' && live.mods[step.modId]) {
            const paths = await readPaths();
            const d = await bridge.reads.downloads();
            await removeMod(step.modId, step.name, live, paths, d.ok ? d.data.files : null);
            result.removedCurrent = true;
            live = await readMods();
        }
        const body = { archiveId, name: step.name };
        if (!live.mods[step.modId]) body.modId = step.modId;
        if (step.installerChoices) body.choices = step.installerChoices;
        const r = await bridge.writes.installArchive(body);
        if (r.ok && r.data && r.data.supported === false) throw new StepError(`${label} couldn't be put back: its installer choices can't be repeated.`, r.data.reason);
        if (r.ok && r.data && r.data.after) {
            newId = r.data.after.modId;
            result.choicesMatched = r.data.choicesMatched;
            result.idMatched = r.data.idMatched;
        } else {
            if (r.refused) throw new StepError(errLine(r));
            // No answer is not a no: look whether Vortex installed it anyway. Never send the install again.
            newId = await lookUntil(async () => { const m = await bridge.reads.mods(); return m.ok ? holderOf(m.data) || null : null; }, timing.shortLookMs);
            if (!newId) {
                const asking = r.data && Array.isArray(r.data.blockingDialogs) && r.data.blockingDialogs.length;
                throw new StepError(asking
                    ? `Vortex is waiting for an answer about ${label}. Answer it in Vortex, then finish the undo.`
                    : `${label} couldn't be installed: Vortex refused it.`, r.error);
            }
        }
    }
    result.newId = newId;
    // On where it was on (Vortex leaves a new install off).
    for (const [pid, on] of Object.entries(step.enable || {})) {
        if (!on) continue;
        const r = await bridge.writes.setModEnabled(pid, newId, true);
        if (!r.ok || !r.data.after || r.data.after.enabled !== true) {
            if (r.status === 404 && /profile/i.test(r.error || '')) continue; // that profile is gone: nothing to turn on
            throw new StepError(r.refused ? errLine(r) : `${step.name} couldn't be enabled.`, r.error);
        }
    }
    return result;
}

async function setEnabled(j, step) {
    const id = idMapOf(j)[step.modId] || step.modId;
    for (const [pid, on] of Object.entries(step.flags)) {
        const r = await bridge.writes.setModEnabled(pid, id, on);
        if (r.ok && r.data.after && r.data.after.enabled === on) continue;
        if (r.status === 404 && /profile/i.test(r.error || '')) continue;
        throw new StepError(r.refused ? errLine(r) : `${step.name} couldn't be ${on ? 'enabled' : 'disabled'}.`, r.error);
    }
    return {};
}

// A version edited in Vortex, with the same file: only the number goes back, then is read back.
async function setVersion(j, step) {
    const id = idMapOf(j)[step.modId] || step.modId;
    const versionIn = (r) => (r.ok && r.data.mod && r.data.mod.attributes ? r.data.mod.attributes.version : null);
    const now = await bridge.reads.mod(id);
    if (versionIn(now) === step.version) return { already: true };
    if (now.status === 404) throw new StepError(`${step.name} couldn't go back to ${step.version}: Vortex doesn't list it.`);
    const r = await bridge.writes.setModVersion(id, step.version);
    if (!r.ok && r.refused) throw new StepError(errLine(r));
    const took = await lookUntil(async () => versionIn(await bridge.reads.mod(id)) === step.version, timing.shortLookMs);
    if (!took) throw new StepError(`${step.name} couldn't go back to ${step.version}.`, r.error);
    return {};
}

// The mod ids the undo's installs ended up with (Vortex picks the id: recipe 14).
function idMapOf(j) {
    const map = {};
    for (const s of j.steps) if ((s.kind === 'replace' || s.kind === 'reinstall') && s.result && s.result.newId) map[s.modId] = s.result.newId;
    return map;
}

function mapRule(rule, map) {
    const ref = rule && rule.reference;
    if (!ref || !ref.id || !map[ref.id] || map[ref.id] === ref.id) return rule;
    return { ...rule, reference: { ...ref, id: map[ref.id] } };
}

// The rules of every mod the undo put back, and of every mod whose rules point at a mod that came back under a new id.
async function putRulesBack(j, step) {
    const map = idMapOf(j);
    const moved = Object.keys(map).filter((k) => map[k] !== k);
    const wanted = {};
    for (const [id, rules] of Object.entries(step.target)) {
        const mine = step.modIds.includes(id);
        const pointsAtMoved = (rules || []).some((r) => r && r.reference && moved.includes(r.reference.id));
        if (mine || pointsAtMoved) wanted[map[id] || id] = (rules || []).map((r) => mapRule(r, map));
    }
    const plan = (live) => {
        const items = [];
        for (const [id, rules] of Object.entries(wanted)) {
            const m = live.mods[id];
            if (!m) continue;
            const have = m.rules || [];
            const want = new Set(rules.map(model.ruleKey));
            const got = new Set(have.map(model.ruleKey));
            for (const r of have) if (!want.has(model.ruleKey(r))) items.push({ modId: id, remove: r });
            for (const r of rules) if (!got.has(model.ruleKey(r))) items.push({ modId: id, add: r });
        }
        return items;
    };
    let items = plan(await readMods());
    if (!items.length) return { sent: 0 };
    const sent = items.length;
    for (let round = 0; round < 2 && items.length; round++) {
        const r = await bridge.writes.applyRules(items);
        if (!r.ok && r.refused) throw new StepError(errLine(r));
        await sleep(timing.verifyWaitMs);
        items = plan(await readMods());
    }
    if (items.length) throw new StepError("Some mod rules couldn't be put back.", `${items.length} rule changes still missing`);
    return { sent };
}

// Recipe 9, ModPacer's deploy-job ported: start it once, follow the progress, read the ending fresh.
async function deploy() {
    let settled = null;
    let sawActive = false;
    let last = null;
    let lastAnswer = Date.now();
    let idleSince = null; // the call failed, and Vortex is neither deploying nor says it finished
    let gaveUp = false;
    bridge.writes.deployAll().then((r) => { settled = { ok: !!r.ok, at: Date.now(), refused: !!r.refused }; });
    let delay = timing.pollMs;
    for (;;) {
        await sleep(delay);
        const t = Date.now();
        const p = await bridge.reads.progress();
        if (p.ok) { last = p.data; lastAnswer = Date.now(); if (p.data.active) sawActive = true; }
        delay = !p.ok || Date.now() - t > 3000 ? Math.min(delay * 2, timing.pollMaxMs) : timing.pollMs;
        if (settled && settled.ok) break;
        if (p.ok && p.data.done && sawActive) break;
        if (settled && !settled.ok && !sawActive) {
            throw new StepError(settled.refused ? errLine({ refused: true }) : "Vortex didn't start deploying your mods. Deploy in Vortex to finish the undo.");
        }
        if (!p.ok && Date.now() - lastAnswer > timing.deployQuietMs) throw new StepError("Vortex stopped answering while deploying. Check Vortex, then finish the undo.");
        // A deploy that died after it began (Vortex restarted, the call failed) never says "done". One waiting on a
        // question or external changes is not stuck (recipe 9): that one is waited for.
        if (p.ok) {
            const d = p.data;
            const idle = sawActive && settled && !settled.ok && !d.active && !d.done && !d.externalChangesPending && !(d.blockingDialogs || []).length;
            idleSince = idle ? idleSince || Date.now() : null;
            if (idle && Date.now() - idleSince >= timing.deployIdleMs) { gaveUp = true; break; }
        }
    }
    const freshR = await bridge.reads.progress();
    const fresh = (freshR.ok && freshR.data) || last || {};
    if (fresh.error || (last && last.error)) throw new StepError("Vortex couldn't deploy your mods. Deploy in Vortex to finish the undo.", fresh.error || last.error);
    if (fresh.deployBlockedByCycles || (last && last.deployBlockedByCycles)) {
        throw new StepError("Vortex couldn't deploy your mods because of a rule cycle. Sort out the cycle in Vortex, then finish the undo.");
    }
    if (gaveUp && fresh.needToDeploy !== false) throw new StepError("Vortex didn't finish deploying your mods. Deploy in Vortex to finish the undo.");
    let needs = fresh.needToDeploy;
    for (let i = 0; needs === true && i < timing.verifyTries; i++) {
        await sleep(timing.verifyWaitMs);
        const again = await bridge.reads.progress();
        if (again.ok && typeof again.data.needToDeploy === 'boolean') needs = again.data.needToDeploy;
    }
    if (needs === true) throw new StepError("Vortex still says your mods need deploying. Deploy in Vortex to finish the undo.");
    const n = await bridge.reads.notifications();
    const lootCycle = n.ok && (n.data.notifications || []).some((x) => x && x.id === 'loot-cycle-warning');
    return { lootCycle };
}

async function setPlugin(step) {
    const now = await bridge.reads.plugin(step.plugin);
    if (now.ok && now.data.found && now.data.enabled === step.enabled) return { already: true };
    if (now.ok && !now.data.found) throw new StepError(`${step.plugin} couldn't be ${step.enabled ? 'enabled' : 'disabled'}: Vortex doesn't list it.`);
    const r = await bridge.writes.setPluginEnabled(step.profileId, step.plugin, step.enabled);
    if (r.ok && r.data.after && r.data.after.enabled === step.enabled) return {};
    throw new StepError(r.refused ? errLine(r) : `${step.plugin} couldn't be ${step.enabled ? 'enabled' : 'disabled'}.`, r.error);
}

// The whole order at once: the plugins Vortex lists now, in the order the target had them (the others stay put).
async function setOrder(step) {
    let probe = null;
    for (const name of step.order) {
        const p = await bridge.reads.plugin(name);
        if (p.ok && p.data.found) { probe = name; break; }
        if (!p.ok && p.refused) throw new StepError(errLine(p));
    }
    if (!probe) throw new StepError("The load order couldn't be put back: Vortex lists none of those plugins.");
    const look = await bridge.writes.setPluginOrder({ profileId: step.profileId, order: [probe] }); // one plugin keeps its own place: a read
    if (!look.ok) throw new StepError(look.refused ? errLine(look) : "The load order couldn't be put back.", look.error);
    if (look.data.supported === false) throw new StepError("The load order couldn't be put back: this Vortex can't set it.", look.data.reason);
    const listed = new Set(look.data.before.order.map((n) => n.toLowerCase()));
    const order = step.order.filter((n) => listed.has(n.toLowerCase()));
    const r = await bridge.writes.setPluginOrder({ profileId: step.profileId, order });
    if (!r.ok) throw new StepError(r.refused ? errLine(r) : "The load order couldn't be put back.", r.error);
    const after = r.data.after.order.map((n) => n.toLowerCase()).filter((n) => order.some((o) => o.toLowerCase() === n));
    if (after.some((n, i) => n !== order[i].toLowerCase())) throw new StepError("The load order couldn't be put back: Vortex kept another order.");
    return { autoSortOn: !!r.data.autoSortOn };
}

async function switchProfile(step) {
    const r = await bridge.writes.switchProfile(step.profileId);
    if (r.ok && r.data.after && r.data.after.profileId === step.profileId) return {};
    const check = await lookUntil(async () => { const p = await bridge.reads.profiles(); return p.ok && p.data.activeProfileId === step.profileId; }, timing.lookForMs);
    if (check) return {};
    throw new StepError(r.refused ? errLine(r) : `Vortex didn't switch back to the ${step.name} profile.`, r.error);
}

async function runStep(j, step) {
    switch (step.kind) {
    case 'profile': return switchProfile(step);
    case 'remove': {
        const live = await readMods();
        const paths = await readPaths();
        const d = await bridge.reads.downloads();
        return removeMod(step.modId, step.name, live, paths, d.ok ? d.data.files : null);
    }
    case 'replace': case 'reinstall': return putBack(j, step);
    case 'version': return setVersion(j, step);
    case 'enable': return setEnabled(j, step);
    case 'rules': return putRulesBack(j, step);
    case 'deploy': return deploy();
    case 'plugin': return setPlugin(step);
    case 'order': return setOrder(step);
    default: throw new StepError("ModRewind didn't recognise a step of this undo.");
    }
}

// ---------------------------------------------------------------- the whole undo

let current = null; // { id, phase, text, index, total } while an undo runs in this process

function status() { return current ? { ...current } : null; }
function isRunning() { return !!current; }

async function fetchPhase(j) {
    j.state = 'fetching';
    journal.save(j);
    const need = j.steps.filter((s) => archives.NEEDS.has(s.kind) && s.status !== 'done' && !j.found[s.id]);
    if (!need.length) return true;
    // The downloads folder comes from the Bridge's answer: be sure it is the Bridge before anything is saved there.
    const who = await bridge.health();
    if (who.ok && !bridge.isBridge(who.data)) {
        j.line = NOT_BRIDGE.line;
        return false;
    }
    const [d, m, paths] = [await bridge.reads.downloads(), await bridge.reads.mods(), await readPaths()];
    if (!d.ok || !m.ok) {
        j.line = "Vortex stopped answering before the undo could start. Try again in a moment.";
        return false;
    }
    const r = await archives.fetchAll(need, {
        downloads: d.data.files || {}, downloadFolder: paths.downloadFolder, mods: m.data.mods || {},
        onProgress: (p) => { if (current) Object.assign(current, { phase: 'fetching', index: p.index, total: p.total, text: p.name }); },
    });
    if (!r.ok) { j.line = r.line; j.link = r.link || null; return false; }
    Object.assign(j.found, r.found);
    journal.save(j);
    return true;
}

// Runs (or finishes) an undo in this process. Resolves with the journal at its end.
async function run(j, { onDone = async () => {} } = {}) {
    if (current) throw new Error('an undo is already running');
    current = { id: j.id, phase: 'fetching', text: '', index: 0, total: j.lines.length };
    try {
        j.pid = process.pid;
        const anyDone = j.steps.some((s) => s.status === 'done');
        if (!(await fetchPhase(j))) {
            j.state = anyDone ? 'stopped' : 'abandoned';
            j.finishedAt = Date.now();
            journal.save(j);
            return j;
        }
        j.state = 'running';
        j.line = null; j.link = null;
        journal.save(j);
        for (const step of j.steps) {
            if (step.status === 'done') continue;
            const line = j.lines.find((l) => l.steps.includes(step.id));
            Object.assign(current, { phase: step.kind === 'deploy' ? 'deploying' : 'changing', text: line ? `${line.name} — ${line.action}` : '', index: journal.counts(j).done + 1 });
            journal.markStep(j, step.id, 'running');
            try {
                const result = await runStep(j, step);
                journal.markStep(j, step.id, 'done', { result, error: null });
            } catch (e) {
                const se = e instanceof StepError ? e : new StepError('Something went wrong inside ModRewind during the undo.', e && e.message);
                journal.markStep(j, step.id, 'failed', { error: se.detail || se.line });
                j.state = 'stopped';
                j.line = se.line;
                j.finishedAt = Date.now();
                journal.save(j);
                return j;
            }
        }
        j.state = 'done';
        j.finishedAt = Date.now();
        journal.save(j);
        return j;
    } finally {
        try { await onDone(j); } catch { /* bookkeeping only */ }
        current = null;
    }
}

module.exports = { ready, run, status, isRunning, skyrimRunning, GAME_UNKNOWN, stagingHasRealFiles, deploy, timing, StepError };
