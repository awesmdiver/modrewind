'use strict';
// A made-up evening for the undo tests: a starting picture (the last good run), eight changes after it, and the
// Vortex those changes left behind. Every name is invented.
//
//   good run  Alpha Shaders 2.0.0, Bravo Camera on, Delta Pipeline 0.4.2 (with a load-after rule), Echo Weaver 0.10.0;
//             plugins Alpha.esp, Bravo.esp, Delta.esp, all on, in that order
//   then      2 Alpha updated to 2.0.1      3 Bravo turned off        4 Charlie Presets installed
//             5 Echo updated to 0.11.0      6 Delta removed           7 a rule on Charlie
//             8 Bravo.esp turned off        9 Alpha.esp moved after Bravo.esp

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BASE = Date.parse('2026-11-21T18:00:00.000Z');
const at = (m) => new Date(BASE + m * 60000).toISOString();
const md5 = (t) => crypto.createHash('md5').update(t).digest('hex');

const nexusSrc = (modId, fileId) => ({ type: 'nexus', game: 'skyrimse', modId, fileId });

function pictureMods() {
    return {
        alpha: { name: 'Alpha Shaders', version: '2.0.0', archiveId: 'dl-alpha-200', archiveName: 'Alpha Shaders 2.0.0.7z', fileId: 200, source: nexusSrc(11, 200), installerChoices: null, rules: [], state: 'installed' },
        bravo: { name: 'Bravo Camera', version: '1.5', archiveId: 'dl-bravo-15', archiveName: 'Bravo Camera 1.5.zip', fileId: 15, source: nexusSrc(12, 15), installerChoices: null, rules: [], state: 'installed' },
        delta: { name: 'Delta Pipeline', version: '0.4.2', archiveId: 'dl-delta-042', archiveName: 'Delta Pipeline 0.4.2.7z', fileId: 42, source: nexusSrc(14, 42), installerChoices: { type: 'fomod', options: [{ name: 'Main', groups: [] }] }, rules: [{ type: 'after', reference: { id: 'alpha' } }], state: 'installed' },
        echo: { name: 'Echo Weaver', version: '0.10.0', archiveId: 'dl-echo-010', archiveName: 'Echo Weaver 0.10.0.7z', fileId: 10, source: nexusSrc(15, 10), installerChoices: null, rules: [], state: 'installed' },
    };
}

function story() {
    let seq = 0;
    const entries = [];
    const add = (m, kind, fields = {}) => {
        seq += 1;
        entries.push({ seq, time: at(m), game: 'skyrimse', profileId: 'default', profileName: 'Default', modId: null, modName: null, kind, before: null, after: null, source: 'unknown', batch: null, ...fields });
        return seq;
    };
    add(0, 'recordingStarted');
    add(30, 'updated', { modId: 'alpha', modName: 'Alpha Shaders', before: { version: '2.0.0', archiveId: 'dl-alpha-200', archiveName: 'Alpha Shaders 2.0.0.7z', fileId: 200, installerChoices: null }, after: { version: '2.0.1', archiveId: 'dl-alpha-201', archiveName: 'Alpha Shaders 2.0.1.7z', fileId: 201, installerChoices: null } });
    add(31, 'disabled', { modId: 'bravo', modName: 'Bravo Camera', before: { enabled: true }, after: { enabled: false } });
    add(32, 'installed', { modId: 'charlie', modName: 'Charlie Presets', after: { name: 'Charlie Presets', version: '1.0', archiveId: 'dl-charlie-10', archiveName: 'Charlie Presets 1.0.zip', fileId: 1, source: 'unknown', installerChoices: null, rules: [], state: 'installed' } });
    add(33, 'updated', { modId: 'echo', modName: 'Echo Weaver', before: { version: '0.10.0', archiveId: 'dl-echo-010', archiveName: 'Echo Weaver 0.10.0.7z', fileId: 10, installerChoices: null }, after: { version: '0.11.0', archiveId: 'dl-echo-011', archiveName: 'Echo Weaver 0.11.0.7z', fileId: 11, installerChoices: null } });
    add(34, 'disabled', { modId: 'delta', modName: 'Delta Pipeline', before: { enabled: true }, after: { enabled: false } });
    add(34.1, 'removed', { modId: 'delta', modName: 'Delta Pipeline', before: pictureMods().delta });
    add(35, 'ruleAdded', { modId: 'charlie', modName: 'Charlie Presets', after: { type: 'after', reference: { id: 'bravo' } } });
    add(36, 'pluginDisabled', { plugin: 'Bravo.esp', pluginId: 'bravo.esp', before: { enabled: true }, after: { enabled: false } });
    add(37, 'loadOrderMoved', { plugin: 'Alpha.esp', pluginId: 'alpha.esp', before: { loadOrder: 0, after: null }, after: { loadOrder: 1, after: 'bravo.esp' } });

    const picture = {
        format: 1, gameId: 'skyrimse', takenAt: at(0), seq: 1, activeProfileId: 'default',
        profiles: { default: { name: 'Default', enabled: { alpha: true, bravo: true, delta: true, echo: true } } },
        mods: pictureMods(),
        plugins: { profileId: 'default', entries: {
            'alpha.esp': { name: 'Alpha.esp', enabled: true, loadOrder: 0 },
            'bravo.esp': { name: 'Bravo.esp', enabled: true, loadOrder: 1 },
            'delta.esp': { name: 'Delta.esp', enabled: true, loadOrder: 2 },
        } },
    };
    return { entries, picture, at, BASE };
}

