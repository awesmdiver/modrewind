'use strict';
// In an installed copy the MODREWIND_* test switches (a different Bridge or Nexus address, a program to run, another data
// folder...) are not read: a user-level environment variable set by anything running as the player would otherwise change
// what the tray's server does at every start. They are removed from the
// environment before any other module reads it (server.js asks first of all).
//
// "Installed" is installed.marker beside server.js, which only the installer writes. A test build of the installer
// (its marker says TEST BUILD) keeps them: tests/installer-lifecycle.js drives one through stand-in folders.
// Kept: MODREWIND_TRAY and MODREWIND_TRAY_ASKED, which the tray itself sets for its server.

const fs = require('fs');
const path = require('path');

const KEPT = new Set(['MODREWIND_TRAY', 'MODREWIND_TRAY_ASKED']);

function isInstalled(appRoot) {
    try { return fs.readFileSync(path.join(appRoot, 'installed.marker'), 'utf8').indexOf('TEST BUILD') < 0; } catch { return false; }
}

// -> the names removed (for the log). env: process.env, or a stand-in.
function scrub(env = process.env, appRoot = path.join(__dirname, '..')) {
    if (!isInstalled(appRoot)) return [];
    const removed = Object.keys(env).filter((k) => /^MODREWIND_/i.test(k) && !KEPT.has(k.toUpperCase()));
    for (const k of removed) delete env[k];
    return removed;
}

module.exports = { scrub, isInstalled, KEPT };
