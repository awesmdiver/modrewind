'use strict';
// Builds vortex-bridge.zip (beside the app, gitignored) from the Vortex Bridge repo's current files, and checks the
// app can read the version inside it. Ported from Vortex Collection Tools' build-bridge-zip.ps1 and its runtime-file
// allowlist ($BridgeRuntimeFiles in build-ship-filter.ps1), in Node like the rest of ModRewind.
//
//   npm run build:bridge-zip [-- <out file>]
//
// The app compares the running Bridge with the version in that zip ("A newer Vortex Bridge is ready"), and Show the
// Bridge opens Explorer on it. Run it again after the Bridge changes. Fails when the Bridge repo is missing or behind
// its remote, lacks a runtime file, the zip lacks a file the Bridge's index.js loads, or the version cannot be read.
// BRIDGE_REPO points at the Bridge repo; otherwise it is looked for beside this project, beside the main project
// folder (when this is a git worktree), and in the workspace's vortex-tools folder.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const pkg = require('../lib/bridge-package');
const { replaceFile } = require('../lib/data-dir');

// ALLOWLIST, not an exclude list: only the Bridge's runtime files go in, never its prompts/, docs/, tests/ or CLAUDE files.
const BRIDGE_RUNTIME_FILES = ['index.js', 'history.js', 'latency.js', 'info.json', 'package.json', 'LICENSE', 'README.md'];

const root = path.join(__dirname, '..');

function git(args, opts = {}) {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], ...opts }).trim();
}

function findBridgeRepo() {
    if (process.env.BRIDGE_REPO) return path.resolve(process.env.BRIDGE_REPO);
    let mainProject = root;
    try { mainProject = path.dirname(path.resolve(root, git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root }))); } catch { /* not a git checkout */ }
    const parents = [...new Set([path.dirname(root), path.dirname(mainProject)])];
    const candidates = parents.map((p) => path.join(p, 'vortex-bridge'));
    candidates.push(path.join(path.dirname(path.dirname(mainProject)), 'vortex-tools', 'vortex-bridge')); // <workspace>\vortex-tools
    const found = candidates.find((c) => fs.existsSync(path.join(c, 'package.json')));
    if (!found) throw new Error(`Vortex Bridge repo not found. Looked in: ${candidates.join(', ')}. Set BRIDGE_REPO.`);
    return found;
}

function main() {
    const out = path.resolve(process.argv[2] || path.join(root, 'vortex-bridge.zip'));
    const repo = findBridgeRepo();
    console.log(`Using Vortex Bridge repo at: ${repo}`);

    // The zip must be the CURRENT Bridge: a checkout behind its remote would ship an old one.
    try {
        execFileSync('git', ['-C', repo, 'fetch', '--quiet'], { stdio: 'ignore' });
        const behind = Number(git(['-C', repo, 'rev-list', '--count', 'HEAD..@{u}']));
        if (behind > 0) throw new Error(`The Vortex Bridge checkout is ${behind} commit(s) behind its remote. Pull it first: ${repo}`);
    } catch (e) {
        if (/behind its remote/.test(e.message)) throw e;
        console.warn("Couldn't check the Vortex Bridge repo against its remote; using the files as they are.");
    }

    const missing = BRIDGE_RUNTIME_FILES.filter((f) => !fs.existsSync(path.join(repo, f)));
    if (missing.length) throw new Error(`The Vortex Bridge folder is missing a file the zip needs: ${missing.join(', ')}. Looked in: ${repo}`);

    fs.mkdirSync(path.dirname(out), { recursive: true });
    // Made and checked under another name, so a failed build leaves the last good zip where it was.
    const made = `${out.replace(/\.zip$/i, '')}.new.zip`; // tar picks the format by the ending
    try {
        // Windows' own tar (bsdtar) writes a real zip with '/' names; the files sit at the top of the zip, as Vortex wants.
        const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
        execFileSync(tar, ['-a', '-c', '-f', made, '-C', repo, ...BRIDGE_RUNTIME_FILES], { stdio: 'inherit' });

        // Read it back with the app's own reader: never a zip the app cannot read, nor one lacking a file the Bridge loads.
        const lacks = pkg.missingBridgeRuntimeFiles(fs.readFileSync(made));
        if (lacks.length) throw new Error(`The Vortex Bridge zip is missing a file the Bridge loads: ${lacks.join(', ')}. Add it to BRIDGE_RUNTIME_FILES.`);
        const version = pkg.readBridgeZipVersion(made);
        replaceFile(made, out);
        console.log(`Built: ${out} (Vortex Bridge v${version})`);
    } finally {
        fs.rmSync(made, { force: true });
    }
}

try { main(); } catch (e) { console.error(e.message); process.exit(1); }
