'use strict';
// Fetch and check before changing anything: every archive the undo needs (an older version, a removed mod) is found in
// Vortex's downloads or downloaded, and checked, before the first change. If one can't be had, the undo stops here
// with one line saying which and why, and nothing has changed.
//
// Where an archive comes from, in order (Vortex Collection Tools' order: the download record first, then the file):
//   1. the download Vortex recorded for it (its archiveId): finished, its file on disk, size and MD5 matching what
//      Vortex recorded where it recorded them;
//   2. another download of the same Nexus file, or with the same file name (a player who downloaded it again);
//   3. the file itself in Vortex's downloads folder, not registered (registered later, as the first change);
//   4. Nexus, for a Premium account (lib/undo/nexus.js); a free account gets the file's Nexus page instead.
// Installer choices that can't be replayed (only FOMOD choices can, recipe 14) stop it the same way.

const fs = require('fs');
const path = require('path');
const nexus = require('./nexus');
const { within } = require('../safe-input');

const NEEDS = new Set(['replace', 'reinstall']);

// Only whole numbers come out of Vortex's record: the Nexus address is built by nexus.js from these, never taken from the record.
const nexusIds = (rec) => {
    const ids = rec && rec.modInfo && rec.modInfo.nexus && rec.modInfo.nexus.ids;
    const whole = (n) => (Number.isSafeInteger(Number(n)) && Number(n) > 0 ? Number(n) : null);
    return ids && whole(ids.modId) && whole(ids.fileId) ? { modId: whole(ids.modId), fileId: whole(ids.fileId) } : {};
};
const label = (s) => (s.version ? `${s.name} ${s.version}` : s.name);

function fileOf(rec, folder) {
    if (!rec || !rec.localPath || !folder) return null;
    const full = within(folder, rec.localPath);
    if (!full) return null; // a record naming something outside the downloads folder
    try { return fs.statSync(full).isFile() ? full : null; } catch { return null; }
}

// A record whose file is there and matches what Vortex recorded. { file } or null.
async function checked(rec, folder) {
    if (!rec || (rec.state && rec.state !== 'finished')) return null;
    const file = fileOf(rec, folder);
    if (!file) return null;
    const size = fs.statSync(file).size;
    if (Number.isFinite(rec.size) && rec.size > 0 && rec.size !== size) return null;
    if (rec.fileMD5 && (await nexus.hashFileMd5(file)) !== rec.fileMD5) return null;
    return { file, size };
}

// steps: the plan's steps. live: { downloads (GET /downloads .files), downloadFolder, mods (GET /mods .mods) }.
// Returns { ok: true, found: { stepId: { archiveId } | { register: { id, file, fileName, fileSize } } } }
//      or { ok: false, stepId, name, reason, link? }.
async function fetchAll(steps, { downloads = {}, downloadFolder = null, mods = {}, newId = () => require('crypto').randomUUID(), onProgress = () => {} } = {}) {
    const found = {};
    const need = steps.filter((s) => NEEDS.has(s.kind));
    for (let i = 0; i < need.length; i++) {
        const s = need[i];
        onProgress({ index: i + 1, total: need.length, name: label(s) });
        const stop = (reason, extra) => ({ ok: false, stepId: s.id, name: label(s), reason, ...(extra || {}) });

        if (s.installerChoices && s.installerChoices.type !== undefined && s.installerChoices.type !== 'fomod') {
            return stop('cant-replay', { line: `${label(s)} can't be put back: its installer choices can't be repeated.` });
        }

        // 1 and 2: a download Vortex knows.
        const candidates = [];
        if (s.archiveId && downloads[s.archiveId]) candidates.push(s.archiveId);
        const src = s.source && typeof s.source === 'object' ? s.source : {};
        for (const [id, rec] of Object.entries(downloads)) {
            if (id === s.archiveId) continue;
            const ids = nexusIds(rec);
            const sameNexus = src.type === 'nexus' && src.fileId && String(ids.fileId) === String(src.fileId) && String(ids.modId) === String(src.modId);
            const sameName = s.archiveName && rec.localPath && path.basename(rec.localPath).toLowerCase() === String(s.archiveName).toLowerCase();
            if (sameNexus || sameName) candidates.push(id);
        }
        let hit = null;
        for (const id of candidates) {
            const holder = Object.keys(mods).find((m) => mods[m] && mods[m].archiveId === id);
            if (holder && holder !== s.modId) continue; // installed as another mod: Vortex would ask the player what to do
            if (await checked(downloads[id], downloadFolder)) { hit = id; break; }
        }
        if (hit) { found[s.id] = { archiveId: hit }; continue; }

        // 3. The file is in the downloads folder, but Vortex has no record of it.
        if (s.archiveName && downloadFolder && nexus.isArchiveName(s.archiveName)) {
            const file = path.join(downloadFolder, path.basename(s.archiveName));
            // A file Vortex does have a record of failed the check above (a broken or different download): never used.
            const known = Object.values(downloads).some((rec) => rec && rec.localPath && path.basename(rec.localPath).toLowerCase() === path.basename(file).toLowerCase());
            if (!known && fs.existsSync(file) && fs.statSync(file).isFile()) {
                found[s.id] = { register: { id: newId(), file, fileName: path.basename(file), fileSize: fs.statSync(file).size } };
                continue;
            }
        }

        // 4. Nexus.
        if (src.type !== 'nexus' || !src.modId || !src.fileId) {
            return stop('not-nexus', { line: `${label(s)} couldn't be downloaded: it's no longer in your downloads, and it didn't come from Nexus, so ModRewind can't fetch it again.` });
        }
        const link = nexus.filePage(src.game, src.modId, src.fileId);
        if (!downloadFolder) return stop('no-folder', { line: `${label(s)} couldn't be downloaded: Vortex didn't say where your downloads folder is.` });
        try {
            const d = await nexus.download({ game: src.game, modId: src.modId, fileId: src.fileId, destDir: downloadFolder, expect: { fileName: s.archiveName } });
            found[s.id] = { register: { id: newId(), file: d.file, fileName: d.fileName, fileSize: d.size }, downloaded: true };
        } catch (e) {
            if (e.code === 'NO_KEY' || e.code === 'NOT_PREMIUM' || e.code === 'BAD_KEY') {
                return stop('manual', { line: `${label(s)} couldn't be downloaded: it's no longer in your downloads. Download it from its Nexus page with Vortex, then try again.`, link });
            }
            return stop(e.code === 'GONE' ? 'gone' : 'download', { line: `${label(s)} couldn't be downloaded: ${e.message}.`.replace(/\.\.$/, '.'), link });
        }
    }
    return { ok: true, found };
}

module.exports = { fetchAll, checked, NEEDS, nexusIds };
