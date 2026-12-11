'use strict';
// The marks, as rules, over one crash and the crashes "like this one" (each crash counted once however many sources
// report it): the same error and the same lead module, or the same error on the same path through the game's code with
// another mod first (alike, below: removing the first mod must not make the same crash look new).
//
//   Strong    the lead module, named first by both Skyrim's crash report and Windows' crash data, in two or more
//             crashes like this one, at least one of the two reading it as a call there: two stack scans search the same
//             memory, so they are not two witnesses.
//   Likely    the lead module, in two or more crashes like this one, from one source; or, even on a first crash, the
//             lead whose own code was running at the crash: the crash report is matched by process id, the lead is
//             the first mod in its probable lines ([P]) after the game and Windows files, and that line has a
//             function name resolved from the mod's own symbols (crash-facts.js ownCodeAt). Never a hook framework.
//   Possible  any other module in the first 10 entries of the stack; also the lead when only one crash shows it.
//
// With one crash, nothing is above Likely, so a first crash never paints a row red. A crash report matched to its crash only by time (not by process id)
// cannot raise a mark (Tullius CTD Logger, "Reading Results Safely"). A lead that a crash like this one happened without
// (not in its list of loaded files) is never above Possible. Changing a mod never raises its mark: whether the
// player changed it is a separate fact ("changed"). Records the crash report names (a character and its plugin) are
// context, never a mark.
//
// A hook between a game function and the mod that asked is not the lead when a crash like this one reached the same
// function without it (settle, below), or on its own log's word (pass-along.js). It stays listed.
//
// A crash read only part way (the walk stopped among those mods) borrows a best guess: the mod the whole ones show
// asking (settle). It is listed first, as Possible and with no source of this crash's own; what this crash did show
// stays listed, and nothing borrowed counts as evidence anywhere else.

const { FIRST_ENTRIES } = require('./crash-facts');
const kinds = require('./module-kinds');

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

function inFirst(facts, module) {
    return Object.values(facts.stacks).some((list) => list.slice(0, FIRST_ENTRIES).some((e) => same(e.module, module)));
}

// Two crashes are the same one: the same signature (error and lead module; no lead, no signature), or all of: the same error (with Windows'
// fast-fail code), the same place where it stopped, the same game version, and at least SHARED_PLACES places in the
// game's own code on both paths. The same Windows error alone is never enough.
const SHARED_PLACES = 3;
function alike(a, b) {
    if (a === b || (a.signature && a.signature === b.signature)) return true;
    const x = a.path;
    const y = b.path;
    if (a.errorKey !== b.errorKey || !x || !y || !x.at || x.at !== y.at) return false;
    if (x.version && y.version && x.version !== y.version) return false;
    const theirs = new Set(y.game);
    return x.game.filter((p) => theirs.has(p)).length >= SHARED_PLACES;
}

// Was this file in the game at that crash? null when the crash kept no full list of loaded files (a full list always
// holds the game itself).
function loadedIn(c, module) {
    const list = c.loaded || [];
    if (!list.some((m) => kinds.kindOf(m) === 'game')) return null;
    return list.some((m) => same(m, module));
}

// Where a file sits in each source's stack, however far down: { places, uncertain }.
function whereIn(c, module) {
    const places = {};
    let uncertain;
    for (const [src, list] of Object.entries(c.stacks)) {
        const e = list.find((x) => same(x.module, module));
        if (!e) continue;
        places[src] = { place: e.place, offset: e.offset };
        uncertain = uncertain || e.uncertain;
    }
    return { places, uncertain };
}

const onPath = (c, module) => Object.values(c.stacks).some((list) => list.some((e) => same(e.module, module)));

// Passes over, in each crash, the files a crash like it did without: both reached the same game function through mods,
// and the other's list of loaded files does not hold them. Never the outermost mod there: it is the one that asked.
// Everything is read before anything is changed. all: crash facts of every crash known.
function settle(all) {
    const found = all.map((c) => {
        const like = all.filter((o) => o !== c && alike(c, o));
        const without = [];
        for (const chain of c.chains || []) {
            const there = like.filter((o) => (o.reached || []).includes(chain.fn));
            for (const module of chain.mods.slice(0, -1)) {
                const absentIn = there.filter((o) => loadedIn(o, module) === false).length;
                if (absentIn && !without.some((w) => same(w.module, module))) without.push({ module, basis: 'absent', fn: chain.fn, absentIn });
            }
        }
        return without;
    });
    all.forEach((c, i) => { if (found[i].length && c.mark) c.mark(found[i]); });
    const guesses = all.map((c) => askerFromLike(c, all));
    all.forEach((c, i) => { c.guess = guesses[i]; });
    return all;
}

