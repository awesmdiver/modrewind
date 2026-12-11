'use strict';
// The server's side of the tray (helper/tray, TECHNICAL.md "The tray"). Only when the tray program started this server
// (MODREWIND_TRAY=1): it talks over its own standard output and input, so nothing new listens anywhere.
//   out: "@tray listening <port>" | "@tray status <state> <last crash run id|-> <game running 0|1>" (every 2 s, which
//        also says the server is alive) | "@tray port-modrewind|port-other <port>" | "@tray update newer <mine> <new>" |
//        "@tray update current <mine>" | "@tray update unknown <mine>"
//        "@tray page new|shown|behind" (the answer to "open"; "behind" also unasked: say it is already open)
//   in:  "quit" | "session-end" | "check-updates" | "open <#why/run or ->"; the end of the input (the tray is gone) is
//        "quit"

const appState = require('./app-state');
const crashNotice = require('./crash-notice');
const freezeNotice = require('./freeze-notice');
const freezeClues = require('./freeze-clues');
const runFiles = require('./run-files');
const runSignals = require('./run-signals');
const paths = require('./paths');
const { APP_VERSION } = require('./app-version');

const EVERY_MS = 2000;
const FINISH_MS = 20000; // a freeze check takes about 12 s and pauses game threads: let it end by itself

const on = () => process.env.MODREWIND_TRAY === '1';
const say = (line, out = process.stdout) => out.write(`@tray ${line}\n`);

// What the icon shows. runs: lib/app-state.js context().runs, oldest first, each with its judgement. unseenCrash:
// lib/crash-notice.js pending(), the crash popped up and not looked at yet. view: the page's model.
function status({ runs = [], view = null, unseenCrash = null }) {
    const live = runs.filter((r) => r.judgement && r.judgement.result === 'running');
    const state = live.some((r) => freezeClues.openStop(r)) ? 'frozen' : live.length ? 'watching' : unseenCrash ? 'crashed' : 'waiting';
    const crashes = ((view && view.runs) || []).filter((r) => r.seeWhy && ['crashed', 'crashedClosing'].includes(r.result));
    const last = crashes.reduce((a, b) => (!a || b.start > a.start ? b : a), null);
    return { state, lastCrash: last ? last.id : null, game: live.length > 0 };
}

const statusLine = (s) => `status ${s.state} ${s.lastCrash || '-'} ${s.game ? 1 : 0}`;

// Windows is signing out or shutting down: any game still being written about is about to be cut off.
function noteCutOff(now = Date.now()) {
    const signals = runSignals.load();
    const ids = runSignals.markCutOff(signals, runFiles.readRuns(paths.runsFolders()), now);
    if (ids.length) runSignals.save(signals);
    return ids;
}

function start({ server, port, log = () => {}, input = process.stdin, output = process.stdout, exit = (c) => process.exit(c), pages = null }) {
    let leaving = false;
    const send = () => {
        const ctx = appState.context();
        say(statusLine(status({ runs: ctx ? ctx.runs : [], view: appState.get().view, unseenCrash: crashNotice.pending() })), output);
    };
    say(`listening ${port}`, output);
    send();
    const timer = setInterval(send, EVERY_MS);

    async function quit() {
        if (leaving) return;
        leaving = true;
        clearInterval(timer);
        appState.stop();
        if (pages) pages.leaving(); // its pages are expected back at the next start
        crashNotice.close();
        freezeNotice.close();
        // The port is free at once, for a ModRewind started again straight away.
        if (server) { server.close(); server.closeAllConnections(); }
        let limit = null;
        await Promise.race([freezeClues.idle(), new Promise((r) => { limit = setTimeout(r, FINISH_MS); })]);
        clearTimeout(limit);
        exit(0);
    }

    async function command(text) {
        const [word, arg] = text.split(' ');
        // The shortcut or the tray's icon: the open page is shown, or the tray is told to open one.
        if (word === 'open') return say(`page ${pages ? await pages.open(arg === '-' ? '' : arg) : 'new'}`, output);
        if (word === 'quit') return quit();
        if (word === 'session-end') {
            try { noteCutOff(); } catch (e) { log(`session end: ${e.message}`); }
            return exit(0);
        }
        if (word === 'check-updates') {
            const r = await require('./update-check').check();
            return say(`update ${r.result} ${APP_VERSION}${r.version ? ` ${r.version}` : ''}`, output);
        }
        return null;
    }

    let buffer = '';
    input.setEncoding('utf8');
    input.on('data', (d) => {
        buffer += d;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const l of lines) command(l.trim()).catch((e) => log(`tray: ${e.message}`));
    });
    input.on('end', () => { quit(); });
    input.on('error', () => { quit(); });
    output.on('error', () => { quit(); }); // the tray is gone and nobody is listening: leave the same careful way

    return { send, command, stop: () => clearInterval(timer) };
}

module.exports = { on, say, status, statusLine, noteCutOff, start, FINISH_MS };
