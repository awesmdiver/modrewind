'use strict';
// The application a program belongs to, from what lib/pc-watch.js's helper read while it ran: shown as
// "Alienware Command Center (AWCC.UCSubAgent.exe)", or the file name alone when there is no name. Never guessed.
// The name is worked out when the reading is taken and saved with the record, so older records keep the file name.

// Windows' own only. Checked on Windows 11 (2026-12-10): these have no name to read, or (MsMpEng) one that doesn't say
// what a player calls it.
const WINDOWS_OWN = {
    'msmpeng.exe': 'Windows Defender',
    system: 'Windows',
    'secure system': 'Windows',
    registry: 'Windows',
    'memory compression': 'Windows',
};
const LONGEST = 80;
const WINDOWS_PRODUCT = /^Microsoft Windows(?: Operating System)?$/i; // on every part of Windows: says nothing more

function clean(text) {
    const t = String(text || '').replace(/[®©™]|\((?:R|TM|C)\)/gi, '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
    return t.length > LONGEST ? `${t.slice(0, LONGEST - 1).trim()}…` : t;
}

// file: the program's file name. about: { product, desc } from the file itself. ownerName: the file is the program that
// started a shared engine, so its name may be the same as its file's ("Slack").
function fromFile(file, about, { ownerName = false } = {}) {
    const low = String(file || '').toLowerCase();
    if (Object.prototype.hasOwnProperty.call(WINDOWS_OWN, low)) return WINDOWS_OWN[low];
    const stem = low.replace(/\.exe$/, '');
    // A path-like value, or only the file name again, is not a name.
    const usable = (c) => !!c && !c.includes('\\') && (ownerName || (c.toLowerCase() !== low && c.toLowerCase() !== stem));
    const product = clean(about && about.product);
    const desc = clean(about && about.desc);
    if (WINDOWS_PRODUCT.test(product)) return usable(desc) ? desc : 'Windows';
    if (usable(product)) return product;
    return usable(desc) ? desc : null;
}

// One entry of the helper's lists. A shared engine (msedgewebview2.exe) is named for whoever started it, when known.
function appFor(p) {
    const owner = p && p.owner && typeof p.owner.name === 'string' ? fromFile(p.owner.name, p.owner, { ownerName: true }) : null;
    return owner || fromFile(p && p.name, p);
}

const label = (p) => (p.app ? `${p.app} (${p.name})` : p.name);

module.exports = { appFor, fromFile, label };
