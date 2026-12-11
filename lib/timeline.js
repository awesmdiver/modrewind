'use strict';
// Merges the change history and the runs into what Screen 1 shows. Pure: no files, no Bridge, no clock.
//
//   * Runs are headers, newest first. Under each run sit the changes made before it (after the run before it started),
//     newest first. Changes made after the newest run started sit under a "Not played yet" header at the top.
//   * Each run is linked to the mod state in effect when it started: the newest change before its start time
//     (stateSeq) and the profile active then (profileId / profileName).
//   * A profile switch is its own row. Changes that came together (a batch) fold into one row once there are
//     FOLD_AT or more of them. "Changed while ModRewind wasn't watching" rows say so.
//   * Markers (recordingStarted, watchStarted) are not changes and are not shown.
//   * An undo (lib/undo) is a header too, at the time it started. The changes it made are not shown as rows (the
//     header says what it did); the changes a finished undo undid say "Undone", with the original change. Vortex's
//     plugin sorting after the undo's deploy (it can land a little after the undo ends) counts as the undo's too.
//   * One row per real change: Vortex's steps for one mod made close together
//     (each within CHAIN_GAP_MS of the one before) fold into one row, with the raw steps kept inside it (.steps):
//       turned off? + removed + installed + turned on?  -> Updated (newer version), Rolled back (older) or Reinstalled
//       turned off? + updated + turned on?               -> Updated or Rolled back
//       installed + turned on                            -> Installed "· turned on"
//       turned off + removed                             -> Removed
//     Anything else stays as it was, one row per step.
//   * Plugin moves close together (each within SORT_GAP_MS of the one before) fold into one quiet "Sorted" row.
//   * A mod added to or taken out of a collection (Vortex housekeeping: it can't affect the game) folds, per group,
//     into one "Collection changed" row at the newest of them, with each change kept inside it (.steps) and its own
//     Undo there; the folded row has none. Never a crash suspect (isCollectionRow).

const { unchangedRuleSeqs } = require('./rule-key');
const runStage = require('./run-stage');
const stutters = require('./stutters');

const FOLD_AT = 5;
// 5 minutes: a real Vortex rollback (off, remove, install, on) took up to 4 minutes between its first and last step.
const CHAIN_GAP_MS = 5 * 60 * 1000;
const SORT_GAP_MS = 60 * 1000;
// Vortex re-sorts plugins after a deploy; it can land after the undo has noted its end.
const SORT_AFTER_DEPLOY_MS = 3 * 60 * 1000;

const KIND_WORDS = {
    installed: 'Installed',
    removed: 'Removed',
    updated: 'Updated',
    reinstalled: 'Reinstalled',
    enabled: 'Enabled',
    disabled: 'Disabled',
    ruleAdded: 'Rule added',
    ruleRemoved: 'Rule removed',
    addedToCollection: 'Changed',
    removedFromCollection: 'Changed',
    collectionChanged: 'Changed',
    pluginEnabled: 'Plugin enabled',
    pluginDisabled: 'Plugin disabled',
    loadOrderMoved: 'Moved',
    profileSwitched: 'Switched profile',
    gap: 'Not recorded',
    rolledBack: 'Rolled back',
    sorted: 'Sorted',
};
// Each row's dot (Option B: a grey pill with a coloured dot and the word). Rows not listed have no dot.
const KIND_DOTS = { installed: 'g', updated: 'b', rolledBack: 'a', reinstalled: 'b', removed: 'r', enabled: 'g', disabled: 'n' };
// What the filters go by: 'version' (updates and rollbacks), 'mod' (other changes to a mod), 'move' (plugin moves).
const KIND_CATS = { updated: 'version', rolledBack: 'version', reinstalled: 'version', installed: 'mod', removed: 'mod', enabled: 'mod', disabled: 'mod', addedToCollection: 'mod', removedFromCollection: 'mod', collectionChanged: 'mod', loadOrderMoved: 'move', sorted: 'move' };

