'use strict';
// The page's slips, in the real page in headless Edge: See and undo reaches its
// change, a mangled address, Hide while searching, See why's polling and warnings, a lost undo, Tab in a pop-up and a
// narrow window. The server is the real one on stand-in data; the answers a case needs are stood in inside the page.

const { dirs, writeStory, story } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { startFakeBridge } = require('./fake-bridge');

const EDGE = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdp(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let id = 0;
    const waiting = new Map();
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } };
    const send = (method, params) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
    const evaluate = async (expr) => {
        const r = (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result;
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception));
        return r.result.value;
    };
    return { send, evaluate, close: () => ws.close() };
}

// In the page: count and stand in for the answers named in window.stand ({ url prefix: value | null (no answer) }).
const STAND_IN = `
window.stand = {};
window.asked = [];
const real = window.fetch.bind(window);
window.fetch = (url, opts) => {
  window.asked.push(String(url));
  const key = Object.keys(window.stand).find((k) => String(url).startsWith(k));
  if (!key) return real(url, opts);
  const v = window.stand[key];
  if (v === null) return Promise.reject(new Error('down'));
  return new Promise((r) => setTimeout(() => r(new Response(JSON.stringify(typeof v === 'function' ? v() : v))), 50));
};`;

test('the page in headless Edge', { skip: !EDGE && 'no Microsoft Edge' }, async (t) => {
    const s = writeStory(story(Date.now() - 222 * 60 * 1000));
    process.env.MODREWIND_ALIVE_PIDS = String(s.alivePid);
    const bridge = await startFakeBridge({ entries: s.entries, picture: s.picture });
    process.env.MODREWIND_BRIDGE_URL = bridge.url;
    const { buildApp } = require('../server');
    const appState = require('../lib/app-state');
    await appState.refresh();
    const app = buildApp();
    const server = await new Promise((resolve) => { const x = app.listen(0, '127.0.0.1', () => resolve(x)); });
    const base = `http://127.0.0.1:${server.address().port}/`;

    const profile = fs.mkdtempSync(path.join(dirs.root, 'edge-'));
    const edge = cp.spawn(EDGE, ['--headless=new', '--disable-gpu', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-size=1200,900', 'about:blank'], { stdio: 'ignore' });
    let page;
    try {
        const portFile = path.join(profile, 'DevToolsActivePort');
        // Edge may still be writing the file when it first appears (EBUSY), so read until it has the port.
        let port = '';
        for (let i = 0; i < 150 && !port; i++) {
            try { port = fs.readFileSync(portFile, 'utf8').split('\n')[0]; } catch { /* not there, or still locked */ }
            if (!port) await sleep(100);
        }
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        page = await cdp(list.find((x) => x.type === 'page').webSocketDebuggerUrl);
        await page.send('Page.enable', {});
        await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }); // headless: focus events as in a real window
        await page.send('Page.addScriptToEvaluateOnNewDocument', { source: STAND_IN });
        const js = page.evaluate;
        const until = async (expr, what) => {
            for (let i = 0; i < 80; i++) { if (await js(expr)) return; await sleep(100); }
            assert.fail(`never happened: ${what}`);
        };
        const open = async (hash = '') => {
            await page.send('Page.navigate', { url: 'about:blank' });
            await page.send('Page.navigate', { url: base + hash });
            await until('typeof state !== "undefined" && !!state.view', 'the page loaded');
        };

        await t.test('See and undo goes to its change in the history and marks it', async () => {
            await open();
            const run = await js('state.view.runs.find((r) => r.seeWhy).id');
            const seq = await js('(function f(rows){ for (const r of rows) { if (r.type === "batch") { const x = f(r.rows); if (x) return x; } else return r.seq; } })(state.view.runs.flatMap((r) => r.rows || []).reverse())');
            await js(`openWhy(${JSON.stringify(run)})`);
            await until('!document.getElementById("why").hidden', 'See why');
            await js(`openChangeInHistory(${seq})`);
            await until(`!!document.querySelector('#history [data-seq="${seq}"].focused')`, 'the change is marked');
            assert.strictEqual(await js('document.getElementById("history").hidden'), false);
        });

        await t.test('a mangled #why address shows the history', async () => {
            await open('#why/%E0%A4%A');
            assert.strictEqual(await js('document.getElementById("history").hidden'), false);
        });

        await t.test('Hide closes a fold a search opened, and a new search opens it again', async () => {
            await open();
            await js(`window.row = { type: 'row', fold: 'collection', forceOpen: true, seq: 9, openKey: 'k', time: new Date().toISOString(), name: 'C', detail: '1 mod', seqs: [9], steps: [{ seq: 8, time: new Date().toISOString(), name: 'M' }] }`);
            const shown = () => js('(function(){ const n = changeRow(row); return n.classList.contains("fold") ? "open" : "closed"; })()');
            assert.strictEqual(await shown(), 'open');
            await js('changeRow(row).querySelector(".steps").click()');
            assert.strictEqual(await shown(), 'closed');
            await js('document.getElementById("find").value = "zz"; draw()');
            assert.strictEqual(await shown(), 'open');
        });

        await t.test('See why: the same answer is not redrawn, and "Can\'t reach ModRewind" sits on the run bar without moving it', async () => {
            await open();
            const run = await js('state.view.runs.find((r) => r.seeWhy).id');
            await js(`openWhy(${JSON.stringify(run)})`);
            await until('!!document.querySelector("#why .downline")', 'See why drawn');
            await js('window.bar = document.querySelector("#why .whyrun"); refreshWhy()');
            await sleep(500);
            assert.strictEqual(await js('window.bar.isConnected'), true, 'not rebuilt');
            const height = () => js('document.querySelector("#why .whycard").getBoundingClientRect().height');
            const before = await height();
            await js('serverDown = true; drawChecks(state.view)');
            assert.match(await js('document.querySelector("#why .downline").textContent'), /Can't reach ModRewind/);
            assert.strictEqual(await height(), before, 'nothing moved');
            if (process.env.PAGE_SHOT) fs.writeFileSync(process.env.PAGE_SHOT.replace('.png', '-why.png'), Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
            await js('serverDown = false; drawChecks(state.view)');
            assert.strictEqual(await js('document.querySelector("#why .downline").textContent'), '');
        });

        await t.test('See why: "N steps" under Changed since your last good run opens and closes them there', async () => {
            await open();
            const run = await js('state.view.runs.find((r) => r.seeWhy).id');
            await js(`openWhy(${JSON.stringify(run)})`);
            await until('!!document.querySelector("#why .downline")', 'See why drawn');
            await js(`const at = new Date().toISOString();
                const step = (seq) => ({ seq, time: at, name: 'Step ' + seq, kind: 'installed', what: 'Installed', detail: '' });
                const row = { seq: 71, seqs: [71, 70], time: at, name: 'Folded Mod', kind: 'installed', what: 'Installed', detail: '', steps: [step(71), step(70)] };
                const box = document.createElement('div'); box.id = 'trysteps'; document.getElementById('why').appendChild(box);
                changesBlock(box, { count: 2, rows: [row] });
                box.querySelector('details').open = true;`);
            const shown = () => js('document.querySelectorAll("#trysteps .steplist .hrow").length');
            const press = () => js('document.querySelector("#trysteps button.steps").click()');
            await press();
            assert.strictEqual(await shown(), 2);
            assert.strictEqual(await js('document.activeElement.matches("#trysteps button.steps[aria-expanded=true]")'), true, 'the keyboard stays on it');
            if (process.env.PAGE_SHOT) {
                await js('document.getElementById("trysteps").scrollIntoView({ block: "center" })');
                fs.writeFileSync(process.env.PAGE_SHOT.replace('.png', '-steps.png'), Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
            }
            await press();
            assert.strictEqual(await shown(), 0);
        });

        await t.test('Turn off: a failure stays, the button stays off while asking, and leaving stops the checks', async () => {
            await open();
            await js('stand["/api/turn-off/check"] = { ok: true }');
            // A card drawn by the page's own code on the See why box.
            await js(`window.model = { runId: 'r', card: { line: 'Try this.', needs: [], mod: { name: 'M' }, turnOff: { state: 'failed', line: 'It did not work.' } } };
                location.hash = '#why/none';`);
            await sleep(300);
            await js('whyShown = "none"; document.getElementById("why").appendChild(tryCard(model))');
            await sleep(500);
            assert.match(await js('document.querySelector("#why .wl").textContent'), /It did not work/);
            await js('window.btn = document.querySelector("#why .trybtns .btn"); btn.sending = true; btn.disabled = true');
            await sleep(3500);
            assert.strictEqual(await js('btn.disabled'), true);
            await js('location.hash = ""');
            await sleep(500);
            const checks = () => js('asked.filter((u) => u.startsWith("/api/turn-off/check")).length');
            const n = await checks();
            await sleep(3500);
            assert.strictEqual(await checks(), n, 'no more checks on the history');
        });

        await t.test('a poll that answers late does not overwrite a newer view, and a note being typed survives', async () => {
            await open();
            const got = await js(`(async () => {
                stand['/api/state'] = { version: 900, view: Object.assign({}, state.view, { marker: 'old' }) };
                poll();
                state.version = 901;
                await new Promise((r) => setTimeout(r, 300));
                delete stand['/api/state'];
                const run = state.view.runs.find((r) => r.type !== 'undo');
                editingNote = run.id; noteDraft = null; draw();
                const i = document.querySelector('.noteedit input');
                i.value = 'half typed'; i.dispatchEvent(new Event('input'));
                draw();
                return [state.view.marker || null, document.querySelector('.noteedit input').value];
            })()`);
            assert.deepStrictEqual(got, [null, 'half typed']);
        });

        await t.test('ModRewind stops answering mid-undo: the pop-up says so and can be closed', async () => {
            await open();
            await js('stand["/api/undo/status"] = null; stand["/api/state"] = null; followUndo()');
            await until('/Can\'t reach ModRewind/.test(document.getElementById("modal").textContent)', 'the warning in the pop-up');
            await js('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
            assert.strictEqual(await js('document.getElementById("modal").hidden'), true);
            const n = await js('asked.filter((u) => u === "/api/undo/status").length');
            await sleep(2500);
            assert.strictEqual(await js('asked.filter((u) => u === "/api/undo/status").length'), n, 'no longer followed');
        });

        await t.test('a part-done undo that ends on See why opens What\'s left', async () => {
            await open();
            const run = await js('state.view.runs.find((r) => r.seeWhy).id');
            await js(`openWhy(${JSON.stringify(run)})`);
            await until('!!document.querySelector("#why .downline")', 'See why drawn');
            await js(`window.v = Object.assign({}, state.view, { runs: state.view.runs.concat([{ type: 'undo', id: 'u1', canFinish: true, done: 1, total: 2, left: [], time: Date.now() }]), undo: null });
                stand['/api/state'] = { version: 950, view: v };
                stand['/api/undo/status'] = { last: { id: 'u1', state: 'stopped' } };
                followUndo()`);
            await until('/What\'s left/.test(document.getElementById("modal").textContent)', 'What\'s left');
        });

        await t.test('Tab stays in a pop-up, and closing it gives the keyboard back', async () => {
            await open();
            await js('document.getElementById("credits").focus(); document.getElementById("credits").click()');
            for (let i = 0; i < 12; i++) {
                await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
                await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
                assert.strictEqual(await js('document.getElementById("modal").contains(document.activeElement)'), true, `Tab ${i}`);
            }
            await js('closeModal()');
            assert.strictEqual(await js('document.activeElement.id'), 'credits');
        });

        await t.test('a narrow window: the "+N" list, the file changes and the stutters stay inside it', async () => {
            await page.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 800, deviceScaleFactor: 1, mobile: false });
            await open();
            await js(`drawChecks({ checks: { bridge: 'old', minBridgeVersion: '0.33.0', diaryElsewhere: true } })`);
            const pop = await js(`(function(){ const w = document.querySelector('.morewrap'); w.querySelector('.more').focus(); const r = w.querySelector('.warnpop').getBoundingClientRect(); return [r.left, r.right, r.width, innerWidth]; })()`);
            assert.ok(pop[2] > 0 && pop[0] >= 0 && pop[1] <= pop[3], `the list: ${pop}`);
            assert.strictEqual(await js('document.querySelectorAll("#showPlugin, #showBridge").length'), 0, 'no repeated ids');
            await js(`const h = document.getElementById('history'); h.textContent = '';
                h.appendChild(fileChangesCard([{ file: 'meshes\\\\actors\\\\character\\\\facegendata\\\\facegeom\\\\skyrim.esm\\\\00013bbf.nif', older: [], changes: [{ pill: 'Rule', direction: 'now loads after', other: 'A Very Long Mod Name That Goes On And On - Special Edition Patch Collection', when: 'Yesterday 11:59 PM', open: 1 }] }]));
                h.appendChild(stutterRow({ id: 'x', stutters: { label: '3 stutters', often: 'MsMpEng.exe', lines: [{ at: Date.now(), ms: 1200, also: 2, busy: [{ name: 'MsMpEng.exe', pct: 41 }, { name: 'SearchIndexer.exe', pct: 12 }] }] } }));
                h.querySelector('details').open = true;
                h.appendChild(crashLineRow({ id: 'y', end: Date.now(), seeWhy: true, crashLine: { kind: 'crash', rows: 2, source: 'Skyrim crash report', more: 3, leads: [{ mark: 'Strong', name: 'Zone Encounters - Patch for Outlaws', changed: true }, { mark: 'Possible', name: 'NarrativeEngine' }] } }));`);
            const wide = await js('document.documentElement.scrollWidth - innerWidth');
            assert.ok(wide <= 0, `the page is ${wide}px wider than the window`);
            if (process.env.PAGE_SHOT) {
                await js('document.activeElement.blur(); document.querySelector("details.hrow").scrollIntoView({ block: "center" })');
                const shot = await page.send('Page.captureScreenshot', { format: 'png' });
                fs.writeFileSync(process.env.PAGE_SHOT, Buffer.from(shot.result.data, 'base64'));
            }
        });
    } finally {
        if (page) page.close();
        edge.kill();
        server.close();
        await bridge.close();
        await sleep(300);
        try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Edge still letting go */ }
    }
});
