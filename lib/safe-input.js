'use strict';
// Checks on names, paths and addresses that come from a file or another program, before they are used.

const path = require('path');

// The full path of name inside folder, or null when it points anywhere else. path.relative answers with a whole path
// (not "..") for another drive or a network share, so that is checked too.
function within(folder, name) {
    if (!folder || !name) return null;
    const full = path.resolve(folder, name);
    const rel = path.relative(folder, full);
    if (path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`)) return null;
    return full;
}

// A path that can go inside the quotes of explorer's /select,"..." (passed to it word for word).
const safeForExplorer = (p) => typeof p === 'string' && !/["\r\n]/.test(p);

// ModRewind's own page and nothing else: it goes into a command line (server.js openBrowser).
const isOwnPageUrl = (url) => /^http:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(String(url));

module.exports = { within, safeForExplorer, isOwnPageUrl };
