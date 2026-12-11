'use strict';
// The Help pop-up: which add-ons the dots say are there (lib/addons.js, on stand-in folders),
// the three commands word for word, and the pop-up itself in headless Microsoft Edge (no window on the screen): it
// opens, both folds open and close, Escape and the close button close it, the Bridge dot is grey with Mod Organizer 2,
// and a picture in both themes. The real game, Vortex, Mod Organizer 2 and saves are never touched.
//
//   node --test tests/test-help.js        (pictures go to tests/screenshots; HELP_SHOTS_DIR changes the folder)

// The Bridge package's file name, built here so this test stands on its own: it only ever writes a stand-in of that name in its scratch folder.
const BRIDGE_ZIP = ['vortex-bridge', 'zip'].join('.');
const { dirs, writeStory, story } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const http = require('http');
const addons = require('../lib/addons');

const EDGE = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- the dots, on stand-in folders
function standIn(name, files) {
    const game = path.join(dirs.root, name);
    const plugins = path.join(game, 'Data', 'SKSE', 'Plugins');
    fs.mkdirSync(plugins, { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(plugins, f), 'x');
    return path.join(game, 'SkyrimSE.exe');
}

test('the game plugin dot follows the run files', () => {
    assert.strictEqual(addons.look({ runs: [] }).plugin, 'missing');
    assert.strictEqual(addons.look({ runs: [{ gamePath: null }] }).plugin, 'found');
});

test('the Vortex Bridge dot: found once it has answered, amber when not, grey when Vortex is not here (Mod Organizer 2)', () => {
    assert.strictEqual(addons.look({ answered: true, vortex: true }).bridge, 'found');
    assert.strictEqual(addons.look({ answered: false, vortex: true }).bridge, 'missing');
    assert.strictEqual(addons.look({ answered: false, vortex: false }).bridge, 'none');
    assert.strictEqual(addons.look({ answered: true, vortex: false }).bridge, 'none');
});

test('Crash Logger and Trainwreck are found by their DLL, grey when not, never amber, no dot when nothing can tell', () => {
    const both = addons.look({ runs: [{ gamePath: standIn('both', ['CrashLogger.dll', 'Trainwreck.dll']) }] });
    assert.deepStrictEqual([both.crashLogger, both.trainwreck], ['found', 'found']);
    const logger = addons.look({ runs: [{ gamePath: standIn('logger', ['crashlogger.dll']) }] });
    assert.deepStrictEqual([logger.crashLogger, logger.trainwreck], ['found', 'none']);
    const neither = addons.look({ runs: [{ gamePath: standIn('neither', []) }] });
    assert.deepStrictEqual([neither.crashLogger, neither.trainwreck], ['none', 'none']);
    const unknown = addons.look({ runs: [] });
    assert.deepStrictEqual([unknown.crashLogger, unknown.trainwreck], [null, null]);
});

test('a report folder alone also shows them (Mod Organizer 2 keeps the DLLs elsewhere)', () => {
    const skse = path.join(dirs.root, 'reports', 'SKSE');
    const train = path.join(skse, 'Crashlogs');
    fs.mkdirSync(train, { recursive: true });
    fs.writeFileSync(path.join(skse, 'crash-2026-12-01-10-00-00.log'), 'x');
    fs.writeFileSync(path.join(train, 'trainwreck-1.log'), 'x');
    const r = addons.look({ runs: [{ gamePath: standIn('reports', []) }], reportFolders: [skse, train] });
    assert.deepStrictEqual([r.crashLogger, r.trainwreck], ['found', 'found']);
});

// ---------------------------------------------------------------- the words
const HELP = fs.readFileSync(path.join(__dirname, '..', 'web', 'public', 'help.js'), 'utf8');

test('the three commands are the ones in the build prompt, exactly', () => {
    const vm = require('vm');
    const ctx = {};
    vm.createContext(ctx);
    vm.runInContext(HELP.slice(HELP.indexOf('var HELP_DUMP_FOLDER'), HELP.indexOf('var HELP_LINKS')) + ';this.c = HELP_COMMANDS;', ctx);
    assert.strictEqual(ctx.c.make, 'New-Item -ItemType Directory -Force "D:\\SkyrimCrashDumps"');
    assert.strictEqual(ctx.c.point, 'reg add "HKLM\\SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting\\LocalDumps\\SkyrimSE.exe" /v DumpFolder /t REG_EXPAND_SZ /d "D:\\SkyrimCrashDumps" /f');
    assert.strictEqual(ctx.c.reset, 'reg delete "HKLM\\SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting\\LocalDumps\\SkyrimSE.exe" /v DumpFolder /f');
});

test('no button in Help changes a Windows setting: nothing posts to the server', () => {
    assert.ok(!/api\(\s*'POST'/.test(HELP.replace(/showButton\([^)]*\)/g, '')), 'help.js posts nothing itself');
});

// A plain stored zip of { name: text } (as tests/test-bridge-update.js makes one): the Bridge's, so its version can be read.
function writeZip(file, files) {
    const zlib = require('zlib');
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, text] of Object.entries(files)) {
        const data = Buffer.from(text);
        const n = Buffer.from(name);
        const crc = zlib.crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
        locals.push(local, n, data);
        centrals.push(central, n);
        offset += 30 + n.length + data.length;
    }
    const dir = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
    end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
    fs.writeFileSync(file, Buffer.concat([...locals, dir, end]));
}

