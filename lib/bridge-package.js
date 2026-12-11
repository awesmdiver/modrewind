'use strict';
// The vortex-bridge.zip that ships with this copy of ModRewind, and the Bridge version inside it. That version is what
// "a newer Vortex Bridge is ready" is measured against, so no hand-typed number can fall behind the file a person is
// told to install. Ported from Vortex Collection Tools' lib/bridge-package.js (the director's own project; semver
// swapped for bridge-client's versionAtLeast). The Show the Bridge button opens Explorer on the zip, as ModPacer does
// (its lib/helper-bundle.js); ModRewind never installs anything into Vortex nor writes its folders.
//
// Where the zip is: lib/shipped-files.js (plugins\ when installed; else beside the app, as scripts/build-bridge-zip.js writes it). MODREWIND_BRIDGE_ZIP points
// somewhere else (tests and the stand-in screenshot).

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_ENTRY_BYTES = 8 * 1024 * 1024; // info.json is a few hundred bytes; the Bridge's index.js is ~200 KB

function bridgeZipPath() {
    return process.env.MODREWIND_BRIDGE_ZIP ? path.resolve(process.env.MODREWIND_BRIDGE_ZIP) : require('./shipped-files').bridgeZip();
}

// Every entry of a plain zip (stored or deflated; no zip64), as { name, read() }. Names use '/'.
function zipEntries(zip) {
    let eocd = -1;
    for (let i = zip.length - 22; i >= 0 && i >= zip.length - 22 - 0xffff; i--) {
        if (zip.readUInt32LE(i) === EOCD_SIGNATURE) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip file');
    const count = zip.readUInt16LE(eocd + 10);
    let at = zip.readUInt32LE(eocd + 16);
    const entries = [];
    for (let n = 0; n < count; n++) {
        if (zip.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw new Error('damaged zip directory');
        const method = zip.readUInt16LE(at + 10);
        const packedSize = zip.readUInt32LE(at + 20);
        const nameLength = zip.readUInt16LE(at + 28);
        const extraLength = zip.readUInt16LE(at + 30);
        const commentLength = zip.readUInt16LE(at + 32);
        const localAt = zip.readUInt32LE(at + 42);
        const name = zip.toString('utf8', at + 46, at + 46 + nameLength).replace(/\\/g, '/');
        entries.push({
            name,
            read() {
                if (zip.readUInt32LE(localAt) !== LOCAL_SIGNATURE) throw new Error('damaged zip entry');
                const start = localAt + 30 + zip.readUInt16LE(localAt + 26) + zip.readUInt16LE(localAt + 28);
                const packed = zip.subarray(start, start + packedSize);
                if (method === 0) return packed;
                if (method === 8) return zlib.inflateRawSync(packed, { maxOutputLength: MAX_ENTRY_BYTES });
                throw new Error(`unsupported zip compression method ${method}`);
            },
        });
        at += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

function readZipEntry(zip, wantedName) {
    const entry = zipEntries(zip).find((e) => e.name === wantedName);
    if (!entry) throw new Error(`${wantedName} is not in the zip`);
    return entry.read();
}

// The files the Bridge loads that the zip lacks: from index.js, every relative require('./...'). [] = complete.
const RELATIVE_REQUIRE = /\brequire\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g;
function missingBridgeRuntimeFiles(zip) {
    const byName = new Map(zipEntries(zip).map((e) => [e.name, e]));
    const missing = new Set();
    const seen = new Set();
    const queue = ['index.js'];
    while (queue.length) {
        const name = queue.shift();
        if (seen.has(name)) continue;
        seen.add(name);
        const entry = byName.get(name);
        if (!entry) { missing.add(name); continue; }
        if (!name.endsWith('.js')) continue;
        const text = entry.read().toString('utf8');
        for (const m of text.matchAll(RELATIVE_REQUIRE)) {
            const target = path.posix.normalize(path.posix.join(path.posix.dirname(name), m[2]));
            const found = [target, `${target}.js`, `${target}.json`, `${target}/index.js`].find((c) => byName.has(c));
            queue.push(found || (path.posix.extname(target) ? target : `${target}.js`));
        }
    }
    return [...missing];
}

// The version in the zip's own info.json (the file Vortex reads). Throws with the reason.
function readBridgeZipVersion(zipPath) {
    const text = readZipEntry(fs.readFileSync(zipPath), 'info.json').toString('utf8').replace(/^﻿/, '');
    const version = JSON.parse(text).version;
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+/.test(version)) throw new Error('info.json in the zip has no readable version');
    return version;
}

let cached = null; // { key, result }

// { zipPath, version, error }: version is null when there is no zip or it cannot be read.
function getShippedBridge() {
    const zipPath = bridgeZipPath();
    let key;
    try {
        const stat = fs.statSync(zipPath);
        key = `${zipPath}|${stat.size}|${stat.mtimeMs}`;
    } catch {
        return { zipPath, version: null, error: 'not found' };
    }
    if (cached && cached.key === key) return cached.result;
    let result;
    try { result = { zipPath, version: readBridgeZipVersion(zipPath), error: null }; } catch (e) { result = { zipPath, version: null, error: e.message }; }
    cached = { key, result };
    return result;
}

// Has a Bridge ever answered on this PC? Until one has, and Vortex is here, the page offers the first-install steps.
const answeredFile = () => require('./data-dir').dataPath('bridge-answered.json');
function noteAnswered() {
    const dataDir = require('./data-dir');
    if (!dataDir.readJsonCached(answeredFile(), null)) dataDir.writeJsonAtomic(answeredFile(), { at: Date.now() });
}
// A change history kept from before says so too.
const answered = () => !!require('./data-dir').readJsonCached(answeredFile(), null) || !!require('./history-store').currentGame();

// Is Vortex on this PC? Only looked at. MODREWIND_VORTEX_DATA points somewhere else (tests).
function vortexInstalled() {
    const dir = process.env.MODREWIND_VORTEX_DATA || (process.env.APPDATA ? path.join(process.env.APPDATA, 'Vortex') : null);
    return !!dir && fs.existsSync(dir);
}

// VCT's "out of date" rule: the running Bridge is older than the one in the zip. No version reported = old.
function isOutOfDate(runningVersion, shippedVersion, versionAtLeast = require('./bridge-client').versionAtLeast) {
    if (!shippedVersion) return false;
    if (!runningVersion) return true;
    return !versionAtLeast(runningVersion, shippedVersion);
}

// Opens Explorer on the zip, file selected (lib/show-file.js: its answer). null when there is no zip to show.
async function show() {
    const zip = bridgeZipPath();
    if (!require('./safe-input').safeForExplorer(zip)) return null;
    try { if (!fs.statSync(zip).isFile()) return null; } catch { return null; }
    return require('./show-file').show(zip);
}

module.exports = { bridgeZipPath, readZipEntry, readBridgeZipVersion, missingBridgeRuntimeFiles, getShippedBridge, isOutOfDate, show, noteAnswered, answered, vortexInstalled };
