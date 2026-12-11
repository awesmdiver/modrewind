// Help: the add-ons ModRewind works with, and how to have Windows save crash data.
// Two folds in the standard pop-up (see-why.js showPanel). Instructions only: no button here changes a Windows setting;
// the player copies each command and runs it.
// Uses app.js's helpers (el, state, showButton, openBridgeSteps, webLink) and see-why.js's (showPanel, dumpsPopup).
'use strict';

var HELP_DUMP_FOLDER = 'D:\\SkyrimCrashDumps';
var HELP_REG_KEY = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting\\LocalDumps\\SkyrimSE.exe';
var HELP_COMMANDS = {
  make: 'New-Item -ItemType Directory -Force "' + HELP_DUMP_FOLDER + '"',
  point: 'reg add "' + HELP_REG_KEY + '" /v DumpFolder /t REG_EXPAND_SZ /d "' + HELP_DUMP_FOLDER + '" /f',
  reset: 'reg delete "' + HELP_REG_KEY + '" /v DumpFolder /f',
};
var HELP_LINKS = {
  crashLogger: 'https://github.com/alandtse/CrashLoggerSSE',
  trainwreck: 'https://www.nexusmods.com/skyrimspecialedition/mods/106440',
};
// The dot for each state, and its hover text.
var HELP_DOTS = {
  found: { cls: 'g', text: 'Found' },
  missing: { cls: 'a', text: 'Not found' },
  none: { cls: 'n', text: 'Optional, not found' },
};

// A command in a copyable block; the button says "Copied" for a moment.
function helpCommand(text) {
  var btn = el('button', { class: 'btn s', type: 'button' }, 'Copy');
  btn.addEventListener('click', function () {
    var done = function (label) {
      btn.textContent = label;
      setTimeout(function () { btn.textContent = 'Copy'; }, 1500);
    };
    try { navigator.clipboard.writeText(text).then(function () { done('Copied'); }, function () { done("Couldn't copy"); }); }
    catch (e) { done("Couldn't copy"); }
  });
  return el('div', { class: 'cmd' }, el('pre', { text: text }), btn);
}

function helpAddon(name, dot, why, optionalLine, action) {
  var d = dot ? HELP_DOTS[dot] : null;
  var label = el('div', { class: 'nm' }, d ? el('span', { class: 'dot ' + d.cls, title: d.text, 'aria-label': d.text, role: 'img' }) : null, name);
  var words = el('div', { class: 'why' }, why, optionalLine ? el('div', { class: 'opt', text: optionalLine }) : null);
  return el('div', { class: 'addon' }, label, words, action || el('span'));
}

function helpGetIt(url) {
  var safe = webLink(url);
  return safe ? el('a', { class: 'ev', href: safe, target: '_blank', rel: 'noopener noreferrer', text: 'Get it ›' }) : null;
}

function openHelp() {
  var checks = (state.view && state.view.checks) || {};
  var dots = checks.addons || {};
  function code(t) { return el('code', { text: t }); }
  function b(t) { return el('b', { text: t }); }

  var plugin = checks.pluginZipHelp ? showButton('Show plugin', '/api/game-plugin/show', 'showPlugin') : null;
  var bridge = checks.bridgeZip
    ? el('button', { class: 'btn s', type: 'button', 'data-zip': 'bridgeSteps', onclick: function () { openBridgeSteps('install', checks); } }, 'Show steps')
    : null;

  var addons = el('details', { class: 'changes', id: 'helpAddons', open: true },
    el('summary', { text: 'Add-ons' }),
    el('div', null,
      el('p', { class: 'cap', text: 'ModRewind uses any of these add-ons you have installed.' }),
      helpAddon('ModRewind game plugin', dots.plugin,
        el('span', null, 'Records how each session ended (clean, crash, or freeze) and load times. Needs ', b('SKSE'), ' and ', b('Address Library for SKSE Plugins'), '.'),
        null, plugin),
      helpAddon('Vortex Bridge', dots.bridge,
        el('span', null, 'Vortex extension (not a mod) for tracking and undoing mod changes. Vortex only.'),
        null, bridge),
      helpAddon('Crash Logger', dots.crashLogger,
        el('span', null, 'Logs crashes and freezes so ModRewind can name the mods involved.'),
        'Optional. Use Crash Logger or Trainwreck, not both.', helpGetIt(HELP_LINKS.crashLogger)),
      helpAddon('Trainwreck', dots.trainwreck,
        el('span', null, 'Alternative crash logger; ModRewind reads its reports too.'),
        'Optional.', helpGetIt(HELP_LINKS.trainwreck))));

  var windows = el('details', { class: 'changes', id: 'helpWindows' },
    el('summary', { text: 'Windows crash data' }),
    el('div', null,
      el('p', { class: 'cap', text: 'Off by default. When on, Windows saves a crash dump for ModRewind to read.' }),
      el('p', { class: 'hsub' }, b('1. Turn it on')),
      el('p', { class: 'cap', text: 'Uses the same steps shown when a crash leaves no report.' }),
      el('p', null, el('button', { class: 'btn s', type: 'button', id: 'helpDumpSteps', onclick: function () { dumpsPopup('SkyrimSE.exe'); } }, 'Show steps')),
      el('p', { class: 'hsub' }, b('2. Move dump files off C: (each file is ~375 MB)')),
      el('p', { class: 'warn' }, '⚠️ Changes a Windows registry setting and requires administrator rights.'),
      el('ol', { class: 'steps' },
        el('li', { text: 'Press the Windows key, type powershell, right-click Windows PowerShell, and select Run as administrator.' }),
        el('li', null, 'Create the folder (change ', code(HELP_DUMP_FOLDER), ' to any drive with space):', helpCommand(HELP_COMMANDS.make)),
        el('li', null, 'Point Windows crash dumps there (match the path above):', helpCommand(HELP_COMMANDS.point))),
      el('ul', { class: 'cap helpnotes' },
        el('li', null, 'Applies to new crashes only. Existing ', code('SkyrimSE.exe.*.dmp'), ' files stay in ', code('%LOCALAPPDATA%\\CrashDumps'), ' until you move them manually.'),
        el('li', null, 'Affects Skyrim SE/AE only (use ', code('SkyrimVR.exe'), ' for Skyrim VR).')),
      el('p', { class: 'hsub' }, b('Reset to default folder')),
      el('p', { class: 'cap', text: 'Removes only the custom folder path; your DumpType and DumpCount settings stay intact.' }),
      helpCommand(HELP_COMMANDS.reset)));

  showPanel('Help', [addons, windows]);
}

document.getElementById('help').addEventListener('click', function (e) {
  e.preventDefault();
  openHelp();
});
