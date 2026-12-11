#!/usr/bin/env node
'use strict';
// Builds the clean public source tree for ModRewind (a maintainer's tool, not part of the product).
//
//   node scripts/build-public-tree.js [--ref origin/main] [--out <scratch folder>] [--folder modrewind] [--no-technical] [--repo <path>]
//
// Takes a clean `git archive` of one ref (no .git, no history), keeps only an ALLOW-LIST of files, applies the few
// line edits in TREE_EDITS to the COPY, scrubs the result and writes <out>/modrewind/ plus <out>/report.txt.
// It writes ONLY into --out. It never pushes, tags, releases or touches the public repository.
// Exit 0 = clean, 1 = a scrub finding (do not publish), 2 = could not run. See docs/public-tree.md.
//
// Modelled on MultiProxy's scripts/build_public_tree.py (our own code); nothing taken from another project.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
// MODREWIND_PUBLIC_TREE_OUT picks the scratch folder (else one in the system temp folder).
const DEFAULT_OUT = process.env.MODREWIND_PUBLIC_TREE_OUT || path.join(require('os').tmpdir(), 'modrewind-public-tree');
const MARKER = '.public-tree-scratch';
const MAX_FILE_BYTES = 5 * 1024 * 1024;

// ---------------------------------------------------------------------------------------------------------------------
// What goes in. Everything else is left out and listed: a new maintainer-only file can never leak in by being added.
// ---------------------------------------------------------------------------------------------------------------------
const ROOT_FILES = new Set(['server.js', 'package.json', 'package-lock.json', 'start.bat', 'README.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md']);
const INCLUDE_DIRS = ['lib/', 'web/', 'helper/', 'skse/', 'installer/', 'assets/', 'scripts/'];
const INCLUDE_FILES = new Set(['docs/SOURCES-GUIDE.md', 'docs/images/modrewind-logo.svg', 'docs/images/modrewind-logo-light.svg', 'tools/build-icons.js', 'tools/refresh-crash-catalogue.js']);
const INCLUDE_TOOL_DIRS = ['tools/offscreen/']; // stands alone (its own README says so)
const TECHNICAL = 'TECHNICAL.md'; // only when it passes the scrub

// Left out on purpose, with the reason printed. Matched by prefix; the first match wins.
const LEFT_OUT = [
    ['CLAUDE.md', 'maintainer instructions'], ['AGENTS.md', 'maintainer instructions'], ['GEMINI.md', 'maintainer instructions'], // public-tree-ok: the scrub's own patterns
    ['DESIGN.md', 'design-side conventions'], // public-tree-ok: the scrub's own patterns
    ['prompts/', "the Workflow Board's queue and handoffs"], ['terminals/', 'build worktrees'], ['design/', 'mockups and reviews'],
    ['research-data/', 'research data'], ['data/', "the app's own data folder"], ['github-releases/', 'release builds'],
    ['node_modules/', 'dependencies'], ['.vscode/', 'editor settings'], ['vortex-bridge.zip', 'build output'],
    ['docs/', 'maintainer notes (only docs/SOURCES-GUIDE.md and the two README logos go in)'],
    ['.gitignore', "replaced by the tree's own .gitignore"], ['.gitattributes', 'maintainer setting'],
];
// Never in, wherever they sit inside an allowed folder.
const NEVER_SEGMENTS = new Set(['node_modules', 'build', 'dist', 'bin', 'out', '.vscode', '.git', 'screenshots', 'logs']);
const NEVER_EXT = /\.(?:exe|dll|zip|pem|key|pfx|cer|crt|p12|dmp|7z|obj|lib|pdb|sha256)$/i;
const NEVER_NAME = /^\.env(?:\..*)?$|(?:^|[-_.])(?:secret|secrets|credentials)\b|\.nexus_api_key$/i;
const PICTURE_EXT = new Set(['.ico', '.png', '.jpg', '.jpeg', '.svg']);

