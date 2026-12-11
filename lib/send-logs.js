'use strict';
// Send logs: one text file the player posts themselves, on GitHub with their own account
// or in a Discord message. ModRewind holds no token and uploads nothing. The file is what Save a report makes
// (lib/ai-report.js) plus the versions and ModRewind's own log, with keys, names and email addresses taken out
// (lib/scrub.js). Text only: memory dumps are never read into it.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const aiReport = require('./ai-report');
const { scrub } = require('./scrub');
const { dataPath } = require('./data-dir');

const ISSUES_URL = 'https://github.com/awesmdiver/modrewind/issues/new';
// Under both ways of sending it: GitHub takes a text file up to 25 MB, Discord without Nitro up to 10 MB.
const MAX_BYTES = 9500000;
const MAX_CHANGES = 100;

// Each try cuts more, until the file fits. Sizes are in characters, and every cut is at the end of a line.
const CUTS = [
    { log: Infinity, text: Infinity },
    { log: 200000, text: 2000000 },
    { log: 50000, text: 500000 },
    { log: 10000, text: 100000 },
];

const size = (s) => Buffer.byteLength(s, 'utf8');

function keepStart(text, max) {
    if (text.length <= max) return null;
    const at = text.lastIndexOf('\n', max);
    return text.slice(0, at > 0 ? at : max);
}

function keepEnd(text, max) {
    if (text.length <= max) return null;
    const at = text.indexOf('\n', text.length - max);
    return text.slice(at >= 0 ? at + 1 : text.length - max);
}

const section = (title, lines) => ['', `=== ${title} ===`, ...lines];

function versionLines({ appVersion, raw }) {
    const out = [`ModRewind: ${appVersion || 'not known'}`];
    out.push(`Skyrim: ${raw && raw.gameVersion ? `${raw.gameVersion}${raw.runtime ? ` (${raw.runtime})` : ''}` : 'not known'}`);
    out.push(`ModRewind game plugin: ${(raw && raw.pluginVersion) || 'not known'}`);
    return out;
}

// The history's rows, newest first, from the changes not yet played and then each run's.
function recentChanges(view) {
    const rows = [];
    let count = 0;
    const groups = [(view && view.pending) || [], ...((view && view.runs) || []).map((r) => r.rows || [])];
    for (const group of groups) {
        for (const r of group) {
            if (count >= MAX_CHANGES) return { count, rows };
            rows.push(r);
            count += r.type === 'batch' ? r.rows.length : 1;
        }
    }
    return { count, rows };
}

// The part before the log. A crash or freeze: Save a report's own file. Anything else (the history's link, when the
// newest run did not end badly): how that run went, the recent changes and the mod list.
function mainText({ model, report, records, raw, modList, run, view, appVersion }) {
    if (model) return aiReport.build({ model, report, records, raw, modList, forAI: false, appVersion });
    const out = [`ModRewind report${appVersion ? ` (ModRewind ${appVersion})` : ''}`];
    const how = run ? [`Result: ${run.label || run.result}`, ...aiReport.runLines({}, raw).slice(1)] : ['ModRewind has no game run recorded yet.'];
    out.push(...section('The newest run', how));
    const changes = recentChanges(view);
    out.push(...section('Recent changes (newest first)', changes.count ? aiReport.changeLines(changes) : ['No changes recorded.']));
    out.push(...section('Mods and load order', aiReport.modListLines(modList)));
    return out.join('\n');
}

// -> the whole file, never over maxBytes. input: mainText's, plus appLog (text), who (lib/scrub.js identity) and maxBytes.
function build(input) {
    const { records = [], report = null, appLog = '', who, maxBytes = MAX_BYTES } = input;
    let out = '';
    let leftOut = [];
    for (const cut of CUTS) {
        leftOut = [];
        const shortened = (r, what) => {
            const kept = keepStart(String(r.text || ''), cut.text);
            if (kept === null) return r;
            leftOut.push(`The end of ${what} (${r.file}).`);
            return { ...r, text: kept };
        };
        const cutReport = report ? shortened(report, "Skyrim's crash report") : null;
        const cutRecords = records.map((r) => shortened(r, "Crash Logger's record"));
        let log = String(appLog).replace(/\s+$/, '');
        const keptLog = keepEnd(log, cut.log);
        if (keptLog !== null) { log = keptLog; leftOut.push("The older lines of ModRewind's own log."); }
        out = assemble({ ...input, report: cutReport, records: cutRecords }, log, leftOut, who);
        if (size(out) <= maxBytes) return out;
    }
    // Still too big (an enormous mod list or history): keep the start, and say so.
    leftOut.push('Everything after the point where this file stops.');
    const head = leftOut.map((l) => `- ${l}`).join('\r\n');
    let room = maxBytes - size(head) - 200;
    const buf = Buffer.from(out, 'utf8');
    while (room > 0 && (buf[room] & 0xc0) === 0x80) room--; // never half a letter
    const cut = buf.subarray(0, Math.max(0, room)).toString('utf8');
    const first = cut.indexOf('\r\n');
    const body = cut.slice(first, cut.lastIndexOf('\r\n'));
    return `${cut.slice(0, first)}\r\n\r\n=== Left out to keep this file small enough to send ===\r\n${head}${body}\r\n`;
}

function assemble(input, log, leftOut, who) {
    const main = mainText(input).replace(/\r\n/g, '\n').replace(/\s+$/, '').split('\n');
    const top = [];
    if (leftOut.length) top.push(...section('Left out to keep this file small enough to send', leftOut.map((l) => `- ${l}`)));
    top.push(...section('Versions', versionLines(input)));
    const lines = [main[0], ...top, ...main.slice(1), ...section("ModRewind's own log", [log || 'The log is empty.'])];
    return `${scrub(lines.join('\n'), who).replace(/\r?\n/g, '\r\n')}\r\n`;
}

// The new issue's address. Only ModRewind's own words go in it: nothing from any log.
function issueUrl({ model, appVersion }) {
    const version = `(ModRewind ${appVersion})`;
    let title = `Problem report ${version}`;
    if (model && model.kind === 'freeze') title = `Crash report: freeze ${version}`;
    else if (model) title = model.crashType ? `Crash report: ${model.crashType.headline} ${version}` : `Crash report ${version}`;
    const body = 'What were you doing when it happened?\n\n\n\nDrag the report file into this box.\n';
    return `${ISSUES_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}

// Reports made for an open pop-up, so Look at the report and Open GitHub use the very same text.
const prepared = new Map();
function keep(entry) {
    const id = crypto.randomBytes(8).toString('hex');
    prepared.set(id, entry);
    while (prepared.size > 5) prepared.delete(prepared.keys().next().value);
    return id;
}

const reportsDir = () => dataPath('reports');

// Writes a prepared report into ModRewind's reports folder and opens that folder with the file selected.
// -> the file's path, or null for a report no longer kept.
function save(id) {
    const entry = prepared.get(id);
    if (!entry) return null;
    fs.mkdirSync(reportsDir(), { recursive: true });
    const file = path.join(reportsDir(), entry.fileName);
    fs.writeFileSync(file, entry.text, 'utf8');
    return file;
}

module.exports = { build, issueUrl, keep, save, reportsDir, recentChanges, MAX_BYTES, ISSUES_URL };