// For a crash read only part way: the one mod that every crash like it, read to the thread's start and asking the same
// game function (any, when this one's walk reached no mod), names as its lead and as the asker. It must have been loaded here and in all of them, and have left
// some trace in this one. null otherwise, and when a crash report read this crash's own stack.
function askerFromLike(c, all) {
    const cut = c.cutShort;
    if (!cut || !c.lead || c.stacks['crash-report']) return null;
    const like = all.filter((o) => o !== c && alike(c, o));
    const whole = like.filter((o) => o.threadOwner && (o.chains || []).some((x) => (cut.fn === null || x.fn === cut.fn) &&x.mods.some((m) => same(m, o.threadOwner))));
    if (!whole.length || !whole.every((o) => o.lead && same(o.lead.module, o.threadOwner) && same(o.threadOwner, whole[0].threadOwner))) return null;
    const module = whole[0].threadOwner;
    if (same(module, c.lead.module) || loadedIn(c, module) === false || like.some((o) => loadedIn(o, module) === false)) return null;
    if (!onPath(c, module) && !(c.searched || []).some((m) => same(m, module))) return null;
    const o = c.ownerOf ? c.ownerOf(module) : { mod: whole[0].lead.mod };
    return { module, mod: o.mod || null, notFromMod: !!o.notFromMod || undefined, shownBy: whole.length };
}

// target: crash facts; all: crash facts of every crash known (the target included); changes(modId): the player's
// changes to that mod since the last good run before the target (from the history), or [].
function rate(target, all, { changes = () => [] } = {}) {
    const like = all.filter((c) => alike(target, c));
    const out = [];
    const L = target.lead;
    const without = (module) => like.filter((c) => c !== target && loadedIn(c, module) === false).length;
    const G = target.guess || null;
    if (G) {
        out.push({
            mark: 'Possible', why: 'asker-in-like-crashes', role: 'lead',
            module: G.module, mod: G.mod, notFromMod: G.notFromMod,
            sources: [], places: {}, shownBy: G.shownBy,
            seenIn: like.filter((c) => inFirst(c, G.module)).length, of: like.length,
            notLoadedIn: 0,
            changed: G.mod ? changes(G.mod.id) : [],
        });
    }
    if (L) {
        // Crashes like this one in which a source that may raise a mark named this lead first.
        const support = like.filter((c) => c.lead && same(c.lead.module, L.module) && c.lead.tightlyNamedBy.length);
        const both = like.filter((c) => c.lead && same(c.lead.module, L.module)
            && c.lead.tightlyNamedBy.includes('crash-report') && c.lead.tightlyNamedBy.includes('crash-data'));
        let mark = 'Possible';
        let why = like.length < 2 && L.tightlyNamedBy.length ? 'one-crash' : 'not-repeated-by-a-firm-source';
        if (both.filter((c) => c.lead.walked).length >= 2) { mark = 'Strong'; why = 'both-sources-repeated'; }
        else if (support.length >= 2) { mark = 'Likely'; why = both.length >= 2 ? 'both-sources-scanned' : 'one-source-repeated'; }
        else if (L.ownCode && !kinds.frameworkReason(L.module)) { mark = 'Likely'; why = 'own-code-at-crash'; }
        if (without(L.module)) { mark = 'Possible'; why = 'not-needed'; }
        out.push({
            mark, why, role: G ? 'involved' : 'lead',
            module: L.module, mod: L.mod, notFromMod: L.notFromMod,
            sources: L.namedBy, tightSources: L.tightlyNamedBy,
            ...whereIn(target, L.module),
            seenIn: like.filter((c) => inFirst(c, L.module)).length, of: like.length,
            leadIn: like.filter((c) => c.lead && same(c.lead.module, L.module)).length,
            notLoadedIn: without(L.module),
            bothSourcesIn: both.length,
            calledBy: L.calledBy || null,
            changed: L.mod ? changes(L.mod.id) : [],
        });
    }
    for (const inv of target.involved) {
        if ((L && same(inv.module, L.module)) || (G && same(inv.module, G.module))) continue;
        out.push({
            mark: 'Possible', why: 'in-first-entries', role: 'involved',
            module: inv.module, mod: inv.mod, notFromMod: inv.notFromMod, framework: inv.framework, uncertain: inv.uncertain,
            sources: Object.keys(inv.places), places: inv.places,
            seenIn: like.filter((c) => inFirst(c, inv.module)).length, of: like.length,
            notLoadedIn: without(inv.module),
            changed: inv.mod ? changes(inv.mod.id) : [],
        });
    }
    // Mods that were first in an earlier crash like this one and are no part of this one's path.
    const gone = new Map();
    for (const c of like) {
        const l = c.lead;
        if (!l || !(c.time < target.time)) continue;
        const k = l.module.toLowerCase();
        if (out.some((s) => same(s.module, l.module) || (l.mod && s.mod && s.mod.id === l.mod.id)) || onPath(target, l.module)) continue;
        if (!gone.has(k)) gone.set(k, { module: l.module, mod: l.mod, notFromMod: l.notFromMod, leadIn: 0 });
        gone.get(k).leadIn++;
    }
    const earlierLeads = [];
    for (const g of gone.values()) {
        const loaded = loadedIn(target, g.module);
        const notLoadedIn = without(g.module);
        // With no mod read on this crash's path, "it is not on it" would only mean the path was not read.
        if (loaded !== false && !notLoadedIn && !L) continue;
        earlierLeads.push({ ...g, loaded, notLoadedIn, changed: g.mod ? changes(g.mod.id) : [] });
    }
    return {
        like: {
            count: like.length, crashes: like.map((c) => ({ id: c.id, time: c.time })),
            mixed: like.some((c) => c.signature !== target.signature), // another mod was first in some of them
        },
        suspects: out,
        earlierLeads,
    };
}

module.exports = { rate, alike, settle };
