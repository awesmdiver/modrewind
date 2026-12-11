'use strict';
// Works out an undo from the target state (lib/undo/state-model.js): compare the mods now with the mods as they should
// be, and list what has to change. Never a replay of the history backwards. Pure: no files, no Bridge.
//
//   * Undo to last good run: the target is the state when that run started.
//   * Undo this (one change, or a whole folded batch): the target is the state now, with the mods and plugins that
//     change touched put back as they were just before it. A later change to one of them is undone too, and said so.
//
// The plan is a list of lines (what the confirm shows, one per change: "N changes" counts these) and the steps that
// carry them out, in a safe order: profile, removals, older versions, reinstalls, on/off, rules, the one deploy, then
// plugins and load order (Vortex lists a reinstalled mod's plugins only after the deploy).

const model = require('./state-model');
const { isCollectionId } = require('../timeline');
const { withoutUnchangedRules } = require('../rule-key');

const STEP_ORDER = ['profile', 'remove', 'replace', 'reinstall', 'version', 'enable', 'rules', 'deploy', 'plugin', 'order'];

const modName = (m, id) => (m && m.name) || id;
const enabledIn = (s, pid, modId) => !!(s.enabled[pid] && s.enabled[pid][modId]);
const ruleSet = (rules) => new Set((rules || []).map(model.ruleKey));
const sameRules = (a, b) => { const x = ruleSet(a); const y = ruleSet(b); return x.size === y.size && [...x].every((k) => y.has(k)); };

// The mod a collection's rule points at, by name (the state now or the target), else what the rule itself says.
function memberName(rule, ...states) {
    const ref = (rule && rule.reference) || {};
    for (const st of states) if (ref.id && st && st.mods[ref.id] && st.mods[ref.id].name) return st.mods[ref.id].name;
    return ref.logicalFileName || ref.fileExpression || ref.id || 'A mod';
}

function archiveOf(m) {
    return { archiveId: m.archiveId || null, archiveName: m.archiveName || null, fileId: m.fileId ?? null, source: m.source || null };
}

