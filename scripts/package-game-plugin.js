'use strict';
// Builds the ModRewind game plugin (skse/) and packs it as a mod zip a mod manager can install:
//   github-releases/game-plugin/ModRewind_<version>.zip     SKSE/Plugins/000ModRewindRunRecorder.dll + ModRewindRunRecorder.ini, no extra folder
//     (the version is skse/CMakeLists.txt's project() version, the one the plugin's log line prints: Vortex shows no
//     version for a mod from a plain zip, so the name carries it)
//   github-releases/game-plugin/CONTENTS.txt                what is inside and what it needs
//   github-releases/game-plugin/SHA256SUMS.txt              the zip's checksum
//
//   npm run package:game-plugin
//
// CMAKE points at cmake.exe when it is not on PATH (otherwise the one inside Visual Studio is found with vswhere).
// MODREWIND_DEPS_DIR reuses already-fetched copies of CommonLibSSE-NG, fmt, spdlog and rapidcsv (a `_deps` folder of
// another build, e.g. the hang watchdog's build/_deps), so the first build does not download them again.
// MODREWIND_SKIP_BUILD=1 packs what skse/dist already holds. Never copies anything into a game folder.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const findCmake = require('./find-cmake');
const { replaceFile } = require('../lib/data-dir');

const root = path.join(__dirname, '..');
const skse = path.join(root, 'skse');
const build = path.join(skse, 'build');
const plugins = path.join(skse, 'dist', 'SKSE', 'Plugins');
const outDir = path.join(root, 'github-releases', 'game-plugin');
// Zips under the names before this one: ModMender-Game-Plugin.zip (before 1.0.1) and ModMender_<version>.zip (before
// the rename to ModRewind, 2026-12-03).
const OLD_ZIP = /^ModMender(?:-Game-Plugin|_\d[0-9A-Za-z.]*)\.zip$/i;
const ZIP_PATTERN = /^ModRewind_(\d[0-9A-Za-z.]*)\.zip$/i;

// The plugin's own version, from skse/CMakeLists.txt (never typed anywhere else).
function pluginVersion(cmake = fs.readFileSync(path.join(skse, 'CMakeLists.txt'), 'utf8')) {
    const m = cmake.match(/project\(ModRewindRunRecorder VERSION ([0-9]+(?:\.[0-9]+)*)/);
    if (!m) throw new Error('skse/CMakeLists.txt has no project(ModRewindRunRecorder VERSION x.y.z).');
    return m[1];
}
const zipName = (version) => `ModRewind_${version}.zip`;
const FILES = ['000ModRewindRunRecorder.dll', 'ModRewindRunRecorder.ini'];

function buildPlugin() {
    const cmake = findCmake();
    const args = ['-S', skse, '-B', build, '-A', 'x64', '-DCMAKE_SKIP_INSTALL_RULES=ON'];
    const deps = process.env.MODREWIND_DEPS_DIR;
    if (deps) {
        for (const [name, dir] of [['COMMONLIBSSE', 'commonlibsse-src'], ['FMT', 'fmt-src'], ['SPDLOG', 'spdlog-src'], ['RAPIDCSV', 'rapidcsv-src']]) {
            args.push(`-DFETCHCONTENT_SOURCE_DIR_${name}=${path.join(deps, dir)}`);
        }
    }
    execFileSync(cmake, args, { stdio: 'inherit' });
    execFileSync(cmake, ['--build', build, '--config', 'Release', '--target', 'ModRewindRunRecorder'], { stdio: 'inherit' });
}

function sha256(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function pack() {
    for (const f of FILES) if (!fs.existsSync(path.join(plugins, f))) throw new Error(`skse/dist/SKSE/Plugins/${f} is missing: the build did not stage it.`);
    const version = pluginVersion();
    const name = zipName(version);
    fs.mkdirSync(outDir, { recursive: true });
    const zip = path.join(outDir, name);
    // Made and checked under another name, so a failed build leaves the last good zip where it was.
    const made = path.join(outDir, `new-${name}`);
    // Windows' own tar (bsdtar) writes a real zip with forward-slash names; SKSE/ sits at the top of the zip.
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    const want = FILES.map((f) => `SKSE/Plugins/${f}`);
    try {
        execFileSync(tar, ['-a', '-c', '-f', made, '-C', path.join(skse, 'dist'), ...want], { stdio: 'inherit' });
        const listing = execFileSync(tar, ['-t', '-f', made], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
        for (const w of want) if (!listing.includes(w)) throw new Error(`The zip is missing ${w}.`);
        replaceFile(made, zip);
    } finally {
        fs.rmSync(made, { force: true });
    }
    // One zip in the folder: the old-named ones and any older ModRewind_<version>.zip go.
    for (const f of fs.readdirSync(outDir)) if (f !== name && (OLD_ZIP.test(f) || ZIP_PATTERN.test(f))) fs.rmSync(path.join(outDir, f), { force: true });

    const sum = sha256(zip);
    const size = fs.statSync(zip).size;
    fs.writeFileSync(path.join(outDir, 'SHA256SUMS.txt'), `${sum}  ${name}\n`);
    fs.writeFileSync(path.join(outDir, 'CONTENTS.txt'), [
        `ModRewind game plugin ${version}`,
        '',
        `${name} (${size} bytes) is a mod: install it with Vortex or Mod Organizer 2 like any other mod.`,
        'It records how each game run goes, so ModRewind can tell which mod changes came before a crash or a freeze.',
        '',
        'Inside the zip:',
        ...want.map((w) => `  ${w}`),
        '',
        'Needs: SKSE (skse.silverlock.org) and Address Library for SKSE Plugins (Nexus Mods, Skyrim SE mod 32444).',
        'Works with Skyrim Special Edition, Anniversary Edition and VR.',
        '',
        `SHA-256: ${sum}`,
        '',
    ].join('\n'));
    return { zip, size, sum, version };
}

if (require.main === module) {
    if (!process.env.MODREWIND_SKIP_BUILD) buildPlugin();
    const r = pack();
    console.log(`\n${r.zip}\n${r.size} bytes\nSHA-256 ${r.sum}`);
}

module.exports = { pack, pluginVersion, zipName, ZIP_PATTERN, OLD_ZIP };
