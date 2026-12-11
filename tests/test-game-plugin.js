'use strict';
// No game runs yet: the first-opening checklist says what to do, and the Show the plugin button is there only
// when the zip is. The page part runs the page's own drawChecks on a tiny stand-in for the browser's document.
const { dirs } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');

process.env.MODREWIND_NO_EXPLORER = '1';
const zip = path.join(dirs.root, 'game-plugin', 'ModRewind_1.0.1.zip');
process.env.MODREWIND_GAME_PLUGIN_ZIP = zip;

function request(port, method, p, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
            let text = '';
            res.on('data', (c) => { text += c; });
            res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
        });
        req.on('error', reject);
        req.end();
    });
}

// ---------------------------------------------------------------- the page's drawChecks, on a stand-in document
function fakeNode(tag) {
    const n = {
        tagName: tag, className: '', children: [], attrs: {}, listeners: {}, ownText: '',
        appendChild(c) { this.children.push(c); return c; },
        setAttribute(k, v) { this.attrs[k] = v; },
        getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 0 }),
        addEventListener(ev, fn) { this.listeners[ev] = fn; },
        find(pred) { if (pred(this)) return this; for (const c of this.children) { const f = c.find && c.find(pred); if (f) return f; } return null; },
    };
    Object.defineProperty(n, 'textContent', {
        get() { return this.ownText + this.children.map((c) => c.textContent).join(''); },
        set(v) { this.ownText = String(v); this.children = []; },
    });
    return n;
}
function pageFunctions() {
    const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'public', 'app.js'), 'utf8');
    const grab = (name) => {
        const start = src.indexOf(`function ${name}(`);
        assert.ok(start >= 0, `app.js has ${name}`);
        let depth = 0;
        for (let i = src.indexOf('{', start); i < src.length; i++) {
            if (src[i] === '{') depth++;
            else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
        }
        throw new Error(`could not read ${name}`);
    };
    const box = fakeNode('div');
    const card = fakeNode('div');
    const posted = [];
    const ctx = {
        serverDown: false,
        document: {
            createElement: fakeNode,
            createTextNode: (t) => ({ textContent: String(t) }),
            getElementById: (id) => (id === 'checks' ? box : id === 'firstSteps' ? card : null),
        },
        api: (method, url) => { posted.push(`${method} ${url}`); return Promise.resolve({ ok: true }); },
    };
    vm.createContext(ctx);
    vm.runInContext(['el', 'drawChecks', 'drawFirstSteps', 'warnings', 'warnText', 'warnLine', 'showButton', 'sayWhere', 'closeWhere'].map(grab).join('\n'), ctx);
    return { box, card, posted, draw: (checks) => { ctx.drawChecks({ checks }); ctx.drawFirstSteps({ checks }); } };
}

test('page: no runs and the zip is there: the two steps, with Show the plugin, and no warning line', () => {
    const p = pageFunctions();
    p.draw({ noRuns: true, pluginZip: 'ModRewind_1.0.1.zip' });
    assert.strictEqual(p.box.textContent, '', 'one problem, one message');
    assert.strictEqual(p.card.hidden, false);
    assert.strictEqual(p.card.textContent, "Two steps and you're setInstall the game mod. Without it, ModRewind can't see your game. Drop the file into Vortex, then deploy.Show the pluginPlay Skyrim once. Your first game shows up here.");
    const btn = p.card.find((n) => n.tagName === 'button');
    btn.listeners.click();
    assert.deepStrictEqual(p.posted, ['POST /api/game-plugin/show']);
    p.draw({ noRuns: true, pluginZip: 'ModRewind_1.0.1.zip' });
    assert.strictEqual(p.card.find((n) => n.tagName === 'button'), btn, 'a redraw keeps the same button');
});

test('page: no runs and no zip: the same steps with no button; the first run takes the card away', () => {
    const p = pageFunctions();
    p.draw({ noRuns: true, pluginZip: false });
    assert.strictEqual(p.card.hidden, false);
    assert.strictEqual(p.card.find((n) => n.tagName === 'button'), null);
    assert.strictEqual(p.card.textContent, "Two steps and you're setInstall the game mod. Without it, ModRewind can't see your game.Play Skyrim once. Your first game shows up here.", 'no file, nothing to drop');
    p.draw({ noRuns: false, pluginZip: 'ModRewind_1.0.1.zip' });
    assert.strictEqual(p.card.hidden, true);
    assert.strictEqual(p.card.textContent, '');
});

test('server: pluginZip follows the zip, and Show the plugin answers only when it is there', async () => {
    const { buildApp } = require('../server');
    const appState = require('../lib/app-state');
    const server = buildApp().listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    const w = { 'X-ModRewind': '1' };
    try {
        fs.rmSync(zip, { force: true });
        let view = (await appState.refresh()).view;
        assert.strictEqual(view.checks.noRuns, true);
        assert.strictEqual(view.checks.pluginZip, false);
        assert.strictEqual((await request(port, 'POST', '/api/game-plugin/show', w)).status, 404);
        assert.strictEqual((await request(port, 'POST', '/api/game-plugin/show')).status, 403, 'no X-ModRewind header');

        fs.mkdirSync(path.dirname(zip), { recursive: true });
        fs.writeFileSync(zip, 'stand-in');
        view = (await appState.refresh()).view;
        assert.strictEqual(view.checks.pluginZip, 'ModRewind_1.0.1.zip', 'its file name, for the line');
        const shown = await request(port, 'POST', '/api/game-plugin/show', w);
        assert.strictEqual(shown.status, 200);
        assert.deepStrictEqual(shown.json, { ok: true, inFront: true });
    } finally {
        server.close();
    }
});

test('the zip is named ModRewind_<version>.zip, the version from skse/CMakeLists.txt only', () => {
    const pkg = require('../scripts/package-game-plugin');
    const cmake = fs.readFileSync(path.join(__dirname, '..', 'skse', 'CMakeLists.txt'), 'utf8');
    const v = pkg.pluginVersion(cmake);
    assert.match(v, /^\d+\.\d+\.\d+$/);
    assert.strictEqual(pkg.zipName(v), `ModRewind_${v}.zip`);
    assert.strictEqual(pkg.zipName('1.0.1'), 'ModRewind_1.0.1.zip');
    assert.ok(pkg.ZIP_PATTERN.test('ModRewind_1.0.1.zip'));
    for (const old of ['ModMender_1.0.1.zip', 'ModMender-Game-Plugin.zip']) {
        assert.ok(!pkg.ZIP_PATTERN.test(old) && pkg.OLD_ZIP.test(old), `${old}: an old name, cleared out by the next pack`);
    }
    assert.ok(!pkg.OLD_ZIP.test('ModRewind_1.0.1.zip'));
    const main = fs.readFileSync(path.join(__dirname, '..', 'skse', 'src', 'main.cpp'), 'utf8');
    assert.match(main, /kPluginVersion = MODREWIND_VERSION_STRING;/, 'the log line\'s version comes from CMake');
    assert.doesNotMatch(main, /\.Version = \{ \d/, 'no version typed into the SKSE plugin info');
});
