'use strict';
// Builds the Windows installer: github-releases\ModRewind-Setup-<version>.exe (and its .sha256). Nothing is published.
//
//   npm run build:installer [-- options]
//     --skip-helpers          use the helper programs already in helper\bin
//     --plugin-zip <file>     the game plugin zip to bundle (default: github-releases\game-plugin\, here or in the main
//                             project folder; make it with npm run package:game-plugin)
//     --build <name>          a named build, e.g. 1.0.0-test1: github-releases\<name>\ModRewind-Setup-<name>.exe in the
//                             main project folder, and the installer's version label says the build name (the program's
//                             own version stays package.json's). The name must start with package.json's version.
//     --test                  a TEST installer, into build\installer\test, with this folder's own identity, name and data
//                             folder (scripts\test-identity.js)
//     --test-style light|dark, --test-font <size>
//                             for a test installer's pictures: one look whatever Windows is set to, and a bigger font
//                             standing in for display scaling
//
// What goes in is staged in build\installer\stage and checked there: node.exe (the version and checksum pinned in
// installer\node-runtime.json), production libraries from package-lock.json, the tracked files of the app, the helper
// programs, the Vortex Bridge zip and the game plugin zip. Anything missing stops the build.
// Needs Inno Setup 6 (winget install --id JRSoftware.InnoSetup --scope user; ISCC points elsewhere).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { pluginVersion, zipName } = require('./package-game-plugin');
const testIdentity = require('./test-identity');
const { readBridgeZipVersion } = require('../lib/bridge-package');

const root = path.join(__dirname, '..');
const work = path.join(root, 'build', 'installer');
const stage = path.join(work, 'stage');
const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');

const HELPERS = ['modrewind-dump-reader.exe', 'modrewind-freeze-reader.exe', 'modrewind-freeze-notice.exe', 'modrewind-pc-watch.exe'];
const APP_FILES = ['server.js', 'package.json', 'LICENSE', 'THIRD-PARTY-NOTICES.md'];
const APP_FOLDERS = ['lib', 'web'];
// Never in what ships: build leftovers, logs, keys and settings.
const FORBIDDEN = /\.(pdb|obj|ilk|exp|lib|log|jsonl|map|pem|key)$|(^|\\)(\.env|\.git|\.github|tests?|__tests__)(\\|$)|nexus_api_key|(^|\\)settings\.json$/i;
const LICENCE_FILE = /^(license|licence|copying|notice)/i;

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const run = (file, args, opts = {}) => execFileSync(file, args, { stdio: 'inherit', ...opts });

function need(file, what) {
    if (!fs.existsSync(file)) throw new Error(`Missing ${what}: ${file}`);
    return file;
}

function copy(from, to) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
}

// Every file under dir, as paths from it.
function listFiles(dir, from = dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        return e.isDirectory() ? listFiles(p, from) : [path.relative(from, p)];
    });
}

// The app's own files: only what git tracks, so nothing private lying in the folder can be packed.
function stageApp() {
    const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
    const stray = git(['ls-files', '-z', '--others', '--exclude-standard', '--', ...APP_FOLDERS]);
    if (stray.length) throw new Error(`Not added to git, so it would be left out: ${stray.join(', ')}`);
    for (const f of [...APP_FILES, ...git(['ls-files', '-z', '--', ...APP_FOLDERS])]) copy(need(path.join(root, f), 'an app file'), path.join(stage, f));
}

// Production libraries only, at the versions and checksums package-lock.json pins, then without their tests and extras.
function stageLibraries() {
    copy(path.join(root, 'package-lock.json'), path.join(stage, 'package-lock.json'));
    run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm ci --omit=dev --ignore-scripts --no-audit --no-fund'], { cwd: stage });
    fs.rmSync(path.join(stage, 'package-lock.json'));
    const modules = path.join(stage, 'node_modules');
    fs.rmSync(path.join(modules, '.package-lock.json'), { force: true });
    fs.rmSync(path.join(modules, '.bin'), { recursive: true, force: true });
    prune(modules);
}

function prune(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const hasLicence = entries.some((e) => e.isFile() && LICENCE_FILE.test(e.name));
    for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
            if (/^(test|tests|__tests__|\.github|examples?|benchmarks?)$/i.test(e.name)) fs.rmSync(p, { recursive: true, force: true });
            else prune(p);
        } else if (LICENCE_FILE.test(e.name)) {
            continue;
        } else if (/^readme/i.test(e.name) && !hasLicence) {
            continue; // some packages state their licence only there
        } else if (/\.(md|markdown|ts|map|yml|yaml)$|^\.|^(history|changelog)/i.test(e.name)) {
            fs.rmSync(p);
        }
    }
}