// ModRewind's own game plugin. Its zip is ModRewind_<version>.zip, and Vortex makes a mod from a plain zip under the
// zip's name, so each version is a mod of its own there, with no version of its own. In the history it is always
// "ModRewind Game Plugin", its version is read from the name, and swapping one zip for the next folds into one row
// (FOLD_KEY joins the different mod ids).
// Before the rename (2026-12-03) the app was ModMender and the zip ModMender_<version>.zip (ModMender-Game-Plugin.zip
// before 1.0.1). History is history: rows about that plugin keep its old name and fold among themselves only.
const OUR_PLUGINS = [
    { re: /^ModRewind_(\d[0-9A-Za-z.]*)(?:\.zip)?$/i, name: 'ModRewind Game Plugin', key: 'modrewind-game-plugin' },
    { re: /^ModMender(?:_(\d[0-9A-Za-z.]*)|-Game-Plugin)(?:\.zip)?$/i, name: 'ModMender Game Plugin', key: 'modmender-game-plugin' },
];
function ourPlugin(name) {
    const s = String(name || '');
    for (const p of OUR_PLUGINS) {
        const m = s.match(p.re);
        if (m) return { version: m[1] || null, legacy: !m[1], name: p.name, key: p.key };
    }
    return null;
}
function ourPluginOf(e) {
    return ourPlugin(e.modId) || ourPlugin(e.modName) || ourPlugin(e.after && e.after.archiveName) || ourPlugin(e.before && e.before.archiveName);
}

// The mod's name, not its archive's: Vortex names a mod installed from a plain zip after the zip
// ("ModRewind_1.0.1.zip"). The extension goes, a Nexus file suffix goes ("-18330-1-2-1639501058"), and a name
// with no spaces gets its dashes and underscores back as spaces ("Some_Mod" is "Some Mod").
function cleanModName(name) {
    const s = String(name || '');
    const ours = ourPlugin(s);
    if (ours) return ours.name;
    if (!/\.(zip|7z|rar)$/i.test(s)) return s;
    let n = s.replace(/\.(zip|7z|rar)$/i, '').replace(/-\d+(?:-[0-9A-Za-z]+)*-\d{9,10}$/, '');
    if (!/\s/.test(n)) n = n.replace(/[-_]+/g, ' ');
    return n.trim() || s;
}

// Which of two version strings is newer: -1 (a older), 0 (the same), 1 (a newer), or null when either is missing.
// A leading "v" is dropped; the rest is read as numbers and words in order ("V3.6.1" < "4.0.0", "1.10" > "1.9",
// "1.0b" > "1.0a"); numbers compare as numbers, words alphabetically; a word after the common part (alpha, beta, rc)
// counts as older than nothing ("1.0-beta" < "1.0"), a number after it as newer ("1.0.1" > "1.0").
function compareVersions(a, b) {
    if (a === null || a === undefined || b === null || b === undefined || a === '' || b === '') return null;
    const tok = (v) => String(v).trim().toLowerCase().replace(/^v(?=\d)/, '').match(/\d+|[a-z]+/g) || [];
    const x = tok(a);
    const y = tok(b);
    if (!x.length || !y.length) return String(a) === String(b) ? 0 : null;
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const p = x[i];
        const q = y[i];
        if (p === undefined) return /^\d/.test(q) ? -1 : 1;
        if (q === undefined) return /^\d/.test(p) ? 1 : -1;
        const pn = /^\d+$/.test(p);
        const qn = /^\d+$/.test(q);
        if (pn && qn) { const d = Number(p) - Number(q); if (d) return d < 0 ? -1 : 1; continue; }
        if (pn !== qn) return pn ? 1 : -1;
        if (p !== q) return p < q ? -1 : 1;
    }
    return 0;
}
const MARKERS = new Set(['recordingStarted', 'watchStarted']);
const RULE_WORDS = { after: 'load after', before: 'load before', requires: 'requires', conflicts: 'conflicts with', recommends: 'recommends', provides: 'provides' };
const NOT_WATCHING = "Changed while ModRewind wasn't watching";

const times = new WeakMap(); // entry -> its time: the history is the same objects from one refresh to the next
const t = (e) => {
    if (!e) return null;
    let v = times.get(e);
    if (v === undefined) { const p = Date.parse(e.time); v = Number.isFinite(p) ? p : null; times.set(e, v); }
    return v;
};

function modNames(entries, picture) {
    const names = new Map();
    if (picture && picture.mods) for (const [id, m] of Object.entries(picture.mods)) if (m && m.name) names.set(id, cleanModName(m.name));
    for (const e of entries) if (e.modId && e.modName) names.set(e.modId, cleanModName(e.modName));
    return names;
}

function ruleTarget(rule, names) {
    const ref = (rule && rule.reference) || {};
    return (ref.id && names.get(ref.id)) || ref.logicalFileName || ref.fileExpression || ref.id || 'another mod';
}

function ruleDetail(rule, names) {
    if (!rule || typeof rule !== 'object') return '';
    return `${RULE_WORDS[rule.type] || rule.type || 'rule'} ${ruleTarget(rule, names)}`;
}

// A collection is a mod of Vortex type 'collection', and its rules are its member list (USING-THE-BRIDGE.md). Neither
// the history entries nor the starting picture carry the mod type, so it is read from the mod id Vortex gives every
// collection: "vortex_collection_<id>" for one the player made, "collection_<slug>_<revision>_<date>" (or
// "collection_<n>") for one installed from Nexus. A plain mod's id comes from its archive's name and never starts so.
const isCollectionId = (id) => /^(?:vortex_)?collection_/i.test(String(id || ''));

