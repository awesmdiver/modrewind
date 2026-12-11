'use strict';
// Downloads one exact Nexus file (mod id + file id) for the undo. Ported from Vortex Collection Tools'
// lib/nexus-mod-download.js (checkPremiumStatus, resolveDownloadLink, downloadModArchive, plainDownloadReason) and
// ModPacer's lib/nexus.js (nexusMessageOf, plainNexusError, the allowed download hosts).
//
// The same rule both follow, and Vortex itself: Nexus only hands a direct download link to a Premium account ("nexusmods
// can't let users download files directly from client, without showing ads"). A free account is never worked around:
// the undo stops before changing anything and gives the file's Nexus page instead, so the player downloads it with
// Vortex's own button and tries again (lib/undo/archives.js then finds it in Vortex's downloads).
//
// The key: data/settings.json { "nexusApiKey": "..." } or NEXUS_API_KEY. It is never logged or shown.
// MODREWIND_NEXUS_URL points the calls at a stand-in for tests.

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { pipeline } = require('stream');
const { dataPath, readJson } = require('../data-dir');
const { APP_VERSION } = require('../app-version');

const APP_NAME = 'modrewind';
const TIMEOUT_MS = 60000;
const NEXUS_DOWNLOAD_HOSTS = [/\.nexusmods\.com$/i, /\.nexus-cdn\.com$/i, /^nexusmods\.com$/i];

// Vortex's game ids to Nexus's game names.
const DOMAINS = { skyrimse: 'skyrimspecialedition', skyrimvr: 'skyrimspecialedition', skyrim: 'skyrim', skyrimspecialedition: 'skyrimspecialedition' };
const domainOf = (game) => DOMAINS[String(game || '').toLowerCase()] || 'skyrimspecialedition';

function apiKey() {
    const s = readJson(dataPath('settings.json'), {});
    const k = (s && typeof s.nexusApiKey === 'string' && s.nexusApiKey.trim()) || (process.env.NEXUS_API_KEY || '').trim();
    return k || null;
}

// The test switch's address, only when the key can safely go there: https, or http to this PC itself (the stand-in the
// tests start). Anything else is ignored, so the key never travels in plain text (security review S4).
function standIn() {
    try {
        const u = new URL(process.env.MODREWIND_NEXUS_URL || '');
        const here = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
        return u.protocol === 'https:' || (u.protocol === 'http:' && here) ? u : null;
    } catch { return null; }
}

function base() {
    const s = standIn();
    return s ? s.origin : 'https://api.nexusmods.com';
}

// The page a player opens to download one file by hand.
function filePage(game, modId, fileId) {
    return `https://www.nexusmods.com/${domainOf(game)}/mods/${Number(modId)}?tab=files${fileId ? `&file_id=${Number(fileId)}` : ''}`;
}

function get(url, headers) {
    return new Promise((resolve, reject) => {
        const lib = url.startsWith('http:') ? http : https;
        const req = lib.get(url, { headers, timeout: TIMEOUT_MS }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('error', reject);
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('timeout', () => req.destroy(Object.assign(new Error('Nexus took too long to answer.'), { code: 'ETIMEDOUT' })));
        req.on('error', reject);
    });
}

// ModPacer's nexusMessageOf: Nexus's own one-line reason, never the whole body.
function nexusMessageOf(text) {
    let m = '';
    try { const j = JSON.parse(text); if (j && typeof j.message === 'string') m = j.message; } catch { m = String(text || '').split(/\r?\n/).find((l) => l.trim()) || ''; }
    return m.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
}

async function api(apiPath, key) {
    let r;
    try {
        r = await get(`${base()}${apiPath}`, { apikey: key, 'Application-Name': APP_NAME, 'Application-Version': APP_VERSION });
    } catch (e) {
        throw Object.assign(new Error("ModRewind couldn't reach Nexus. Check your internet connection."), { code: 'OFFLINE' });
    }
    if (r.status === 401) throw Object.assign(new Error("your Nexus API key doesn't look valid"), { code: 'BAD_KEY' });
    if (r.status !== 200) {
        const msg = nexusMessageOf(r.text);
        // Nexus says only "Mod not available" for a removed or hidden mod; it never says who removed it or why.
        if ((r.status === 403 || r.status === 404) && (/not available/i.test(msg) || r.status === 404)) {
            throw Object.assign(new Error('Nexus says it isn\'t available anymore (it may have been removed or hidden)'), { code: 'GONE' });
        }
        throw Object.assign(new Error(msg ? `Nexus said: ${msg}` : `Nexus refused the request (HTTP ${r.status})`), { code: 'HTTP' });
    }
    return JSON.parse(r.text);
}

let premiumCache = null;
async function isPremium(key) {
    if (premiumCache && premiumCache.key === key && Date.now() - premiumCache.at < 5 * 60 * 1000) return premiumCache.premium;
    const j = await api('/v1/users/validate.json', key);
    premiumCache = { key, premium: !!j.is_premium, at: Date.now() };
    return premiumCache.premium;
}

function hashFileMd5(file) {
    return new Promise((resolve, reject) => {
        const h = crypto.createHash('md5');
        fs.createReadStream(file).on('data', (d) => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
    });
}

// Only archives a mod manager installs: nothing else is ever saved into Vortex's downloads folder.
const ARCHIVE_EXT = /\.(7z|zip|rar)$/i;
const isArchiveName = (name) => ARCHIVE_EXT.test(String(name || ''));

function allowedHost(u) {
    try {
        const url = new URL(u);
        const s = standIn();
        if (s && url.origin === s.origin) return true;
        return url.protocol === 'https:' && NEXUS_DOWNLOAD_HOSTS.some((re) => re.test(url.hostname));
    } catch { return false; }
}

function downloadTo(url, dest, redirects = 5) {
    return new Promise((resolve, reject) => {
        if (!allowedHost(url)) { reject(Object.assign(new Error('Nexus sent the download somewhere else'), { code: 'HOST' })); return; }
        const lib = url.startsWith('http:') ? http : https;
        let writing = false; // once the file is open, only pipeline settles: it closes the file first, so it can be removed
        let stalled = null;
        const req = lib.get(url, { timeout: TIMEOUT_MS }, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
                res.resume();
                let next;
                try { next = new URL(res.headers.location, url).href; } catch { reject(Object.assign(new Error('Nexus sent the download somewhere else'), { code: 'HOST' })); return; }
                downloadTo(next, dest, redirects - 1).then(resolve, reject);
                return;
            }
            if (res.statusCode !== 200) { res.resume(); reject(Object.assign(new Error(`the download server returned an error (HTTP ${res.statusCode})`), { code: 'HTTP' })); return; }
            writing = true;
            pipeline(res, fs.createWriteStream(dest), (e) => { if (e) reject(stalled || e); else resolve(); });
        });
        req.on('timeout', () => { stalled = Object.assign(new Error('the download stopped because data stopped arriving'), { code: 'STALLED' }); req.destroy(stalled); });
        req.on('error', (e) => { if (!writing) reject(e); });
    });
}

