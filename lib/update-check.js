'use strict';
// Check for updates (the tray's menu): the latest release of ModRewind's own public page on GitHub. Asked only when the
// player clicks; nothing about them or their PC is sent. Anything but a readable release number is 'unknown': never
// "up to date" on a guess (a private or empty page answers 404).

const { APP_VERSION } = require('./app-version');

const LATEST = 'https://api.github.com/repos/awesmdiver/modrewind/releases/latest';
const TIMEOUT_MS = 8000;

// "v1.2.3" -> [1,2,3], else null.
function parse(v) {
    const m = /^v?(\d{1,5})(?:\.(\d{1,5}))?(?:\.(\d{1,5}))?$/.exec(String(v || '').trim());
    return m ? [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)] : null;
}

function newer(a, b) {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
}

// -> { result: 'newer', version } | { result: 'current' } | { result: 'unknown' }
async function check({ current = APP_VERSION, url = process.env.MODREWIND_RELEASES_URL || LATEST, get = fetch } = {}) {
    try {
        const r = await get(url, { headers: { 'User-Agent': 'ModRewind', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (!r.ok) return { result: 'unknown' };
        const latest = parse((await r.json()).tag_name);
        const mine = parse(current);
        if (!latest || !mine) return { result: 'unknown' };
        return newer(latest, mine) ? { result: 'newer', version: latest.join('.') } : { result: 'current' };
    } catch {
        return { result: 'unknown' };
    }
}

module.exports = { check, parse, LATEST };
