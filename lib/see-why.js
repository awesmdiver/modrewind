'use strict';
// See why: turns one run's crash evidence (lib/evidence) into what the page shows, words included, so the page only
// draws.
//
// Rules that hold everywhere here:
//   * Only what the data shows. "Where we saw" is the file, its place in the crash and the records the crash report
//     names; never a cause the data does not show.
//   * Named records (a character and its plugin) are facts beside the crash, never their own mark or row: a record in a
//     register is often a victim too.
//   * Hook frameworks stay Possible at most (the evidence marks them so); they are said to be frameworks.
//   * A source that is missing (no crash report, no crash data) is simply not used; nothing is said about it.

const timeline = require('./timeline');
const masters = require('./masters');
const runStage = require('./run-stage');
const programNames = require('./program-names');
const functionNames = require('./evidence/function-names');
const modCrashes = require('./evidence/mod-crashes');
const { dataPathOf } = require('./evidence/asset-files');
const { CREDIT: TYPE_CREDIT } = require('./evidence/crash-type');

const MARK_ORDER = { Strong: 0, Likely: 1, Possible: 2 };
const SHOW_ROWS = 4;
const SOURCE_NAMES = { 'crash-report': 'Skyrim crash report', 'crash-data': 'Windows crash data' };

const FAST_FAIL_WORDS = {
    2: 'a memory check failed, so Skyrim stopped itself.',
    5: 'a bad value was passed, so Skyrim stopped itself.',
    7: 'Skyrim was told to stop at once.',
    10: 'memory outside the space set aside for it was used, so Skyrim stopped itself.',
    13: 'an error went unhandled, so Skyrim stopped itself.',
};
const ERROR_WORDS = {
    EXCEPTION_ACCESS_VIOLATION: 'Skyrim tried to use memory it couldn\'t reach.',
    EXCEPTION_STACK_OVERFLOW: 'Skyrim ran out of room for steps inside steps.',
    STATUS_HEAP_CORRUPTION: 'Skyrim found its memory damaged.',
    EXCEPTION_ILLEGAL_INSTRUCTION: 'Skyrim ran into a command it couldn\'t run.',
    EXCEPTION_INT_DIVIDE_BY_ZERO: 'a number was divided by zero.',
    EXCEPTION_BREAKPOINT: 'Skyrim hit a stop meant for testing.',
    EXCEPTION_IN_PAGE_ERROR: 'a file Skyrim needed couldn\'t be read from your drive.',
};
const CODE_NAMES = { 0xC0000005: 'EXCEPTION_ACCESS_VIOLATION', 0xC00000FD: 'EXCEPTION_STACK_OVERFLOW', 0xC0000374: 'STATUS_HEAP_CORRUPTION', 0xC000001D: 'EXCEPTION_ILLEGAL_INSTRUCTION', 0xC0000094: 'EXCEPTION_INT_DIVIDE_BY_ZERO', 0x80000003: 'EXCEPTION_BREAKPOINT', 0xC0000006: 'EXCEPTION_IN_PAGE_ERROR' };

// "Error: ..." from the error the sources agree on, or null when none says.
function errorLine(err) {
    if (!err) return null;
    if (err.fastFail !== undefined && err.fastFail !== null) return `Error: ${FAST_FAIL_WORDS[err.fastFail] || 'Skyrim stopped itself after an error.'}`;
    const name = err.name || CODE_NAMES[err.code] || null;
    if (name && ERROR_WORDS[name]) return `Error: ${ERROR_WORDS[name]}`;
    if (err.code === 0xC0000409) return 'Error: Skyrim stopped itself after an error.';
    return null;
}

// The run line's own note about the sources, as Example A has it.
function sourcesNote(ev) {
    const kinds = new Set(((ev && ev.crash && ev.crash.sources) || []).map((s) => s.kind));
    if (kinds.has('crash-report')) return null;
    if (kinds.has('crash-data')) return 'No Skyrim crash report; Windows saved crash data';
    if (kinds.has('windows')) return 'No Skyrim crash report; Windows recorded the crash';
    return null;
}

const ordinal = (n) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`);

// What an entry is called in a chain: the mod's name, or what the file is.
function entryName(e) {
    if (e.mod && e.mod.name) return timeline.cleanModName(e.mod.name);
    if (e.kind === 'game') return 'Skyrim';
    if (e.kind === 'windows') return 'Windows';
    if (e.kind === 'skse') return 'SKSE';
    if (e.kind === 'driver') return 'the graphics driver';
    return e.module || 'unknown';
}

// The source whose order the rows use: Skyrim's own crash report when it has one, else Windows' crash data.
function primarySource(stacks) {
    if (stacks['crash-report'] && stacks['crash-report'].length) return 'crash-report';
    if (stacks['crash-data'] && stacks['crash-data'].length) return 'crash-data';
    return null;
}

function placeIn(s, src) {
    const p = s.places && s.places[src];
    return p && Number.isInteger(p.place) ? p.place : null;
}

// Game files the crash report names, with their mod (lib/evidence/asset-files.js): what each one is.
const ASSET_KINDS = { nif: 'A model', dds: 'A texture', hkx: 'An animation', tri: 'A face or body shape', btr: 'Distant scenery', bto: 'Distant scenery', btt: 'Distant scenery', swf: 'A menu file', wav: 'A sound', xwm: 'A sound', fuz: 'A voice line', pex: 'A script' };
const SHOW_ASSETS = 5;
const assetMod = (a) => timeline.cleanModName(a.mod.name);

// "3rd in the crash, after Windows and Skyrim": the place, and what came before it (no repeats; only the place when
// more than three things came before).
function placeWords(stack, place) {
    if (!place) return null;
    if (place === 1) return 'First in the crash';
    const before = [];
    for (const e of stack.slice(0, place - 1)) {
        const n = entryName(e);
        if (!before.includes(n)) before.push(n);
    }
    if (before.length > 3) return `${ordinal(place)} in the crash`;
    const list = before.length <= 2 ? before.join(' and ') : `${before.slice(0, -1).join(', ')} and ${before[before.length - 1]}`;
    return `${ordinal(place)} in the crash, after ${list}`;
}

function changeWords(changed) {
    if (!changed || !changed.length) return 'Unchanged';
    const last = changed[changed.length - 1];
    const row = timeline.describe({ ...last, modId: 'x', modName: 'x' }, {});
    const one = row.detail ? `${row.what}: ${row.detail}` : row.what;
    return changed.length > 1 ? `${one} (and ${changed.length - 1} more)` : one;
}

function sameIn(s) {
    if (s.of <= 1) return 'This crash only';
    return `${s.seenIn} of ${s.of} crashes`;
}

// A row marked "mod unknown" can't be called a mod's code: it is that file's.
const aboutFile = (s, text) => (s.mod || s.notFromMod ? text : text.replace(/\b([Tt]his) mod's code/g, "$1 file's code"));

function markReason(s) {
    const src = (s.tightSources && s.tightSources[0]) || (s.sources && s.sources[0]);
    switch (s.why) {
    case 'both-sources-repeated': return `Both Skyrim's crash report and Windows crash data name it first in ${s.bothSourcesIn} of ${s.of} crashes like this one.`;
    case 'not-needed': return "It's named first, but Skyrim has crashed the same way without it.";
    case 'one-source-repeated': return `It's first in ${s.leadIn ?? s.seenIn} of ${s.of} crashes like this one, but only ${SOURCE_NAMES[src] || 'one source'} shows it.`;
    case 'both-sources-scanned': return "Both records name it first, but too often only from traces that may be left over from earlier, so it isn't Strong yet.";
    case 'own-code-at-crash': return s.of > 1
        ? "Skyrim crashed while this mod's code was running. It isn't Strong yet—two crash records need to agree across more than one crash."
        : "Skyrim crashed while this mod's code was running. This is the first crash like this, so it isn't Strong yet.";
    case 'one-crash': return "It's named first, but this is the only crash like this one so far.";
    case 'asker-in-like-crashes': return "This crash data was cut short, so who asked wasn't captured. In similar crashes read to the end, this mod made the request.";
    case 'not-repeated-by-a-firm-source': return "It's named first, but there isn't enough matching evidence yet for a stronger mark.";
    default:
        if (s.framework) return 'It was involved. It is a framework many mods run through, so it stays Possible.';
        return "It's among the first 10 entries in the crash, so it was involved.";
    }
}

// Does a stack entry belong in a pop-up's chain: a mod's file, one no mod installed, or a file whose mod can't be told
// (no deployment record).
const inChain = (e) => !!(e.mod || e.notFromMod || (e.ownerUnknown && e.kind === 'other'));

// The mods named in one source, first one first, for the pop-up's chain.
function chainOf(stack) {
    const out = [];
    for (const e of stack || []) {
        if (!inChain(e)) continue;
        const n = e.mod && e.mod.name ? timeline.cleanModName(e.mod.name) : e.module;
        if (!out.includes(n)) out.push(n);
        if (out.length >= 8) break;
    }
    return out;
}

