'use strict';
// What one freeze's checks show (lib/freeze-clues/index.js captures them), as facts and marks. Pure: the owner lookup
// (lib/evidence/files-to-mods.js ownersAt) and the player's changes come in from outside.
//
// Each check has the main thread's stack (innermost first) and Windows' wait chain for it. Per check:
//   lead     the first mod-owned file on the main thread's stack after Windows', the game's, the drivers' and the
//            frameworks' own files (the same "victims are not culprits" rule as crashes): the code the main thread was in.
//   holder   when the wait chain shows the main thread blocked on a lock or object that another thread of the game
//            owns: that thread's own lead (the code the thread holding it was in).
//   deadlock the lead of each other game thread in a wait cycle Windows reports (whether or not the main thread's own
//            chain reaches it).
//   busy     when the chain names no owner: the lead of the threads that used the most processor time between checks
//            (the reader picks them). Counted only when seen at half of those checks or more.
//   path     every other mod-owned file further down the main thread's stack: on that path, not blamed.
// Marks, over the checks of this one freeze:
//   Likely   the lead at every check (at least 3), found on the walked stack each time, not a framework. One freeze
//            never makes anything Strong.
//   Possible a lead known only from the scan of return addresses at any check (a scan can hold addresses left over from
//            earlier, and every check of one freeze repeats them), the lead at fewer checks, a holder, a deadlocked or busy thread, a file on the path, any framework, and
//            everything on a loading screen where the main thread was still moving (stop.longLoad).
// Words follow what the data shows: "waiting" only when the wait chain says the main thread was blocked.

const kinds = require('../evidence/module-kinds');

const MIN_CHECKS_FOR_LIKELY = 3;
const PATH_ENTRIES = 10;
const MIN_CHECKS_FOR_BUSY = 2;
// Our own run recorder pings the main thread from a thread of its own: never a clue.

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

// Overlays sit in the drawing path of every frame, so they are on the main thread's stack all the time: never a lead.
const notALead = (kind) => kinds.isVictimKind(kind) || kind === 'overlay';

function framesOf(stack) {
    if (!stack) return [];
    const walk = (stack.walk || []).filter((f) => f.module);
    // A walk that stops early (code with no unwind table) falls back to the scan of return addresses.
    if (walk.length >= 3) return walk;
    const scan = (stack.scan || []).filter((f) => f.module && !kinds.isOurs(f.module));
    return scan.length > walk.length ? scan : walk;
}

// One stack as entries: consecutive frames in one file are one entry.
function entries(stack, check, owner) {
    const paths = new Map((check.modules || []).map((m) => [String(m.name).toLowerCase(), m.path]));
    // walked: the file is on the walked stack, not only among the scan's addresses.
    const walked = new Set(((stack && stack.walk) || []).filter((f) => f.module).map((f) => String(f.module).toLowerCase()));
    const out = [];
    for (const f of framesOf(stack)) {
        const last = out[out.length - 1];
        if (last && same(last.module, f.module)) { last.offsets.push(f.offset); continue; }
        const filePath = paths.get(String(f.module).toLowerCase()) || '';
        const kind = kinds.kindOf(f.module, filePath);
        // Frameworks are looked up too: a framework file is still a mod's (shown on the path, never a lead).
        const o = kind === 'other' || kind === 'overlay' || kind === 'framework' ? owner(f.module, filePath || null) : { mod: null };
        out.push({ module: f.module, offsets: [f.offset], kind, walked: walked.has(String(f.module).toLowerCase()), mod: o.mod || null, notFromMod: !!o.notFromMod || undefined,
            ownerUnknown: !!o.unknown || undefined, uncertain: o.uncertain || undefined, framework: kinds.frameworkReason(f.module) || undefined });
    }
    return out;
}

// A file that can be named: a mod's, one no mod installed, or one whose owner can't be told (no deployment record, as
// with Mod Organizer 2).
const owned = (e) => !!(e.mod || e.notFromMod || e.ownerUnknown);
// Our plugin times loading by standing between the game and what it calls: on the stack above something else, it only
// handed the call on.
const handedOn = (list, i) => kinds.isOurs(list[i].module) && i > 0 && list[i - 1].kind !== 'windows';
const leadOf = (list) => list.find((e, i) => !notALead(e.kind) && owned(e) && !handedOn(list, i)) || null;

// The game's own threads the main thread's wait chain names as owners of what it waits on.
function holders(chain, pid) {
    if (!chain || !chain.ok || !chain.nodes || chain.nodes.length < 3) return [];
    const out = [];
    for (let i = 1; i < chain.nodes.length; i++) {
        const n = chain.nodes[i];
        if (n.type === 'thread' && (pid === undefined || n.pid === pid)) out.push(n.tid);
    }
    return out;
}

// The game's own threads in any wait cycle this check saw.
function cycleThreads(check, pid) {
    const out = new Set();
    for (const c of check.cycles || []) {
        out.add(c.tid);
        for (const tid of holders(c.chain, pid)) out.add(tid);
    }
    if (check.mainChain && check.mainChain.cycle) for (const tid of holders(check.mainChain, pid)) out.add(tid);
    return out;
}

// Checks taken while the game was still stopped (a stop that ended part-way keeps only the checks before it ended).
function usableChecks(capture, stop) {
    const until = stop && Number.isFinite(stop.endedMs) ? stop.at + stop.endedMs : Infinity;
    return (capture.checks || []).filter((c) => !c.error && c.t <= until && (c.stacks || []).some((s) => s.role === 'main' && !s.error));
}

