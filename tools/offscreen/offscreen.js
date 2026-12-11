'use strict';
// For a Node script that starts programs with windows: call stayOffScreen() before anything else and the whole script
// runs again on a hidden desktop (offscreen.ps1), so nothing it starts is seen. --on-screen keeps it on the real one.
// A check that only means something on the real screen calls onScreenOnly() and refuses without that switch.

const path = require('path');
const cp = require('child_process');

const ON_SCREEN = '--on-screen';
const hidden = () => !!process.env.OFFSCREEN_DESKTOP;

// The PowerShell that is there: 7 when installed, else the one Windows comes with.
function shell() {
    return cp.spawnSync('pwsh.exe', ['-NoProfile', '-Command', 'exit 0'], { windowsHide: true }).status === 0 ? 'pwsh.exe' : 'powershell.exe';
}

// Runs a program on a hidden desktop and waits. options: spawnSync's own. -> spawnSync's answer.
function run(program, args = [], options = {}) {
    return cp.spawnSync(shell(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'offscreen.ps1')],
        { windowsHide: true, ...options, env: { ...(options.env || process.env), OFFSCREEN_RUN: JSON.stringify([program, ...args]) } });
}

function stayOffScreen() {
    if (process.platform !== 'win32' || hidden() || process.argv.includes(ON_SCREEN)) return;
    const r = run(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit' });
    process.exit(r.status === null ? 1 : r.status);
}

function onScreenOnly(what) {
    if (process.argv.includes(ON_SCREEN)) return;
    console.error(`${what} only works on the real screen, so it does not run by itself. Run it with ${ON_SCREEN} when nobody is using the PC.`);
    process.exit(2);
}

module.exports = { stayOffScreen, onScreenOnly, run, hidden, ON_SCREEN };
