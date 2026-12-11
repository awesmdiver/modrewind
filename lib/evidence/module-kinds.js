'use strict';
// What kind of file a module in a crash is, before asking which mod installed it:
//   game        the game's own exe
//   framework   SKSE itself (skse64_1_6_1170.dll and the like), Crash Logger, Trainwreck, and the hook frameworks many mods pass
//               through (list from Tullius CTD Logger, lib/evidence/data/hook-frameworks.json)
//   windows     Windows' and the Visual C++ runtime's own files
//   driver      graphics driver files
//   overlay     overlays and capture tools that load themselves into games
//   other       anything else: a mod's file, or a file no mod installed (lib/evidence/files-to-mods.js decides)
// A crash in "game", "framework", "windows" or "driver" is usually only where the damage showed up (Tullius CTD
// Logger, "Reading Results Safely"), so the marks go to the first mod-owned module after it.

const fs = require('fs');
const path = require('path');

const FRAMEWORKS = new Map(require('./data/hook-frameworks.json').frameworks.map((f) => [f.dll.toLowerCase(), f.reason]));

// The other crash report writer, treated as Crash Logger is (that one is in the list above).
FRAMEWORKS.set('trainwreck.dll', FRAMEWORKS.get('crashlogger.dll'));

const GAME = /^(skyrimse|skyrimvr|skyrim)\.exe$/i;
const SKSE = /^(skse64|sksevr)(_\d+(_\d+)*)?\.dll$|^(skse64|sksevr)(_steam)?_loader\.dll$/i;
// 000ModRewindRunRecorder.dll since 1.2.0, so that SKSE loads it first.
const OURS = /^(000)?(modrewind|modmender)runrecorder\.dll$/i;

const WINDOWS = new Set([
    'ntdll.dll', 'kernel32.dll', 'kernelbase.dll', 'ucrtbase.dll', 'msvcrt.dll', 'user32.dll', 'win32u.dll', 'gdi32.dll',
    'gdi32full.dll', 'combase.dll', 'rpcrt4.dll', 'ole32.dll', 'oleaut32.dll', 'advapi32.dll', 'sechost.dll', 'shell32.dll',
    'shlwapi.dll', 'ws2_32.dll', 'bcrypt.dll', 'bcryptprimitives.dll', 'crypt32.dll', 'dbghelp.dll', 'dbgcore.dll',
    'xinput1_3.dll', 'xinput1_4.dll', 'x3daudio1_7.dll', 'xaudio2_7.dll', 'xaudio2_9.dll', 'd3d9.dll', 'd3dcompiler_47.dll',
    'd3d12.dll', 'd3d12core.dll', 'dxcore.dll', 'winmm.dll', 'version.dll', 'imm32.dll', 'uxtheme.dll', 'dwmapi.dll',
    'msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll',
    'concrt140.dll', 'steam_api64.dll', 'dsound.dll', 'mfplat.dll', 'mmdevapi.dll', 'audioses.dll', 'hid.dll', 'setupapi.dll',
    'cfgmgr32.dll', 'powrprof.dll', 'wintrust.dll', 'iphlpapi.dll', 'dnsapi.dll', 'nsi.dll', 'mswsock.dll', 'winhttp.dll',
    'bink2w64.dll', // the video player the game ships with
]);

const DRIVER = /^(nvwgf2umx|nvwgf2um|nvldumdx|nvd3dumx|nvoglv64|nvapi64|nvgpucomp64|nvcuda64|nvptxjitcompiler64|nvrtum64|nvmessagebus|amdxx64|amdxc64|atidxx64|atiumd64|aticfx64|amd_ags_x64|igd10iumd64|igd12umd64|igdusc64|igc64|igdgmm64|intelcontrollib64)\.dll$/i;

// Overlays and capture tools (names only). Loaded is not the same as at fault: they are listed under Other findings.
const OVERLAYS = new Map([
    ['gameoverlayrenderer64.dll', "Steam's overlay"],
    ['discordhook64.dll', "Discord's overlay"],
    ['rtsshooks64.dll', 'RivaTuner Statistics Server'],
    ['rtsshooksloader64.dll', 'RivaTuner Statistics Server'],
    ['graphics-hook64.dll', 'OBS Studio'],
    ['obs-graphics-hook64.dll', 'OBS Studio'],
    ['nvspcap64.dll', "NVIDIA's capture"],
    ['nvcamera64.dll', "NVIDIA's photo mode"],
    ['nvtelemetrybridge64.dll', "NVIDIA's telemetry"],
    ['nvtelemetryapi64.dll', "NVIDIA's telemetry"],
    ['nvtelemetry64.dll', "NVIDIA's telemetry"],
    ['owclient.dll', 'Overwolf'],
    ['ow-graphics-hook64.dll', 'Overwolf'],
    ['medal-hook64.dll', 'Medal'],
    ['eossdk-win64-shipping.dll', 'Epic Online Services'],
    ['reshade64.dll', 'ReShade'],
    ['reshade.dll', 'ReShade'],
    ['xsplit.core.dll', 'XSplit'],
    ['action_x64.dll', 'Action! recorder'],
    ['bdcam64.dll', 'Bandicam'],
    ['fraps64.dll', 'Fraps'],
    ['razer_overlay64.dll', 'Razer Cortex'],
    ['gfxsdk_hook64.dll', 'AMD Adrenalin overlay'],
]);

const WINDOWS_PATH = /^[a-z]:\\windows\\/i;

// A file in Windows' own folder is Windows' file even when it shares its name with a framework that mods put in the
// game folder (d3d11.dll, dxgi.dll).
function kindOf(name, filePath = '') {
    const n = String(name || '').toLowerCase();
    if (!n) return 'unknown';
    if (GAME.test(n)) return 'game';
    if (OVERLAYS.has(n)) return 'overlay';
    if (DRIVER.test(n)) return 'driver';
    if (WINDOWS_PATH.test(filePath)) return 'windows';
    if (SKSE.test(n) || FRAMEWORKS.has(n)) return 'framework';
    if (WINDOWS.has(n)) return 'windows';
    if (/\\program files( \(x86\))?\\(nvidia corporation|amd|intel)\\/i.test(filePath)) return 'driver';
    return 'other';
}

// Where the damage usually only showed up: never the mark's target when a mod-owned module comes after it.
const isVictimKind = (kind) => kind === 'game' || kind === 'framework' || kind === 'windows' || kind === 'driver' || kind === 'unknown';

const overlayName = (name) => OVERLAYS.get(String(name || '').toLowerCase()) || null;
const frameworkReason = (name) => FRAMEWORKS.get(String(name || '').toLowerCase()) || (SKSE.test(String(name || '')) ? 'SKSE itself' : null);

// Crash reports and Crash Logger's records hold no file paths: a name Windows has in System32 is taken to be Windows'
// file. Never for a framework's name, which mods ship too. null when it is not there.
const inSystem = new Map();
function systemPath(name) {
    const k = String(name || '').toLowerCase();
    if (!/^[^\\/:]+\.dll$/.test(k) || FRAMEWORKS.has(k)) return null;
    if (!inSystem.has(k)) {
        const p = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', k);
        inSystem.set(k, fs.existsSync(p) ? p : null);
    }
    return inSystem.get(k);
}

// ModRewind's own game plugin. It pings the game's main thread all the time, so its addresses are often left over on that
// stack: a stack scan's find of it says nothing.
const isOurs = (name) => OURS.test(String(name || ''));

module.exports = { kindOf, isVictimKind, overlayName, frameworkReason, systemPath, isOurs };
