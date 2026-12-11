'use strict';
// Talks to the Vortex Bridge (127.0.0.1:59595). Ported from ModPacer's lib/vortex-helper-client.js (helperFetchOnce,
// getHelperTarget, the 4 s budget and the "refused is fast, busy times out" split). Read-only for now: this item only
// reads /health and the /history routes; the undo item adds the writes (and must port ModPacer's never-resend list).
//
// Bridge rules (USING-THE-BRIDGE.md, "Rules every recipe shares"): no Origin header, Host exactly 127.0.0.1:59595
// (Node's http.request does that), JSON bodies only. MODREWIND_BRIDGE_URL points it at a stand-in for tests and the
// screenshot, so nothing here ever needs the real Bridge.

const http = require('http');

const BRIDGE_HOST = '127.0.0.1';
const BRIDGE_PORT = 59595;
const HEALTH_TIMEOUT_MS = 4000; // ModPacer's figure: a busy Vortex thread can hold even /health for seconds
const HISTORY_TIMEOUT_MS = 8000; // a page of up to 500 entries
const PICTURE_TIMEOUT_MS = 15000; // several MB on a large install
// The first Bridge with /history, /history/info and /history/picture (USING-THE-BRIDGE.md, section 2).
const MIN_HISTORY_VERSION = '0.33.0';

function target() {
    const raw = process.env.MODREWIND_BRIDGE_URL;
    if (raw) {
        try {
            const u = new URL(raw);
            if (u.hostname && u.port) return { host: u.hostname, port: Number(u.port) };
        } catch { /* unparseable: the real default */ }
    }
    return { host: BRIDGE_HOST, port: BRIDGE_PORT };
}

// One request, no retry. { ok:true, data } | { ok:false, status?, refused?, timedOut?, error?, data? }
function bridgeRequest(method, path, body, timeoutMs = HEALTH_TIMEOUT_MS) {
    return new Promise((resolve) => {
        const t = target();
        let settled = false;
        const finish = (r) => { if (!settled) { settled = true; resolve(r); } };
        const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
        const headers = payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {};
        const req = http.request({ host: t.host, port: t.port, path, method, headers, agent: false, timeout: timeoutMs }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('error', (e) => finish({ ok: false, error: e && e.message }));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    let data = null;
                    try { data = JSON.parse(text); } catch { /* no detail */ }
                    finish({ ok: false, status: res.statusCode, error: data && data.error, data });
                    return;
                }
                try { finish({ ok: true, data: JSON.parse(text) }); } catch (e) { finish({ ok: false, error: `bad JSON: ${e.message}` }); }
            });
        });
        req.on('timeout', () => req.destroy(new Error('bridge timeout')));
        req.on('error', (e) => finish({
            ok: false,
            refused: !!e && (e.code === 'ECONNREFUSED' || /ECONNREFUSED/.test(String(e.message))),
            timedOut: !!e && e.message === 'bridge timeout',
            error: e && e.message,
        }));
        if (payload) req.write(payload);
        req.end();
    });
}
const bridgeGet = (path, timeoutMs) => bridgeRequest('GET', path, undefined, timeoutMs);
const bridgePost = (path, body, timeoutMs) => bridgeRequest('POST', path, body, timeoutMs);

// "1.2.3" style compare; anything unparseable counts as 0.
function versionAtLeast(version, min) {
    const parse = (v) => String(v || '').replace(/^v/i, '').split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
    const a = parse(version);
    const b = parse(min);
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
}

const health = () => bridgeGet('/health');
// Is what answered really the Vortex Bridge? Its own /health says so: id "vortex-bridge" (since Bridge 0.32.0; the undo
// needs 0.34.0 or newer, which always sends it). Checked before anything is written, because any program could take the
// port first.
const BRIDGE_ID = 'vortex-bridge';
const isBridge = (data) => !!data && data.id === BRIDGE_ID;
const historyInfo = () => bridgeGet('/history/info', HISTORY_TIMEOUT_MS);
const historyPage = (since, limit = 500) => bridgeGet(`/history?since=${Number(since) || 0}&limit=${limit}`, HISTORY_TIMEOUT_MS);
const picture = () => bridgeGet('/history/picture', PICTURE_TIMEOUT_MS);

// ---- The undo's calls (USING-THE-BRIDGE.md, recipes 1 to 9 and 14). Each is ONE request: the caller reads Vortex back
// after a timeout and never sends a non-repeatable write again (installs, removals, rule batches, the deploy).
const MIN_UNDO_VERSION = '0.34.0'; // the six undo calls (recipe 14)
const READ_MS = 5000;              // /mods and /downloads: about 46 MB on a large install
const WRITE_MS = 15000;            // ModPacer's create timeout: right after a removal Vortex can be busy for seconds
const reads = {
    mods: () => bridgeGet('/mods', READ_MS * 3),
    mod: (id) => bridgeGet(`/mods/${encodeURIComponent(id)}`, READ_MS),
    downloads: () => bridgeGet('/downloads', READ_MS * 3),
    paths: () => bridgeGet('/paths', HEALTH_TIMEOUT_MS),
    profiles: () => bridgeGet('/profiles', HEALTH_TIMEOUT_MS),
    plugin: (name) => bridgeGet(`/plugins/${encodeURIComponent(name)}`, HEALTH_TIMEOUT_MS),
    progress: () => bridgeGet('/mods/deploy-all/progress', 2000),
    notifications: () => bridgeGet('/notifications', HEALTH_TIMEOUT_MS),
};
const writes = {
    setModEnabled: (profileId, modId, enable) => bridgePost('/profiles/mods/set-enabled', { profileId, modId, enable }, WRITE_MS),
    setPluginEnabled: (profileId, pluginName, enabled) => bridgePost('/profiles/plugins/set-enabled', { profileId, pluginName, enabled }, WRITE_MS),
    setPluginOrder: (body) => bridgePost('/profiles/plugins/set-order', body, WRITE_MS),
    switchProfile: (profileId) => bridgePost('/profiles/switch', { profileId }, 6 * 60 * 1000),
    installArchive: (body) => bridgePost('/mods/install-archive', body, 11 * 60 * 1000),
    removeMods: (modIds) => bridgePost('/mods/remove', { modIds }, 30000),
    removeRecordOnly: (modId) => bridgePost('/mods/remove-record-only', { modIds: [modId] }, WRITE_MS),
    registerLocal: (id, fileName, fileSize) => bridgePost('/downloads/register-local', { id, fileName, fileSize }, 30000),
    setModVersion: (modId, version) => bridgePost('/mods/set-attributes', { modId, attributes: { version } }, WRITE_MS),
    applyRules: (items) => bridgePost('/rules/apply-batch', { items }, 30000),
    deployAll: () => bridgePost('/mods/deploy-all', {}, 10 * 60 * 1000),
};

module.exports = { isBridge, BRIDGE_ID, bridgeGet, bridgePost, health, historyInfo, historyPage, picture, versionAtLeast, reads, writes, MIN_HISTORY_VERSION, MIN_UNDO_VERSION, BRIDGE_PORT };
