'use strict';
// The game plugin's mod zip, named ModRewind_<version>.zip (lib/shipped-files.js says which folder). When there are no game runs yet, the page offers a button that opens Explorer on that
// zip, the way ModPacer shows the Vortex Bridge zip (its lib/helper-bundle.js): Explorer opens the folder with the zip
// selected. Never copies or installs anything; the person drops the zip into their mod manager themselves.
// MODREWIND_GAME_PLUGIN_ZIP points elsewhere (tests and the stand-in screenshot).

const fs = require('fs');
const path = require('path');
const showFile = require('./show-file');
const { safeForExplorer } = require('./safe-input');
const { compareVersions } = require('./timeline');
const { gamePluginFolder } = require('./shipped-files');

const ZIP_PATTERN = /^ModRewind_(\d[0-9A-Za-z.]*)\.zip$/i;
const folder = () => gamePluginFolder();

// The zip to show: the newest ModRewind_<version>.zip in the folder, or null when there is none.
function zipPath() {
    if (process.env.MODREWIND_GAME_PLUGIN_ZIP) return process.env.MODREWIND_GAME_PLUGIN_ZIP;
    let names = [];
    try { names = fs.readdirSync(folder()); } catch { return null; }
    const zips = names.map((n) => ({ n, v: (n.match(ZIP_PATTERN) || [])[1] })).filter((z) => z.v);
    if (!zips.length) return null;
    zips.sort((a, b) => compareVersions(b.v, a.v) || 0);
    return path.join(folder(), zips[0].n);
}

function zipExists() {
    const p = zipPath();
    try { return !!p && fs.statSync(p).isFile(); } catch { return false; }
}

// The zip's file name (what the page tells the player to drop into Vortex), or null when there is no zip.
function zipName() {
    return zipExists() ? path.basename(zipPath()) : null;
}

// Opens Explorer on the zip (lib/show-file.js: its answer). null when there is no zip to show.
async function show() {
    if (!zipExists() || !safeForExplorer(zipPath())) return null;
    return showFile.show(zipPath());
}

module.exports = { zipPath, zipExists, zipName, show };