// A test left out when it names a file the tree does not carry.
const PRIVATE_NAMES = /\b(?:CLAUDE|AGENTS|GEMINI|DESIGN)\.md\b|\b(?:prompts|terminals|design|research-data|github-releases)[\\/]|\bdocs[\\/](?!SOURCES-GUIDE\.md)[\w.-]|handoff-latest|queue\.json/; // public-tree-ok: the scrub's own patterns
const REPO_PATH_LITERAL = /['"`]((?:lib|web|helper|skse|installer|assets|scripts|tools|docs|tests|prompts|design|data)\/[^'"`\s$*{}]+)['"`]/g;

// ---------------------------------------------------------------------------------------------------------------------
// Line edits made to the COPY (never to this repository). Each is reported; fix the source so the edit can go.
// [file, regex of the line, replacement or null to drop the line, why]
// ---------------------------------------------------------------------------------------------------------------------
const TREE_EDITS = [];

// ---------------------------------------------------------------------------------------------------------------------
// The scrub. A finding names the file, the line and the rule, never the text that matched.
// ---------------------------------------------------------------------------------------------------------------------
const RULES = [
    ['personal path', /F:[\\/]+Claude|Claude (?:Workspace|Temp Files)|C:[\\/]+Users[\\/]+(?!<|%|\*|\{|\$|x\b|a\b|you\b|name\b|user(?:name)?\b|your|public\b|default\b|someone\b|me\b|Test\b)[A-Za-z0-9_.-]+|E:[\\/]+SteamLibrary|D:[\\/]+OneDrive|[\\/]awesm[\\/]|\bawesm\b(?!diver)/i], // public-tree-ok: the scrub's own patterns
    ['email address', /\b(?![0-9]+@)[A-Za-z0-9._%+-]+@(?!example\.(?:com|org)\b|users\.noreply\.github\.com\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?!(?:dll|exe|sys|drv)\b)[A-Za-z]{2,}\b/],
    ['key-shaped string', /\bsk-[A-Za-z0-9_-]{16,}|\bAIza[0-9A-Za-z_-]{20,}|\bghp_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bBearer\s+(?![A-Za-z]*\b(?:token|key|\$|<|\{|%)\b)[A-Za-z0-9._~+\/=-]{16,}/],
    ['private doc name', /\b(?:CLAUDE|AGENTS|GEMINI|DESIGN)\.md\b|\bdocs[\\/](?:plans|roadmap|experiments|proposals|reports)\b|\b(?:prompts|terminals|design)[\\/][\w.-]+|handoff-latest|security-review/], // public-tree-ok: the scrub's own patterns
    ['internal review', /\b(?:gemini|chatgpt|copilot|codex)\b/i], // public-tree-ok: the scrub's own patterns
];

function scrub(files) {
    const found = [];
    for (const [file, data] of [...files].sort((a, b) => a[0].localeCompare(b[0]))) {
        const ext = path.extname(file).toLowerCase();
        if (data.length > MAX_FILE_BYTES) found.push({ file, line: 0, rule: `over 5 MB (${data.length} bytes)` });
        if (data.subarray(0, 4096).includes(0)) {
            if (!PICTURE_EXT.has(ext)) found.push({ file, line: 0, rule: 'a binary file that is not an intended picture or icon' });
            continue;
        }
        const lines = data.toString('utf8').split(/\r?\n/);
        lines.forEach((text, i) => {
            if (text.includes('public-tree-ok')) return; // a line the maintainer has marked as intentional (a made-up value in a test)
            for (const [rule, rx] of RULES) if (rx.test(text)) found.push({ file, line: i + 1, rule });
        });
    }
    return found;
}

// ---------------------------------------------------------------------------------------------------------------------
// Deciding
// ---------------------------------------------------------------------------------------------------------------------
function decide(p, { noTechnical = false } = {}) {
    if (p === TECHNICAL) return noTechnical ? [false, 'TECHNICAL.md left out by --no-technical'] : [true, ''];
    const segs = p.split('/');
    const base = segs[segs.length - 1];
    const inAllowed = ROOT_FILES.has(p) || INCLUDE_FILES.has(p) || INCLUDE_DIRS.some((d) => p.startsWith(d)) ||
        INCLUDE_TOOL_DIRS.some((d) => p.startsWith(d)) || p.startsWith('tests/');
    if (inAllowed) {
        if (segs.slice(0, -1).some((s) => NEVER_SEGMENTS.has(s.toLowerCase()))) return [false, 'build output or a folder that never goes in'];
        if (/\.log$/i.test(base) && !p.startsWith('tests/fixtures/')) return [false, 'a log file'];
        if (NEVER_EXT.test(base) || NEVER_NAME.test(base)) return [false, 'a build file, key, certificate, log or secret by its name'];
        if (p.startsWith('tests/') && !/^tests\/(?:test-[^/]+\.js|_setup\.js|fake-[^/]+\.js|fixtures\/.+)$/.test(p)) return [false, 'a test helper that is not a test, or a picture script'];
        return [true, ''];
    }
    for (const [prefix, why] of LEFT_OUT) if (p === prefix || p.startsWith(prefix)) return [false, why];
    return [false, 'not on the include list (a new top-level file: add it to the script if it belongs)'];
}

// Drops tests that name a file the tree does not carry. Repeats until nothing changes (a test can need a dropped helper).
function dropUnrunnableTests(files, leftOut) {
    const has = (rel) => { const r = rel.replace(/\/+$/, ''); return files.has(r) || [...files.keys()].some((k) => k.startsWith(r + '/')); };
    for (;;) {
        let changed = false;
        for (const [p, data] of [...files]) {
            if (!/^tests\/test-[^/]+\.js$/.test(p)) continue;
            const text = data.toString('utf8');
            let why = null;
            const hit = PRIVATE_NAMES.exec(text);
            if (hit) why = `names a file the tree does not carry (${hit[0].trim()})`;
            if (!why && /['"`]TECHNICAL\.md['"`]/.test(text) && !files.has(TECHNICAL)) why = 'names TECHNICAL.md, which is not in the tree';
            if (!why && /['"`]vortex-bridge\.zip['"`]/.test(text)) why = 'names vortex-bridge.zip, which is not in the tree';
            if (!why) {
                for (const m of text.matchAll(REPO_PATH_LITERAL)) {
                    if (!has(m[1])) { why = `names ${m[1]}, which the tree does not carry`; break; }
                }
            }
            if (!why) {
                for (const m of text.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
                    const target = path.posix.normalize(path.posix.join(path.posix.dirname(p), m[1]));
                    if (![target, target + '.js', target + '/index.js', target + '.json'].some((c) => files.has(c))) { why = `requires ${m[1]}, which the tree does not carry`; break; }
                }
            }
            if (why) { leftOut.push([p, 'a test that ' + why]); files.delete(p); changed = true; }
        }
        if (!changed) return;
    }
}