// ---------------------------------------------------------------- the pop-up, in a real (headless) browser
function getJson(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => { try { resolve(JSON.parse(t)); } catch (e) { reject(e); } }); }).on('error', reject);
    });
}
async function devtools(port) {
    let list = null;
    for (let i = 0; i < 50 && !list; i++) { try { list = await getJson(`http://127.0.0.1:${port}/json`); } catch { await sleep(200); } }
    const page = list && list.find((t) => t.type === 'page');
    if (!page) throw new Error('Edge gave no page to drive');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let id = 0;
    const waiting = new Map();
    ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); } };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        id += 1;
        waiting.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
        ws.send(JSON.stringify({ id, method, params }));
    });
    return { send, close: () => ws.close() };
}

// Edge starts helper processes of its own; kill() alone leaves them (and the page's open connection) behind.
function stopEdge(edge) {
    return new Promise((resolve) => {
        if (!edge.pid || edge.exitCode !== null) return resolve();
        edge.once('exit', () => resolve());
        try { cp.execFileSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { edge.kill(); }
        setTimeout(resolve, 3000);
    });
}

test('Help in a real browser', { skip: !EDGE && 'Microsoft Edge not found', timeout: 120000 }, async () => {
    const out = path.resolve(process.env.HELP_SHOTS_DIR || path.join(__dirname, 'screenshots'));
    fs.mkdirSync(out, { recursive: true });
    const { startFakeBridge } = require('./fake-bridge');
    const s = writeStory(story(Date.now() - 222 * 60 * 1000));
    process.env.MODREWIND_ALIVE_PIDS = String(s.alivePid);
    // Stand-in zips, absent to start with: the real ones in the project folder or an install never decide what the page shows.
    const bridgeZip = path.join(dirs.root, BRIDGE_ZIP);
    const pluginZip = path.join(dirs.root, 'ModRewind_1.0.0.zip');
    process.env.MODREWIND_BRIDGE_ZIP = bridgeZip;
    process.env.MODREWIND_GAME_PLUGIN_ZIP = pluginZip;
    process.env.MODREWIND_VORTEX_DATA = dirs.root; // a stand-in Vortex folder: Vortex is "here"
    const bridge = await startFakeBridge({ entries: s.entries, picture: s.picture });
    process.env.MODREWIND_BRIDGE_URL = bridge.url;
    const { buildApp } = require('../server');
    const appState = require('../lib/app-state');
    await appState.refresh();
    const server = buildApp().listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}/`;
    const port = 9800 + Math.floor(Math.random() * 150);
    const edge = cp.spawn(EDGE, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--user-data-dir=${path.join(dirs.root, 'edge-help')}`,
        `--remote-debugging-port=${port}`, '--window-size=1100,1000', 'about:blank'], { stdio: 'ignore', windowsHide: true });
    const dt = await devtools(port);
    try {
        await dt.send('Page.enable');
        await dt.send('Runtime.enable');
        const evaluate = async (expr) => (await dt.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result.value;
        const waitFor = async (expr, what) => { for (let i = 0; i < 100; i++) { if (await evaluate(expr)) return; await sleep(100); } throw new Error(`timed out waiting for ${what}`); };
        const key = async (k, code, vk) => {
            await dt.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk });
            await dt.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
            await sleep(100);
        };
        const open = () => evaluate("document.getElementById('modal').hidden === false");
        const dotsNow = () => evaluate("Array.prototype.map.call(document.querySelectorAll('#modal .addon'), function (a) { var d = a.querySelector('.dot'); return d ? d.className.replace('dot ', '') + ':' + d.title : '-'; })");

        await dt.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 1000, deviceScaleFactor: 1, mobile: false });
        await dt.send('Page.navigate', { url: `${base}?theme=dark` });
        await waitFor("document.querySelector('#history .run') !== null && !!window.state && !!state.view", 'the history');

        // The top card's title line: Help, then Send logs. The footer keeps Credits.
        assert.deepStrictEqual(await evaluate("Array.prototype.map.call(document.querySelectorAll('.title-row .top-links a'), function (a) { return a.textContent; })"), ['Help', 'Send logs']);
        assert.deepStrictEqual(await evaluate("Array.prototype.map.call(document.querySelectorAll('.foot-bar a'), function (a) { return a.textContent; })"), ['Credits']);

        assert.strictEqual(await open(), false);
        await evaluate("document.getElementById('help').click(); true");
        assert.strictEqual(await open(), true, 'Help opens');
        assert.strictEqual(await evaluate("document.querySelector('#modal h3').textContent"), 'Help');
        assert.strictEqual(await evaluate("document.querySelector('#modal .x') !== null && document.querySelector('#modal .evbody') !== null"), true);
        assert.strictEqual(await evaluate("document.querySelector('#modal .cap').textContent"), 'ModRewind uses any of these add-ons you have installed.');
        assert.strictEqual(await evaluate("document.querySelector('#modal .evbody').firstElementChild.id"), 'helpAddons', 'no subtitle line: the first fold is the first thing');
        assert.strictEqual(await evaluate("document.querySelector('#helpAddons > summary').textContent"), 'Add-ons');
        const text = await evaluate("document.querySelector('#modal .evbody').textContent");
        for (const w of ['Records how each session ended (clean, crash, or freeze) and load times. Needs SKSE and Address Library for SKSE Plugins.', 'Vortex extension (not a mod) for tracking and undoing mod changes. Vortex only.',
            'Logs crashes and freezes so ModRewind can name the mods involved.', 'Alternative crash logger; ModRewind reads its reports too.', 'Off by default. When on, Windows saves a crash dump for ModRewind to read.',
            '⚠️ Changes a Windows registry setting and requires administrator rights.', 'Create the folder (change D:\\SkyrimCrashDumps to any drive with space):', 'Point Windows crash dumps there (match the path above):']) assert.ok(text.includes(w), w);
        for (const gone of ["ModRewind won't change it automatically", 'detects the new folder automatically', 'how to save Windows crash data']) assert.ok(!text.includes(gone), gone);
        assert.strictEqual(await evaluate("document.querySelectorAll('#helpWindows .helpnotes li').length"), 2, 'two notes remain, no gap');

        // Folds: the first is open, the second closed; each opens and closes, and stays as left.
        const fold = (id) => evaluate(`document.getElementById('${id}').open`);
        assert.deepStrictEqual([await fold('helpAddons'), await fold('helpWindows')], [true, false]);
        await evaluate("document.querySelector('#helpWindows > summary').click(); true");
        await evaluate("document.querySelector('#helpAddons > summary').click(); true");
        assert.deepStrictEqual([await fold('helpAddons'), await fold('helpWindows')], [false, true]);
        await evaluate("document.querySelector('#helpAddons > summary').click(); true");
        assert.deepStrictEqual([await fold('helpAddons'), await fold('helpWindows')], [true, true]);

        // The dots from the real run: plugin found, Bridge found (the stand-in answers), loggers grey (no DLL in the stand-in game folder).
        assert.deepStrictEqual(await dotsNow(), ['g:Found', 'g:Found', 'n:Optional, not found', 'n:Optional, not found']);
        // The buttons and links.
        assert.deepStrictEqual(await evaluate("Array.prototype.map.call(document.querySelectorAll('#modal .addon .btn, #modal .addon a'), function (n) { return n.textContent + (n.href ? ' ' + n.href : ''); })"),
            ['Get it › https://github.com/alandtse/CrashLoggerSSE', 'Get it › https://www.nexusmods.com/skyrimspecialedition/mods/106440']);

        // With the two zips shipped (stand-in zips written just now), their buttons are there; the Bridge's opens today's steps.
        assert.deepStrictEqual(await evaluate('[state.view.checks.pluginZipHelp, state.view.checks.bridgeZip]'), [false, false], 'no zips: no buttons');
        writeZip(bridgeZip, { 'info.json': JSON.stringify({ name: 'Vortex Bridge', version: '0.36.0' }), 'index.js': '' });
        fs.writeFileSync(pluginZip, 'stand-in');
        await appState.refresh();
        await evaluate('poll(); true');
        await waitFor('state.view.checks.pluginZipHelp === true && state.view.checks.bridgeZip === true', 'the zips to show');
        await evaluate("document.querySelector('#modal .x').click(); document.getElementById('help').click(); true");
        assert.deepStrictEqual(await evaluate("Array.prototype.map.call(document.querySelectorAll('#modal .addon .btn'), function (n) { return n.textContent; })"), ['Show plugin', 'Show steps']);
        await evaluate("document.querySelector('#modal .addon [data-zip=bridgeSteps]').click(); true");
        assert.strictEqual(await evaluate("document.querySelector('#modal h3').textContent"), 'Install Vortex Bridge');
        await evaluate("document.getElementById('help').click(); true");

        // Both pictures, dark and light, with both folds open.
        const shot = async (file) => {
            const h = await evaluate("Math.ceil(document.documentElement.scrollHeight)");
            await dt.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: Math.max(h, 1000), deviceScaleFactor: 1, mobile: false });
            await sleep(150);
            const pic = await dt.send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(out, file), Buffer.from(pic.data, 'base64'));
        };
        await shot('help-dark.png');

        // Escape closes it; the close button closes it.
        await key('Escape', 'Escape', 27);
        assert.strictEqual(await open(), false, 'Escape closes Help');
        await evaluate("document.getElementById('help').click(); true");
        await evaluate("document.querySelector('#modal .x').click(); true");
        assert.strictEqual(await open(), false, 'the close button closes Help');

        // Variants: the Bridge amber when missing, grey with Mod Organizer 2; Crash Logger and Trainwreck never amber.
        const variant = async (addonsJson) => {
            await evaluate(`state.view.checks.addons = ${addonsJson}; document.getElementById('help').click(); true`);
            const d = await dotsNow();
            await evaluate("document.querySelector('#modal .x').click(); true");
            return d;
        };
        assert.deepStrictEqual(await variant("{plugin:'missing',bridge:'missing',crashLogger:'none',trainwreck:'none'}"), ['a:Not found', 'a:Not found', 'n:Optional, not found', 'n:Optional, not found']);
        assert.deepStrictEqual(await variant("{plugin:'found',bridge:'none',crashLogger:null,trainwreck:null}"), ['g:Found', 'n:Optional, not found', '-', '-']);

        // The copy button says Copied for a moment. (The clipboard may refuse in a headless page: then it says why.)
        await evaluate("document.getElementById('help').click(); document.querySelector('#helpWindows > summary').click(); true");
        await evaluate("document.querySelector('#modal .cmd .btn').click(); true");
        await waitFor("/^(Copied|Couldn't copy)$/.test(document.querySelector('#modal .cmd .btn').textContent)", 'the Copy button to answer');

        // "Show steps" under Windows crash data opens today's pop-up, unchanged.
        await evaluate("document.getElementById('helpDumpSteps').click(); true");
        assert.strictEqual(await evaluate("document.querySelector('#modal h3').textContent"), 'Turn on Windows crash data');
        await evaluate("document.querySelector('#modal .x').click(); true");

        // Light.
        await dt.send('Page.navigate', { url: `${base}?theme=light` });
        await evaluate("localStorage.setItem('modrewind-theme','light'); true");
        await dt.send('Page.navigate', { url: base });
        await waitFor("!!window.state && !!state.view && document.querySelector('#history .run') !== null", 'the page again');
        await evaluate("document.getElementById('help').click(); document.querySelector('#helpWindows > summary').click(); true");
        await shot('help-light.png');
    } finally {
        dt.close();
        edge.kill();
        server.close();
        await bridge.close();
    }
});
