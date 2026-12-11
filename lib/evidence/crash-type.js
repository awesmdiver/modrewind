'use strict';
// What kind of crash this is, from the crash report's own words. The signs come from Phostwood's Crash Analyzer
// (GPL-3.0; lib/evidence/data/crash-types.json says exactly what was taken and from which commit); the plain words
// and this code are ours. Pure: takes the report text and the error, returns the first type that matches, or null.
//
// It never replaces a Crash Fix Compendium match (known-crashes.js): the type is shown next to it.
// For "Object Reference: None" the crash report also names files (the plugin the object comes from, and the plugin
// of the place it sits in): they are returned as files, never as mods, the way the crash report names them.

const DATA = require('./data/crash-types.json');

const BASE_FILES = new Set(['skyrim.esm', 'update.esm', 'dawnguard.esm', 'hearthfires.esm', 'dragonborn.esm']);
const isBase = (f) => BASE_FILES.has(String(f).toLowerCase());
const PLUGIN = /"([^"]+\.(?:esp|esm|esl))"/i;
const REGISTER_FILE = /\([A-Za-z]+\*\).*?"([^"]+\.(?:esp|esm|esl))"/i;
const indentOf = (s) => /^\s*/.exec(s)[0].length;

// The top of a crash report: everything above the module and plugin lists. "above" stops earlier, at the raw stack.
function parts(text) {
    const s = String(text || '');
    const lists = /^(?:MODULES|SKSE PLUGINS|PLUGINS)\b/m.exec(s);
    const top = lists ? s.slice(0, lists.index) : s;
    const raw = /^STACK\b/m.exec(top);
    return { top, above: raw ? top.slice(0, raw.index) : top };
}

// The files an "Object Reference: None" crash names, each with what it is: an object in the world, a place.
function objectReferenceFiles(text) {
    const lines = String(text || '').split(/\r?\n/);
    const out = new Map();
    const add = (file, what) => {
        if (!file || isBase(file)) return;
        const k = file.toLowerCase();
        if (!out.has(k)) out.set(k, { file, what: [] });
        if (!out.get(k).what.includes(what)) out.get(k).what.push(what);
    };
    lines.forEach((line, i) => {
        if (!/object reference:\s*none/i.test(line)) return;
        const base = indentOf(line);
        // The line this one sits under (one step out) is its register line, which names the object's own plugin (newer
        // Crash Logger). Never one further up: that is another object's.
        let head = '';
        for (let j = i - 1; j >= 0; j--) {
            if (lines[j].trim() && indentOf(lines[j]) < base) { head = lines[j]; break; }
        }
        let objectFile = REGISTER_FILE.test(head) ? REGISTER_FILE.exec(head)[1] : null;
        let inCell = false;
        let cellFile = null;
        for (let j = i + 1; j < lines.length; j++) {
            const l = lines[j];
            if (!l.trim()) continue;
            const ind = indentOf(l);
            if (ind < base) break;
            if (/^\s*ParentCell:/i.test(l)) { inCell = ind === base; continue; }
            const f = /^\s*File:\s*"?([^"\r\n]+?\.(?:esp|esm|esl))"?\s*$/i.exec(l);
            if (!f) continue;
            if (ind > base && inCell && !cellFile) cellFile = f[1];
            else if (ind === base) objectFile = objectFile || f[1];
        }
        if (!objectFile) { const m = PLUGIN.exec(`${head}\n${line}`); if (m) objectFile = m[1]; }
        add(objectFile, 'an object in the world');
        add(cellFile, 'a place');
    });
    return [...out.values()];
}

// crash: { reportText, errorName, errorLine } (errorLine is the report's own first error line, if any).
function detect(crash, data = DATA) {
    const text = crash && crash.reportText ? String(crash.reportText) : '';
    const { top, above } = parts(text);
    // What the crash was holding: the raw stack, and the objects found on it ("RSP+920: ..."), can be left over from
    // earlier.
    const held = above.replace(/^[ \t]*RSP\+(?:0x)?[0-9A-Fa-f]+:.*$/gm, '');
    const first = (crash && crash.errorLine) || (/^Unhandled exception.*$/m.exec(text) || [''])[0];
    const rx = (list) => (list || []).map((p) => new RegExp(p, 'i'));
    for (const t of data.types) {
        const s = t.signs || {};
        let hit = null;
        if (s.reportText) hit = rx(s.reportText).find((r) => r.test(s.notFromStack ? held : top)) && s.reportText[0];
        else if (s.exception) hit = s.exception.find((n) => (crash && crash.errorName === n) || new RegExp(n).test(first));
        else if (s.errorLine) hit = rx(s.errorLine).find((r) => r.test(first)) && s.errorLine[0];
        else if (s.above) hit = rx(s.above).every((r) => r.test(above)) && rx(s.all).every((r) => r.test(top)) && t.technical;
        if (!hit) continue;
        const files = t.names === 'files' ? objectReferenceFiles(top) : [];
        return {
            key: t.key, technical: t.technical, headline: t.headline, sentences: t.sentences.slice(), short: t.short,
            meaning: t.meaning, explain: t.explain, files,
        };
    }
    return null;
}

// Words in the call stack and registers that point at one part of the game: an Other finding, never a crash type.
// The names come from Phostwood's Crash Analyzer (crashIndicatorsMap.js: from its path-finding list, not the ones it
// calls too general or only "may indicate"; and the lighting shader from its mesh list).
const HINTS = [
    { key: 'path-finding', words: /\b(BSPathBuilder|AutoRegisterPathBuilderFactory|BSPrecomputedNavmeshInfoSearch|CombatNavmeshSearchT|MovementPathManagerArbiter|NavMeshInfoArea)/ },
    { key: 'model-lighting', words: /\bBSLightingShaderProperty\b/ },
];
function hints(reportText) {
    const { above } = parts(reportText);
    return HINTS.filter((h) => h.words.test(above)).map((h) => h.key);
}

const CREDIT = { line: "Crash types from Phostwood's Crash Analyzer (GPL-3.0).", name: "Phostwood's Crash Analyzer", url: DATA.pageUrl };

module.exports = { hints, detect, objectReferenceFiles, CREDIT, DATA };