function applyEdits(files) {
    const done = [];
    for (const [file, rx, repl, why] of TREE_EDITS) {
        const data = files.get(file);
        if (!data) continue;
        const out = [];
        let n = 0;
        for (const line of data.toString('utf8').split('\n')) {
            if (rx.test(line)) { n++; if (repl !== null) out.push(line.replace(rx, repl)); } else out.push(line);
        }
        if (n) { files.set(file, Buffer.from(out.join('\n'))); done.push({ file, lines: n, why }); }
    }
    return done;
}

// Relative links and pictures in the README that point at a file the tree does not carry.
function brokenReadmeLinks(files) {
    const readme = files.get('README.md');
    if (!readme) return [];
    const out = [];
    readme.toString('utf8').split(/\r?\n/).forEach((line, i) => {
        for (const m of line.matchAll(/(?:\]\(|src="|srcset="|href=")(?!https?:|mailto:|#|data:)([^)"#\s]+)/g)) {
            const rel = decodeURIComponent(m[1]).replace(/^\.\//, '');
            if (!files.has(rel) && ![...files.keys()].some((k) => k.startsWith(rel.replace(/\/$/, '') + '/'))) out.push({ line: i + 1, target: rel });
        }
    });
    return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------------------------------------------------
const PUBLIC_GITIGNORE = `node_modules/
build/
dist/
logs/
*.log
!tests/fixtures/**/*.log
.env
*.pem
*.dmp
# The app's own data folder (history copy, marks, notes) and the helper build
/data/
/helper/bin/
/helper/build/
`;

function insideGitRepo(dir) {
    for (let d = path.resolve(dir); ; d = path.dirname(d)) {
        if (fs.existsSync(path.join(d, '.git'))) return d;
        if (path.dirname(d) === d) return null;
    }
}

function readTree(dir, base = '') {
    const out = new Map();
    for (const e of fs.readdirSync(path.join(dir, base), { withFileTypes: true })) {
        const rel = base ? `${base}/${e.name}` : e.name;
        if (e.isDirectory()) for (const [k, v] of readTree(dir, rel)) out.set(k, v);
        else if (e.isFile()) out.set(rel, fs.readFileSync(path.join(dir, rel)));
    }
    return out;
}

// A clean export of one ref: `git archive` to a tar inside the scratch folder, unpacked there, read, removed.
function exportRef(repo, ref, scratch) {
    fs.mkdirSync(scratch, { recursive: true });
    const tarName = 'export.tar';
    execFileSync('git', ['archive', '--format=tar', '-o', path.join(scratch, tarName), ref], { cwd: repo, stdio: ['ignore', 'ignore', 'pipe'] });
    const dir = path.join(scratch, 'x');
    fs.mkdirSync(dir);
    execFileSync('tar', ['-xf', `../${tarName}`], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
    const files = readTree(dir);
    fs.rmSync(scratch, { recursive: true, force: true });
    return files;
}

function build({ repo = REPO, ref = 'origin/main', out = DEFAULT_OUT, folder = 'modrewind', noTechnical = false } = {}) {
    out = path.resolve(out);
    const inRepo = insideGitRepo(out);
    if (inRepo) return { code: 2, text: `Refusing: ${out} is inside a git repository (${inRepo}). Use a scratch folder.` };
    if (fs.existsSync(out) && fs.readdirSync(out).length && !fs.existsSync(path.join(out, MARKER))) {
        return { code: 2, text: `Refusing: ${out} exists, is not empty and was not made by this script.` };
    }
    let all;
    try { all = exportRef(repo, ref, path.join(out, '.export')); } catch (e) {
        fs.rmSync(path.join(out, '.export'), { recursive: true, force: true });
        return { code: 2, text: `Could not export ${ref}: ${String(e.stderr || e.message).trim().split('\n')[0]}` };
    }

    const files = new Map();
    const leftOut = [];
    for (const [p, data] of all) {
        const [ok, why] = decide(p, { noTechnical });
        if (ok) files.set(p, data); else leftOut.push([p, why]);
    }
    dropUnrunnableTests(files, leftOut);
    const edits = applyEdits(files);

    // TECHNICAL.md goes in only if it passes the scrub on its own.
    let technicalNote = '';
    if (files.has(TECHNICAL)) {
        const own = scrub(new Map([[TECHNICAL, files.get(TECHNICAL)]]));
        if (own.length) {
            technicalNote = `TECHNICAL.md left out: ${own.length} scrub finding(s) (${[...new Set(own.map((f) => f.rule))].join(', ')})`;
            leftOut.push([TECHNICAL, 'fails the scrub']);
            files.delete(TECHNICAL);
        }
    }
    files.set('.gitignore', Buffer.from(PUBLIC_GITIGNORE));
    const findings = scrub(files);
    const links = brokenReadmeLinks(files);

    // Write only into <out>/<folder>/ and the report.
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, MARKER), 'made by scripts/build-public-tree.js\n');
    const target = path.join(out, folder);
    fs.rmSync(target, { recursive: true, force: true });
    for (const [p, data] of files) {
        const dest = path.join(target, ...p.split('/'));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, data);
    }

    const L = [];
    L.push(`Public tree: ${target}`, `Ref: ${ref}   Files in: ${files.size}   Left out: ${leftOut.length}`, '');
    L.push(`SCRUB: ${findings.length ? findings.length + ' finding(s). NOT fit to publish.' : 'clean'}`);
    for (const f of findings) L.push(`  ${f.file}${f.line ? ':' + f.line : ''}  ${f.rule}`);
    if (technicalNote) L.push('', technicalNote);
    if (edits.length) { L.push('', 'EDITS MADE TO THE COPY (fix the source so these can go):'); for (const e of edits) L.push(`  ${e.file}: ${e.lines} line(s): ${e.why}`); }
    if (links.length) { L.push('', 'README lines that point at a file the tree does not carry (design side):'); for (const l of links) L.push(`  README.md:${l.line}  ${l.target}`); }
    const tests = leftOut.filter(([p, why]) => p.startsWith('tests/') && why.startsWith('a test that'));
    if (tests.length) { L.push('', 'TESTS LEFT OUT (they name a file the tree does not carry):'); for (const [p, why] of tests) L.push(`  ${p}: ${why}`); }
    const groups = new Map();
    for (const [p, why] of leftOut) {
        if (tests.some(([t]) => t === p)) continue;
        const key = `${why}`;
        const top = p.includes('/') ? p.split('/')[0] + '/' : p;
        if (!groups.has(key)) groups.set(key, new Map());
        groups.get(key).set(top, (groups.get(key).get(top) || 0) + 1);
    }
    L.push('', 'LEFT OUT (reason: where):');
    for (const [why, tops] of groups) L.push(`  ${why}: ${[...tops].map(([t, n]) => (n > 1 ? `${t} (${n})` : t)).join(', ')}`);
    const text = L.join('\n');
    fs.writeFileSync(path.join(out, 'report.txt'), text + '\n');
    return { code: findings.length ? 1 : 0, text, findings, files, leftOut, edits, links, target };
}

function main(argv) {
    const o = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--no-technical') o.noTechnical = true;
        else if (['--ref', '--out', '--folder', '--repo'].includes(a)) o[a.slice(2)] = argv[++i];
        else { console.error(`Unknown option ${a}`); return 2; }
    }
    const r = build(o);
    console.log(r.text);
    return r.code;
}

module.exports = { build, decide, scrub, dropUnrunnableTests, brokenReadmeLinks, TREE_EDITS };
if (require.main === module) process.exit(main(process.argv.slice(2)));
