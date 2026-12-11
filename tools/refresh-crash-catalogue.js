'use strict';
// Builds lib/evidence/data/crash-fix-compendium.json, ModRewind's copy of Crash Fix Compendium's catalogue of known
// crashes, from the project's own repo (https://github.com/Yuof/CrashFixCompendium, GPL-3.0-or-later, by Yuof).
//
//   node tools/refresh-crash-catalogue.js --repo <local clone> --addrlib <Data\SKSE\Plugins folder with versionlib-1-6-1170-0.bin>
//   node tools/refresh-crash-catalogue.js --addrlib <...>          (clones the repo into a scratch folder first)
//
// For each fix: its key and one plain line from the README's fix table, and the signs from the start of its docs page
// (everything before the first "## " heading): the faulting addresses (`SkyrimSE.exe+070A2EE`), the registers
// ("RAX = 0"), the exception name and the game's own names the page says are on the stack or among the objects.
// Each SkyrimSE.exe address is also stored as its Address Library id and distance (read from the 1.6.1170 database),
// so the same place can be found in another AE version. lib/evidence/data/crash-fix-compendium.overrides.json adds
// or corrects signs a page states in a way this reader does not catch, drops addresses that are not where the crash
// happens, and names what a too common address needs beside it; the script prints what it could not read.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const addressLibrary = require('../lib/evidence/address-library');

const REPO_URL = 'https://github.com/Yuof/CrashFixCompendium';
const OUT = path.join(__dirname, '..', 'lib', 'evidence', 'data', 'crash-fix-compendium.json');
const OVERRIDES = path.join(__dirname, '..', 'lib', 'evidence', 'data', 'crash-fix-compendium.overrides.json');

function arg(name) {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : null;
}