// capture: one stored capture; stop: the run's stop it belongs to; owner(file, path): ownersAt's lookup; pid: the game's;
// changes(modId): the player's changes since the last good run.
function analyse(capture, { owner, stop = null, pid, changes = () => [] } = {}) {
    const checks = usableChecks(capture, stop);
    const N = checks.length;
    const byModule = new Map();
    const note = (e, role, i) => {
        const k = String(e.module).toLowerCase();
        if (!byModule.has(k)) byModule.set(k, { module: e.module, mod: e.mod, notFromMod: e.notFromMod, uncertain: e.uncertain, framework: e.framework, lead: new Set(), holder: new Set(), deadlock: new Set(), busy: new Set(), path: new Set(), walked: 0, blocked: 0, running: 0 });
        byModule.get(k)[role].add(i);
        return byModule.get(k);
    };
    let blocked = 0;
    let cycles = 0;
    let chainSeen = 0;
    const perCheck = [];
    checks.forEach((c, i) => {
        const main = c.stacks.find((s) => s.role === 'main');
        const list = entries(main, c, owner);
        const lead = leadOf(list);
        const status = c.mainChain && c.mainChain.ok && c.mainChain.nodes[0] ? c.mainChain.nodes[0].status : null;
        if (c.mainChain && c.mainChain.ok) chainSeen++;
        if (status === 'blocked') blocked++;
        if ((c.mainChain && c.mainChain.cycle) || (c.cycles || []).length) cycles++;
        if (lead) {
            const m = note(lead, 'lead', i);
            if (lead.walked) m.walked++;
            if (status === 'blocked') m.blocked++;
            else if (status === 'running') m.running++;
        }
        for (const e of list.slice(0, PATH_ENTRIES)) if (owned(e) && e !== lead && !(lead && same(e.module, lead.module))) note(e, 'path', i);
        const held = [];
        if (status === 'blocked') {
            for (const tid of holders(c.mainChain, pid)) {
                const st = c.stacks.find((s) => s.tid === tid && !s.error);
                if (!st) continue;
                const hl = leadOf(entries(st, c, owner));
                if (hl && !(lead && same(hl.module, lead.module))) { note(hl, 'holder', i); held.push(hl.module); }
            }
        }
        // Other threads: those in a deadlock, and those the reader picked as busy.
        const aside = (tid, role) => {
            const st = c.stacks.find((s) => s.tid === tid && s.role !== 'main' && !s.error);
            const l = st && leadOf(entries(st, c, owner));
            if (l && !kinds.isOurs(l.module) && !(lead && same(l.module, lead.module))) note(l, role, i);
        };
        for (const tid of cycleThreads(c, pid)) aside(tid, 'deadlock');
        for (const s of c.stacks) if (s.role === 'busy') aside(s.tid, 'busy');
        perCheck.push({ t: c.t, lead: lead ? lead.module : null, status, held, entries: list, chain: c.mainChain || null });
    });

    // The first check has no earlier one to measure against, so no busy thread can be picked in it.
    const busyEnough = Math.max(MIN_CHECKS_FOR_BUSY, Math.ceil((N - 1) / 2));
    const stillMoving = !!(stop && stop.longLoad);
    const suspects = [];
    for (const m of byModule.values()) {
        const leadIn = m.lead.size;
        const role = leadIn ? 'lead' : m.holder.size ? 'holder' : m.deadlock.size ? 'deadlock' : m.busy.size >= busyEnough ? 'busy' : m.path.size ? 'path' : null;
        if (!role) continue; // busy only now and then
        const seenIn = m[role].size;
        let mark = 'Possible';
        let why = { lead: 'lead-some-checks', holder: 'holds-the-lock', deadlock: 'in-a-deadlock', busy: 'busy-task', path: 'on-the-path' }[role];
        const everyCheck = role === 'lead' && N >= MIN_CHECKS_FOR_LIKELY && leadIn === N && !m.framework;
        // Never walked, or at every check but not walked each time: more checks would not make it stronger.
        if (role === 'lead' && (!m.walked || (everyCheck && m.walked < leadIn))) why = 'rough-reading';
        else if (everyCheck && stillMoving) why = 'still-moving';
        else if (everyCheck) { mark = 'Likely'; why = 'lead-every-check'; }
        const state = m.blocked === leadIn && leadIn ? 'blocked' : m.running === leadIn && leadIn ? 'running' : null;
        suspects.push({
            mark, why, role, module: m.module, mod: m.mod, notFromMod: m.notFromMod, framework: m.framework, uncertain: m.uncertain,
            seenIn, of: N, state, alsoHolder: role === 'lead' && m.holder.size > 0 ? m.holder.size : 0,
            changed: m.mod ? changes(m.mod.id) : [],
        });
    }
    const order = { lead: 0, holder: 1, deadlock: 2, busy: 3, path: 4 };
    suspects.sort((a, b) => (a.mark === b.mark ? 0 : a.mark === 'Likely' ? -1 : 1) || order[a.role] - order[b.role] || b.seenIn - a.seenIn);

    // The stack of the first usable check, for Technical details and the pop-up's chain.
    const first = perCheck[0] || null;
    return {
        checks: N,
        taken: (capture.checks || []).length,
        blocked, cycles, chainSeen,
        suspects,
        mainStack: first ? first.entries : [],
        firstChain: first ? first.chain : null,
        firstHolders: first ? first.held : [],
        holderEntries: [...byModule.values()].filter((m) => m.holder.size).map((m) => ({ module: m.module, mod: m.mod, notFromMod: m.notFromMod })),
        capturedAt: capture.startedAt || null,
        error: capture.error || null,
    };
}

module.exports = { analyse, entries, leadOf, holders, usableChecks, framesOf, MIN_CHECKS_FOR_LIKELY };