// The archives, as files in a stand-in downloads folder, and Vortex's records of them.
const ARCHIVES = {
    'dl-alpha-200': { file: 'Alpha Shaders 2.0.0.7z', bytes: 'alpha 2.0.0', version: '2.0.0', nexus: [11, 200] },
    'dl-alpha-201': { file: 'Alpha Shaders 2.0.1.7z', bytes: 'alpha 2.0.1', version: '2.0.1', nexus: [11, 201] },
    'dl-bravo-15': { file: 'Bravo Camera 1.5.zip', bytes: 'bravo 1.5', version: '1.5', nexus: [12, 15] },
    'dl-charlie-10': { file: 'Charlie Presets 1.0.zip', bytes: 'charlie 1.0', version: '1.0' },
    'dl-delta-042': { file: 'Delta Pipeline 0.4.2.7z', bytes: 'delta 0.4.2', version: '0.4.2', nexus: [14, 42] },
    'dl-echo-010': { file: 'Echo Weaver 0.10.0.7z', bytes: 'echo 0.10.0', version: '0.10.0', nexus: [15, 10] },
    'dl-echo-011': { file: 'Echo Weaver 0.11.0.7z', bytes: 'echo 0.11.0', version: '0.11.0', nexus: [15, 11] },
};

// Writes the downloads and staging folders under `root` and returns the Vortex those changes left behind.
function vortexNow(root, { leaveOut = [] } = {}) {
    const downloadFolder = path.join(root, 'downloads');
    const stagingFolder = path.join(root, 'staging');
    fs.mkdirSync(downloadFolder, { recursive: true });
    fs.mkdirSync(stagingFolder, { recursive: true });
    const downloads = {};
    const versionOf = {};
    for (const [id, a] of Object.entries(ARCHIVES)) {
        versionOf[id] = a.version;
        if (leaveOut.includes(id)) continue;
        fs.writeFileSync(path.join(downloadFolder, a.file), a.bytes);
        downloads[id] = { localPath: a.file, state: 'finished', size: Buffer.byteLength(a.bytes), fileMD5: md5(a.bytes), game: ['skyrimse'], version: a.version, ...(a.nexus ? { modInfo: { nexus: { ids: { modId: a.nexus[0], fileId: a.nexus[1] } } } } : {}) };
    }
    const mod = (id, name, version, archiveId, rules = []) => {
        fs.mkdirSync(path.join(stagingFolder, id), { recursive: true });
        fs.writeFileSync(path.join(stagingFolder, id, `${name}.esp`), 'x');
        return { id, state: 'installed', archiveId, installationPath: id, attributes: { name, version }, rules };
    };
    return {
        mods: {
            alpha: mod('alpha', 'Alpha Shaders', '2.0.1', 'dl-alpha-201'),
            bravo: mod('bravo', 'Bravo Camera', '1.5', 'dl-bravo-15'),
            charlie: mod('charlie', 'Charlie Presets', '1.0', 'dl-charlie-10', [{ type: 'after', reference: { id: 'bravo' } }]),
            echo: mod('echo', 'Echo Weaver', '0.11.0', 'dl-echo-011'),
        },
        profiles: { default: { name: 'Default', enabled: { alpha: true, charlie: true, echo: true } } },
        active: 'default',
        downloads, versionOf,
        plugins: [{ name: 'Bravo.esp', enabled: false }, { name: 'Alpha.esp', enabled: true }],
        paths: { stagingFolder, downloadFolder },
    };
}

module.exports = { story, vortexNow, ARCHIVES, md5 };