// The steps and lines that take `now` to `target`.
function diff(now, target) {
    const steps = [];
    const lines = [];
    const add = (step) => { step.id = `s${steps.length + 1}`; steps.push(step); return step.id; };
    const line = (name, action, stepIds, extra) => lines.push({ name, action, steps: stepIds, ...(extra || {}) });
    const profileIds = [...new Set([...Object.keys(now.enabled), ...Object.keys(target.enabled)])];
    const profileName = (pid) => target.profiles[pid] || now.profiles[pid] || pid;

    if (target.active && now.active && target.active !== now.active) {
        line('Profile', `back to ${profileName(target.active)}`, [add({ kind: 'profile', profileId: target.active, name: profileName(target.active) })]);
    }

    const ruleMods = [];
    const ruleLines = [];
    const ids = [...new Set([...Object.keys(now.mods), ...Object.keys(target.mods)])].sort();
    for (const id of ids) {
        const n = now.mods[id];
        const t = target.mods[id];
        if (n && !t) {
            line(modName(n, id), 'remove', [add({ kind: 'remove', modId: id, name: modName(n, id) })], { modId: id });
            continue;
        }
        const flags = {};
        for (const pid of profileIds) if (enabledIn(target, pid, id)) flags[pid] = true;
        if (!n && t) {
            const name = modName(t, id);
            const sid = add({ kind: 'reinstall', modId: id, name, version: t.version, ...archiveOf(t), installerChoices: t.installerChoices, enable: flags });
            ruleMods.push(id);
            line(t.version ? `${name} ${t.version}` : name, 'reinstall', [sid], { modId: id, needsArchive: true });
            continue;
        }
        const name = modName(t, id);
        const newVersion = !!(t.version && n.version && t.version !== n.version);
        // The same file under another version number: the number was edited in Vortex, and installing it again would
        // change nothing.
        const sameFile = (t.archiveId || null) === (n.archiveId || null) && (t.fileId ?? null) === (n.fileId ?? null);
        const otherFile = (t.archiveId && n.archiveId && t.archiveId !== n.archiveId) || (newVersion && !sameFile);
        const versionStep = () => add({ kind: 'version', modId: id, name, version: t.version });
        // The same file installed again with other installer choices: other files in the game, so it goes back too.
        const reconfigure = !otherFile && !!(t.archiveId && t.archiveId === n.archiveId && t.installerChoices && n.installerChoices && !model.sameChoices(t.installerChoices, n.installerChoices));
        if (otherFile || reconfigure) {
            const sid = add({ kind: 'replace', modId: id, name, version: t.version, fromVersion: n.version, ...archiveOf(t), installerChoices: t.installerChoices, enable: flags, ...(reconfigure ? { reconfigure: true } : {}) });
            ruleMods.push(id);
            const action = reconfigure ? 'back to its earlier installer choices' : t.version ? `back to ${t.version}` : 'back to the earlier file';
            line(name, action, [sid], { modId: id, needsArchive: true });
            if (reconfigure && newVersion) line(name, `back to ${t.version}`, [versionStep()], { modId: id });
            continue;
        }
        if (newVersion) line(name, `back to ${t.version}`, [versionStep()], { modId: id });
        const changedFlags = {};
        for (const pid of profileIds) {
            const want = enabledIn(target, pid, id);
            if (want !== enabledIn(now, pid, id)) changedFlags[pid] = want;
        }
        const pids = Object.keys(changedFlags);
        const rulesDiffer = !sameRules(n.rules, t.rules);
        if (rulesDiffer) ruleMods.push(id);
        if (pids.length) {
            const on = changedFlags[pids[0]];
            const where = pids.length === 1 && pids[0] !== target.active && pids[0] !== now.active ? ` in ${profileName(pids[0])}` : '';
            const sid = add({ kind: 'enable', modId: id, name, flags: changedFlags });
            line(name, `${on ? 'enable' : 'disable'}${where}`, rulesDiffer ? [sid, 'rules'] : [sid], { modId: id });
        } else if (rulesDiffer) {
            ruleLines.push({ name, modId: id });
        }
    }
    // Rules of other mods that point at a mod being put back (a collection's member list, a load-after rule): checked
    // in the same step, because the mod may come back under a new id.
    if (ruleMods.length) {
        const rid = add({ kind: 'rules', modIds: ruleMods.slice(), target: Object.fromEntries(Object.keys(target.mods).map((id) => [id, target.mods[id].rules])) });
        for (const l of lines) l.steps = l.steps.map((s) => (s === 'rules' ? rid : s));
        for (const r of ruleLines) {
            if (!isCollectionId(r.modId)) { line(r.name, 'rules back as they were', [rid], { modId: r.modId }); continue; }
            // A collection's rules are its member list: one line per mod that goes out or back in.
            const have = ruleSet(now.mods[r.modId].rules);
            const want = ruleSet(target.mods[r.modId].rules);
            for (const x of now.mods[r.modId].rules || []) {
                if (!want.has(model.ruleKey(x))) line(memberName(x, now, target), `take it out of ${r.name}`, [rid], { modId: r.modId });
            }
            for (const x of target.mods[r.modId].rules || []) {
                if (!have.has(model.ruleKey(x))) line(memberName(x, target, now), `put it back in ${r.name}`, [rid], { modId: r.modId });
            }
        }
    }

    if (steps.some((s) => s.kind !== 'rules' && s.kind !== 'version') || ruleMods.length) add({ kind: 'deploy' });

    // Plugins and load order: only when both states know the same profile's plugins (Vortex keeps only the active
    // profile's), and no profile switch is part of the undo.
    const p0 = now.plugins;
    const p1 = target.plugins;
    if (p0 && p1 && p0.profileId === p1.profileId && now.active === target.active && now.active === p0.profileId) {
        const nowById = new Map(p0.list.map((p) => [p.id, p]));
        for (const p of p1.list) {
            const cur = nowById.get(p.id);
            if (cur ? cur.enabled !== p.enabled : p.enabled) {
                const gone = !cur;
                line(p.name, p.enabled ? 'enable plugin' : 'disable plugin', [add({ kind: 'plugin', profileId: p1.profileId, plugin: p.name, enabled: p.enabled, afterDeploy: gone })], { plugin: p.name });
            }
        }
        const both = new Set(p1.list.filter((p) => nowById.has(p.id)).map((p) => p.id));
        const a = p0.list.filter((p) => both.has(p.id)).map((p) => p.id);
        const b = p1.list.filter((p) => both.has(p.id)).map((p) => p.id);
        if (a.some((id, i) => id !== b[i])) {
            line('Load order', 'back as it was', [add({ kind: 'order', profileId: p1.profileId, order: p1.list.map((p) => p.name) })]);
        }
    }

    steps.sort((x, y) => STEP_ORDER.indexOf(x.kind) - STEP_ORDER.indexOf(y.kind));
    return { steps, lines };
}

