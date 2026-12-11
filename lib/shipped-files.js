'use strict';
// Where the two zips a person installs in their mod manager are. The installed app keeps both in plugins\ beside
// server.js (scripts/build-installer.js puts them there). Run from the project they are where our builds leave them:
// vortex-bridge.zip in the root and the game plugin in github-releases\game-plugin\.

const fs = require('fs');
const path = require('path');
const { INSTALLED_MARKER } = require('./data-dir');

const APP_ROOT = path.join(__dirname, '..');
const installed = (appRoot) => fs.existsSync(path.join(appRoot, INSTALLED_MARKER));

const gamePluginFolder = (appRoot = APP_ROOT) => (installed(appRoot) ? path.join(appRoot, 'plugins') : path.join(appRoot, 'github-releases', 'game-plugin'));
const bridgeZip = (appRoot = APP_ROOT) => path.join(appRoot, ...(installed(appRoot) ? ['plugins'] : []), 'vortex-bridge.zip');

module.exports = { gamePluginFolder, bridgeZip };