const COLLECTION_KINDS = new Set(['addedToCollection', 'removedFromCollection']);
// A history row for a mod added to or taken out of a collection, or the folded row holding them.
const isCollectionRow = (r) => !!r && (COLLECTION_KINDS.has(r.kind) || r.fold === 'collection');
// A history entry that becomes such a row: a rule added to or taken off a collection's own mod.
const isCollectionEntry = (e) => !!e && (e.kind === 'ruleAdded' || e.kind === 'ruleRemoved') && isCollectionId(e.modId);

function describe(e, names) {
    const plugin = ['installed', 'removed', 'updated', 'reinstalled', 'enabled', 'disabled'].includes(e.kind) ? ourPluginOf(e) : null;
    let b = e.before || {};
    let a = e.after || {};
    if (plugin && plugin.version) { // no version from Vortex: the one in the zip's name
        if (e.kind === 'removed' && !b.version) b = { ...b, version: plugin.version };
        if (e.kind !== 'removed' && !a.version) a = { ...a, version: plugin.version };
    }
    let name = cleanModName(e.modName) || (e.modId && names.get(e.modId)) || e.modId || '';
    let detail = '';
    let ver = null;
    let kind = e.kind;
    switch (e.kind) {
    case 'installed': detail = a.version || ''; ver = a.version ? { to: a.version } : null; break;
    case 'removed': detail = b.version || ''; ver = b.version ? { from: b.version } : null; break;
    case 'updated':
        detail = b.version && a.version && b.version !== a.version ? `${b.version} → ${a.version}` : (a.version || '');
        if (b.version && a.version && b.version !== a.version) {
            ver = { from: b.version, to: a.version };
            if (compareVersions(a.version, b.version) === -1) kind = 'rolledBack';
        } else if (a.version) ver = { to: a.version };
        break;
    case 'reinstalled': detail = a.version || ''; ver = a.version ? { to: a.version } : null; break;
    case 'ruleAdded': case 'ruleRemoved': {
        const rule = e.kind === 'ruleAdded' ? e.after : e.before;
        if (isCollectionId(e.modId) && rule && typeof rule === 'object') { // a member added to or taken out of a collection: the row is about the member
            const collection = name || e.modId;
            name = ruleTarget(rule, names);
            kind = e.kind === 'ruleAdded' ? 'addedToCollection' : 'removedFromCollection';
            detail = `${kind === 'addedToCollection' ? 'Added to' : 'Removed from'} ${collection}`;
        } else {
            detail = ruleDetail(rule, names);
        }
        break;
    }
    case 'pluginEnabled': case 'pluginDisabled': name = e.plugin || e.pluginId || name; break;
    case 'loadOrderMoved':
        name = e.plugin || e.pluginId || name;
        detail = a.after ? `after ${a.after}` : 'to the top';
        break;
    case 'profileSwitched':
        name = `${b.profileName || b.profileId || '?'} → ${a.profileName || a.profileId || '?'}`;
        break;
    case 'gap': {
        const lost = e.lostEntries ?? (e.after && e.after.lostEntries) ?? (e.before && e.before.lostEntries);
        name = lost ? `${lost} changes` : 'Some changes';
        detail = 'lost while recording';
        break;
    }
    default: break;
    }
    if (e.whileNotWatching) detail = detail ? `${detail} · ${NOT_WATCHING}` : NOT_WATCHING;
    const extra = plugin ? { foldKey: plugin.key, legacyPlugin: plugin.legacy } : {};
    return {
        ...extra,
        type: e.kind === 'profileSwitched' ? 'profile' : (e.kind === 'gap' ? 'gap' : 'change'),
        seq: e.seq,
        time: e.time,
        kind,
        what: KIND_WORDS[kind] || kind,
        dot: KIND_DOTS[kind] || null,
        cat: KIND_CATS[kind] || 'other',
        name,
        detail,
        ver,
        modId: e.modId || null,
        plugin: e.plugin || null,
        batch: e.batch || null,
        whileNotWatching: !!e.whileNotWatching,
        undoable: e.kind !== 'gap',
    };
}

function batchLabel(batchId, rows) {
    if (/^collection-/.test(batchId)) return 'from a collection update';
    if (/^startup-/.test(batchId) || rows.every((r) => r.whileNotWatching)) return NOT_WATCHING[0].toLowerCase() + NOT_WATCHING.slice(1); // "changed while ModRewind ...": the name keeps its capitals
    return ''; // a plain batch needs no label: the count says it (director, 2026-12-04: "don't need the 'in one go'")
}

