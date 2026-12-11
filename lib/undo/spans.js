'use strict';
// What an undo's and a Turn off's stretches of the history have in common (lib/undo/index.js, lib/turn-off.js).
// A stretch is { startedAt, fromSeq, endSeq, endBy, finishedAt }; whether an entry is inside one is
// lib/timeline.js insideSpan().

const historyStore = require('../history-store');
const bridge = require('../bridge-client');
const model = require('./state-model');

const LATE_MS = 60 * 1000;                // a call Vortex had not answered can still land this long after
const CUT_OFF_WINDOW_MS = 10 * 60 * 1000; // the deploy call's own limit: a cut-off run's slow changes land within it

const GAMES = { skyrimse: 'Skyrim Special Edition', skyrimvr: 'Skyrim VR' };

// The numbering the history uses now: its game, and since when its running numbers started again (0: never).
function numbering() {
    const game = historyStore.currentGame();
    return { game, since: game ? historyStore.loadState(game).restartedAt || 0 : 0 };
}

// Whether numbers a record (`rec.game`) noted at `at` still mean the same entries. Records from before the game was
// noted count as the current game's.
const sameNumbers = (rec, at, now) => (!rec.game || !now.game || rec.game === now.game) && (at || 0) >= now.since;

// null, or why a change started in one game can't be carried on while Vortex has the other open.
function wrongGame(rec, gameId) {
    if (!rec.game || !gameId || rec.game === gameId) return null;
    return { kind: 'other-game', line: `This was started in ${GAMES[rec.game] || rec.game}. Switch Vortex to that game, then try again.` };
}

function lastSeqOf(game = historyStore.currentGame()) {
    return game ? model.lastSeq(historyStore.readEntries(game)) : 0;
}

// Notes where a change's stretch ends. Entries Vortex made up to then are its own even when they are read later
// (endBy), and when Vortex isn't answering, a little longer.
async function close(span, { finishedAt, game, sync }) {
    try { if (sync) await sync(); } catch { /* the next refresh reads it */ }
    const heard = (await bridge.health()).ok;
    span.endSeq = Math.max(span.fromSeq, lastSeqOf(game || undefined));
    span.endBy = (finishedAt || Date.now()) + (heard ? 0 : LATE_MS);
}

module.exports = { numbering, sameNumbers, wrongGame, lastSeqOf, close, LATE_MS, CUT_OFF_WINDOW_MS };
