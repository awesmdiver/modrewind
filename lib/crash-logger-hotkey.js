'use strict';
// Crash Logger's thread dump hotkey: pressed while Skyrim is frozen, Crash Logger writes its own record. Read from the
// player's own <game>\Data\SKSE\Plugins\CrashLogger.ini ([Debug] "Enable Thread Dump Hotkey" and "Thread Dump Hotkey",
// virtual key codes). Read only. Anything we can't be sure of gives null, so the pop-up never names a key that does
// nothing: no CrashLogger.dll, no ini, the switch missing (an older Crash Logger) or off, or a key code with no name.
// Under Mod Organizer 2 the plugin lives in MO2's mod folders, not in Data, so this finds nothing there.

const fs = require('fs');
const path = require('path');

const DEFAULT_KEYS = '17, 16, 123'; // Ctrl+Shift+F12, Crash Logger's own default

const NAMED = {
    8: 'Backspace', 9: 'Tab', 13: 'Enter', 16: 'Shift', 17: 'Ctrl', 18: 'Alt', 19: 'Pause', 27: 'Esc', 32: 'Space',
    33: 'Page Up', 34: 'Page Down', 35: 'End', 36: 'Home', 37: 'Left Arrow', 38: 'Up Arrow', 39: 'Right Arrow',
    40: 'Down Arrow', 44: 'Print Screen', 45: 'Insert', 46: 'Delete', 91: 'Windows', 106: 'Num *', 107: 'Num +',
    109: 'Num -', 110: 'Num .', 111: 'Num /', 145: 'Scroll Lock', 160: 'Left Shift', 161: 'Right Shift',
    162: 'Left Ctrl', 163: 'Right Ctrl', 164: 'Left Alt', 165: 'Right Alt',
};

function keyName(code) {
    if (NAMED[code]) return NAMED[code];
    if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90)) return String.fromCharCode(code);
    if (code >= 96 && code <= 105) return `Num ${code - 96}`;
    if (code >= 112 && code <= 135) return `F${code - 111}`;
    return null;
}

function iniValues(text) {
    const out = new Map();
    for (const line of String(text).replace(/^﻿/, '').split(/\r?\n/)) {
        const m = /^\s*([^;#[=][^=]*?)\s*=\s*([^;#]*?)\s*(?:[;#].*)?$/.exec(line);
        if (m) out.set(m[1].toLowerCase(), m[2]);
    }
    return out;
}

// "Ctrl+Shift+F12", or null.
function fromIni(text) {
    const v = iniValues(text);
    if (!/^(true|1)$/i.test(v.get('enable thread dump hotkey') || '')) return null;
    const codes = (v.get('thread dump hotkey') || DEFAULT_KEYS).split(',').map((c) => c.trim()).filter(Boolean);
    const names = codes.map((c) => (/^(\d+|0x[0-9a-f]+)$/i.test(c) ? keyName(Number(c)) : null));
    return names.length && names.every(Boolean) ? names.join('+') : null;
}

// gamePath: the run's SkyrimSE.exe (lib/run-files.js).
function hotkeyFor(gamePath) {
    if (!gamePath) return null;
    const plugins = path.join(path.dirname(gamePath), 'Data', 'SKSE', 'Plugins');
    try {
        if (!fs.existsSync(path.join(plugins, 'CrashLogger.dll'))) return null;
        return fromIni(fs.readFileSync(path.join(plugins, 'CrashLogger.ini'), 'utf8'));
    } catch { return null; }
}

module.exports = { hotkeyFor, fromIni, keyName };