// The README's fix table: | `Key` | what it fixes (`SkyrimSE.exe+...`). more |
function readmeLines(readme) {
    const out = {};
    for (const line of readme.split(/\r?\n/)) {
        const m = /^\|\s*`([A-Za-z0-9]+)`\s*\|\s*(.+?)\s*\|\s*$/.exec(line);
        if (!m) continue;
        let first = m[2].split(/(?<=\.)\s+(?=[A-Z])/)[0]; // first sentence
        first = first.replace(/\s*\(`[^`]*`[^)]*\)/g, '').replace(/`([^`]*)`/g, '$1').trim();
        out[m[1]] = first.endsWith('.') ? first : `${first}.`;
    }
    return out;
}

// A name of the game's own code or data the page says is on the stack or among the objects: a class or function
// (`NiObjectNET::LoadBinary`, `BSXAudio2DataSrc`, `hkbFootIkDriver`), never a plain word (`Release`).
const NAME_SIGN = /^(?:[A-Za-z0-9_]+::[A-Za-z0-9_~:]+|(?:[A-Z][a-z0-9]*){2,}[A-Za-z0-9_]*|hk[a-z][A-Za-z0-9_]+|[A-Z]{2,}[A-Za-z0-9_]+)$/;

function pageSigns(text) {
    const intro = text.split(/\r?\n## /)[0].split(/\r?\n/).slice(1).join('\n');
    const addresses = [];
    let lastModule = null;
    for (const m of intro.matchAll(/`([A-Za-z0-9_.!#$&-]+\.(?:exe|dll))?\+([0-9A-Fa-f]{3,})`/g)) {
        const module = m[1] || lastModule;
        if (!module) continue;
        lastModule = module;
        const offset = `0x${m[2].replace(/^0+(?=.)/, '').toUpperCase()}`;
        if (!addresses.some((a) => a.module.toLowerCase() === module.toLowerCase() && a.offset === offset)) addresses.push({ module, offset });
    }
    const registers = [];
    for (const m of intro.matchAll(/\b(R[A-Z0-9]{1,3}|r[a-z0-9]{1,3})`?\s*(?:=|is)\s*`?(0x[0-9A-Fa-f]+|\d+)\b/g)) {
        const reg = m[1].toUpperCase();
        if (!/^R(AX|BX|CX|DX|SI|DI|BP|SP|[89]|1[0-5])$/.test(reg)) continue;
        const value = /^0x/i.test(m[2]) ? `0x${m[2].slice(2).toUpperCase()}` : `0x${Number(m[2]).toString(16).toUpperCase()}`;
        if (!registers.some((r) => r.register === reg)) registers.push({ register: reg, value });
    }
    const exceptions = [...new Set([...intro.matchAll(/\b(EXCEPTION_[A-Z_]+)\b/g)].map((m) => m[1]))];
    const names = [];
    for (const m of intro.matchAll(/`([^`]+)`/g)) {
        const s = m[1].trim();
        if (/\+|\s|\.(dll|exe|ini|log|esp|esm|wav|mp3|ogg)$/i.test(s) || !NAME_SIGN.test(s) || s.length < 6) continue;
        if (/^(SkyrimSE|EXCEPTION_)/.test(s) || /^R[A-Z0-9]{1,3}$/.test(s)) continue;
        if (!names.includes(s)) names.push(s);
    }
    const ids = [...intro.matchAll(/Address Library (\d+)/g)].map((m) => Number(m[1]));
    return { addresses, registers, exceptions, names, ids };
}

function main() {
    const addrlibDir = arg('--addrlib');
    let repo = arg('--repo');
    if (!repo) {
        repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cfc-'));
        execFileSync('git', ['clone', '--depth', '1', REPO_URL, repo], { stdio: 'inherit' });
    }
    let commit = null;
    let committedAt = null;
    try {
        commit = execFileSync('git', ['-C', repo, 'log', '-1', '--format=%H'], { encoding: 'utf8' }).trim();
        committedAt = execFileSync('git', ['-C', repo, 'log', '-1', '--format=%cI'], { encoding: 'utf8' }).trim();
    } catch { /* not a git folder */ }
    const db = addressLibrary.forVersion(addrlibDir, '1.6.1170');
    if (!db) console.warn('No Address Library database for 1.6.1170: addresses are kept for 1.6.1170 only.');

    const lines = readmeLines(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'));
    const overrides = fs.existsSync(OVERRIDES) ? JSON.parse(fs.readFileSync(OVERRIDES, 'utf8')).fixes || {} : {};
    const docs = path.join(repo, 'docs');
    const fixes = [];
    for (const name of fs.readdirSync(docs).filter((n) => n.endsWith('.md') && n !== 'README.md').sort()) {
        const key = name.replace(/\.md$/, '');
        const signs = pageSigns(fs.readFileSync(path.join(docs, name), 'utf8'));
        const o = overrides[key] || {};
        for (const a of o.addAddresses || []) {
            if (!signs.addresses.some((b) => b.module.toLowerCase() === a.module.toLowerCase() && b.offset === a.offset)) signs.addresses.push(a);
        }
        const same = (a, b) => a.module.toLowerCase() === b.module.toLowerCase() && a.offset === b.offset;
        for (const r of o.removeAddresses || []) {
            if (!signs.addresses.some((a) => same(a, r))) console.warn(`${key}: the override removes ${r.module}+${r.offset}, which its page no longer has`);
            signs.addresses = signs.addresses.filter((a) => !same(a, r));
        }
        for (const n of o.needs || []) {
            for (const offset of n.offsets) {
                const at = signs.addresses.filter((a) => a.offset === offset);
                if (!at.length) console.warn(`${key}: the override needs signs at ${offset}, which its page no longer has`);
                for (const a of at) a.needs = n.anyOf;
            }
        }
        for (const r of o.addRegisters || []) signs.registers.push(r);
        for (const n of o.addNames || []) if (!signs.names.includes(n)) signs.names.push(n);
        if (o.removeNames) signs.names = signs.names.filter((n) => !o.removeNames.includes(n));
        for (const a of signs.addresses) {
            if (db && /^skyrim(se|vr)?\.exe$/i.test(a.module)) {
                const at = db.idAt(Number(a.offset));
                if (at) { a.id = at.id; a.idDelta = `0x${at.delta.toString(16).toUpperCase()}`; }
            }
        }
        const entry = {
            key,
            line: o.line || lines[key] || null,
            link: `${REPO_URL}/blob/main/docs/${name}`,
            game: '1.6.1170',
            faults: signs.addresses,
            registers: signs.registers,
            exceptions: signs.exceptions,
            names: signs.names,
        };
        if (!entry.line) console.warn(`${key}: no line in the README's fix table`);
        if (!entry.faults.length) console.warn(`${key}: no fixed address on its page; matched by nothing (add one in the overrides if it has one)`);
        fixes.push(entry);
    }
    const out = {
        about: "Known crashes from Crash Fix Compendium by Yuof (https://github.com/Yuof/CrashFixCompendium), GPL-3.0-or-later. The keys, the plain lines (from its README's fix table) and the signs (from the start of each docs page) are taken from that project; made by tools/refresh-crash-catalogue.js. See THIRD-PARTY-NOTICES.md.",
        source: REPO_URL,
        commit,
        committedAt,
        takenOn: new Date().toISOString().slice(0, 10),
        fixes,
    };
    fs.writeFileSync(OUT, `${JSON.stringify(out, null, 2)}\n`);
    console.log(`Wrote ${fixes.length} known crashes to ${path.relative(process.cwd(), OUT)}`);
}

if (require.main === module) main();
module.exports = { readmeLines, pageSigns };
