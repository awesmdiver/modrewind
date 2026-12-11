'use strict';
// What Send logs takes out of the report before it leaves the PC: keys (lib/ai-report.js cleanKeys), the Windows user
// name wherever it appears, what a work or school OneDrive folder is named after, the computer name and email
// addresses. Only Send logs does all but the keys: Ask your AI and Save a report stay as they were (keys only).

const os = require('os');
const path = require('path');
const { cleanKeys } = require('./ai-report');

const NAME_GONE = '[name removed]';
const COMPUTER_GONE = '[computer name removed]';
const EMAIL_GONE = '[email removed]';

// Account names that name nobody and are ordinary words in a log: taken out of folder paths only.
const GENERIC = new Set(['user', 'users', 'admin', 'administrator', 'owner', 'default', 'public', 'pc', 'player', 'home', 'windows', 'system', 'skyrim', 'game', 'games', 'workgroup']);

const unique = (list) => [...new Set(list.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))];

// This PC's own names. The user folder can be named differently from the account, so both are taken.
function identity(env = process.env) {
    let account = null;
    try { account = os.userInfo().username; } catch { account = null; }
    const host = os.hostname();
    return {
        users: unique([account, env.USERNAME, env.USERPROFILE && path.win32.basename(env.USERPROFILE), path.win32.basename(os.homedir())]),
        computers: unique([host, host.split('.')[0], env.COMPUTERNAME, env.USERDOMAIN]),
    };
}

// The look-behind keeps the search to the start of a word, so a long unbroken blob in a log is read once.
const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+(?:@|%40)(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}/giu;

// Whatever follows \Users\ in a path, whoever it is (also with doubled, forward or web-address slashes). A name with
// spaces is only read as one when a slash closes it.
const SEP = String.raw`(?:[\\/]+|%5C|%2F)`;
const USER_FOLDER = new RegExp(String.raw`(${SEP}(?:Users|Documents and Settings)${SEP})(?!\[name removed\]|Public(?![\p{L}\p{N}])|Default(?![\p{L}\p{N}])|All Users)([^\\/\r\n"'<>|:*?]+?(?=[\\/]|%5C|%2F)|[^\\/\s"'<>|:*?,;()\[\]]+)`, 'giu');

// "OneDrive - <a person, company or school>": the name after the dash, up to the next slash, or else the rest of what
// could be a folder name.
const DASH = String.raw`(?:\s|%20)+-(?:\s|%20)+`;
const IN_NAME = String.raw`[^\\/\r\n"<>|:*?]`;
const ONEDRIVE_FOLDER = new RegExp(String.raw`(OneDrive${DASH})(?!\[name removed\])(?:${IN_NAME}+?(?=[\\/]|%5C|%2F)|${IN_NAME}+)`, 'giu');

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function removeWord(text, names, gone) {
    let s = text;
    // Longest first, so "name.domain" goes before "name".
    for (const n of unique(names).sort((a, b) => b.length - a.length)) {
        if (n.length < 2 || GENERIC.has(n.toLowerCase())) continue;
        s = s.replace(new RegExp(String.raw`(?<![\p{L}\p{N}])${escapeRe(n)}(?![\p{L}\p{N}])`, 'giu'), () => gone);
    }
    return s;
}

function scrub(text, who = identity()) {
    let s = cleanKeys(text);
    s = s.replace(EMAIL, EMAIL_GONE); // before the names, which are often the start of an address
    s = s.replace(USER_FOLDER, (all, lead) => `${lead}${NAME_GONE}`);
    s = s.replace(ONEDRIVE_FOLDER, (all, lead) => `${lead}${NAME_GONE}`);
    s = removeWord(s, who.users || [], NAME_GONE);
    s = removeWord(s, who.computers || [], COMPUTER_GONE);
    return s;
}

module.exports = { scrub, identity, NAME_GONE, COMPUTER_GONE, EMAIL_GONE };
