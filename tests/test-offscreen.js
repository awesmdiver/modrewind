'use strict';
// Tests stay off the screen (tools/offscreen): a program really lands on a desktop that is not the one in front of the
// person, and so does what it starts; arguments and the exit code come through. Nothing here opens a window.

const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const offscreen = require('../tools/offscreen/offscreen');

const windows = process.platform !== 'win32' && 'hidden desktops are Windows';

// The desktop of whoever runs this, asked of Windows (not of the helper's own variable).
const WHERE = `Add-Type -Namespace T -Name D -MemberDefinition @'
[DllImport("user32.dll")] public static extern System.IntPtr GetThreadDesktop(uint id);
[DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool GetUserObjectInformationW(System.IntPtr h, int i, System.Text.StringBuilder s, int n, out int need);
'@
$s = New-Object System.Text.StringBuilder 256; $n = 0
[void][T.D]::GetUserObjectInformationW([T.D]::GetThreadDesktop([T.D]::GetCurrentThreadId()), 2, $s, 512, [ref]$n)
"$s"
`;

test('a program and what it starts are on a hidden desktop; arguments and the exit code come through', { skip: windows, timeout: 90000 }, () => {
    const where = path.join(dirs.root, 'where.ps1');
    fs.writeFileSync(where, WHERE);
    const script = path.join(dirs.root, 'child.js');
    fs.writeFileSync(script, `const d = require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ${JSON.stringify(where)}], { encoding: 'utf8' }).trim();
console.log(JSON.stringify({ desktop: d, named: process.env.OFFSCREEN_DESKTOP, left: process.env.OFFSCREEN_RUN || null, args: process.argv.slice(2) }));
process.exit(7);`);
    const args = ['two words', 'q"uote', '--list=a:b!c', '-name:value', 'F:\\ends\\', ''];
    const r = offscreen.run(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.strictEqual(r.status, 7, r.stdout + r.stderr);
    const seen = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
    assert.match(seen.desktop, /^offscreen-\d+$/, 'what it started is there too');
    assert.strictEqual(seen.desktop, seen.named);
    assert.strictEqual(seen.left, null);
    assert.deepStrictEqual(seen.args, args);
});

test('a check that needs the real screen refuses without --on-screen', () => {
    const script = path.join(dirs.root, 'needs-screen.js');
    fs.writeFileSync(script, `require(${JSON.stringify(path.join(__dirname, '..', 'tools', 'offscreen', 'offscreen.js'))}).onScreenOnly('The tray icon'); console.log('ran');`);
    const go = (...args) => cp.spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true });
    const refused = go();
    assert.strictEqual(refused.status, 2);
    assert.match(refused.stderr, /--on-screen/);
    assert.strictEqual(go(offscreen.ON_SCREEN).stdout.trim(), 'ran');
});
