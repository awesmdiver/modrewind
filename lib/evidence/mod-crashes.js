'use strict';
// Crashes in mods that have been worked out (lib/evidence/data/known-mod-crashes.json). Not Crash Fix Compendium's
// catalogue (known-crashes.js), which goes by address in the game.
//
// Every one of these has to hold, from what Windows' crash data shows, or nothing is said:
//   the exception and its fast-fail code;
//   the mod's file is exactly the build the entry was worked out on (its header's time and size, as the dump has it);
//   the walk goes through the entry's place in it, and shows that mod asking for the entry's game function;
//   other threads of that mod's were in the same game function at that moment.

const CATALOGUE = require('./data/known-mod-crashes.json');

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

// facts: crash-facts.js build(). -> what See why and the texts say, or null.
function match(facts, { catalogue = CATALOGUE } = {}) {
    if (!facts || !facts.error) return null;
    const err = facts.error.from === 'crash-data' ? facts.error : facts.error.alsoFromDump;
    if (!err) return null;
    for (const k of catalogue.crashes) {
        if (err.code !== Number(k.error.code) || err.fastFail !== k.error.fastFail) continue;
        const file = (facts.dumpModules || []).find((m) => same(m.name, k.module));
        if (!file || !k.builds.some((b) => b.timestamp === file.timestamp && b.size === file.size)) continue;
        if (!(facts.walked || []).some((f) => same(f.module, k.module) && parseInt(f.offset, 16) === parseInt(k.frame, 16))) continue;
        if (!facts.asker || !same(facts.asker.module, k.module) || facts.asker.fn !== k.gameFunction) continue;
        const t = ((facts.otherThreads && facts.otherThreads.inGame) || []).find((x) => x.id === k.gameFunction);
        const others = Object.entries((t && t.with) || {}).filter(([m]) => same(m, k.module)).reduce((n, [, count]) => n + count, 0);
        if (others < k.otherThreads) continue;
        const arg = facts.runtimeArgument;
        return {
            id: k.id, module: k.module, version: k.version, title: k.title, text: k.text,
            function: k.function, address: `${file.name}+${k.frame}`, threads: others + 1,
            emptyBuffer: !!arg && arg.function === 'fread' && arg.argument === 'buffer',
        };
    }
    return null;
}

// What a mod author needs, one line each.
function authorLines(m) {
    return [
        `Function: ${m.function}`,
        `Address: ${m.address}`,
        m.emptyBuffer ? 'fread was given an empty buffer' : null,
        `${m.threads} threads on the same path at once`,
    ].filter(Boolean);
}

module.exports = { match, authorLines, CATALOGUE };
