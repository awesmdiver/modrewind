'use strict';
// Is Vortex open at all? Tells "Vortex is closed" (say so now) apart from "Vortex is open but busy" (wait it out).
// Ported from ModPacer's isVortexRunning (lib/vortex-helper-client.js), itself from Vortex Collection Tools'
// lib/vortex-sync/lib.js: the Windows process list, best effort, never throws (a failed list counts as not running).
// MODREWIND_VORTEX_RUNNING ('1' or '0') stands in for it in tests, so no test reads the real process list.

const runHidden = require('./run-hidden');

// maxAgeMs: an answer this recent will do, so the refresh doesn't start tasklist every few seconds. 0 asks now.
let seen = null; // { at, running }

async function isVortexRunning({ maxAgeMs = 0, now = Date.now() } = {}) {
    const forced = process.env.MODREWIND_VORTEX_RUNNING;
    if (forced === '1' || forced === '0') return forced === '1';
    if (seen && now - seen.at < maxAgeMs) return seen.running;
    const r = await runHidden.execFile('tasklist', ['/fo', 'csv', '/nh'], { encoding: 'utf8', timeout: 10000 });
    const running = r.ok && /"vortex\.exe"/i.test(r.stdout);
    seen = { at: now, running };
    return running;
}

// The Bridge answered: the next silence is something new, so ask again then.
function forget() { seen = null; }

module.exports = { isVortexRunning, forget };
