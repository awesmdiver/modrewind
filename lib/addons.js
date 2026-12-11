'use strict';
// Which add-ons are there, for the Help pop-up's dots. Only looked at, nothing is written.
//   'found'    green: there
//   'missing'  amber: not there, and ModRewind misses it (the game plugin, the Vortex Bridge)
//   'none'     grey: not there, and that is fine (Crash Logger, Trainwreck; the Bridge when Mod Organizer 2 is the manager)
//   null       no dot: nothing we read can tell
//
// What each one reads:
//   game plugin   run files exist (only the plugin writes them)
//   Vortex Bridge it has answered, now or before (lib/bridge-package.js answered); 'none' when Vortex isn't on this PC
//                 (the player's manager is Mod Organizer 2, which has no Bridge)
//   Crash Logger  CrashLogger.dll in the game's Data\SKSE\Plugins (the game folder is the newest run's), or its
//                 crash-*.log reports in the SKSE folders
//   Trainwreck    Trainwreck.dll there, or report files in SKSE\Crashlogs
// Under Mod Organizer 2 a DLL sits in MO2's mod folders, not Data, so only its reports can show it.

const fs = require('fs');
const path = require('path');

function hasFile(dir, test, exists = fs.existsSync) {
    try {
        if (!exists(dir)) return false;
        return fs.readdirSync(dir).some(test);
    } catch { return false; }
}

// runs: the history's runs (gamePath each); answered: has a Bridge ever answered; vortex: is Vortex on this PC.
function look({ runs = [], answered = false, vortex = true, reportFolders = [] } = {}) {
    const gamePath = (runs.find((r) => r && r.gamePath) || {}).gamePath || null;
    const plugins = gamePath ? path.join(path.dirname(gamePath), 'Data', 'SKSE', 'Plugins') : null;
    const dll = (name) => !!plugins && hasFile(plugins, (f) => f.toLowerCase() === name);
    const loggerReports = reportFolders.some((d) => hasFile(d, (f) => /^crash-.*\.log$/i.test(f)));
    const trainReports = reportFolders.some((d) => path.basename(d).toLowerCase() === 'crashlogs' && hasFile(d, (f) => /\.(log|txt|json)$/i.test(f)));
    const optional = (found, canTell) => (found ? 'found' : canTell ? 'none' : null);
    const canTell = !!plugins; // without the game folder, a missing report says nothing
    return {
        plugin: runs.length ? 'found' : 'missing',
        bridge: !vortex ? 'none' : answered ? 'found' : 'missing',
        crashLogger: optional(dll('crashlogger.dll') || loggerReports, canTell),
        trainwreck: optional(dll('trainwreck.dll') || trainReports, canTell),
    };
}

module.exports = { look };