// Technical details, in parts the pop-up draws one line each: the error, a "Windows: ..." line, the crash steps in crash
// order (the ones belonging to `mine`, the pop-up's mod, flagged), and the crash report's records. null when empty.
function technical(ev, src, mine = null) {
    const c = ev.crash;
    const out = { error: null, windows: null, steps: [], records: [] };
    const err = c.error;
    if (err) {
        const name = err.name || CODE_NAMES[err.code] || (err.code ? `0x${Number(err.code).toString(16).toUpperCase()}` : null);
        const at = err.module ? ` at ${err.module}+${err.offset || '?'}` : '';
        if (name) out.error = `${name}${err.detail ? ` (${err.detail})` : ''}${at}`;
        if (err.alsoFromDump && err.alsoFromDump.detail) out.windows = `Windows: ${err.alsoFromDump.detail}${err.alsoFromDump.module ? ` in ${err.alsoFromDump.module}` : ''}`;
    }
    for (const e of ((c.stacks && c.stacks[src]) || []).slice(0, 10)) {
        if (!e.module) continue;
        const owner = e.mod && e.mod.name ? timeline.cleanModName(e.mod.name) : e.module;
        // fn: the function Crash Logger resolved for the step's first line (no source path); fns: every line's, in order.
        const step = { module: e.module, offset: e.offset || '?', mine: !!mine && owner === mine };
        if (e.fns && e.fns.length) step.fn = e.fns[0];
        if (e.fns && e.fns.length > 1) step.fns = e.fns;
        if (!step.fn) {
            const own = ownName(ev, e.module, e.offset);
            if (own) step.fn = own.name || `possible name${own.candidates.length > 1 ? 's' : ''}: ${own.candidates.join(', ')}`;
        }
        out.steps.push(step);
    }
    if (ev.modCrash) out.author = modCrashes.authorLines(ev.modCrash);
    if (src === 'crash-report') for (const r of c.records || []) out.records.push(`${r.where ? `${r.where}: ` : ''}${r.type ? `(${r.type}) ` : ''}${r.text}${r.formId ? ` [${r.formId}]` : ''}`);
    if (src === 'crash-report') for (const a of c.assets || []) out.records.push(`Game file: ${a.file} (from ${assetMod(a)})`);
    // What newer crash reports add: the access violation analysis and the game's state.
    const d = src === 'crash-report' ? c.reportDetails : null;
    const more = d ? [...d.access, ...d.gameState] : [];
    if (more.length) out.report = more;
    return out.error || out.windows || out.steps.length || out.records.length || more.length || out.author ? out : null;
}

// The mod's own name for the function at this place in its file (lib/evidence/function-names.js), or null.
function ownName(ev, module, offset) {
    return (ev.crash.functionNames && module && offset && ev.crash.functionNames[functionNames.key(module, offset)]) || null;
}

// "In its X" for a mod's row: the innermost of its walked lines, and only an unambiguous name. A file that only passed
// the call on gets none: it would read as the one that asked.
function inIts(ev, module) {
    if ((ev.crash.passAlong || []).some((p) => same(p.module, module))) return null;
    const first = (ev.crash.walked || []).find((f) => same(f.module, module));
    const own = first && ownName(ev, module, first.offset);
    return (own && own.name) || null;
}

// The pop-up behind one row's source link.
function popup(ev, s, src, name, likeTimes) {
    const stack = (ev.crash.stacks && ev.crash.stacks[src]) || [];
    const chain = chainOf(stack);
    const records = (ev.crash.records || []).map((r) => r.text);
    // A crash that has been worked out (lib/evidence/mod-crashes.js) says so here too, not that the cause is unknown.
    const known = ev.modCrash;
    const cause = known ? `Possible issue with ${known.module.replace(/\.dll$/i, '')} ${known.version}.` : "The data doesn't say what caused the crash.";
    let shows = errorLine(ev.crash.error);
    shows = shows ? `${shows.replace(/^Error: /, '').replace(/^./, (x) => x.toUpperCase())} ${cause}` : cause;
    if (src === 'crash-report' && records.length) shows += ` The crash report names ${records.join('; ')}.`;
    return {
        title: `${name}: why ${s.mark}`, name,
        rows: [
            { label: 'What the records show', text: shows },
            { label: `Mods in ${SOURCE_NAMES[src] === 'Skyrim crash report' ? "Skyrim's crash report" : 'Windows crash data'}, first to last`, chain, highlight: name },
            { label: 'Same finding in', text: s.of <= 1 ? 'This crash only' : `${s.seenIn} of ${s.of} crashes like this one`, times: s.of > 1 ? likeTimes : [] },
            { label: 'Why this mark', text: aboutFile(s, markReason(s)) },
        ],
        technical: technical(ev, src, name),
    };
}

// The named-first mod's caller, from the crash report's probable lines (lib/evidence/crash-facts.js callerOf).
function calledByWords(c) {
    return `Running when Skyrim crashed, called by ${c.mod && c.mod.name ? timeline.cleanModName(c.mod.name) : c.module}.`;
}

function rowOf(ev, s, ctx) {
    const name = s.mod && s.mod.name ? timeline.cleanModName(s.mod.name) : s.module;
    const src = ctx.src && placeIn(s, ctx.src) ? ctx.src : Object.keys(s.places || {})[0] || null;
    // The place in the crash is the row's # column now (row.place), and the named records are the page's own
    // "Named in the crash" box (model.named): neither is a line here.
    const saw = [];
    if (s.role === 'lead' && s.calledBy) saw.push(calledByWords(s.calledBy));
    if (s.notLoadedIn && s.mod) saw.push(NOT_NEEDED_ROW);
    const own = s.mod ? (ev.crash.assets || []).filter((a) => a.mod.id === s.mod.id) : [];
    if (own.length) {
        const file = own[0].file.slice(own[0].file.lastIndexOf('\\') + 1);
        saw.push(own.length === 1 ? `The crash report names its file ${file}.` : `The crash report names its file ${file} and ${own.length - 1} more.`);
    }
    const notes = [];
    if (s.notFromMod) notes.push('not from a mod');
    else if (!s.mod) notes.push('mod unknown');
    if (s.framework) notes.push(`A framework many mods run through: ${s.framework}`);
    if (s.uncertain) notes.push(s.uncertain);
    // A guess from other crashes (suspects.js settle) links to this crash's data too, where its pop-up says why.
    const guess = s.why === 'asker-in-like-crashes';
    const sources = (guess ? ['crash-data'] : s.sources || []).filter((x) => SOURCE_NAMES[x]);
    return {
        mark: s.mark,
        name,
        modId: s.mod ? s.mod.id : null,
        file: s.module,
        notes,
        saw,
        inIts: inIts(ev, s.module),
        same: sameIn(s),
        changed: s.notFromMod || !s.mod ? '—' : changeWords(s.changed),
        changedVer: s.notFromMod || !s.mod ? null : changedVersion(s.changed),
        unchanged: !s.notFromMod && !!s.mod && !(s.changed && s.changed.length),
        sources: sources.map((x) => ({ key: x, label: SOURCE_NAMES[x] })),
        popups: Object.fromEntries(sources.map((x) => [x, popup(ev, s, x, name, ctx.likeTimes)])),
        place: src ? placeIn(s, src) : null,
        framework: !!s.framework,
        notFromMod: !!s.notFromMod,
        seenIn: s.seenIn,
        notNeeded: !!(s.notLoadedIn && s.mod),
        // The best guess for a crash read only part way heads the rows of its mark.
        guess,
        // The walk of this crash shows this mod asking for what Skyrim was doing.
        asked: !!ev.crash.asker && same(ev.crash.asker.module, s.module),
    };
}

const NOT_NEEDED_ROW = 'Not needed for this crash: Skyrim has crashed the same way without it.';

// A mod that was first in an earlier crash like this one and is no part of this one (suspects.js earlierLeads), as one
// Other findings row. "You turned it off" only when the change history says so and the crash did not have it loaded.
function earlierLeadRow(g) {
    const name = g.mod && g.mod.name ? timeline.cleanModName(g.mod.name) : g.module;
    const row = (title, detail) => ({ name: title, detail, source: 'ruled-out', label: null });
    const last = (g.changed || []).filter((c) => ['disabled', 'enabled', 'removed', 'installed'].includes(c.kind)).pop();
    if (g.loaded === false) {
        const how = last && last.kind === 'disabled' ? 'You disabled it' : last && last.kind === 'removed' ? 'You removed it' : "It wasn't loaded";
        return row(`${name} isn't needed for this crash`, `${how}, and Skyrim crashed the same way`);
    }
    if (g.notLoadedIn) return row(`${name} isn't needed for this crash`, 'Skyrim has crashed the same way without it');
    return row(`${name} isn't in this crash`, `It was first in ${g.leadIn} earlier ${g.leadIn === 1 ? 'crash' : 'crashes'} like this one`);
}

function sameDay(a, b) { return new Date(a).toDateString() === new Date(b).toDateString(); }