// What a folded batch holds, in its row's bold words: "N rules changed" (only rules), "N plugins" (only plugin files
// turned on or off or moved), "N mods" (only changes to mods), "N changes" (a mix).
const RULE_KINDS = new Set(['ruleAdded', 'ruleRemoved']);
const PLUGIN_KINDS = new Set(['pluginEnabled', 'pluginDisabled', 'loadOrderMoved']);
function batchCountText(rows) {
    const n = rows.length;
    const plural = (one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
    const rules = rows.filter((r) => RULE_KINDS.has(r.kind)).length;
    const plugins = rows.filter((r) => PLUGIN_KINDS.has(r.kind)).length;
    if (rules === n) {
        const added = rows.filter((r) => r.kind === 'ruleAdded').length;
        if (added === n) return plural('rule added', 'rules added');
        if (added === 0) return plural('rule removed', 'rules removed');
        return plural('rule changed', 'rules changed');
    }
    if (plugins === n) return plural('plugin', 'plugins');
    if (rules === 0 && plugins === 0) return plural('mod', 'mods');
    return plural('change', 'changes');
}

// rows: newest first. Folds every batch with FOLD_AT or more rows into one group row, at the place of its newest row.
function foldBatches(rows) {
    const counts = new Map();
    for (const r of rows) if (r.batch && r.type === 'change') counts.set(r.batch, (counts.get(r.batch) || 0) + 1);
    const out = [];
    const groups = new Map();
    for (const r of rows) {
        if (r.batch && r.type === 'change' && counts.get(r.batch) >= FOLD_AT) {
            let g = groups.get(r.batch);
            if (!g) {
                g = { type: 'batch', id: r.batch, time: r.time, rows: [] };
                groups.set(r.batch, g);
                out.push(g);
            }
            g.rows.push(r);
        } else {
            out.push(r);
        }
    }
    for (const g of groups.values()) {
        const kinds = new Set(g.rows.map((r) => r.kind));
        g.what = kinds.size === 1 ? g.rows[0].what : 'Changed';
        g.count = g.rows.length;
        g.countText = batchCountText(g.rows);
        g.label = batchLabel(g.id, g.rows);
        g.undoable = g.rows.some((r) => r.undoable);
    }
    return out;
}

// rows: one group, newest first (after foldBatches). Rule changes made together, 2 or more, fold into one group row
// with the same look as a folded batch: the same batch, or, with no batch id (Vortex saved each rule on its own),
// each within CHAIN_GAP_MS of the one next to it. Only rule rows next to each other fold; another row between them
// ends the group. The group's Undo goes by its rows' numbers (.seqs), each rule keeps its own Undo inside.
const isRuleRow = (r) => r.type === 'change' && RULE_KINDS.has(r.kind) && !r.fold;
function foldRules(rows) {
    const out = [];
    let run = [];
    const flush = () => {
        if (run.length >= 2) {
            const oldest = run[run.length - 1];
            const whats = new Set(run.map((r) => r.what));
            out.push({
                type: 'batch', fold: 'rules', id: oldest.batch || `rules-${oldest.seq}`, // the oldest one's number: stays the same when a newer one joins
                time: run[0].time, rows: run, count: run.length,
                what: whats.size === 1 ? run[0].what : 'Changed',
                countText: batchCountText(run),
                label: batchLabel(oldest.batch || '', run),
                seqs: run.filter((r) => r.undoable).map((r) => r.seq),
                undoable: run.some((r) => r.undoable),
            });
        } else out.push(...run);
        run = [];
    };
    const together = (a, b) => (a.batch || b.batch ? a.batch === b.batch
        : ms(a) !== null && ms(b) !== null && Math.abs(ms(a) - ms(b)) <= CHAIN_GAP_MS);
    for (const r of rows) {
        if (!isRuleRow(r)) { flush(); out.push(r); continue; }
        if (run.length && !together(run[run.length - 1], r)) flush();
        run.push(r);
    }
    flush();
    return out;
}

// rows: one group, newest first (after foldBatches). Every collection row in it, and every folded batch made only of
// them, becomes one "Collection changed" row at the place of the newest. Even a single one folds (the same look always).
function foldCollections(rows) {
    const isOne = (r) => r.type === 'change' && COLLECTION_KINDS.has(r.kind);
    const isAll = (r) => r.type === 'batch' && r.rows.length && r.rows.every(isOne);
    if (!rows.some((r) => isOne(r) || isAll(r))) return rows;
    const list = [];
    const out = [];
    let fold = null;
    for (const r of rows) {
        if (!isOne(r) && !isAll(r)) { out.push(r); continue; }
        if (!fold) { fold = {}; out.push(fold); }
        list.push(...(r.type === 'batch' ? r.rows : [r]));
    }
    const newest = list[0];
    const n = list.length;
    Object.assign(fold, {
        type: 'change', fold: 'collection', kind: 'collectionChanged', what: KIND_WORDS.collectionChanged, dot: null, cat: 'mod',
        name: 'Collection changed', detail: n === 1 ? '1 mod' : `${n} mods`, count: n,
        seq: newest.seq, seqs: list.map((r) => r.seq), time: newest.time,
        openKey: `c${list[n - 1].seq}`, // the oldest one's number: stays the same when a newer one joins
        modId: null, plugin: null, batch: null, whileNotWatching: false, undoable: false,
        steps: list,
    });
    return out;
}

const ms = (r) => { const v = Date.parse(r.time); return Number.isFinite(v) ? v : null; };
const versionText = (v) => (!v ? '' : v.from && v.to ? `${v.from} → ${v.to}` : (v.to || v.from || ''));

// One folded row from a chain of one mod's steps (oldest first). shape: 'swap' | 'install' | 'remove'.
function chainRow(steps, shape, on) {
    const newest = steps[steps.length - 1];
    let kind = shape === 'install' ? 'installed' : shape === 'remove' ? 'removed' : 'reinstalled';
    let ver = null;
    if (shape === 'swap') {
        const swap = steps.find((r) => ['updated', 'rolledBack', 'reinstalled'].includes(r.kind));
        const gone = steps.find((r) => r.kind === 'removed');
        const came = steps.find((r) => r.kind === 'installed');
        const from = swap ? (swap.ver && swap.ver.from) || null : (gone && gone.ver && gone.ver.from) || null;
        const to = swap ? (swap.ver && swap.ver.to) || null : (came && came.ver && came.ver.to) || null;
        const order = compareVersions(to, from);
        if (swap && swap.kind !== 'reinstalled' && order === null) kind = swap.kind; // the Bridge already said which
        else if (order === 1) kind = 'updated';
        else if (order === null && to && gone && gone.legacyPlugin && came && !came.legacyPlugin) kind = 'updated'; // ModMender-Game-Plugin.zip is older than every ModMender_<version>.zip
        else if (order === -1) kind = 'rolledBack';
        // the same version, or one side unknown: Reinstalled (it can't honestly say newer or older)
        ver = from && to && from !== to ? { from, to } : (to || from ? { to: to || from } : null);
    } else if (shape === 'install') {
        ver = steps[0].ver;
    } else {
        ver = steps.find((r) => r.kind === 'removed').ver;
    }
    const turnedOn = shape !== 'remove' && on;
    return {
        type: 'change',
        fold: 'chain',
        seq: newest.seq,
        seqs: steps.map((r) => r.seq),
        time: newest.time,
        kind,
        what: KIND_WORDS[kind],
        dot: KIND_DOTS[kind],
        cat: KIND_CATS[kind],
        name: newest.name,
        ver,
        turnedOn,
        detail: [versionText(ver), turnedOn ? 'enabled' : ''].filter(Boolean).join(' · '),
        modId: shape === 'swap' ? (steps.find((r) => r.kind === 'installed') || newest).modId : newest.modId, // our plugin: the new zip's mod
        plugin: null,
        batch: null,
        whileNotWatching: steps.some((r) => r.whileNotWatching),
        undoable: true,
        steps: steps.slice().reverse(),
    };
}

// rows: one bucket, oldest first. skip(row): rows that must stay as they are (in a folded batch, already undone).
function foldChains(rows, skip = () => false) {
    const byMod = new Map();
    rows.forEach((r, i) => {
        if (r.type !== 'change' || !r.modId || skip(r) || !['disabled', 'removed', 'installed', 'enabled', 'updated', 'rolledBack', 'reinstalled'].includes(r.kind)) return;
        const key = r.foldKey || r.modId; // our plugin: one chain across its zips' mod ids
        if (!byMod.has(key)) byMod.set(key, []);
        byMod.get(key).push(i);
    });
    const taken = new Map(); // index of a chain's newest step -> its folded row
    const gone = new Set();  // indexes folded into a row placed elsewhere
    for (const list of byMod.values()) {
        let i = 0;
        while (i < list.length) {
            let j = i;
            const at = (k) => rows[list[k]];
            const next = (kinds) => {
                if (j >= list.length || !kinds.includes(at(j).kind)) return false;
                if (j > i) { const a = ms(at(j - 1)); const b = ms(at(j)); if (a === null || b === null || b - a > CHAIN_GAP_MS) return false; }
                j += 1;
                return true;
            };
            const off = next(['disabled']);
            let shape = null;
            const mark = j;
            if (next(['removed'])) {
                if (next(['installed'])) shape = 'swap';
                else if (off) shape = 'remove';
                else j = mark;
            } else if (next(['updated', 'rolledBack', 'reinstalled'])) {
                shape = 'swap';
            } else if (!off && next(['installed'])) {
                shape = 'install';
            }
            const on = shape === 'swap' || shape === 'install' ? next(['enabled']) : false;
            if (shape === 'install' && at(i).foldKey) {
                // our plugin, the new zip in first and the old one out after: an update too
                const back = j;
                next(['disabled']);
                if (next(['removed']) && at(j - 1).modId !== at(i).modId) shape = 'swap';
                else j = back;
            }
            if (!shape || j - i < 2) { i += 1; continue; }
            const steps = list.slice(i, j).map((k) => rows[k]);
            taken.set(list[j - 1], chainRow(steps, shape, on));
            for (let k = i; k < j - 1; k++) gone.add(list[k]);
            i = j;
        }
    }
    if (!taken.size) return rows;
    const out = [];
    rows.forEach((r, i) => { if (taken.has(i)) out.push(taken.get(i)); else if (!gone.has(i)) out.push(r); });
    return out;
}

// rows: one bucket, oldest first. Two or more plugin moves close together become one quiet "Sorted" row, placed at the
// newest move; a single move stays a "Moved" row.
function foldSorting(rows) {
    const out = [];
    let run = [];
    const flush = () => {
        if (run.length >= 2) {
            const newest = run[run.length - 1];
            out.push({
                type: 'sorted', fold: 'sorted', kind: 'sorted', what: KIND_WORDS.sorted, dot: null, cat: 'move',
                seq: newest.seq, seqs: run.map((r) => r.seq), time: newest.time, count: run.length,
                name: `${run.length} plugins reordered`,
                detail: run.slice().reverse().map((r) => r.name).join(', '),
                undoable: run.some((r) => r.undoable), steps: run.slice().reverse(),
            });
        } else out.push(...run);
        run = [];
    };
    const close = (a, b) => ms(a) !== null && ms(b) !== null && ms(b) - ms(a) <= SORT_GAP_MS;
    for (const r of rows) {
        const last = run[run.length - 1];
        if (r.type !== 'change' || r.kind !== 'loadOrderMoved' || r.undone) {
            // A row between moves of the same burst stays before the Sorted row; a later row ends the burst first.
            if (last && !close(last, r)) flush();
            out.push(r);
            continue;
        }
        if (last && !close(last, r)) flush();
        run.push(r);
    }
    flush();
    return out;
}

// See why's Turn off (lib/turn-off.js): the mods it turned off, and the plugin changes Vortex made in its deploy (the
// plugin on/off and the re-sort, which can land a little after it noted its end), are its own.
const DEPLOY_SIDE_KINDS = new Set(['loadOrderMoved', 'pluginEnabled', 'pluginDisabled']);
// A Turn off's stretches of the history: its own run, and each Finish or Retry deploy after it (`more`).
const turnOffSpans = (o) => [o, ...(o.more || [])];
// A stretch still open (running now) takes all that follows. A closed one takes up to `endSeq`, and what Vortex made
// by `endBy` but was read only later (lib/undo/spans.js). One ModRewind never saw the end of has only `endBy`.
function insideSpan(e, s) {
    if (!Number.isInteger(s.fromSeq) || e.seq <= s.fromSeq) return false;
    const numbered = Number.isInteger(s.endSeq);
    if (numbered && e.seq <= s.endSeq) return true;
    if (!Number.isFinite(s.endBy)) return !numbered;
    const at = t(e);
    return at !== null && at <= s.endBy;
}
function belongsToTurnOff(e, o) {
    if (!o) return false;
    const own = o.action === 'on' ? 'enabled' : 'disabled'; // a Turn back on (See why's "patch left on"): the same, turned around
    return turnOffSpans(o).some((s) => {
        if (!Number.isInteger(s.fromSeq) || e.seq <= s.fromSeq) return false;
        if (insideSpan(e, s)) return DEPLOY_SIDE_KINDS.has(e.kind) || (e.kind === own && (o.mods || []).some((m) => m.id === e.modId));
        // Only Vortex's re-sort is taken after the end (as for an undo): a plugin switched on or off then is the player's.
        const at = t(e);
        return e.kind === 'loadOrderMoved' && at !== null && Number.isFinite(s.finishedAt) && at <= s.finishedAt + SORT_AFTER_DEPLOY_MS;
    });
}

// rows: one bucket, oldest first. Each Turn off's rows become one "Turned off" row, at its newest row.
function foldTurnOffs(rows, turnOffs) {
    const groups = new Map();
    rows.forEach((r) => { if (r.turnOff) { if (!groups.has(r.turnOff)) groups.set(r.turnOff, []); groups.get(r.turnOff).push(r); } });
    if (!groups.size) return rows;
    const out = [];
    for (const r of rows) {
        if (!r.turnOff) { out.push(r); continue; }
        const list = groups.get(r.turnOff);
        if (r !== list[list.length - 1]) continue;
        const o = turnOffs.find((x) => x.id === r.turnOff) || {};
        const kind = o.action === 'on' ? 'enabled' : 'disabled';
        const offs = list.filter((x) => x.kind === kind);
        const first = offs[0] || list[0];
        const others = Math.max(0, offs.length - 1);
        const undoneAll = offs.length > 0 && offs.every((x) => x.undone);
        out.push({
            type: 'change', fold: 'turnOff', turnOffId: o.id || r.turnOff, kind,
            what: undoneAll ? 'Undone' : KIND_WORDS[kind], dot: undoneAll ? null : KIND_DOTS[kind], cat: 'mod',
            // A later deploy's own rows can sit apart from the switches: they still name the mod, not a plugin.
            name: !offs.length && o.mods && o.mods.length ? o.mods[0].name : others ? `${first.name} and ${others} ${others === 1 ? 'mod' : 'mods'}` : first.name,
            detail: offs.map((x) => x.name).join(', '),
            fromCrash: o.crashTime || null,
            seq: r.seq, seqs: list.map((x) => x.seq), time: r.time,
            modId: first.modId || null, plugin: null, batch: null, whileNotWatching: false,
            undoable: !undoneAll, undone: undoneAll || undefined,
            steps: list.slice().reverse(),
        });
    }
    return out;
}

// Which state and profile were in effect when a run started.
function stateAt(startMs, entries, picture) {
    let stateSeq = null;
    let profileId = null;
    let profileName = null;
    for (const e of entries) {
        const at = t(e);
        if (at === null || at > startMs) continue;
        if (!MARKERS.has(e.kind) && e.kind !== 'gap') stateSeq = e.seq;
        if (e.kind === 'profileSwitched' && e.after) {
            profileId = e.after.profileId || profileId;
            profileName = e.after.profileName || profileName;
        } else if (!profileId && e.profileId && !['enabled', 'disabled'].includes(e.kind)) {
            // the first entries carry the active profile; enable/disable entries name the profile they changed
            profileId = e.profileId;
            profileName = e.profileName || null;
        }
    }
    if (!profileId && picture && picture.activeProfileId) {
        profileId = picture.activeProfileId;
        profileName = (picture.profiles && picture.profiles[profileId] && picture.profiles[profileId].name) || null;
    }
    return { stateSeq, profileId, profileName };
}

function originalChange(row) {
    if (row.kind === 'updated' && row.detail) return `Original change: ${row.detail}`;
    return `Original change: ${row.what.toLowerCase()}${row.detail ? ` ${row.detail}` : ''}`;
}

const plural = (n) => `${n} change${n === 1 ? '' : 's'}`;

// An undo's header (lib/undo/index.js records()).
function undoHeader(u) {
    const base = { type: 'undo', id: u.id, state: u.state, time: u.startedAt, end: u.finishedAt, done: u.done, total: u.total, left: u.left || [], link: u.link || null, kind: u.kind };
    if (u.state === 'done') {
        return { ...base, label: `${plural(u.total)} undone`, dot: 'n', line: u.kind === 'toGood' ? 'Back to your last good run. Start Skyrim to check how it runs.' : 'Start Skyrim to check how it runs.' };
    }
    if (u.state === 'running' || u.state === 'fetching') return { ...base, label: `Undoing ${plural(u.total)}`, dot: 'n', line: `${u.done} of ${u.total} done` };
    return { ...base, label: 'Undo stopped', dot: 'r', line: `${u.done} of ${u.total} changes undone`, reason: u.line || '', canFinish: true };
}

// runs: oldest first, each with .judgement (lib/run-result.js). marks: { runId: { mark, note } }. undos: lib/undo records.
// turnOffs: lib/turn-off.js records (See why's Turn off). Their changes stay in the history as one row.
// stutterBusy: { run id: lib/pc-watch.js store }, the busy programs saved for each run's stutters (lib/stutters.js).
function build({ entries = [], picture = null, runs = [], marks = {}, undos = [], turnOffs = [], stutterBusy = {} }) {
    const sorted = entries.filter((e) => e && Number.isInteger(e.seq)).sort((a, b) => a.seq - b.seq);
    const names = modNames(sorted, picture);
    const turnOffOf = (e) => turnOffs.find((o) => belongsToTurnOff(e, o)) || null;
    // An undo has one stretch for each go at it (`spans`): what the player changed between two of them stays theirs.
    const hidden = (e) => undos.some((u) => (u.spans || [u]).some((s) => {
        if (!Number.isInteger(s.fromSeq) || e.seq <= s.fromSeq) return false;
        if (insideSpan(e, s)) return true;
        // Vortex's re-sort after the undo's deploy, landing just after the undo noted its end: the undo's too.
        const at = t(e);
        return e.kind === 'loadOrderMoved' && at !== null && Number.isFinite(s.finishedAt) && at <= s.finishedAt + SORT_AFTER_DEPLOY_MS;
    }));
    const undone = new Set(undos.filter((u) => u.state === 'done').flatMap((u) => u.undone || []));
    // Rules Vortex only re-saved in a batch (lib/rule-key.js) are not changes: no row, no count, no Undo.
    const unchanged = unchangedRuleSeqs(sorted);
    const changes = sorted.filter((e) => !MARKERS.has(e.kind) && !hidden(e) && !unchanged.has(e.seq));

    // Headers, oldest first: runs at their start, undos at the time they started.
    const ordered = runs.slice().sort((a, b) => a.start - b.start);
    const heads = [...ordered.map((r) => ({ run: r, at: r.start })), ...undos.map((u) => ({ undo: u, at: u.startedAt }))].sort((a, b) => a.at - b.at);
    const buckets = heads.map(() => []);
    const pending = [];
    for (const e of changes) {
        const at = t(e);
        // the first header after this change
        let i = heads.findIndex((h) => at !== null && h.at > at);
        if (at === null) i = -1;
        if (i === -1) pending.push(e); else buckets[i].push(e);
    }

    // Batches big enough to fold (a collection update) keep their own fold; chains and sorting fold the rest.
    const batchSize = new Map();
    for (const e of changes) if (e.batch) batchSize.set(e.batch, (batchSize.get(e.batch) || 0) + 1);
    const shape = (list) => {
        let rows = list.map((e) => {
            const row = describe(e, names);
            if (undone.has(e.seq)) Object.assign(row, { what: 'Undone', detail: originalChange(row), undoable: false, undone: true, dot: null, ver: null });
            const off = turnOffOf(e);
            if (off) row.turnOff = off.id;
            return row;
        });
        rows = foldTurnOffs(rows, turnOffs);
        const chained = foldChains(rows, (r) => r.undone || r.fold === 'turnOff' || (r.batch && batchSize.get(r.batch) >= FOLD_AT));
        return foldCollections(foldRules(foldBatches(foldSorting(chained).reverse())));
    };
    const viewRuns = heads.map((h, i) => {
        if (h.undo) return { ...undoHeader(h.undo), rows: shape(buckets[i]) };
        const r = h.run;
        const j = r.judgement || {};
        const m = marks[r.id] || {};
        return {
            id: r.id,
            result: j.result || 'unknown',
            label: j.label || 'Result unknown',
            dot: j.dot || 'n',
            why: j.why || '',
            start: r.start,
            end: r.end,
            doing: r.doing,
            ...(r.lastSave ? { lastSave: r.lastSave } : {}),
            busy: runStage.busyOfRun(r),
            slowItems: r.slowItems || [],
            pid: r.pid,
            ...(r.beforeHistory ? { beforeHistory: true } : {}),
            mark: m.mark || null,
            note: m.note || null,
            seeWhy: ['crashed', 'crashedClosing', 'froze'].includes(j.result),
            stutters: stutters.summarize(r.stutters, stutterBusy[r.id] || null),
            ...stateAt(r.start, sorted, picture),
            rows: shape(buckets[i]),
        };
    }).reverse();

    const lastGood = viewRuns.find((r) => r.type !== 'undo' && r.result === 'good' && !r.beforeHistory) || null;
    return {
        pending: shape(pending),
        runs: viewRuns,
        lastGoodRunId: lastGood ? lastGood.id : null,
        changeCount: changes.length,
    };
}

module.exports = { build, describe, batchCountText, isCollectionId, isCollectionRow, isCollectionEntry, foldCollections, ourPlugin, ourPluginOf, foldBatches, foldRules, foldChains, foldSorting, foldTurnOffs, belongsToTurnOff, turnOffSpans, insideSpan, stateAt, undoHeader, cleanModName, compareVersions, FOLD_AT, CHAIN_GAP_MS, SORT_GAP_MS, SORT_AFTER_DEPLOY_MS, KIND_WORDS, KIND_DOTS, NOT_WATCHING };
