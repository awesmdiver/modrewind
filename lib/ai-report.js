'use strict';
// Ask your AI and Save a report: one plain-text file about one crashed or
// froze run, for the player to drop into their own AI's chat or share with a person. The idea comes from
// CrashLogCollector (nwn900, GPL-3.0); none of its code is used.
//
// Only keys are left out (director, 2026-12-04: "outside of keys, nothing in Skyrim or any of these crash logs need to
// be secured"): cleanKeys() runs over everything that leaves the app as text (this file, and Copy summary). Windows
// names, folders and save names stay as they are.

const timeline = require('./timeline');
const runStage = require('./run-stage');

// ---------------------------------------------------------------- the keys cleaner

const GONE = '[key removed]';

// Key-shaped values that mean something wherever they appear, whatever they are called.
const KEY_SHAPES = [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    /\bsk-(?:ant-|proj-|or-v1-|or-)?[A-Za-z0-9_-]{16,}/g, // OpenAI, Anthropic, OpenRouter
    /\bAIza[0-9A-Za-z_-]{30,}/g, // Google
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g, // GitHub
    /\bgithub_pat_[A-Za-z0-9_]{40,}/g,
    /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, // Slack
    /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, // AWS access key id
    /\bhf_[A-Za-z0-9]{30,}\b/g, // Hugging Face
    /\bnvapi-[A-Za-z0-9_-]{30,}/g, // NVIDIA
    /\bgsk_[A-Za-z0-9]{30,}\b/g, // Groq
    /\bxai-[A-Za-z0-9]{30,}\b/g, // xAI
    /\bglpat-[A-Za-z0-9_-]{20,}/g, // GitLab
    /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // a signed token (JWT)
];

