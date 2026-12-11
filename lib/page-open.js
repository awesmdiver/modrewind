'use strict';
// One page of ModRewind, however it is asked for (TECHNICAL.md, "Opening the page"). Ported from MultiProxy's
// dashboard_open.py: an open page tells us it is there, and the last time one was seen is kept in a small file, for the
// moment after a restart or update when the page has not come back yet. Where MultiProxy's page checks in on a timer,
// ours holds a line open (server-sent events): a closed tab is known at once, a hidden one never goes quiet, and the
// line also carries "reload" to the page.

const crypto = require('crypto');
const fs = require('fs');

const MAX_LINES = 4;              // a browser allows 6 connections to one address: the page's own requests need some
const KEEP_MS = 10000;            // how often the file is refreshed while a page is there
const RECENT_MS = 10 * 60 * 1000; // a page seen this lately is worth waiting for
const WAIT_MS = 4000;             // a page comes back within about a second of the server (retry below)
const RETRY_MS = 1000;

const PART = /^(#why\/[A-Za-z0-9_.%~-]{1,200})?$/;

// file: the last-seen file. front(title) -> Promise<bool>: bring the window showing that title to the front.
function create({ file, front, wait = WAIT_MS, now = Date.now }) {
    const lines = new Set();
    const boot = crypto.randomBytes(8).toString('hex'); // new with each start: the page then knows to reload
    let leaving = false;
    let timer = null;
    let asking = null;

    const keep = () => { try { fs.writeFileSync(file, String(now())); } catch { /* only costs a second tab */ } };
    const forget = () => { try { fs.rmSync(file, { force: true }); } catch { /* the same */ } };
    const recent = () => {
        try {
            const age = now() - Number(fs.readFileSync(file, 'utf8'));
            return age >= 0 && age <= RECENT_MS;
        } catch { return false; }
    };
    const send = (event, data) => { for (const res of lines) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };

    // GET: the page's line. It stays open until the tab goes or ModRewind does.
    function line(req, res) {
        if (lines.size >= MAX_LINES) return res.status(204).end(); // 204: the browser does not try again
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        res.write(`retry: ${RETRY_MS}\nevent: hello\ndata: ${JSON.stringify({ boot })}\n\n`);
        lines.add(res);
        keep();
        if (!timer) {
            timer = setInterval(keep, KEEP_MS);
            timer.unref();
        }
        res.on('close', () => {
            lines.delete(res);
            if (lines.size) return;
            clearInterval(timer);
            timer = null;
            // The tab closed: nothing to wait for. Our own leaving keeps the file, for the next start.
            if (!leaving) forget();
        });
        return undefined;
    }

    async function ask(part) {
        if (!lines.size && recent()) {
            for (const end = Date.now() + wait; !lines.size && Date.now() < end;) await new Promise((r) => setTimeout(r, 100));
            if (!lines.size) forget();
        }
        if (!lines.size) return 'new';
        // The page marks its title for a moment: the window that shows it is the one with ModRewind as its tab in front.
        const mark = `ModRewind (${crypto.randomBytes(2).toString('hex')})`;
        send('mark', { title: mark });
        let shown = false;
        try { shown = await front(mark); } catch { /* said as behind */ }
        send('asked', { go: part });
        return shown ? 'shown' : 'behind';
    }

    // Someone asked for ModRewind (part: "" or "#why/<run>"). -> 'new' (no page: open one), 'shown' (the open page is
    // in front) or 'behind' (it is open, on a tab or window we couldn't bring up). Asks made together are one ask.
    function open(part = '') {
        const to = PART.test(part) ? part : '';
        if (!asking) asking = ask(to).finally(() => { asking = null; });
        return asking;
    }

    return { line, open, leaving: () => { leaving = true; }, count: () => lines.size };
}

module.exports = { create, MAX_LINES };
