'use strict';
// Where a run was, from its run file, as one stage:
//   starting      the game is starting up: everything before the main menu (its long first loading screen included)
//   main_menu     at the main menu
//   new_game      a new game was chosen and its loading screen has not yet come and gone (the wait before it counts)
//   loading_save  a save was chosen and is not loaded yet
//   playing       in the game (a door or fast travel loading screen included)
//   closing       quitting
// Also what was loading: the plugin (1.2.0) names the plugin file being read or the SKSE mod handling a message.

const fs = require('fs');
const path = require('path');

const WORDS = { starting: 'starting up', main_menu: 'at the main menu', new_game: 'starting a new game', loading_save: 'loading a save', playing: 'playing', closing: 'closing' };

// What the app says it was doing (the words the pages already use).
const doing = (stage, loadingOpen) => (stage === 'playing' && loadingOpen ? 'loading' : WORDS[stage]);

// Follows the run file's lines. line(l, t, screenUp) returns a new game or save load that just finished, or null.
// began(): when a new game or save load began whose loading screen is still to come and go, for the pause before it
// (lib/stuck-load.js atLoadStart); null once that screen has gone or the game has moved again.
function tracker() {
    let stage = 'starting';
    let inGame = false; // a game has been started or loaded since the last main menu
    let load = null; // { kind, at, loaded }: the new game or save load under way
    let pause = null;
    const begin = (kind, t) => {
        stage = kind === 'new_game' ? 'new_game' : 'loading_save';
        load = { kind, at: load && load.kind === kind ? load.at : t, loaded: false };
    };
    const done = (t) => {
        const finished = load && t !== null && load.at !== null ? { kind: load.kind, ms: t - load.at } : null;
        load = null;
        inGame = true;
        stage = 'playing';
        return finished;
    };
    return {
        now: () => stage,
        began: () => pause,
        line(l, t, screenUp) {
            if (l.event === 'new_game' || l.event === 'save_loading' || (l.event === 'save_loaded' && l.ok === false)) pause = t;
            else if (l.event === 'save_loaded' || l.event === 'loading_ended' || l.event === 'moving_again') pause = null;
            if (stage === 'closing') return null;
            switch (l.event) {
            case 'main_menu': stage = 'main_menu'; inGame = false; load = null; break;
            case 'new_game': begin('new_game', t); break;
            case 'save_loading': begin('save', t); break;
            case 'loading_started':
                // At the main menu a loading screen means a save is being loaded (the only sign older plugins give).
                if (stage === 'main_menu') begin('save', t);
                break;
            case 'save_loaded':
                if (l.ok === false) {
                    // Before a loading screen, this is how some loads begin on this game, not a failure
                    // (seen in real runs). A load that did fail ends at the main menu.
                    if (!screenUp) begin('save', t);
                } else if (screenUp && load) {
                    load.loaded = true; // still on the loading screen: loading until it goes
                } else {
                    return done(t);
                }
                break;
            case 'loading_ended':
                if (load && (load.kind === 'new_game' || load.loaded)) return done(t);
                break;
            case 'save_made': if (load) return done(null); break;
            case 'quit_started': stage = 'closing'; break;
            default: break;
            }
            return null;
        },
    };
}

// { kind: 'file' | 'mod', name } from a heartbeat or stop line, or null.
const busyOn = (l) => (typeof l.busy === 'string' && l.busy ? { kind: l.busy_kind === 'mod' ? 'mod' : 'file', name: l.busy } : null);

// The <run>.now file: { kind, name, message, since } while something was being loaded, else null.
function nowFile(file) {
    try { return nowText(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function nowText(text) {
    try {
        const o = JSON.parse(text);
        if (!o || typeof o.name !== 'string' || !o.name) return null;
        return { kind: o.kind === 'mod' ? 'mod' : 'file', name: o.name, message: o.message || null, since: Number.isFinite(o.since) ? o.since : null };
    } catch { return null; }
}

// What a run was loading when it ended: at its freeze when it had one still going, else at the very end.
function busyOfRun(run) {
    const stop = [...(run.stops || [])].reverse().find((s) => s.endedMs === null || s.endedMs === undefined);
    return (stop && stop.busy) || run.busy || null;
}

const TOP = 10;
// The load_times line's lists, summed up: the whole list stays in the run file.
function loadTimes(line) {
    const sum = (list) => {
        const rows = (Array.isArray(list) ? list : []).filter((r) => Array.isArray(r) && typeof r[0] === 'string' && Number.isFinite(r[1]));
        return { count: rows.length, ms: rows.reduce((a, r) => a + r[1], 0), slowest: [...rows].sort((a, b) => b[1] - a[1]).slice(0, TOP).map(([name, ms]) => ({ name, ms })) };
    };
    return { files: sum(line.files), mods: sum(line.mods) };
}

// Two copies of the plugin (the old file name left installed beside the new) each write a run file for one game:
// the newer plugin's is kept.
const SAME_GAME_MS = 15 * 60000;
const newer = (a, b) => String(a || '').localeCompare(String(b || ''), undefined, { numeric: true });
function onePerGame(runs) {
    const out = [];
    for (const r of runs) {
        const i = r.pid === null ? -1 : out.findIndex((o) => o.pid === r.pid && o.pluginVersion !== r.pluginVersion && Math.abs(o.start - r.start) < SAME_GAME_MS
            && path.dirname(o.file) === path.dirname(r.file));
        if (i < 0) out.push(r);
        else if (newer(r.pluginVersion, out[i].pluginVersion) > 0) out[i] = r;
    }
    return out;
}

// The lines Copy summary and Ask your AI add.
const busyLine = (busy) => (busy.kind === 'mod' ? `SKSE mod busy at that moment: ${busy.name}` : `Plugin file being read at that moment: ${busy.name}`);
const slowLines = (items) => [...(items || [])].sort((a, b) => b.ms - a.ms).slice(0, 5)
    .map((i) => `Slow to load: ${i.name} (${Math.round(i.ms / 100) / 10} s)`);

module.exports = { tracker, doing, busyOn, nowFile, nowText, busyOfRun, loadTimes, onePerGame, busyLine, slowLines, WORDS };