// A setting whose name says it holds a secret: api_key, apiKey, sOpenRouterKey, client_secret, password, auth_token,
// "Authorization", ... The name may be quoted, and the quotes escaped (JSON inside a log line, nested once or more).
// A plain name ending in "key" or "auth" (hotkeys, sort keys) only counts when its value looks like a key.
const SECRET_NAME = String.raw`[A-Za-z0-9_.-]*?(?:key|secret|token|password|passwd|pwd|passphrase|credentials?|authorization|auth|session[_-]?id|cookie)`;
const STRONG_NAME = /(?:api[_-]?key|apikey|secret|token|password|passwd|pwd|passphrase|credential|authorization|access[_-]?key|private[_-]?key|session[_-]?id|cookie)s?["'\\]*$/i;
const KEYLIKE = /^(?=.*[0-9])(?=.*[A-Za-z])[A-Za-z0-9_+/=.-]{16,}$/;
const Q = String.raw`(?:\\*["'])?`; // an optional quote, escaped any number of times
// Up to the value only: where the value ends is worked out by hand (cleanSettings).
const SETTING = new RegExp(String.raw`(^|[^A-Za-z0-9_])(${Q}${SECRET_NAME}${Q}\s*(?:=|:)\s*)(\\*["']?)`, 'gim');
// An Authorization header's value, however its scheme is written and however short it is.
const AUTH_HEADER = /\b((?:proxy-)?authorization(?:\\*["'])?\s*[:=]\s*(?:\\*["'])?(?:bearer|basic|token|apikey)[ \t]+)(?!\[key removed\])[^\s"'\\,;}<>]{4,}/gi;
// "Bearer abc..." / "Basic abc..." in a log line.
const AUTH_SCHEME = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{12,}/g;
// The same written any other way ("bearer", "BEARER"): only a value with a digit, so ordinary words stay.
const AUTH_SCHEME_ANY = /\b(bearer|basic|token)(\s+)(?!0x)(?=[A-Za-z._~+/=-]*[0-9])[A-Za-z0-9._~+/=-]{16,}/gi;
// A password in a web address: https://name:password@host
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi;
// A key in a web address's query: ?key=... &api_key=... &token=...
const URL_KEY = /([?&](?:key|api[_-]?key|apikey|token|access[_-]?token|auth|sig|signature|secret|password)=)[^&\s#"']+/gi;

// Values that are a setting's state rather than a secret: a number, on/off words, an empty placeholder.
const NOT_SECRET = /^(?:-?\d+(?:\.\d+)?|true|false|yes|no|on|off|null|none|nil|undefined|0x[0-9a-f]+|\[key removed\]|\*+|<[^>]*>|\$\{[^}]*\}|%[^%]*%)$/i;

// Where a quoted value ends. quote is what opened it, backslashes included: JSON inside a string is closed by the same
// number of backslashes, and a quote with more of them is part of the value. An outer string's quote, or the end of the
// line, ends it too.
function quotedEnd(s, start, quote) {
    const mark = quote[quote.length - 1];
    const depth = quote.length - 1;
    for (let i = start; i < s.length; i++) {
        if (s[i] === '\r' || s[i] === '\n') return i;
        if (s[i] !== mark) continue;
        let slashes = 0;
        while (i - slashes > start && s[i - slashes - 1] === '\\') slashes++;
        if (slashes < depth || slashes % (2 * (depth + 1)) === depth) return i - Math.min(slashes, depth);
    }
    return s.length;
}

const BARE = /[^\s"'\\,;}&<>]*/y;

function cleanSettings(s) {
    let out = '';
    let done = 0;
    let m;
    SETTING.lastIndex = 0;
    while ((m = SETTING.exec(s))) {
        const [all, , name, quote] = m;
        const start = m.index + all.length;
        SETTING.lastIndex = start - 1; // a setting inside this value is still found
        const quoted = /["']$/.test(quote);
        let end;
        if (quoted) end = quotedEnd(s, start, quote);
        else if (s.startsWith(GONE, start)) continue;
        else {
            BARE.lastIndex = start;
            end = start + BARE.exec(s)[0].length;
        }
        const value = s.slice(start, end);
        if (value.length < 4 || NOT_SECRET.test(value)) continue;
        if (/^(?:bearer|basic|token)$/i.test(value) && s.startsWith(` ${GONE}`, end)) continue; // already cleaned
        const strong = STRONG_NAME.test(name.replace(/\s*[=:]\s*$/, ''));
        if (!strong && !KEYLIKE.test(/^[^"'\\]*/.exec(value)[0])) continue;
        out += s.slice(done, start) + GONE;
        done = end;
        SETTING.lastIndex = end;
    }
    return out + s.slice(done);
}

function cleanKeys(text) {
    let s = String(text == null ? '' : text);
    for (const re of KEY_SHAPES) s = s.replace(re, GONE);
    s = s.replace(URL_PASSWORD, `$1${GONE}@`);
    s = s.replace(URL_KEY, `$1${GONE}`);
    s = s.replace(AUTH_HEADER, `$1${GONE}`);
    s = s.replace(AUTH_SCHEME, `$1 ${GONE}`);
    s = s.replace(AUTH_SCHEME_ANY, `$1$2${GONE}`);
    s = cleanSettings(s);
    return s;
}

// ---------------------------------------------------------------- the file

const NOTE = {
    crash: [
        "I'm playing modded Skyrim and my game crashed.",
        'This file comes from the crash tool ModRewind and includes:',
        '- The mods it suspects and why',
        '- What I changed since my last good run',
        "- Skyrim's crash report",
        "- Windows' crash data",
        '- My mod list and load order',
        '',
        'Tell me the most likely cause in plain words, and what to try first.',
    ].join('\r\n'),
    freeze: [
        "I'm playing modded Skyrim and my game froze.",
        'This file comes from the crash tool ModRewind and includes:',
        '- When it froze',
        '- What I changed since my last good run',
        '- How the run went',
        '- My mod list and load order',
        '',
        'Tell me the most likely cause in plain words, and what to try first.',
    ].join('\r\n'),
};

const modsOf = (model) => [...(model.rows || []), ...(model.more || [])];

// The note at the top of the file. A freeze's lists the mods and Crash Logger's record only when they are in it.
function noteFor(model, records = []) {
    if (model.kind !== 'freeze') return NOTE.crash;
    const extra = [];
    if (modsOf(model).length) extra.push(model.noClearCause ? '- The mods seen during the freeze (clues, not proof)' : '- The mods it suspects and why');
    if (records.length) extra.push(`- Crash Logger's ${records.length === 1 ? 'record' : 'records'} of the freeze`);
    return NOTE.freeze.replace('- When it froze', () => ['- When it froze', ...extra].join('\r\n'));
}

// See why's own words for a freeze's marks (web/public/see-why.js marksGuide).
const FREEZE_MARKS_TEXT = [
    "Likely: Skyrim's main task was in this mod's code at every check of this freeze.",
    'Possible: It was involved.',
];

const MARKS_TEXT = [
    'Strong: two sources agree, and it repeats.',
    "Likely: Repeats in one source, or Skyrim crashed while this mod's code was running.",
    'Possible: it was involved.',
];

const RECORD_WORDS = { 'driver-reset': 'The graphics driver was reset', 'driver-hang': 'The graphics card stopped responding', 'driver-error': 'The graphics driver reported an error', 'low-memory': 'Windows ran low on memory', 'disk-error': 'Windows recorded a drive error', 'hardware-error': 'Windows recorded a hardware error', hang: 'Skyrim stopped responding' };

const pad2 = (n) => String(n).padStart(2, '0');
const n0 = (n) => Number(n).toLocaleString('en-US');
const plural = (n, one, many) => `${n0(n)} ${n === 1 ? one : many}`;

function stamp(ms) {
    if (!Number.isFinite(ms)) return '?';
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' })}`;
}

// The file's name: "ModRewind crash 2026-12-04 1-26 PM - for your AI.txt" / "ModRewind report 2026-12-04 1-26 PM.txt",
// from the time the run ended (the crash), in local time.
function fileName(model, forAI) {
    const d = new Date(model.end || model.start || Date.now());
    let h = d.getHours();
    const ampm = h < 12 ? 'AM' : 'PM';
    h = h % 12 || 12;
    const when = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${h}-${pad2(d.getMinutes())} ${ampm}`;
    const what = model.kind === 'freeze' ? 'freeze' : 'crash';
    return forAI ? `ModRewind ${what} ${when} - for your AI.txt` : `ModRewind report ${when}.txt`;
}

function minutesIn(ms) {
    const m = Math.round(ms / 60000);
    return m < 1 ? 'less than a minute in' : `${plural(m, 'minute', 'minutes')} in`;
}

function resultWords(model) {
    if (model.kind === 'freeze') return 'froze';
    return model.result === 'crashedClosing' ? 'crashed while closing' : 'crashed';
}

function section(out, title) { out.push('', `=== ${title} ===`); }

// shows: also each source's "What the records show", which for a freeze says what the data can't tell.
function rowLines(r, { shows = false } = {}) {
    const v = r.changedVer;
    const changed = r.unchanged ? 'unchanged since the last good run'
        : v && v.from && v.to ? `changed since the last good run: ${v.from} → ${v.to}`
            : r.changed && r.changed !== '—' ? `changed since the last good run: ${r.changed}` : null;
    const lines = [`- ${r.mark}: ${r.name}${r.file && r.file !== r.name ? ` (${r.file})` : ''}`];
    for (const n of r.notes || []) lines.push(`  Note: ${n}`);
    if (r.place) lines.push(`  Place in the crash: ${r.place}`);
    if (r.inIts) lines.push(`  Where we saw: ${r.inIts}`);
    for (const t of r.saw || []) lines.push(`  Where we saw: ${t}`);
    if (shows) {
        for (const p of Object.values(r.popups || {})) {
            const x = (p.rows || []).find((y) => y.label === 'What the records show');
            if (x) lines.push(`  What the records show: ${x.text}`);
        }
    }
    lines.push(`  Same finding in: ${r.same}`);
    if (changed) lines.push(`  ${changed[0].toUpperCase()}${changed.slice(1)}`);
    const why = Object.values(r.popups || {}).map((p) => (p.rows || []).find((x) => x.label === 'Why this mark')).find(Boolean);
    if (why) lines.push(`  Why this mark: ${why.text}`);
    return lines;
}

function techText(t) {
    if (!t) return [];
    const out = [];
    if (t.error) out.push(t.error);
    if (t.windows) out.push(t.windows);
    (t.steps || []).forEach((s, i) => out.push(`${i + 1}. ${s.module}+${s.offset}${s.fn ? `  ${s.fn}` : ''}`));
    for (const r of t.records || []) out.push(r);
    return out;
}

function windowsLine(w) {
    if (w.id === 1002) return 'Skyrim stopped responding (Windows event 1002)';
    const at = w.module ? ` in ${w.module}${w.offset ? `+0x${String(w.offset).replace(/^0x/i, '')}` : ''}` : '';
    return `Skyrim crashed${at}${w.code ? `, code 0x${String(w.code).replace(/^0x/i, '')}` : ''} (Windows event 1000)`;
}

// What See why's freeze page says under the time it froze (web/public/see-why.js drawFreeze).
function freezeLines(model) {
    const out = [];
    const all = modsOf(model);
    if (!model.looked) {
        out.push("ModRewind can't tell which mod was involved when Skyrim froze.");
        // Already said above when ModRewind was not running.
        if (!model.notWatched) out.push('Keep ModRewind open while playing to catch the next freeze.');
    } else {
        if (model.noClearCause) {
            out.push("No clear cause found. No mod's code stood out while Skyrim was frozen.", 'Try going back to your last good run, then bring changes back one at a time.');
        }
        if (all.length) {
            out.push('', model.noClearCause ? 'Mods seen during the freeze (clues, not proof):' : 'Mods to check (clues, not proof):');
            for (const r of all) out.push(...rowLines(r, { shows: true }));
            out.push('', 'What the marks mean:', ...FREEZE_MARKS_TEXT.map((m) => `- ${m}`));
        }
    }
    if (model.loggerHint) out.push('', model.loggerHint);
    const other = [];
    if (model.running) other.push(model.running.line);
    if (model.deadlock) other.push('Tasks were waiting on each other: Windows saw a deadlock—tasks stuck waiting on each other—during the freeze.');
    for (const r of model.reports || []) other.push(`${r.name} saved a freeze report: ${stamp(r.time)}`);
    for (const o of model.other || []) other.push(`${o.name}: ${o.detail}`);
    if (other.length) out.push('', 'Other findings:', ...other.map((o) => `- ${o}`));
    if (model.tryStep) out.push('', `What ModRewind suggests trying: ${model.tryStep}`);
    return out;
}

function foundLines(model) {
    const out = [];
    const when = [model.label, stamp(model.end || model.start)];
    if (model.start && model.end) when.push(minutesIn(model.end - model.start));
    if (model.doing) when.push(model.doing);
    out.push(`Run: ${when.join(' · ')}`);
    if (model.notWatched) out.push(model.notWatched.lead, ...model.notWatched.items.map((i) => `- ${i}`));
    if (model.busy) out.push(runStage.busyLine(model.busy));
    for (const line of runStage.slowLines(model.slowItems)) out.push(line);
    out.push(...(model.loadTimeLines || []));
    if (model.kind === 'freeze') {
        if (model.stoppedAt) out.push(`Skyrim froze at ${stamp(model.stoppedAt)}, ${minutesIn(model.stoppedAt - model.start)}, and stayed frozen for ${Math.round((model.stuckMs || 0) / 1000)} seconds until it was closed.`);
        else out.push('Skyrim froze and never closed cleanly.');
        out.push(...freezeLines(model));
        return out;
    }
    if (model.error) out.push(model.error);
    if (model.sourcesNote) out.push(model.sourcesNote);
    for (const k of model.known || []) {
        out.push(`Known crash: ${k.line}`);
        out.push(k.fixOn ? k.fixLine : `Crash Fix Compendium has a fix for this crash: ${k.key} (${k.link})`);
    }
    const all = [...(model.rows || []), ...(model.more || [])];
    if (model.best) out.push('', [model.best.title, model.best.text].filter(Boolean).join(' '));
    if (model.author) out.push('', "For the mod's author:", ...model.author.map((l) => `- ${l}`));
    if ((model.doingRows || []).length) {
        out.push('', 'What Skyrim was doing:', ...model.doingRows.map((d) => `- ${d.name}${d.detail ? `: ${d.detail}` : ''}`));
    }
    if (all.length) {
        out.push('', model.noClearCause ? 'No clear cause found. Mods in the crash:' : 'Mods to check (clues, not proof):');
        for (const r of all) out.push(...rowLines(r));
        out.push('', 'What the marks mean:', ...MARKS_TEXT.map((m) => `- ${m}`));
    } else {
        out.push('', 'No mod was named in the crash records.');
    }
    // The records the crash report names (See why's "Named in the crash" box).
    if ((model.named || []).length) {
        out.push('', 'Named in the crash:');
        for (const n of model.named) out.push(`- ${n.name}${n.plugin ? ` (${n.plugin})` : ''}`);
    }
    // A patch left on without its mod (lib/left-on.js) gets its own lines below, with the time and the shared files.
    const left = model.patchesLeftOn || [];
    const other = (model.other || []).filter((o) => !(left.length && o.source === 'changes'));
    if (other.length || model.running) {
        out.push('', 'Other findings:');
        if (model.running) out.push(`- ${model.running.line}`);
        for (const o of other) out.push(`- ${o.name}: ${o.detail}`);
    }
    if (left.length) {
        out.push('', 'A patch left enabled without its mod:');
        for (const l of left) {
            const verb = l.kind === 'removed' ? 'removed' : 'disabled';
            out.push(`- ${l.mod.name} was ${verb} at ${stamp(l.time)}, but ${l.patch.name} is still enabled and needs it.`);
            if ((l.files || []).length) out.push(`  Files both mods have (${l.patch.name}'s copy is the one Skyrim used): ${l.files.join(', ')}`);
            if (l.points) out.push(`  This crash points at ${l.patch.name}.`);
        }
    }
    if ((model.loaded || []).length) {
        out.push('', "Programs loaded into Skyrim (being loaded doesn't mean they caused the crash):");
        for (const o of model.loaded) out.push(`- ${o.name} (${o.file})`);
    }
    if (model.tryStep) out.push('', `What ModRewind suggests trying: ${model.tryStep}`);
    return out;
}

function changeLines(ch) {
    if (!ch) return ['There is no good run before this one yet, so ModRewind has nothing to compare with.'];
    if (!ch.count) return ['Nothing changed since the last good run.'];
    const out = [];
    for (const r of ch.rows) {
        const list = r.type === 'batch' ? r.rows : [r];
        for (const x of list) out.push(`- ${stamp(Date.parse(x.time))} · ${x.what}: ${x.name}${x.detail ? ` · ${x.detail}` : ''}`);
    }
    return out;
}

// raw: the run file's summary (lib/run-files.js), or null.
function runLines(model, raw) {
    const out = [`Result: ${resultWords(model)}${model.doing ? ` while ${model.doing}` : ''}`];
    if (!raw) return out;
    out.push(`Started: ${stamp(raw.start)}`);
    if (raw.gameVersion) out.push(`Skyrim version: ${raw.gameVersion}${raw.runtime ? ` (${raw.runtime})` : ''}`);
    if (raw.gamePath) out.push(`Game folder: ${raw.gamePath}`);
    if (raw.pluginVersion) out.push(`ModRewind game plugin: ${raw.pluginVersion}`);
    const yes = (b) => (b ? 'yes' : 'no');
    out.push(`Reached the main menu: ${yes(raw.mainMenu)}`);
    out.push(`Started a new game: ${yes(raw.newGame)}`);
    out.push(`Loaded a save: ${yes(raw.saveLoaded)}`);
    out.push(`Made a save: ${yes(raw.saveMade)}`);
    if (raw.slowLoads) out.push(`Slow loading screens: ${raw.slowLoads}`);
    for (const st of raw.stops || []) {
        const why = st.minimised ? ' (Skyrim was minimised)' : st.loading || st.stuckLoad ? ' (on a loading screen)' : st.background ? ' (Skyrim was in the background)' : '';
        // A loading screen found stuck by its length: the picture may well have kept moving.
        if (st.longLoad) { out.push(`A loading screen that started at ${stamp(st.at)} never ended`); continue; }
        out.push(`The picture stopped moving at ${stamp(st.at)}${why}${st.endedMs !== null && st.endedMs !== undefined ? `, moving again after ${Math.round(st.endedMs / 1000)} s` : ', and never moved again'}`);
    }
    if (raw.loadingOpen) out.push('It ended on a loading screen.');
    out.push(`Started to quit: ${yes(raw.quitStarted)}`);
    out.push(`Closed cleanly: ${yes(raw.cleanQuit)}`);
    out.push(`Last sign of life: ${stamp(raw.end || raw.lastWrite)}`);
    return out;
}

// The mod list and load order, from Vortex (lib/undo/state-model.js state) or Mod Organizer 2 (lib/mo2.js
// readProfile). -> { manager, profile, mods: [{ name, version, enabled }], plugins: [{ name, enabled }] } or null
function modListFromVortex(state) {
    if (!state || !state.mods) return null;
    const on = (state.enabled && state.enabled[state.active]) || {};
    const mods = Object.entries(state.mods)
        .filter(([id]) => !timeline.isCollectionId(id))
        .map(([id, m]) => ({ name: timeline.cleanModName(m.name || id), version: m.version || null, enabled: !!on[id] }))
        .sort((a, b) => a.name.localeCompare(b.name));
    const plugins = state.plugins ? state.plugins.list.map((p) => ({ name: p.name, enabled: p.enabled })) : [];
    return { manager: 'Vortex', profile: (state.profiles && state.profiles[state.active]) || null, mods, plugins };
}

function modListLines(list) {
    if (!list) return ['ModRewind has no mod list for this run.'];
    const out = [`Mod manager: ${list.manager}${list.profile ? ` (profile: ${list.profile})` : ''}`];
    const onCount = list.mods.filter((m) => m.enabled).length;
    out.push('', `Mods (${n0(list.mods.length)}, ${n0(onCount)} enabled)${list.manager === 'Mod Organizer 2' ? ', in Mod Organizer 2\'s order (lowest priority first)' : ''}:`);
    for (const m of list.mods) out.push(`[${m.enabled ? 'enabled ' : 'disabled'}] ${m.name}${m.version ? ` ${m.version}` : ''}`);
    if (list.plugins.length) {
        const onPlugins = list.plugins.filter((p) => p.enabled).length;
        out.push('', `Plugins in load order (${n0(list.plugins.length)}, ${n0(onPlugins)} enabled):`);
        let i = 0;
        for (const p of list.plugins) out.push(`${p.enabled ? String(i++).padStart(8, ' ') : 'disabled'}  ${p.name}`);
    }
    return out;
}

// ---------------------------------------------------------------- the PC at the time

const gb = (mb) => (mb / 1024).toFixed(1);
const has = (v) => v !== null && v !== undefined;
const recordWords = (w) => `${RECORD_WORDS[w.kind]}${w.corrected ? ' (the hardware corrected it)' : ''}`;

// One reading as one line; a figure Windows didn't give is left out. endMs: when the run ended.
function sampleLine(s, endMs, roles) {
    const parts = [];
    const part = (label, bits) => { const said = bits.filter(Boolean); if (said.length) parts.push(`${label} ${said.join(', ')}`); };
    const game = s.game || {};
    part('processor', [has(s.cpu) && `${Math.round(s.cpu)}% busy`, has(game.cpu) && `Skyrim ${game.cpu}%`]);
    part('RAM', [has(s.memFreeMB) && has(s.memTotalMB) && `${gb(s.memFreeMB)} of ${gb(s.memTotalMB)} GB free`]);
    part('committed memory', [s.commit && `${gb(s.commit.usedMB)} of a ${gb(s.commit.limitMB)} GB limit`]);
    part('page file', [s.pageFile && (s.pageFile.sizeMB ? `${gb(s.pageFile.usedMB)} of ${gb(s.pageFile.sizeMB)} GB in use` : 'none')]);
    part('Skyrim', [has(s.gameMB) && `${gb(s.gameMB)} GB in RAM`, has(game.commitMB) && `${gb(game.commitMB)} GB committed`,
        has(game.handles) && `${n0(game.handles)} handles`, has(game.threads) && `${n0(game.threads)} threads`]);
    const card = s.gpuCard || {};
    part('graphics card', [s.gpuLoad && has(s.gpuLoad.card) && `${s.gpuLoad.card}% busy${has(s.gpuLoad.game) ? ` (Skyrim ${s.gpuLoad.game}%)` : ''}`,
        s.gpu && `memory ${gb(s.gpu.usedMB)} of ${gb(s.gpu.totalMB)} GB (Skyrim ${gb(s.gpu.gameMB)})`,
        has(card.tempC) && `${card.tempC} °C`,
        has(card.powerW) && `${card.powerW}${has(card.powerLimitW) ? ` of ${card.powerLimitW}` : ''} W`,
        card.heldBackBy && card.heldBackBy.length && `slowing itself down because of ${card.heldBackBy.join(' and ')}`]);
    part('drives', (s.drives || []).map((d) => `${d.drive}${roles[d.drive] ? ` (${roles[d.drive].join(', ')})` : ''} ${gb(d.freeMB)} GB free${has(d.busyPct) ? `, ${d.busyPct}% busy` : ''}`));
    const from = Math.round((s.t - endMs) / 1000);
    return `${stamp(s.t)} (${Math.abs(from)} s ${from <= 0 ? 'before' : 'after'}): ${parts.join('; ')}`;
}

function cardLine(c) {
    // NVIDIA's own number is the end of Windows' driver number: 32.0.16.2147 is 621.47.
    const nv = /nvidia/i.test(c.name) ? /(\d)\.(\d{4})$/.exec(String(c.driver)) : null;
    const own = nv ? `${nv[1]}${nv[2].slice(0, 2)}.${nv[2].slice(2)}` : null;
    return `Graphics card: ${c.name}, driver ${own ? `${own} (${c.driver})` : c.driver}${c.driverDate ? `, dated ${c.driverDate}` : ''}${c.installed ? `, installed ${c.installed}` : ''}`;
}

// The section, or [] when there is nothing: the readings, then Windows' records that are listed nowhere else
// (pcRecords: a crash's drive and hardware errors, and all of a freeze's).
function pcLines(model) {
    const r = model.pcReadings;
    const out = [];
    if (r) {
        const w = r.pc && r.pc.windows;
        if (w && w.build) out.push(`Windows build ${w.build}${w.release ? ` (${w.release})` : ''}`);
        for (const c of (r.pc && r.pc.cards) || []) if (c && c.name && c.driver) out.push(cardLine(c));
        out.push('Readings taken every 5 seconds while the game ran, oldest first. A figure Windows did not give is left out.');
        const end = model.kind === 'freeze' ? model.stoppedAt || model.end : model.crashTime || model.end;
        for (const s of r.history) out.push(sampleLine(s, end, r.roles));
    }
    // Corrected hardware errors can come by the hundred: one line each kind, with how often.
    const seen = new Map();
    for (const w of model.pcRecords || []) {
        if (!RECORD_WORDS[w.kind]) continue;
        const words = recordWords(w);
        const had = seen.get(words) || { time: w.time, times: 0 };
        seen.set(words, { time: Math.min(had.time, w.time), times: had.times + 1 });
    }
    for (const [words, x] of seen) out.push(`${stamp(x.time)} · ${words}${x.times > 1 ? `, ${n0(x.times)} times within 10 minutes` : ''}`);
    return out;
}

function windowsDataPresent(model) {
    return !!(model.full && (model.full.crashData || model.full.windows.length)) || (model.windowsRecords || []).some((w) => RECORD_WORDS[w.kind]);
}

// The pop-up's list of what's in the file, with counts. Only what is there.
function contents({ model, report, records = [], modList }) {
    const out = [];
    if (model.kind === 'freeze') {
        const mods = modsOf(model).length;
        const when = model.stoppedAt ? 'when it froze, and for how long' : 'that it froze';
        const others = (model.running ? 1 : 0) + (model.deadlock ? 1 : 0) + (model.reports || []).length;
        out.push({ label: 'What we found', value: mods ? [plural(mods, 'mod', 'mods'), ...(others ? [plural(others, 'other finding', 'other findings')] : [])].join(', ') : when });
    } else {
        const mods = (model.rows || []).length + (model.more || []).length;
        const bits = [mods ? plural(mods, 'mod', 'mods') : 'no mods named'];
        const others = (model.other || []).length + (model.running ? 1 : 0);
        if (others) bits.push(plural(others, 'other finding', 'other findings'));
        if ((model.known || []).length) bits.push(plural(model.known.length, 'known crash', 'known crashes'));
        out.push({ label: 'What we found', value: bits.join(', ') });
    }
    const ch = model.changes;
    out.push({ label: 'Changed since your last good run', value: !ch ? 'no good run yet' : plural(ch.count, 'change', 'changes') });
    if (report) out.push({ label: "Skyrim's crash report", value: report.logger || 'included' });
    if (records.length) out.push({ label: "Crash Logger's record", value: plural(records.length, 'record', 'records') });
    if (windowsDataPresent(model)) {
        const n = (model.full.crashData ? 1 : 0) + model.full.windows.length + (model.windowsRecords || []).filter((w) => RECORD_WORDS[w.kind]).length;
        out.push({ label: 'Windows crash data', value: plural(n, 'record', 'records') });
    }
    out.push({ label: 'How the run went', value: `${resultWords(model)}${model.doing ? ` while ${model.doing}` : ''}` });
    out.push({ label: 'Your mods and load order', value: modList ? `${plural(modList.mods.length, 'mod', 'mods')}, ${plural(modList.plugins.length, 'plugin', 'plugins')}` : 'not available' });
    return out;
}

// The whole file. model: lib/see-why.js forCrash / forFreeze. report: { file, text, logger } or null. raw: the run
// file's summary or null. modList: modListFromVortex / mo2 readProfile shape, or null. records: a freeze's Crash Logger
// records, [{ file, text }]. forAI: starts with the note.
function build({ model, report = null, records = [], raw = null, modList = null, forAI = true, appVersion = null }) {
    const out = [];
    out.push(`ModRewind ${model.kind === 'freeze' ? 'freeze' : 'crash'} report${appVersion ? ` (ModRewind ${appVersion})` : ''}`);
    if (forAI) {
        section(out, 'Note to the AI reading this file');
        out.push(noteFor(model, records));
    }
    section(out, 'What ModRewind found');
    out.push(...foundLines(model));
    section(out, `Changed since the last good run${model.changes && model.changes.count ? ` (${model.changes.count})` : ''}`);
    out.push(...changeLines(model.changes));
    if (report) {
        section(out, `Skyrim's crash report${report.logger ? ` (${report.logger})` : ''}: ${report.file}`);
        out.push(String(report.text || '').replace(/\r\n/g, '\n').replace(/\s+$/, ''));
    }
    for (const r of records) {
        section(out, `Crash Logger's record of the freeze: ${r.file}`);
        out.push('Written by Crash Logger, a separate mod, and shown just as it was written.', '');
        out.push(String(r.text || '').replace(/\r\n/g, '\n').replace(/\s+$/, ''));
    }
    if (model.kind !== 'freeze' && windowsDataPresent(model)) {
        section(out, 'Windows crash data');
        if (model.full.crashData) {
            out.push(`Crash data file: ${model.full.crashData.file}`);
            out.push(...techText(model.full.crashData.technical));
        }
        for (const w of model.full.windows) out.push(`${stamp(w.time)} · ${windowsLine(w)}`);
        for (const w of model.windowsRecords || []) if (RECORD_WORDS[w.kind]) out.push(`${stamp(w.time)} · ${recordWords(w)}`);
    }
    const pc = pcLines(model);
    if (pc.length) {
        section(out, 'The PC at the time');
        out.push(...pc);
    }
    section(out, 'How the run went');
    out.push(...runLines(model, raw));
    section(out, 'Mods and load order');
    out.push(...modListLines(modList));
    return cleanKeys(out.join('\r\n').replace(/\r?\n/g, '\r\n')) + '\r\n';
}

module.exports = { cleanKeys, build, contents, fileName, noteFor, modListFromVortex, runLines, changeLines, modListLines, NOTE, GONE };
