'use strict';
// The game functions known by name, by Address Library id (data/game-functions.json). A crash's stack lines are
// { module, offset, how }, innermost first; idAt(offset) is Address Library's answer for a place in the game's exe
// (address-library.js), or null when the game's version has none installed.

const kinds = require('./module-kinds');
const passAlong = require('./pass-along');
const data = require('./data/game-functions.json');

// The names are only true for the game version they were written for: its ids mean other things elsewhere.
const named_ = (version) => String(version || '').startsWith(`${data.game}.`);

function nameAt(idAt, line, version) {
    if (!named_(version) || !line.module || kinds.kindOf(line.module) !== 'game') return null;
    const fn = passAlong.functionAt(idAt, line);
    const name = fn ? data.functions[fn.id] : null;
    return name ? { id: fn.id, name, into: fn.into } : null;
}

// Every named place in one source's lines, for the crash's saved facts.
function named(lines, source, idAt, version) {
    const out = [];
    for (const line of lines) {
        const n = nameAt(idAt, line, version);
        if (n) out.push({ source, module: line.module, offset: line.offset, how: line.how, ...n });
    }
    return out;
}

const nameOf = (id, version) => (named_(version) && data.functions[id]) || null;

module.exports = { nameAt, named, nameOf, data };
