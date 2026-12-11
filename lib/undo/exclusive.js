'use strict';
// One change to the player's mods at a time: an undo, finishing one, a Turn off, finishing one. The runners say when
// they are running, but each start first asks Vortex whether it is ready, and a second press (or another tab) in that
// gap passed the same check. The place is taken here before anything is awaited.

let starting = false;

const busy = () => starting || require('./runner').isRunning() || require('../turn-off').isRunning();

// Runs `fn` (the checks and the start) holding the place, or answers { busy: true }.
async function exclusive(fn) {
    if (busy()) return { busy: true };
    starting = true;
    try { return await fn(); } finally { starting = false; }
}

module.exports = { exclusive };