// node.exe and its licence, from nodejs.org's zip at the pinned checksum (kept in build\installer\cache).
async function stageNode() {
    const pin = JSON.parse(fs.readFileSync(path.join(root, 'installer', 'node-runtime.json'), 'utf8'));
    const cache = path.join(work, 'cache');
    const zip = path.join(cache, path.basename(pin.url));
    fs.mkdirSync(cache, { recursive: true });
    if (!fs.existsSync(zip) || sha256(zip) !== pin.sha256) {
        console.log(`Downloading Node.js ${pin.version}...`);
        const r = await fetch(pin.url);
        if (!r.ok) throw new Error(`Couldn't download ${pin.url} (${r.status}).`);
        fs.writeFileSync(zip, Buffer.from(await r.arrayBuffer()));
    }
    if (sha256(zip) !== pin.sha256) {
        fs.rmSync(zip);
        throw new Error("The Node.js download didn't match its pinned checksum. It was deleted; run the build again.");
    }
    const out = path.join(cache, 'node');
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    const folder = path.basename(pin.url, '.zip');
    run(path.join(system32, 'tar.exe'), ['-x', '-f', zip, '-C', out, `${folder}/node.exe`, `${folder}/LICENSE`]);
    for (const f of ['node.exe', 'LICENSE']) copy(need(path.join(out, folder, f), `Node.js's ${f}`), path.join(stage, 'runtime', f));
    return pin.version;
}

function stageHelpers(skip) {
    if (!skip) run(process.execPath, [path.join(root, 'helper', 'build.js'), '--fresh']);
    const bin = path.join(root, 'helper', 'bin');
    for (const exe of HELPERS) copy(need(path.join(bin, exe), 'a helper program (npm run build:helper)'), path.join(stage, 'helper', 'bin', exe));
    // The tray finds server.js beside itself.
    copy(need(path.join(bin, 'ModRewind.exe'), 'the tray program (npm run build:helper)'), path.join(stage, 'ModRewind.exe'));
}

function mainProject() {
    try {
        return path.dirname(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8' }).trim());
    } catch { return root; }
}

function stageZips(pluginZip) {
    run(process.execPath, [path.join(root, 'scripts', 'build-bridge-zip.js'), path.join(stage, 'plugins', 'vortex-bridge.zip')]);
    const name = zipName(pluginVersion());
    const places = pluginZip ? [path.resolve(pluginZip)] : [root, mainProject()].map((p) => path.join(p, 'github-releases', 'game-plugin', name));
    const found = places.find((p) => fs.existsSync(p));
    if (!found) throw new Error(`Missing the game plugin zip ${name} (npm run package:game-plugin). Looked in: ${places.join(', ')}`);
    console.log(`Game plugin: ${found} (SHA-256 ${sha256(found).slice(0, 16)}...)`);
    copy(found, path.join(stage, 'plugins', path.basename(found)));
    return path.basename(found);
}

// What may not ship, checked over the whole stage.
function checkStage(files = listFiles(stage)) {
    const bad = files.filter((f) => FORBIDDEN.test(f));
    if (bad.length) throw new Error(`These must not ship: ${bad.join(', ')}`);
    return files;
}

function findIscc() {
    const places = [process.env.ISCC,
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
        'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe', 'C:\\Program Files\\Inno Setup 6\\ISCC.exe'];
    const found = places.find((p) => p && fs.existsSync(p));
    if (!found) throw new Error("Inno Setup isn't installed. Install it with: winget install --id JRSoftware.InnoSetup --scope user");
    return found;
}

async function main(argv) {
    const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
    const iscc = findIscc();
    const { version } = require('../package.json');
    if (argv.includes('--test-data')) throw new Error("--test-data is gone: use --test. Each folder's test build has its own data folder.");
    const test = argv.includes('--test');
    const build = option('--build');
    if (build && (test || !(build === version || build.startsWith(`${version}-`)))) throw new Error(`--build must be package.json's version (${version}) followed by -something, and not with --test.`);
    const out = test ? path.join(work, 'test') : build ? path.join(mainProject(), 'github-releases', build) : path.join(root, 'github-releases');
    const base = `ModRewind-Setup-${build || version}`;

    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage, { recursive: true });
    stageApp();
    stageLibraries();
    const node = await stageNode();
    stageHelpers(argv.includes('--skip-helpers'));
    const pluginZip = stageZips(option('--plugin-zip'));
    fs.writeFileSync(path.join(stage, 'installed.marker'), `Installed by the ModRewind installer: data is kept in the data folder here.${test ? ' TEST BUILD' : ''}\r\n`);
    const files = checkStage();

    fs.mkdirSync(out, { recursive: true });
    const defines = { AppVersion: build || version, AppVersionNumbers: version.split(/[-+]/)[0], StageDir: stage, OutputDir: out, OutputBase: base, GamePluginZip: pluginZip, BridgeVersion: readBridgeZipVersion(path.join(stage, 'plugins', 'vortex-bridge.zip')) };
    if (test) {
        Object.assign(defines, testIdentity.defines());
        if (option('--test-style')) defines.TestStyle = option('--test-style');
        if (option('--test-font')) defines.TestFont = option('--test-font');
    }
    run(iscc, ['/Qp', ...Object.entries(defines).map(([k, v]) => `/D${k}=${v}`), path.join(root, 'installer', 'modrewind.iss')]);
    const exe = need(path.join(out, `${base}.exe`), 'the installer Inno Setup should have made');
    fs.writeFileSync(`${exe}.sha256`, `${sha256(exe)}  ${base}.exe\n`);
    console.log(`\n${exe}\n${fs.statSync(exe).size} bytes, ${files.length} files, Node.js ${node}\nSHA-256 ${sha256(exe)}`);
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });

module.exports = { checkStage, prune, FORBIDDEN };