// Rules Vortex only re-saved (lib/rule-key.js) are not changes: never undone, never listed as a later change.
const changeEntries = (entries) => withoutUnchangedRules(entries.filter((e) => e && Number.isInteger(e.seq) && !model.MARKERS.has(e.kind)));

// Undo to the state when the good run started. goodSeq: the newest change before it (0 = before any change).
function toGoodRun({ entries, picture, goodSeq, goodRun = null, skipSeqs = new Set() }) {
    if (!picture) return { error: 'no-picture' };
    const last = model.lastSeq(entries);
    const now = model.stateAt(last, { picture, entries });
    const target = model.stateAt(goodSeq, { picture, entries });
    const { steps, lines } = diff(now, target);
    const undone = changeEntries(entries).filter((e) => e.seq > goodSeq && e.seq <= last && !skipSeqs.has(e.seq)).map((e) => e.seq);
    return { kind: 'toGood', goodRun, goodSeq, fromSeq: last, steps, lines, undone, later: [] };
}

// Undo one change or batch: `seqs` are its entries.
function undoThis({ entries, picture, seqs }) {
    if (!picture) return { error: 'no-picture' };
    const list = changeEntries(entries);
    const mine = list.filter((e) => seqs.includes(e.seq));
    if (!mine.length) return { error: 'not-found' };
    const first = Math.min(...mine.map((e) => e.seq));
    const last = model.lastSeq(entries);
    const subjects = new Set(mine.flatMap(model.subjectsOf));
    const now = model.stateAt(last, { picture, entries });
    const before = model.stateAt(first - 1, { picture, entries });
    const target = model.clone(now);
    for (const subject of subjects) {
        if (subject === 'profile') { target.active = before.active; continue; }
        if (subject.startsWith(model.RULE_SUBJECT)) { // one member of a collection: only that rule goes back
            const { modId, key } = model.parseRuleSubject(subject);
            const t = target.mods[modId];
            if (!t) continue;
            const was = ((before.mods[modId] && before.mods[modId].rules) || []).find((r) => model.ruleKey(r) === key);
            t.rules = t.rules.filter((r) => model.ruleKey(r) !== key);
            if (was) t.rules.push(model.clone(was));
            continue;
        }
        const [type, id] = [subject.slice(0, subject.indexOf(':')), subject.slice(subject.indexOf(':') + 1)];
        if (type === 'mod') {
            if (before.mods[id]) target.mods[id] = model.clone(before.mods[id]); else delete target.mods[id];
            for (const pid of new Set([...Object.keys(target.enabled), ...Object.keys(before.enabled)])) {
                if (!target.enabled[pid]) target.enabled[pid] = {};
                if (enabledIn(before, pid, id)) target.enabled[pid][id] = true; else delete target.enabled[pid][id];
            }
        } else if (type === 'plugin' && target.plugins && before.plugins && target.plugins.profileId === before.plugins.profileId) {
            const was = before.plugins.list.findIndex((p) => p.id === id);
            const cur = target.plugins.list.findIndex((p) => p.id === id);
            if (was === -1 || cur === -1) continue;
            const [item] = target.plugins.list.splice(cur, 1);
            item.enabled = before.plugins.list[was].enabled;
            const prev = was > 0 ? before.plugins.list[was - 1].id : null;
            const j = prev ? target.plugins.list.findIndex((p) => p.id === prev) : -1;
            target.plugins.list.splice(prev && j !== -1 ? j + 1 : (prev ? cur : 0), 0, item);
        }
    }
    const { steps, lines } = diff(now, target);
    // Later changes to the same mods or plugins: undone too, and the confirm says so.
    const later = list.filter((e) => e.seq > first && !seqs.includes(e.seq) && model.subjectsOf(e).some((s) => subjects.has(s)));
    return {
        kind: 'one', seqs: mine.map((e) => e.seq), fromSeq: last, steps, lines,
        undone: [...mine, ...later].map((e) => e.seq).sort((a, b) => a - b),
        later: later.map((e) => {
            const member = model.memberRuleOf(e);
            const name = member ? memberName(member, now, before) : (e.modName || e.plugin || e.modId || '');
            return { seq: e.seq, time: e.time, kind: e.kind, modId: e.modId || null, name };
        }),
    };
}

module.exports = { diff, toGoodRun, undoThis, STEP_ORDER };