// Downloads mod id + file id into destDir under Nexus's own file name. Checks the size and MD5 when they are known.
// Returns { file, fileName, size, md5 }. Throws with .code: NO_KEY, NOT_PREMIUM, BAD_KEY, GONE, OFFLINE, HTTP, MISMATCH.
async function download({ game, modId, fileId, destDir, expect = {} }) {
    const key = apiKey();
    if (!key) throw Object.assign(new Error('no Nexus API key'), { code: 'NO_KEY' });
    if (!(await isPremium(key))) throw Object.assign(new Error('not Premium'), { code: 'NOT_PREMIUM' });
    const g = domainOf(game);
    const links = await api(`/v1/games/${g}/mods/${Number(modId)}/files/${Number(fileId)}/download_link.json`, key);
    const first = (Array.isArray(links) ? links : [links])[0];
    const uri = first && (first.URI || first.uri);
    if (!uri) throw Object.assign(new Error('Nexus gave no download address'), { code: 'HTTP' });
    let fileName = null;
    try { const d = await api(`/v1/games/${g}/mods/${Number(modId)}/files/${Number(fileId)}.json`, key); fileName = d && d.file_name; } catch { /* the plain name below */ }
    fileName = path.basename(String(fileName || expect.fileName || `mod-${modId}-file-${fileId}.7z`)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
    if (!isArchiveName(fileName)) throw Object.assign(new Error('the file Nexus has for it is not a .7z, .zip or .rar archive'), { code: 'HTTP' });
    fs.mkdirSync(destDir, { recursive: true });
    const temp = path.join(destDir, `.modrewind-${Number(modId)}-${Number(fileId)}-${process.pid}.part`);
    try {
        await downloadTo(uri, temp);
    } catch (e) {
        fs.rmSync(temp, { force: true });
        throw Object.assign(new Error(e.code === 'HOST' ? e.message : (e.message || 'the download was cut off before it finished')), { code: e.code === 'HOST' ? 'HTTP' : 'DOWNLOAD' });
    }
    const size = fs.statSync(temp).size;
    const md5 = await hashFileMd5(temp);
    if ((expect.md5 && md5 !== expect.md5) || (!expect.md5 && expect.size && size !== expect.size)) {
        fs.rmSync(temp, { force: true });
        throw Object.assign(new Error("the downloaded file doesn't match the one you had"), { code: 'MISMATCH' });
    }
    let file = path.join(destDir, fileName);
    if (fs.existsSync(file)) {
        // The same bytes are already there: keep that copy (VCT's placeDownload reuses the same bytes, never piles up copies).
        if ((await hashFileMd5(file)) === md5) { fs.rmSync(temp, { force: true }); return { file, fileName, size, md5 }; }
        const ext = path.extname(fileName);
        file = path.join(destDir, `${path.basename(fileName, ext)} (ModRewind)${ext}`);
    }
    fs.renameSync(temp, file);
    return { file, fileName: path.basename(file), size, md5 };
}

module.exports = { _base: base, isArchiveName, download, apiKey, isPremium, filePage, domainOf, hashFileMd5, nexusMessageOf, _reset: () => { premiumCache = null; } };
