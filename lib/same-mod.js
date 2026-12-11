'use strict';
// Is one mod another version of the other? The rule of our Vortex Collection Tools (lib/duplicate-version-lists.js:
// logicalName and fileMatch, Vortex's own grouping; logicalKey and sameLine; differentModsWithSameIds, with sameThing
// in lib/ucv2-continue-classify.js), on what the Bridge's history holds for a mod:
// { name, version, fileId, archiveId, archiveName, source: { type: 'nexus', modId, fileId },
//   logicalFileName, newestFileId, fileMD5, fileSize }.
// The last four come with Vortex Bridge 0.38.0 and are left out when Vortex has none; without them (an older Bridge,
// older history) the names decide, so a missing one never says anything.

const has = (v) => v !== undefined && v !== null && v !== '';
const normalize = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, '');
const stemOf = (file) => String(file || '').replace(/\.(zip|7z|rar|fomod)$/i, '');

const nexusModId = (m) => (m && m.source && m.source.type === 'nexus' && has(m.source.modId) ? String(m.source.modId) : null);
const nexusFileId = (m) => (m && has(m.fileId) ? String(m.fileId) : m && m.source && has(m.source.fileId) ? String(m.source.fileId) : null);
const md5Of = (m) => (m && has(m.fileMD5) ? String(m.fileMD5).toLowerCase() : null);
// Vortex writes "unknown" for a newer file it cannot name. It names no file, so it matches nothing here (Vortex groups
// two of them on a page, which would take a patch for its mod).
const newestOf = (m) => (m && has(m.newestFileId) && m.newestFileId !== 'unknown' ? String(m.newestFileId) : null);

// The file name Nexus gave, read back from the download's name: "<name>-<mod id>-<version>-<time>" (Collection Tools'
// downloadFacts) or Vortex's newer "<name> <mod id> <version> <date> <code>".
function nameInArchive(m) {
    const stem = stemOf(m.archiveName);
    const found = stem.match(/^(.+?)-(\d+)(?:-[0-9a-z]+)*-\d{9,}(?:\.\d+)?$/i) || stem.match(/^(.+?) (\d+) \S+ \d{4}-\d\d-\d\dT\d\d-\d\dZ \S+$/);
    return found && found[2] === nexusModId(m) ? found[1] : null;
}

// logicalKey, for each place the logical file name can be read: Vortex's own record of it, what Vortex shows (the
// logical file name unless the player renamed the mod) and the download's own name.
function logicalKeys(m) {
    return [m.logicalFileName, m.name, nameInArchive(m)].filter(Boolean)
        .map((name) => normalize(m.version ? String(name).split(String(m.version)).join('') : name))
        .filter(Boolean);
}

// Two records with one Nexus file id but other downloads and other names are two mods, one wearing the other's details.
function differentModsWithSameIds(a, b) {
    if (!nexusFileId(a) || nexusFileId(a) !== nexusFileId(b)) return false;
    if ((a.archiveId && a.archiveId === b.archiveId) || (a.archiveName && a.archiveName === b.archiveName)) return false;
    if (md5Of(a) && md5Of(b)) return md5Of(a) !== md5Of(b);
    const [x, y] = [a, b].map((m) => logicalKeys(m));
    if (!x.length || !y.length) return false; // can't tell: leave the grouping as it is
    return !x.some((k) => y.includes(k));
}

// fileMatch's other half: Vortex's update check found one newest file for both, whatever the author has called it since.
// Right after an install that is the new file's own number, which Vortex may fill in too late to be in the history.
function sameNewestFile(a, b) {
    const [x, y] = [newestOf(a), newestOf(b)];
    return (!!x && (x === y || x === nexusFileId(b))) || (!!y && y === nexusFileId(a));
}

// sameLine: the same download, or the same Nexus page and the same line of files. Being on one page is not enough: a
// patch or add-on there is another file with another name.
function sameLine(a, b) {
    if (!a || !b) return false;
    if (md5Of(a) && md5Of(a) === md5Of(b)) return true;
    if (!nexusModId(a) || nexusModId(a) !== nexusModId(b)) return false;
    if (differentModsWithSameIds(a, b)) return false;
    if (nexusFileId(a) && nexusFileId(a) === nexusFileId(b)) return true;
    if (sameNewestFile(a, b)) return true;
    const keys = logicalKeys(b);
    return logicalKeys(a).some((k) => keys.includes(k));
}

// For a mod installed by hand (no Nexus details): the two names are the same once the version is taken out.
function namesDifferOnlyByVersion(a, b) {
    if (!a || !b || (nexusModId(a) && nexusModId(b))) return false;
    const bare = (m) => {
        let name = stemOf(m.name);
        if (m.version) name = name.split(String(m.version)).join('');
        // "1.2.3", "v2", "v1-4" standing on their own; a plain number ("Mod 2") is part of the name.
        return normalize(name.replace(/(^|[\s_(\[-])(v\d+(?:[._-]\d+)*|\d+(?:\.\d+)+)[a-z]?(?=$|[\s_)\]-])/gi, '$1'));
    };
    return !!bare(a) && bare(a) === bare(b);
}

module.exports = { sameLine, differentModsWithSameIds, namesDifferOnlyByVersion };
