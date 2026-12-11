'use strict';
// Keeps other websites out of ModRewind's local server. Ported from ModPacer's lib/local-guard.js (added after its
// 2026-10-05 security review); the browser-helper door ModPacer has is left out because ModRewind has no helper.
// Binding to 127.0.0.1 does not stop a web page in the person's own browser from calling it, so every request is
// checked first:
//   1. Host must be exactly 127.0.0.1:<port> or localhost:<port> (blocks DNS rebinding).
//   2. An Origin header, when present, must be ModRewind's own page; Sec-Fetch-Site: cross-site is refused, and under
//      /api so is same-site (a page served from another port on this PC): only same-origin and none (typed in) pass.
//   3. Anything that changes something (POST/PUT/PATCH/DELETE) must carry X-ModRewind: 1 (a custom header cannot be sent
//      cross-site without a CORS preflight, and ModRewind never grants one), and a request with a body must be JSON.
// The port is the one the connection arrived on, so it is right for any port and for tests that listen on port 0.
// No Access-Control-* header is ever sent.

const CUSTOM_HEADER = 'x-modrewind';
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const REFUSED = 'ModRewind only answers its own page on this PC.';

function refusal(req) {
    const port = req.socket && req.socket.localPort;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    const host = String(req.headers.host || '').toLowerCase();
    if (!hosts.includes(host)) return { status: 403, error: REFUSED, why: `foreign Host "${host}"` };

    const origin = req.headers.origin;
    if (origin !== undefined && !hosts.map((h) => `http://${h}`).includes(String(origin).toLowerCase())) {
        return { status: 403, error: REFUSED, why: `foreign Origin "${origin}"` };
    }
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (site === 'cross-site') return { status: 403, error: REFUSED, why: 'cross-site request' };
    // Express matches routes whatever their letter case, so this does too.
    if (site && site !== 'same-origin' && site !== 'none' && /^\/api(?:[/?]|$)/i.test(String(req.url))) {
        return { status: 403, error: REFUSED, why: `${site} request` };
    }

    if (WRITE_METHODS.has(req.method)) {
        if (req.headers[CUSTOM_HEADER] !== '1') return { status: 403, error: REFUSED, why: 'missing X-ModRewind header' };
        const hasBody = Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding'] !== undefined;
        if (hasBody && !/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] || ''))) {
            return { status: 415, error: 'ModRewind only accepts JSON.', why: 'body is not application/json' };
        }
    }
    return null;
}

function localGuard(log) {
    return (req, res, next) => {
        const r = refusal(req);
        if (!r) return next();
        try { if (log) log(`refused ${req.method} ${String(req.url).split('?')[0]}: ${r.why}`); } catch { /* never a reason to fail */ }
        res.status(r.status).json({ error: r.error });
    };
}

module.exports = { localGuard, refusal, CUSTOM_HEADER };