// What a record the crash names is, in plain words, for one with no name of its own (Crash Logger's type, e.g.
// "TESTopicInfo*", "RE::Character"). Unknown types say "A game record".
const RECORD_KINDS = [
    [/^TESTopicInfo$/, 'A line of dialogue'], [/^TESTopic$/, 'A dialogue topic'],
    [/^(TESNPC|Character|Actor|PlayerCharacter|TESActorBase)$/, 'A character'],
    [/^(TESObjectREFR|TESObjectSTAT|BGSMovableStatic)$/, 'An object in the world'],
    [/^(SpellItem|ScrollItem|TESShout|TESWordOfPower)$/, 'A spell'], [/^EffectSetting$|ActiveEffect$|Effect$/, 'A magic effect'],
    [/^EnchantmentItem$/, 'An enchantment'], [/^(AlchemyItem|IngredientItem)$/, 'A potion or ingredient'],
    [/^TESObjectWEAP$/, 'A weapon'], [/^TESObjectARMO$/, 'A piece of armor'], [/^TESObjectARMA$/, 'An armor model'],
    [/^(BGSProjectile|Projectile|MissileProjectile|ArrowProjectile|BeamProjectile|FlameProjectile|ConeProjectile|BarrierProjectile|GrenadeProjectile)$/, 'A projectile'],
    [/^(BGSExplosion|Explosion)$/, 'An explosion'], [/^(BGSImpactData|BGSImpactDataSet)$/, 'A hit effect'], [/^BGSHazard$|^Hazard$/, 'A hazard'],
    [/^TESQuest$/, 'A quest'], [/^TESPackage$/, 'An AI package'], [/^TESIdleForm$/, 'An animation'], [/^TESRace$/, 'A race'],
    [/^TESObjectCELL$/, 'A place'], [/^TESWorldSpace$/, 'A world space'], [/^TESFaction$/, 'A faction'],
    [/^(TESObjectMISC|TESObjectBOOK|TESKey|TESSoulGem|TESAmmo)$/, 'An item'], [/^(TESObjectCONT)$/, 'A container'],
    [/^(TESObjectDOOR)$/, 'A door'], [/^(TESObjectLIGH)$/, 'A light'], [/^(TESSound|BGSSoundDescriptorForm)$/, 'A sound'],
    [/^TESGlobal$/, 'A game setting'], [/^BGSKeyword$/, 'A keyword'], [/^TESObjectACTI$/, 'An activator'], [/^TESFurniture$/, 'A piece of furniture'],
];
function recordKind(type) {
    const t = String(type || '').replace(/[`*\s]/g, '').replace(/^.*::/, '');
    for (const [re, words] of RECORD_KINDS) if (re.test(t)) return words;
    return 'A game record';
}

// "Named in the crash": one entry per record the crash report names, its name (or what it is) and its plugin; then
// one per game file whose mod is certain, what it is and its mod, with the file where a record has its plugin.
function namedInCrash(ev) {
    const records = ((ev && ev.crash && ev.crash.records) || []).map((r) => ({ name: r.name || recordKind(r.type), plugin: r.plugin || null }));
    const files = ((ev && ev.crash && ev.crash.assets) || []).slice(0, SHOW_ASSETS).map((a) => ({
        name: `${ASSET_KINDS[a.file.slice(a.file.lastIndexOf('.') + 1)]} from ${assetMod(a)}`, plugin: a.file, gameFile: true,
    }));
    return [...records, ...files];
}

// One graphics row whatever Windows recorded about the driver: the clearest kind, nearest first.
const GRAPHICS = { 'driver-reset': 'The graphics driver was reset', 'driver-hang': 'The graphics card stopped responding', 'driver-error': 'The graphics driver reported an error' };
const fromWhen = (minutes, what) => (minutes === 0 ? `at the time of the ${what}` : minutes < 0 ? `${-minutes} min before the ${what}` : `${minutes} min after the ${what}`);

// records: lib/evidence/windows-records.js near(), nearest first.
function graphicsRow(records, what) {
    for (const kind of Object.keys(GRAPHICS)) {
        const w = (records || []).find((x) => x.kind === kind);
        if (w) return { name: GRAPHICS[kind], detail: `Windows recorded it ${fromWhen(w.minutesFromCrash, what)}`, source: 'windows', label: 'Windows records' };
    }
    return null;
}

const HINT_ROWS = {
    'path-finding': { name: 'Path-finding is named in the crash', detail: "That's how characters work out where to walk; a mod with a broken navmesh is one possible cause" },
    'model-lighting': { name: "A model's lighting is named in the crash", detail: 'A broken model (mesh) is one possible cause' },
};
const FULL_GRAPHICS = 0.95; // graphics memory often sits high while playing: only nearly full is said

function graphicsMemoryRow(memory) {
    const m = memory || {};
    if (!(m.gpuTotalGB > 0 && m.gpuUsedGB / m.gpuTotalGB >= FULL_GRAPHICS)) return null;
    return { name: 'Graphics memory was nearly full', detail: `${gbWords(m.gpuUsedGB)} of ${gbWords(m.gpuTotalGB)} GB at the crash`, source: 'report', label: null };
}

// What the run's own logs said (lib/run-clues.js), the missing masters apart (masterRows).
function logRows(logs) {
    if (!logs) return [];
    const out = [];
    for (const f of logs.skse || []) {
        out.push({ name: `${f.dll} didn't load`, detail: `${f.mod ? `From ${timeline.cleanModName(f.mod)}. ` : ''}SKSE's log says: ${f.reason}`, source: 'logs', label: null });
    }
    if (logs.scripts > 0) {
        out.push({ name: 'Scripts were piling up', detail: `Skyrim's script log recorded it ${logs.scripts === 1 ? 'once' : `${logs.scripts} times`} in this run`, source: 'logs', label: null });
    }
    return out;
}

function otherFindings(ev, now) {
    const o = ev.other || {};
    const out = [];
    // The programs loaded into Skyrim fold into one row: its detail is their names, one per line on the page.
    const overlays = o.overlays || [];
    if (overlays.length) {
        out.push({ name: 'Programs loaded into Skyrim', detail: overlays.map((ov) => ov.name).join(', '), list: overlays.map((ov) => ov.name), source: 'loaded', label: 'Loaded software' });
    }
    const graphics = graphicsRow(o.windows, 'crash');
    if (graphics) out.push(graphics);
    const full = graphicsMemoryRow(o.memory);
    if (full) out.push(full);
    for (const k of o.hints || []) if (HINT_ROWS[k]) out.push({ ...HINT_ROWS[k], source: 'report', label: null });
    for (const w of o.windows || []) {
        const when = fromWhen(w.minutesFromCrash, 'crash');
        if (w.kind === 'low-memory') out.push({ name: 'Windows ran low on memory', detail: `Windows recorded it ${when}`, source: 'windows', label: 'Windows records' });
        else if (w.kind === 'hang') out.push({ name: 'Skyrim stopped responding', detail: `Windows recorded it ${when}`, source: 'windows', label: 'Windows records' });
    }
    if (o.crashesThatDay > 1) {
        const day = sameDay(ev.crash.time, now) ? 'today' : 'that day';
        const like = o.sameKindThatDay > 1 ? `${o.sameKindThatDay} ${o.sameKindThatDay === 1 ? 'looks' : 'look'} like this one; the same Windows error isn't always the same cause` : 'None of the others look like this one';
        out.push({ name: `${o.crashesThatDay} ${o.crashesThatDay === 1 ? 'crash' : 'crashes'} ${day}`, detail: like, source: 'windows', label: 'Windows records' });
    }
    return out;
}

// ---------------------------------------------------------------- what newer crash reports add

// "Where the game was", from the crash report's GAME STATE lines, or null when they say nothing a player would use.
function whereWords(gameState) {
    const lines = gameState || [];
    const menus = (lines.find((l) => /^Open menus:/.test(l)) || '').replace(/^Open menus:\s*/, '').replace(/\s*\(game paused\)$/, '').split(', ');
    const p = /^Player: (interior|exterior) cell "(.*)" \[[0-9A-Fa-f]+\](?: in (.+?))?, position/.exec(lines.find((l) => /^Player:/.test(l)) || '');
    const out = [];
    if (menus.includes('Main Menu')) out.push('At the main menu');
    else {
        if (menus.includes('Loading Menu')) out.push('A loading screen was up');
        if (p && p[1] === 'interior') out.push(p[2] ? `Indoors: ${p[2]}` : 'Indoors');
        else if (p) out.push(`Outdoors${p[2] ? `: ${p[2]}` : ''}${p[3] ? ` in ${p[3]}` : ''}`);
    }
    return out.length ? out.join(' · ') : null;
}

const andWords = masters.andWords;

// One row a master. What ModRewind read in the plugin files (logs.masters) says whether it is absent or disabled, and
// goes first; the crash report's own are added for the masters it alone names (it saw the game fail on them).
function masterRows(logs, details) {
    const read = ((logs && logs.masters) || []).slice(0, 5);
    const said = new Set(read.map((m) => m.missing.toLowerCase()));
    const row = (name, detail, source) => ({ name, detail, source, label: null, master: true });
    const reported = ((details && details.missingMasters) || []).filter((m) => !said.has(m.missing.toLowerCase())).slice(0, 5);
    return [
        ...read.map((m) => { const w = masters.words(m); return row(w.name, w.detail, 'logs'); }),
        ...reported.map((m) => row(`Missing master: ${m.missing}`, `${andWords(m.neededBy.length > 4 ? [...m.neededBy.slice(0, 3), `${m.neededBy.length - 3} more`] : m.neededBy)} ${m.neededBy.length === 1 ? 'needs' : 'need'} it, so Skyrim couldn't load your plugins.`, 'report')),
    ];
}

// A missing master stops the game while it starts or loads, so a crash there leads with it: it is the cause, not one
// clue among others. card: the Turn back on card for the same two mods, when there is one.
const LOADING = new Set(['starting up', 'at the main menu', 'starting a new game', 'loading a save', 'loading']);
function leadWithMaster(model, doing, card = null) {
    const i = model.other.findIndex((o) => o.master);
    if (i === -1 || !LOADING.has(doing)) return model;
    const [row] = model.other.splice(i, 1);
    model.best = { title: `${row.name}.`, text: row.detail, master: true };
    model.noClearCause = false;
    model.tryStep = null;
    if (!(model.card && model.card.turnOff)) model.card = card;
    return model;
}

// assets: the game files whose mod is certain (lib/evidence/asset-files.js); a model without one is only its path.
function reportRows(details, assets) {
    if (!details) return [];
    const out = [];
    const models = details.loadingModels.slice(0, 3).map((model) => {
        const own = (assets || []).find((a) => a.file === dataPathOf(model));
        return own ? `${model} (from ${assetMod(own)})` : model;
    });
    if (models.length) {
        out.push({ name: models.length === 1 ? 'A model was being loaded' : 'Models were being loaded', detail: models.join(', '), list: models.length > 1 ? models : undefined, source: 'report', label: null });
    }
    const where = whereWords(details.gameState);
    if (where) out.push({ name: 'Where the game was', detail: where, source: 'report', label: null });
    return out;
}

// ---------------------------------------------------------------- What else was running

const FULL_PCT = 90;      // PC memory this full is called out (the warning tag)
const HEAVY_MB = 500;     // "Other heavy apps": programs using at least this much
const SHOW_HEAVY = 3;

// Graphics memory is a smaller, tighter figure than the PC's: always to one place (12.6 GB).
const graphicsSize = (mb) => (mb < 1024 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`);

// A program as it is listed: the file, and the application it belongs to when that is known.
const programOf = (p) => (p.app ? { name: p.name, app: p.app } : { name: p.name });

// 850 MB, 2.1 GB, 29 GB. GB as Windows and Crash Logger count them (1,024 MB).
function sizeWords(mb) {
    if (!Number.isFinite(mb)) return null;
    if (mb < 1024) return `${Math.round(mb)} MB`;
    const gb = mb / 1024;
    return gb < 10 ? `${(Math.round(gb * 10) / 10).toFixed(1)} GB` : `${Math.round(gb)} GB`;
}
const gbWords = (gb) => (gb < 10 ? (Math.round(gb * 10) / 10).toFixed(1) : String(Math.round(gb)));

// A program, not a part of Windows itself ("System", "Memory Compression", "Registry").
const isProgram = (name) => /\.exe$/i.test(String(name || ''));

// How full memory was when the run ended, and what else was using it. atCrash: lib/pc-watch.js's samples saved at the
// end of a live run (null when ModRewind wasn't open while playing). memory: the crash report's PHYSICAL / PROCESS /
// GPU MEMORY lines (lib/evidence/crash-report.js), null when there is none. null when neither says anything.
// The crash report's figures are taken at the crash itself, so they lead; the samples (up to 5 s before) add the rest.
function runningRow(atCrash, memory) {
    const s = atCrash && atCrash.samples && atCrash.samples.length ? atCrash.samples[atCrash.samples.length - 1] : null;
    const mem = memory || {};
    let pct = null;
    let pcWords = null;
    if (Number.isFinite(mem.pcUsedGB) && mem.pcTotalGB > 0) {
        pct = Math.round((100 * mem.pcUsedGB) / mem.pcTotalGB);
        pcWords = `${gbWords(mem.pcUsedGB)} of ${gbWords(mem.pcTotalGB)} GB`;
    } else if (s && s.memTotalMB > 0 && Number.isFinite(s.memFreeMB)) {
        pct = Math.round((100 * (s.memTotalMB - s.memFreeMB)) / s.memTotalMB);
        pcWords = `${gbWords((s.memTotalMB - s.memFreeMB) / 1024)} of ${gbWords(s.memTotalMB / 1024)} GB`;
    }
    const skyrimMB = Number.isFinite(mem.skyrimMB) ? mem.skyrimMB : s && Number.isFinite(s.gameMB) ? s.gameMB : null;
    // The graphics card's memory comes from the watcher's last reading that has it, never from the crash report.
    const g = [...((atCrash && atCrash.samples) || [])].reverse().map((x) => x.gpu).find((x) => x && x.totalMB > 0) || null;
    const gpuPct = g ? Math.min(100, Math.round((100 * g.usedMB) / g.totalMB)) : null;
    const gpuWords = g ? `${(g.usedMB / 1024).toFixed(1)} of ${(g.totalMB / 1024).toFixed(1)} GB` : null;
    const gpuWarn = !!g && g.usedMB / g.totalMB >= FULL_GRAPHICS;
    // The whole processor's share, and Skyrim's own (older saved samples keep it only in their history).
    const game = s && (s.game || ((atCrash.history || []).find((x) => x.t === s.t) || {}).game);
    const cpu = s && Number.isFinite(s.cpu) ? Math.round(s.cpu) : null;
    const gameCpu = game && Number.isFinite(game.cpu) ? Math.round(game.cpu) : null;
    if (pct === null && skyrimMB === null && !g && cpu === null) return null;
    const programsByMem = s ? (s.topMem || []).filter((p) => isProgram(p.name)) : [];
    const heavy = programsByMem.filter((p) => p.mb >= HEAVY_MB).slice(0, SHOW_HEAVY).map((p) => ({ ...programOf(p), size: sizeWords(p.mb) }));
    const warn = pct !== null && pct >= FULL_PCT;
    const row = {
        name: 'What else was running',
        warn,
        processor: cpu !== null ? { busy: `Processor was ${cpu}% busy`, skyrim: gameCpu !== null ? `Skyrim was using ${gameCpu}%` : null } : null,
        memory: pct !== null ? `${warn ? '⚠️ ' : ''}PC memory was ${pct}% full` : null,
        skyrim: skyrimMB !== null ? `Skyrim was using ${sizeWords(skyrimMB)}` : null,
        graphics: g ? {
            warn: gpuWarn,
            memory: `${gpuWarn ? '⚠️ ' : ''}Graphics memory was ${gpuPct}% full`,
            skyrim: `Skyrim was using ${graphicsSize(g.gameMB)}`,
        } : null,
        heavy,
        programs: null,
    };
    if (s) {
        row.programs = {
            at: s.t,
            pc: pcWords,
            skyrim: sizeWords(skyrimMB),
            // The same look as the line above it; the crash report's figure only when the watcher has none.
            graphics: gpuWords || (Number.isFinite(mem.gpuUsedGB) && mem.gpuTotalGB > 0 ? `${gbWords(mem.gpuUsedGB)} of ${gbWords(mem.gpuTotalGB)} GB` : null),
            graphicsSkyrim: g ? graphicsSize(g.gameMB) : null,
            memory: programsByMem.slice(0, 5).map((p) => ({ ...programOf(p), size: sizeWords(p.mb) })),
            processor: (s.top || []).slice(0, 5).map((p) => ({ ...programOf(p), pct: `${p.pct}%` })),
        };
    }
    // One line for Copy summary and Ask your AI.
    const parts = [];
    if (cpu !== null) parts.push(`Processor was ${cpu}% busy`);
    if (cpu !== null && gameCpu !== null) parts.push(`Skyrim was using ${gameCpu}% of the processor`);
    if (pct !== null) parts.push(`PC memory was ${pct}% full${pcWords ? ` (${pcWords})` : ''}`);
    if (skyrimMB !== null) parts.push(`Skyrim was using ${sizeWords(skyrimMB)}`);
    if (g) parts.push(`Graphics memory was ${gpuPct}% full (${gpuWords})`, `Skyrim was using ${graphicsSize(g.gameMB)}`);
    if (heavy.length) parts.push(`other heavy apps: ${heavy.map((h) => `${programNames.label(h)} ${h.size}`).join(', ')}`);
    row.line = `What else was running: ${parts.join('; ')}`;
    return row;
}

// What the top of See why says when ModRewind was not running for the game (lib/watched.js forRun): only what really
// is missing for this run. { lead, items } or null.
function notWatchedNote({ watched, running, freeze = false, looked = true }) {
    if (!watched) return null;
    const sampled = !!(running && running.programs);
    const items = [];
    if (!sampled) {
        // A crash report can still give the memory figures.
        items.push(running && running.memory ? 'Processor and graphics readings' : 'Memory, processor and graphics readings');
        items.push('What else was busy on your PC');
    }
    if (freeze && !looked) items.push('What Skyrim was stuck on');
    if (watched.logsLost) items.push("Skyrim's own logs from this game");
    if (watched.mastersUnchecked) items.push('Whether any plugin was missing a master');
    if (watched.laterFiles) items.push('Which mod files were active then (shown from a later setup).');
    const what = watched.state === 'part' ? 'ModRewind was running for only part of this game' : "ModRewind wasn't running during this game";
    return { lead: items.length ? `${what}, so some things are missing:` : `${what}.`, items };
}

// Windows' records about the PC's own parts: they go to Ask your AI, and See why has no row for them yet.
const PC_ONLY = new Set(['disk-error', 'hardware-error']);

// A saved record's readings ({ history, pc, roles }), or null: records from before there were any have none.
function pcReadings(record) {
    return record && Array.isArray(record.history) && record.history.length
        ? { history: record.history, pc: record.pc || null, roles: record.roles || {} } : null;
}

// The changes since the last good run before this run, as history rows (newest first), and how many changes they are.
function changesSinceGood(view, runId) {
    const runs = (view && view.runs) || [];
    const i = runs.findIndex((r) => r.id === runId);
    if (i === -1) return null;
    if (!runs.slice(i + 1).some((r) => r.type !== 'undo' && r.result === 'good' && !r.beforeHistory)) return null;
    const rows = [];
    for (let k = i; k < runs.length; k++) {
        if (k > i && runs[k].type !== 'undo' && runs[k].result === 'good') break;
        rows.push(...(runs[k].rows || []));
    }
    // A mod added to or taken out of a collection can't affect the game: never counted or listed here.
    for (let k = rows.length - 1; k >= 0; k--) {
        const r = rows[k];
        if (timeline.isCollectionRow(r)) rows.splice(k, 1);
        else if (r.type === 'batch' && r.rows.some(timeline.isCollectionRow)) {
            const inner = r.rows.filter((x) => !timeline.isCollectionRow(x));
            if (inner.length) rows[k] = { ...r, rows: inner, count: inner.length }; else rows.splice(k, 1);
        }
    }
    const count = rows.reduce((n, r) => n + (r.type === 'batch' ? r.count : 1), 0);
    return { count, rows };
}


// ---------------------------------------------------------------- what kind of crash, and what changed on its files

// Every change number the history shows (a row, a step inside a folded row, a row inside a batch), so a "See and undo"
// button is only drawn for a change the history can really open.
function seqsInView(view) {
    const out = new Set();
    const walk = (r) => {
        if (!r) return;
        if (Number.isInteger(r.seq)) out.add(r.seq);
        for (const x of r.seqs || []) out.add(x);
        for (const x of r.steps || []) walk(x);
        for (const x of r.rows || []) walk(x);
    };
    for (const run of (view && view.runs) || []) for (const r of run.rows || []) walk(r);
    for (const r of (view && view.pending) || []) walk(r);
    return out;
}

const listWords = (list) => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')}, and ${list[list.length - 1]}`);

// The kind of crash as the page draws it: the plain words, the files the crash report names (files, never mods) and
// what each one is, and the credit line.
function crashTypeModel(t) {
    if (!t) return null;
    return {
        key: t.key, headline: t.headline, sentences: t.sentences, technical: t.technical, meaning: t.meaning, explain: t.explain,
        files: (t.files || []).map((f) => ({ file: f.file, what: listWords(f.what || []) })),
        credit: { line: TYPE_CREDIT.line, name: TYPE_CREDIT.name, url: TYPE_CREDIT.url },
    };
}

// "What changed on the files named in the crash": one block per file, newest change first. open: the change number the
// history can open (null when it cannot: the button is then not drawn).
function fileChangesModel(list, view) {
    const known = seqsInView(view);
    const row = (c) => ({
        pill: c.pill, direction: c.direction, other: c.other, when: `${clockOf(c.time)} · ${c.ago}`, ruleChange: c.ruleChange,
        open: (c.seqs || [c.seq]).find((q) => known.has(q)) ?? null,
    });
    return (list || []).map((f) => ({
        file: f.file, what: f.what, modName: f.modName,
        changes: f.changes.map(row), older: f.older.map(row),
        empty: 'No changes since your last good run',
    }));
}

// The version chip for a changed mod: the same old → new the history shows, from the newest change.
function changedVersion(changed) {
    if (!changed || !changed.length) return null;
    const last = changed[changed.length - 1];
    return timeline.describe({ ...last, modId: 'x', modName: 'x' }, {}).ver || null;
}

// The mods that need `modId`: turned on in the active profile, with a "requires" rule pointing at it. A collection's
// own record lists every member as required, so collections never count.
function needsOf(state, modId) {
    if (!state || !state.mods || !state.mods[modId]) return [];
    const target = state.mods[modId];
    const on = (id) => !!(state.enabled && state.enabled[state.active] && state.enabled[state.active][id]);
    const points = (ref) => !!ref && (ref.id === modId || ref.idHint === modId || (!!target.archiveId && ref.archiveId === target.archiveId));
    const out = [];
    for (const [id, m] of Object.entries(state.mods)) {
        if (id === modId || !on(id) || timeline.isCollectionId(id)) continue;
        if ((m.rules || []).some((r) => r && r.type === 'requires' && points(r.reference))) out.push({ id, name: timeline.cleanModName(m.name || id) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
}

function thenWords(run) {
    return run.doing === 'loading a save' || run.doing === 'loading' || run.doing === 'playing' ? 'then load the same save.'
        : run.doing === 'starting a new game' ? 'then start a new game.'
            : run.doing === 'starting up' ? 'then start Skyrim again.' : 'then play the same way again.';
}

// The card's done line, after Turn off or Turn back on: "Start Skyrim and load the same save to test." For a crash
// at startup "start Skyrim" would be said twice, so that one reads "Start Skyrim again to test."
function testWords(run) {
    const then = thenWords(run);
    if (then === 'then start Skyrim again.') return 'Start Skyrim again to test.';
    return `Start Skyrim and ${then.replace(/^then /, '').replace(/\.$/, '')} to test.`;
}

// Is this mod off (or gone) in the active profile now? False when that can't be told.
function offNow(current, modId) {
    const state = current && current.state;
    const on = state && state.enabled && state.enabled[state.active];
    return !!(on && modId && !on[modId]);
}

// The suggestion to turn a mod off, for the texts that leave the app: nothing once it is off (the card says that).
const stillToTry = (card, current) => (offNow(current, card.mod.id) ? null : card.line);

// What to try, with its Turn off: only when one mod is named (the same rule as
// tryStep). current: { state (lib/undo/state-model.js, now), turnOff (lib/turn-off.js record for this run, or null),
// phase }. null when there's no card (no clear cause: Undo stays the main button).
function cardFor(run, rows, known, current) {
    if (!current || !current.state || known.length) return null;
    const firm = rows.filter((r) => r.mark !== 'Possible');
    if (firm.length !== 1 || firm[0].notFromMod || firm[0].framework || !firm[0].modId) return null;
    const named = firm[0];
    const state = current.state;
    const needs = needsOf(state, named.modId);
    const enabledNow = !!(state.enabled && state.enabled[state.active] && state.enabled[state.active][named.modId]);
    const rec = current.turnOff || null;
    const n = needs.length;
    const line = n
        ? `Try disabling ${named.name} and the ${n} ${n === 1 ? 'mod that needs' : 'mods that need'} it, ${thenWords(run)}`
        : `Try disabling ${named.name}, ${thenWords(run)}`;
    return {
        line,
        mod: { id: named.modId, name: named.name },
        needs,
        already: !enabledNow && !rec,
        gone: !state.mods[named.modId],
        then: thenWords(run),
        test: testWords(run),
        turnOff: rec ? {
            id: rec.id, state: rec.state, phase: current.phase || null, line: rec.line || null, manager: rec.manager || 'vortex', unfinished: !!rec.unfinished,
            mods: rec.mods, seqs: current.turnOffSeqs || [],
        } : null,
    };
}

// ---------------------------------------------------------------- a patch left on without its mod (lib/left-on.js)

const clockOf = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const baseOf = (p) => String(p || '').toLowerCase().replace(/^.*[\\/]/, '');
const leftVerb = (l) => (l.kind === 'removed' ? 'removed' : 'disabled');

// The one line Copy summary gives a patch left on, in the Other findings row's words, with its time.
function leftOnSummary(l) {
    return `${l.mod.name} was ${leftVerb(l)} at ${clockOf(l.time)}, but ${l.patch.name} needs it.`;
}

// Does this crash point at the patch: its row, or a crashing file that is one of the files it shares with its mod.
function pointsAt(l, ev, rows) {
    if (rows.some((r) => r.modId && r.modId === l.patch.id)) return true;
    const shared = new Set(l.files.map(baseOf));
    if (ev && ev.crash && ev.crash.error && shared.has(baseOf(ev.crash.error.module))) return true;
    return rows.some((r) => shared.has(baseOf(r.file)));
}

// What to try for a patch left on: turn its mod back on (a removed mod can only be installed again).
function leftOnLine(run, l) {
    if (l.kind === 'removed') return `${l.mod.name} was removed, but ${l.patch.name} needs it. Reinstall ${l.mod.name}, or disable ${l.patch.name}, ${thenWords(run)}`;
    return `${l.mod.name} was disabled, but ${l.patch.name} still needs it. Enable ${l.mod.name}, ${thenWords(run)}`;
}

// Its card: the same card as Turn off, turned around (action 'on'). current.turnOn: lib/turn-off.js's Turn back on
// record for this run, or null.
function leftOnCard(run, l, current) {
    if (!current || !current.state || l.kind === 'removed') return null;
    const state = current.state;
    const enabledNow = !!(state.enabled && state.enabled[state.active] && state.enabled[state.active][l.mod.id]);
    const rec = current.turnOn || null;
    return {
        action: 'on',
        line: leftOnLine(run, l),
        mod: { id: l.mod.id, name: l.mod.name },
        patch: { id: l.patch.id, name: l.patch.name },
        needs: [],
        already: enabledNow && !rec,
        gone: !state.mods[l.mod.id],
        then: thenWords(run),
        test: testWords(run),
        turnOff: rec ? {
            id: rec.id, state: rec.state, phase: current.turnOnPhase || null, line: rec.line || null, manager: rec.manager || 'vortex', unfinished: !!rec.unfinished,
            mods: rec.mods, seqs: current.turnOnSeqs || [],
        } : null,
    };
}

// "Later: after you turned off X at 6:10 PM, your next N runs were good": the first change after this run that turned
// off one of its mods, and the good runs in a row right after that change. Only when it's true. -> { name, time, count }
function laterLine(view, runId, rows) {
    const runs = (view && view.runs) || [];
    const i = runs.findIndex((r) => r.id === runId);
    if (i <= 0) return null;
    const ids = new Set(rows.map((r) => r.modId).filter(Boolean));
    for (let j = i - 1; j >= 0; j--) {
        const list = (runs[j].rows || []).flatMap((r) => (r.type === 'batch' ? r.rows : [r])).slice().reverse(); // oldest first
        const hit = list.find((r) => r.kind === 'disabled' && !r.undone && r.modId && ids.has(r.modId));
        if (!hit) continue;
        let count = 0;
        for (let k = j; k >= 0; k--) {
            const r = runs[k];
            if (r.type === 'undo') continue;
            if (r.result !== 'good') break;
            count += 1;
        }
        if (!count) return null;
        const name = (rows.find((r) => r.modId === hit.modId) || {}).name || hit.name;
        return { name, time: Date.parse(hit.time), count };
    }
    return null;
}

const fmtTime = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const minutesIn = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? 'less than a minute in' : `${m} minute${m === 1 ? '' : 's'} in`; };

// Copy summary: a short plain-text summary for a Nexus or Discord bug report. model: forCrash's or forFreeze's.
// Only keys are left out (lib/ai-report.js cleanKeys); names, folders and save names stay.
function summaryText(model) {
    const lines = [];
    const freeze = model.kind === 'freeze';
    lines.push(freeze ? 'Skyrim froze (summary from ModRewind)' : 'Skyrim crashed (summary from ModRewind)');
    const when = [model.label, fmtTime(model.end || model.start)];
    if (model.start && model.end) when.push(minutesIn(model.end - model.start));
    if (model.doing) when.push(model.doing);
    lines.push(`Run: ${when.join(' · ')}`);
    if (model.notWatched) lines.push(model.notWatched.lead, ...model.notWatched.items.map((i) => `- ${i}`));
    if (model.busy) lines.push(runStage.busyLine(model.busy));
    lines.push(...(model.loadTimeLines || []));
    if (model.error) lines.push(model.error);
    if (freeze && model.stoppedAt) lines.push(`The picture froze ${minutesIn(model.stoppedAt - model.start)}, then Skyrim was closed.`);
    if (freeze && model.looked) {
        const all = [...(model.rows || []), ...(model.more || [])].slice(0, 6);
        if (all.length) {
            lines.push('', model.noClearCause ? 'Mods seen during the freeze (no clear cause):' : 'Mods to check (clues, not proof):');
            for (const r of all) lines.push(`- ${r.mark}: ${r.name}${r.file && r.file !== r.name ? ` (${r.file})` : ''} · ${r.saw[0]} · ${r.same}`);
        } else {
            lines.push('', 'No mod was seen on Skyrim\'s main task during the freeze.');
        }
    }
    if (!freeze) {
        const all = [...(model.rows || []), ...(model.more || [])].slice(0, 6);
        if (model.best) lines.push('', [model.best.title, model.best.text].filter(Boolean).join(' '));
        if (model.author) lines.push('', "For the mod's author:", ...model.author.map((l) => `- ${l}`));
        if ((model.doingRows || []).length) {
            lines.push('', 'What Skyrim was doing:', ...model.doingRows.map((d) => `- ${d.name}${d.detail ? `: ${d.detail}` : ''}`));
        }
        if (all.length) {
            lines.push('', model.noClearCause ? 'Mods in the crash (no clear cause):' : 'Mods to check (clues, not proof):');
            for (const r of all) {
                const v = r.changedVer;
                const changed = r.unchanged ? 'unchanged' : v && v.from && v.to ? `changed ${v.from} → ${v.to}` : r.changed && r.changed !== '—' ? `changed: ${r.changed}` : null;
                lines.push(`- ${r.mark}: ${r.name}${r.file && r.file !== r.name ? ` (${r.file})` : ''}${r.inIts ? ` · ${r.inIts}` : ''} · ${r.same}${changed ? ` · ${changed}` : ''}`);
            }
        } else {
            lines.push('', 'No mod was named in the crash records.');
        }
        for (const k of model.known || []) lines.push(`Known crash: ${k.line}`);
        for (const o of model.other || []) if (o.source === 'report' || o.source === 'logs') lines.push(`${o.name}: ${o.detail}`);
        // What has been ruled out, one line a mod.
        const out = [...(model.other || []).filter((o) => o.source === 'ruled-out' || o.source === 'passed').map((o) =>`${o.name}: ${o.detail.replace(/^(You|It)\b/, (w) => w.toLowerCase())}.`),
            ...all.filter((r) => r.notNeeded).map((r) => `${r.name} isn't needed for this crash: Skyrim has crashed the same way without it.`)];
        if (out.length) lines.push('', ...out);
        // A patch left on without its mod (lib/left-on.js): the crash's own one first, when it points at the patch.
        const left = (model.patchesLeftOn || []).slice().sort((a, b) => (b.points ? 1 : 0) - (a.points ? 1 : 0));
        if (left.length) lines.push('');
        for (const l of left) lines.push(leftOnSummary(l));
    }
    if (freeze && (model.other || []).length) lines.push('', ...model.other.map((o) => `${o.name}: ${o.detail}`));
    if (model.running) lines.push('', model.running.line);
    const ch = model.changes;
    if (ch && ch.count) {
        lines.push('', `Changed since the last good run (${ch.count}):`);
        const flat = ch.rows.flatMap((r) => (r.type === 'batch' ? r.rows : [r]));
        for (const r of flat.slice(0, 12)) lines.push(`- ${r.what}: ${r.name}${r.detail ? ` ${r.detail}` : ''}`);
        if (flat.length > 12) lines.push(`- and ${flat.length - 12} more`);
    }
    return require('./ai-report').cleanKeys(lines.join('\n'));
}

function tryStep(run, rows, known) {
    if (known.length) return null;
    const firm = rows.filter((r) => r.mark !== 'Possible');
    if (firm.length !== 1 || firm[0].notFromMod || firm[0].framework || !firm[0].modId) return null;
    return `Try disabling ${firm[0].name}, ${thenWords(run)}`;
}

function knownLines(ev) {
    const out = [];
    for (const m of (ev.known && ev.known.matches) || []) {
        if (m.fix === 'on') out.push({ line: m.line, key: m.key, link: m.link, fixOn: true, fixLine: `You already have Crash Fix Compendium's ${m.key} fix turned on, so this crash may be something else.` });
        else out.push({ line: m.line, key: m.key, link: m.link, fixOn: false });
    }
    return out;
}

// Plain words for the game functions that have them. One without gets no
// row.
const JOBS = { 14552: { doing: 'Reading text from your mod files', thing: 'A description' } };

// "What Skyrim was doing": only what this crash's own stack shows. The job, and how many other threads were walked
// inside it at that moment (this one makes one more). Who asked is said only when this crash's walk shows it.
function doingRows(ev, rows) {
    const c = ev.crash;
    const job = (c.gameFunctions || []).find((f) => JOBS[f.id] && !/^scan/.test(f.how || ''));
    if (!job) return [];
    const asker = c.asker && c.asker.fn === job.id ? rows.find((r) => r.asked) : null;
    const { doing, thing } = JOBS[job.id];
    const out = [{ name: doing, detail: asker ? `${thing} requested by ${asker.name}` : thing }];
    const t = c.otherThreads && (c.otherThreads.inGame || []).find((x) => x.id === job.id);
    if (t && t.walked > 0) {
        const from = asker && Object.entries(t.with || {}).find(([m]) => same(m, c.asker.module));
        out.push({ name: `${t.walked + 1} requests at the same time`, detail: from && from[1] === t.walked ? `All from ${asker.name}. Several at once can trip the game up.` : '' });
    }
    return out;
}

// The rows that leave the mods table for Other findings: the hooks that only passed the request along (pass-along.js),
// never the one that asked. One the crash has also happened without says that instead.
function passedRows(ev, rows) {
    const passed = (ev.crash.passAlong || []).map((p) => p.module);
    const found = rows.filter((r) => !r.asked && !r.guess && passed.some((m) => same(m, r.file)));
    // When they are all the table has, they stay in it: they are still the only leads.
    const gone = found.length === rows.length ? [] : found;
    // A mod with another file still in the table stays there.
    const out = gone.filter((r) => !rows.some((o) => !gone.includes(o) && o.name === r.name));
    const lines = new Map(out.map((r) => [r.name, r.notNeeded
        ? { name: `${r.name} isn't needed for this crash`, detail: 'Skyrim has crashed the same way without it', source: 'ruled-out', label: null }
        : { name: `${r.name} only passed the request along`, detail: "It didn't start the request.", source: 'passed', label: null }]));
    return { gone: new Set(out), lines: [...lines.values()] };
}

// The lead line: one mod when it stands out (a higher mark than the next, or
// the one that asked), else the best two. null only when there is no lead at all. rows: sorted, as the table shows them.
// A mod that is already off is never advised to be turned off: What to try says it is off.
function bestGuess(rows, current = null) {
    // A framework, or a mod the crash has happened without, leads only when its mark is above Possible and nothing else
    // is there to name.
    let mods = rows.filter((r) => !r.framework && !r.notNeeded);
    if (!mods.length) mods = rows.filter((r) => r.mark !== 'Possible');
    const named = mods.filter((r, i) => mods.findIndex((o) => o.name === r.name) === i);
    const [a, b] = named;
    if (!a) return null;
    const asked = a.asked || a.guess;
    if (b && !asked && MARK_ORDER[a.mark] >= MARK_ORDER[b.mark]) {
        // Past the two named, only a mod that could be turned off.
        const next = named.find((r, i) => !offNow(current, r.modId) && (i < 2 || (r.modId && !r.notFromMod)));
        return { title: `Best guesses: ${a.name}, then ${b.name}.`, text: next ? `Try disabling ${next.name} first, then test again.` : '' };
    }
    const advice = offNow(current, a.modId) ? null : 'Try disabling it or checking for an update.';
    return { title: `Best guess: ${a.name}.`, text: [asked ? 'Skyrim crashed while doing a job it asked for.' : null, advice].filter(Boolean).join(' ') };
}

// One crashed run. ev: GET /api/crashes/:id/evidence's answer (null when the evidence is not there). leftOn: patches
// left on without their mod since the last good run (lib/left-on.js forRun). atCrash: lib/pc-watch.js atCrash(run id).
// dumpsOff: { exe } when this crash left no crash report and no dump and Windows keeps none for that program.
function forCrash({ run, ev, view, now = Date.now(), current = null, leftOn = [], atCrash = null, dumpsOff = null, logs = null, watched = null }) {
    const known = ev ? knownLines(ev) : [];
    const model = {
        kind: 'crash', runId: run.id, result: run.result, label: run.label, dot: run.dot, end: run.end || run.start, start: run.start, doing: run.doing, busy: run.busy || null, slowItems: run.slowItems || [],
        sourcesNote: sourcesNote(ev),
        dumpsOff,
        error: ev ? errorLine(ev.crash.error) : null,
        known,
        named: namedInCrash(ev),
        rows: [], more: [], orderNote: false, noClearCause: true, tryStep: null,
        best: null, doingRows: [],
        // A missing master stops the game loading at all, so it comes first.
        other: [...masterRows(logs, ev && ev.crash.reportDetails), ...logRows(logs),
            ...(ev ? [...otherFindings(ev, now), ...reportRows(ev.crash.reportDetails, ev.crash.assets)] : [])],
        running: runningRow(atCrash, ev && ev.other ? ev.other.memory : null),
        // The PC's readings over the last minute, for Ask your AI only (lib/ai-report.js).
        pcReadings: pcReadings(atCrash),
        changes: changesSinceGood(view, run.id),
        full: {
            crashReport: !!(ev && ev.full && ev.full.crashReport),
            windows: ev && ev.full ? (ev.full.windows || []).map((w) => ({ id: w.id, time: w.time, module: w.module, offset: w.offset, code: w.code })) : [],
            crashData: ev && ev.full && ev.full.crashData ? { file: ev.full.crashData.file, technical: technical(ev, 'crash-data') } : null,
        },
        loaded: ev ? ((ev.other && ev.other.overlays) || []).map((o) => ({ name: o.name, file: o.file })) : [],
        windowsRecords: ev ? ((ev.other && ev.other.windows) || []).filter((w) => !PC_ONLY.has(w.kind)) : [],
        pcRecords: ev ? ((ev.other && ev.other.windows) || []).filter((w) => PC_ONLY.has(w.kind)) : [],
        crashTime: ev ? ev.crash.time : null,
        canUndo: !!(view && view.lastGoodRunId),
        undoCount: current ? current.undoCount : null,
        card: null, later: null, leftOn: null,
        crashType: ev ? crashTypeModel(ev.crashType) : null,
        fileChanges: ev ? fileChangesModel(ev.fileChanges, view) : [],
        // Every patch left on without its mod, for the texts that leave the app (Copy summary, Ask your AI).
        // points: the crash points at the patch.
        patchesLeftOn: [],
    };
    model.notWatched = notWatchedNote({ watched, running: model.running });
    // A missing master that is about the same two mods says it better (it is read from the plugin files): one row.
    const covered = (l) => ((logs && logs.masters) || []).some((m) => m.mod && m.mod.id === l.mod.id && (m.neededByMods || []).includes(l.patch.id));
    const apart = (leftOn || []).filter((l) => !covered(l));
    model.patchesLeftOn = apart.map((l) => ({ mod: l.mod, patch: l.patch, kind: l.kind, time: l.time, files: l.files || [], points: false }));
    const masterCard = () => {
        const same = (leftOn || []).find(covered);
        return same ? leftOnCard(run, same, current) : null;
    };
    // A patch left on is a real risk whatever the crash shows, so it is always one Other findings row.
    for (const l of apart) {
        model.other.push({ name: `${l.mod.name} was ${leftVerb(l)}, but ${l.patch.name} needs it`, detail: `${leftVerb(l).replace(/^./, (x) => x.toUpperCase())} at ${clockOf(l.time)}`, source: 'changes', label: null });
    }
    if (!ev) return leadWithMaster(model, run.doing, masterCard());
    const src = primarySource(ev.crash.stacks || {});
    const likeTimes = ((ev.like && ev.like.crashes) || []).map((c) => c.time);
    const rows = (ev.suspects || []).map((s) => rowOf(ev, s, { src, likeTimes }));
    const byPlace = (a, b) => (a.place ?? 99) - (b.place ?? 99);
    // When another mod was first in some of these crashes, a mod in all of them goes above one in only some, and one
    // the crash has happened without goes last.
    const mixed = !!(ev.like && ev.like.mixed);
    const byHistory = (a, b) => (mixed ? a.notNeeded - b.notNeeded || b.seenIn - a.seenIn : 0);
    rows.sort((a, b) => MARK_ORDER[a.mark] - MARK_ORDER[b.mark] || b.guess - a.guess || b.asked - a.asked || byHistory(a, b) || byPlace(a, b));
    const passed = passedRows(ev, rows);
    const shown = rows.filter((r) => !passed.gone.has(r));
    model.other.unshift(...passed.lines, ...(ev.earlierLeads || []).map(earlierLeadRow));
    const placeOrder = shown.slice().sort(byPlace);
    // Places only compare within one source: a mod that source does not name carries another source's place.
    model.orderNote = shown.length > 1 && ev.suspects.every((s) => placeIn(s, src)) && shown.every((r, i) => r === placeOrder[i]);
    // A crash that has been worked out says that in place of the best guess.
    model.best = ev.modCrash ? { title: ev.modCrash.title, text: ev.modCrash.text, known: true } : bestGuess(shown, current);
    model.author = ev.modCrash ? modCrashes.authorLines(ev.modCrash) : null;
    model.doingRows = doingRows(ev, rows);
    model.noClearCause = !model.best;
    const firm = shown.filter((r) => r.mark !== 'Possible');
    if (!firm.length) {
        // Nothing above Possible: the page lists them all, open.
        model.more = shown;
    } else {
        const room = Math.max(0, SHOW_ROWS - firm.length);
        const possible = shown.filter((r) => r.mark === 'Possible');
        model.rows = [...firm, ...possible.slice(0, room)];
        model.more = possible.slice(room);
    }
    model.tryStep = tryStep(run, rows, known);
    model.card = cardFor(run, rows, known, current);
    if (model.card) model.tryStep = stillToTry(model.card, current);
    model.later = laterLine(view, run.id, rows);
    // The crash points at a patch whose mod was turned off: that leads What to try, and the patch's row says so.
    const hit = (leftOn || []).find((l) => pointsAt(l, ev, rows));
    if (hit) {
        const row = model.patchesLeftOn[apart.indexOf(hit)];
        if (row) row.points = true;
        model.leftOn = { mod: hit.mod, patch: hit.patch, kind: hit.kind, time: hit.time };
        for (const r of rows) if (r.modId && r.modId === hit.patch.id) r.saw.push(`Its mod, ${hit.mod.name}, was ${leftVerb(hit)} at ${clockOf(hit.time)}.`);
        model.tryStep = leftOnLine(run, hit);
        model.card = leftOnCard(run, hit, current);
    }
    return leadWithMaster(model, run.doing, masterCard());
}

// ---------------------------------------------------------------- freezes (lib/freeze-clues)

const FREEZE_SOURCE = { key: 'freeze-checks', label: 'Freeze checks' };

function checksWords(n, of) {
    if (of <= 1) return 'The only check of this freeze';
    return `${n} of ${of} checks of this freeze`;
}

function freezeSaw(s) {
    if (s.role === 'lead') {
        if (s.state === 'blocked') return "Skyrim's main task was waiting inside this mod's code";
        if (s.state === 'running') return "Skyrim's main task was running this mod's code";
        return "Skyrim's main task was in this mod's code";
    }
    if (s.role === 'holder') return "The task Skyrim was waiting on was in this mod's code";
    if (s.role === 'deadlock') return "A task caught in a deadlock was in this mod's code";
    if (s.role === 'busy') return "A task that was busy during the freeze was in this mod's code";
    return "On that path: this mod's code was further down Skyrim's main task";
}

function freezeShows(s, clues, holderNames) {
    const at = `At ${s.seenIn} of ${s.of} ${s.of === 1 ? 'check' : 'checks'}`;
    let t;
    if (s.role === 'lead') {
        t = s.state === 'blocked' ? `${at}, Skyrim's main task was waiting inside this mod's code.`
            : s.state === 'running' ? `${at}, Skyrim's main task was running this mod's code.`
                : `${at}, Skyrim's main task was in this mod's code.`;
        if (holderNames.length) t += ` Windows saw it waiting on a lock held by another task in ${holderNames.join(' and ')}.`;
    } else if (s.role === 'holder') {
        t = `${at}, Windows saw Skyrim's main task waiting on a lock held by a task in this mod's code.`;
    } else if (s.role === 'deadlock') {
        t = `${at}, Windows saw a deadlock, and a task caught in it was in this mod's code.`;
    } else if (s.role === 'busy') {
        t = `${at}, another task that was busy while Skyrim was frozen was in this mod's code.`;
    } else {
        t = `${at}, this mod's code was further down Skyrim's main task, below the code that got stuck.`;
    }
    return `${t} The data doesn't say what caused the freeze.`;
}

function freezeReason(s) {
    if (s.framework && s.role === 'lead') return 'This is a framework that many mods run through, so it stays Possible.';
    switch (s.why) {
    case 'lead-every-check': return "Skyrim's main task was in this mod's code at every check of this freeze. One freeze can't earn more than Likely.";
    case 'lead-some-checks': return s.of < 3
        ? `There ${s.of === 1 ? 'was only 1 check' : `were only ${s.of} checks`} of this freeze—too few for a stronger mark.`
        : `Skyrim's main task was in this mod's code at ${s.seenIn} of ${s.of} checks, not every one.`;
    case 'holds-the-lock': return 'It was on the task Skyrim was waiting on, not the stuck one, so it stays Possible.';
    case 'in-a-deadlock': return "It was on a task caught in a deadlock, not on Skyrim's main task, so it stays Possible.";
    case 'busy-task': return "A busy task isn't proof it was holding Skyrim up, so it stays Possible.";
    case 'rough-reading': return "This was a rough reading of Skyrim's main task, which can include code left over from earlier, so it stays Possible.";
    case 'still-moving': return "Skyrim's main task was still moving on this loading screen, so it stays Possible.";
    default: return "This mod's code was on that path, further down Skyrim's main task. That alone doesn't blame it.";
    }
}

const entryLabel = (e) => (e.mod && e.mod.name ? timeline.cleanModName(e.mod.name) : entryName(e));

// "Wait chain: main thread (blocked) → critical section (owned) → thread (blocked)", from the first check.
const NODE_WORDS = { criticalSection: 'critical section', sendMessage: 'window message', mutex: 'mutex', alpc: 'ALPC port', com: 'COM call', threadWait: 'thread', processWait: 'process', comActivation: 'COM activation', socketIo: 'network', smbIo: 'network file', unknown: 'unknown object' };
function chainLine(chain) {
    if (!chain || !chain.ok || !chain.nodes || !chain.nodes.length) return null;
    const parts = chain.nodes.map((n, i) => (n.type === 'thread' ? `${i ? 'thread' : 'main thread'} (${n.status})` : `${NODE_WORDS[n.type] || n.type} (${n.status})`));
    return `Wait chain: ${parts.join(' → ')}${chain.cycle ? ' (a cycle: a deadlock)' : ''}`;
}

function freezeTechnical(clues, mine) {
    const steps = [];
    for (const e of (clues.mainStack || []).slice(0, 10)) {
        steps.push({ module: e.module, offset: e.offsets[0] || '?', mine: !!mine && entryLabel(e) === mine });
    }
    const out = { error: clues.firstChain ? chainLine(clues.firstChain) : null, windows: null, steps, records: [] };
    return out.error || steps.length ? out : null;
}

function freezeRow(s, clues) {
    const name = s.mod && s.mod.name ? timeline.cleanModName(s.mod.name) : s.module;
    const chain = [];
    for (const e of clues.mainStack || []) {
        if (!inChain(e)) continue;
        const n = entryLabel(e);
        if (!chain.includes(n)) chain.push(n);
        if (chain.length >= 8) break;
    }
    const holderNames = s.role === 'lead' ? [...new Set((clues.firstHolders || []).map((m) => {
        const e = (clues.holderEntries || []).find((x) => same(x.module, m));
        return e ? entryLabel(e) : m;
    }))] : [];
    const notes = [];
    if (s.notFromMod) notes.push('not from a mod');
    else if (!s.mod) notes.push('mod unknown');
    if (s.framework) notes.push(`A framework many mods run through: ${s.framework}`);
    if (s.uncertain) notes.push(s.uncertain);
    return {
        mark: s.mark,
        name,
        modId: s.mod ? s.mod.id : null,
        file: s.module,
        notes,
        saw: [aboutFile(s, freezeSaw(s))],
        same: checksWords(s.seenIn, s.of),
        changed: s.notFromMod || !s.mod ? '—' : changeWords(s.changed),
        changedVer: s.notFromMod || !s.mod ? null : changedVersion(s.changed),
        unchanged: !s.notFromMod && !!s.mod && !(s.changed && s.changed.length),
        sources: [FREEZE_SOURCE],
        popups: {
            [FREEZE_SOURCE.key]: {
                title: `${name}: why ${s.mark}`, name,
                rows: [
                    { label: 'What the records show', text: aboutFile(s, freezeShows(s, clues, holderNames)) },
                    { label: "Mods on Skyrim's main task, innermost first", chain, highlight: name },
                    { label: 'Same finding in', text: checksWords(s.seenIn, s.of) },
                    { label: 'Why this mark', text: aboutFile(s, freezeReason(s)) },
                ],
                technical: freezeTechnical(clues, name),
            },
        },
        place: null,
        framework: !!s.framework,
        notFromMod: !!s.notFromMod,
    };
}

function same(a, b) { return String(a || '').toLowerCase() === String(b || '').toLowerCase(); }

// ---------------------------------------------------------------- Crash Logger's freeze records (crashlogger-records.js)

const RECORD_SOURCE = { key: 'crashlogger', label: "Crash Logger's record" };

function recordsWords(n, of) {
    if (of <= 1) return 'The only Crash Logger record of this freeze';
    return `${n} of ${of} Crash Logger records of this freeze`;
}

function recordSaw(s) {
    return s.role === 'lead' ? "Crash Logger's record shows this mod's code on Skyrim's main task" : "Crash Logger's record shows this mod's code further down Skyrim's main task";
}

function recordShows(s) {
    const where = s.of <= 1 ? "In Crash Logger's record of this freeze" : `In ${s.seenIn} of ${s.of} Crash Logger records of this freeze`;
    const what = s.role !== 'lead' ? "this mod's code was further down Skyrim's main task."
        : s.onTop === s.seenIn ? "Skyrim's main task was in this mod's code."
            : "this mod's code was the first mod's code found on Skyrim's main task.";
    return `${where}, ${what} The record can list code left over from earlier, and it doesn't say what caused the freeze.`;
}

function recordReason(s) {
    if (s.framework && s.role === 'lead') return 'This is a framework that many mods run through, so it stays Possible.';
    // A record's list is found on the stack, never walked (analyse.js: 'rough-reading'), however many records agree.
    if (s.role === 'lead') return "A Crash Logger record can list code left over from earlier, so records alone can't earn more than Possible.";
    return "This mod's code was further down Skyrim's main task. That alone doesn't blame it.";
}

function recordTechnical(records, mine) {
    const steps = (records.mainStack || []).slice(0, 10).map((e) => {
        const step = { module: e.module, offset: e.offsets[0] || '?', mine: !!mine && entryLabel(e) === mine };
        if (e.fn) step.fn = e.fn;
        return step;
    });
    const files = records.files.map((f) => f.file).join(', ');
    return { error: `From ${files}`, windows: null, steps, records: records.context || [] };
}

function recordRow(s, records) {
    const row = freezeRow({ ...s, state: null }, { mainStack: records.mainStack });
    row.saw = [aboutFile(s, recordSaw(s))];
    row.same = recordsWords(s.seenIn, s.of);
    row.sources = [RECORD_SOURCE];
    const chain = row.popups[FREEZE_SOURCE.key].rows[1];
    row.popups = {
        [RECORD_SOURCE.key]: {
            title: `${row.name}: why ${s.mark}`, name: row.name,
            rows: [
                { label: 'What the records show', text: aboutFile(s, recordShows(s)) },
                chain,
                { label: 'Same finding in', text: recordsWords(s.seenIn, s.of) },
                { label: 'Why this mark', text: aboutFile(s, recordReason(s)) },
            ],
            technical: recordTechnical(records, row.name),
        },
    };
    return row;
}

// Our own checks' rows, with the records as another source: a mod both name keeps our check's mark and gains the
// record's link; a mod only a record names gets its own row.
function withRecords(own, records) {
    const rows = own.slice();
    for (const s of (records && records.suspects) || []) {
        const extra = recordRow(s, records);
        const hit = rows.find((r) => same(r.file, extra.file));
        if (!hit) { rows.push(extra); continue; }
        // The row keeps our checks' mark: the record's pop-up must not give its own reason for another one.
        if (hit.mark !== extra.mark) {
            const pop = extra.popups[RECORD_SOURCE.key];
            pop.title = `${hit.name}: why ${hit.mark}`;
            pop.rows = pop.rows.filter((r) => r.label !== 'Why this mark');
        }
        hit.sources = [...hit.sources, RECORD_SOURCE];
        hit.popups = { ...hit.popups, ...extra.popups };
        hit.saw = [...hit.saw, "Crash Logger's record shows it too"];
    }
    return rows.sort((a, b) => MARK_ORDER[a.mark] - MARK_ORDER[b.mark]);
}

// A froze run: when it stopped and for how long, what changed since the last good run, and, when ModRewind was open
// during the freeze and looked at it (lib/freeze-clues), the mods it was stuck in. clues: lib/freeze-clues/analyse.js
// (null when there was no look); reports: other mods' freeze reports for this run (lib/freeze-clues/other-reports.js);
// records: Crash Logger's freeze records, read (lib/freeze-clues/crashlogger-records.js); olderLogger: the player's
// Crash Logger version when it is too old to record a freeze by itself.
function forFreeze({ run, raw, view, current = null, clues = null, reports = [], records = null, olderLogger = null, atCrash = null, atFreeze = null, refused = false, logs = null, windows = [], watched = null }) {
    const stops = ((raw && raw.stops) || []).filter((s) => !s.minimised && !s.loading);
    const stop = stops[stops.length - 1] || null;
    // A frozen game can stop writing: it was frozen at least until it was last seen running.
    const wrote = (raw && (raw.end || raw.lastWrite)) || run.end || run.start;
    const end = raw && raw.seenAliveAt ? Math.max(wrote, raw.seenAliveAt) : wrote;
    let stoppedAt = null;
    let stuckMs = null;
    if (stop) {
        stoppedAt = stop.at; // already the last move: sinceMovedMs is how long ago that was when the line was written
        stuckMs = Math.max(0, end - stoppedAt);
    }
    const model = {
        kind: 'freeze', runId: run.id, result: run.result, label: run.label, dot: run.dot, start: run.start, end, doing: run.doing, busy: run.busy || null, slowItems: run.slowItems || [],
        stoppedAt, stuckMs,
        changes: changesSinceGood(view, run.id),
        canUndo: !!(view && view.lastGoodRunId),
        undoCount: current ? current.undoCount : null,
        looked: !!((clues && clues.checks) || records),
        refused: !!refused,
        checks: clues ? clues.checks : 0,
        deadlock: !!(clues && clues.cycles),
        rows: [], more: [], noClearCause: true, tryStep: null, card: null,
        reports: (reports || []).map((r) => ({ source: r.source, name: r.name, file: r.file, time: r.time })),
        running: runningRow(atCrash, null),
        // For Ask your AI only: as the game was last seen, else as it stood when the freeze was looked at.
        pcReadings: pcReadings(atCrash) || pcReadings(atFreeze),
        pcRecords: windows.map((w) => ({ kind: w.kind, time: w.time, ...(w.kind === 'hardware-error' ? { corrected: w.level === 3 } : {}) })),
        // windows: Windows' records near the freeze.
        other: [...masterRows(logs), graphicsRow(windows, 'freeze'), ...logRows(logs)].filter(Boolean),
        loggerHint: olderLogger && !(reports || []).some((r) => r.source === 'crashlogger')
            ? `Crash Logger 1.28.0 or newer can record a freeze by itself. You have ${olderLogger}.` : null,
    };
    model.notWatched = notWatchedNote({ watched, running: model.running, freeze: true, looked: model.looked || model.refused });
    if (!model.looked) return model;
    const looked = clues && clues.checks;
    const rows = withRecords(looked ? clues.suspects.map((s) => freezeRow(s, clues)) : [], records);
    model.noClearCause = !rows.some((r) => r.mark !== 'Possible');
    if (model.noClearCause) {
        model.more = rows;
    } else {
        const firm = rows.filter((r) => r.mark !== 'Possible');
        const room = Math.max(0, SHOW_ROWS - firm.length);
        const possible = rows.filter((r) => r.mark === 'Possible');
        model.rows = [...firm, ...possible.slice(0, room)];
        model.more = possible.slice(room);
    }
    model.tryStep = tryStep(run, rows, []);
    model.card = cardFor(run, rows, [], current);
    if (model.card) model.tryStep = stillToTry(model.card, current);
    model.technical = looked ? freezeTechnical(clues, null) : recordTechnical(records, null);
    return model;
}

module.exports = { notWatchedNote, runningRow, sizeWords, forCrash, forFreeze, errorLine, placeWords, changeWords, changesSinceGood, sourcesNote, cardFor, needsOf, laterLine, summaryText, changedVersion };
