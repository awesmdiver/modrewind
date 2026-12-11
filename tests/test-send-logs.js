'use strict';
// Send logs (lib/send-logs.js, lib/scrub.js, lib/app-log.js, POST /api/send-logs): what is taken out of made-up logs,
// what is cut from a file too big to send, the GitHub address, and the routes on the stand-in story. No window is
// opened, nothing is sent anywhere.
const { dirs, writeStory } = require('./_setup');
process.env.MODREWIND_NO_EXPLORER = '1';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { scrub, identity, NAME_GONE, COMPUTER_GONE, EMAIL_GONE } = require('../lib/scrub');
const sendLogs = require('../lib/send-logs');
const appLog = require('../lib/app-log');
const aiReport = require('../lib/ai-report');

const WHO = { users: ['Dovah Kiin', 'dovah'], computers: ['WHITERUN-PC'] };
const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef'; // public-tree-ok: a made-up value

test('scrub: the user name in every shape of path and on its own, the computer name, emails and keys', () => {
    const out = scrub([
        'C:\\Users\\Dovah Kiin\\Documents\\My Games\\x.log', // public-tree-ok: a made-up value
        'c:/users/dovah/AppData/Local/CrashDumps', // public-tree-ok: a made-up value
        '{"path":"C:\\\\Users\\\\dovah\\\\Desktop"}', // public-tree-ok: a made-up value
        'file:///C:/Users/Dovah%20Kiin/x.txt', // public-tree-ok: a made-up value
        'D:\\Users\\SomeoneElse\\build\\plugin.pdb',
        'home is C:\\Users\\other', // public-tree-ok: a made-up value
        'Save made by DOVAH on whiterun-pc (\\\\WHITERUN-PC\\mods), save_dovah_12.ess',
        'contact: lydia.shield+mods@example.co.uk and dovah@mail.com', // public-tree-ok: a made-up value
        `apiKey=${KEY}`,
    ].join('\n'), WHO);
    for (const gone of ['Dovah', 'dovah', 'DOVAH', 'SomeoneElse', 'other\\', 'WHITERUN', 'whiterun-pc', 'lydia', '@', KEY, 'Kiin']) {
        assert.ok(!out.includes(gone), `${gone} should be gone:\n${out}`);
    }
    assert.ok(out.includes(`C:\\Users\\${NAME_GONE}\\Documents\\My Games\\x.log`), out);
    assert.ok(out.includes(`home is C:\\Users\\${NAME_GONE}`));
    assert.ok(out.includes(COMPUTER_GONE) && out.includes(EMAIL_GONE) && out.includes(aiReport.GONE));
});

test('scrub: an account called "User" leaves the word alone outside folders; shared folders and longer words stay', () => {
    const text = 'The user pressed a key. C:\\Users\\Public\\x.dll Dovahkiin.esp MSVC??_7Actor@@6B@';
    assert.strictEqual(scrub(text, { users: ['User', 'Dovah'], computers: [] }), text);
    assert.strictEqual(scrub('C:\\Users\\User\\a', { users: ['User'], computers: [] }), `C:\\Users\\${NAME_GONE}\\a`);
});

test('scrub: what a work or school OneDrive folder is named after', () => {
    const out = scrub([
        'C:\\Users\\dovah\\OneDrive - Jane Smith\\Documents\\My Games\\x.log', // public-tree-ok: a made-up value
        'D:/OneDrive - O\'Brien & Sons, Inc./Skyrim', // public-tree-ok: a made-up value
        '{"path":"D:\\\\OneDrive - Jane Smith\\\\mods"}', // public-tree-ok: a made-up value
        'file:///D:/OneDrive%20-%20Jane%20Smith/x.txt', // public-tree-ok: a made-up value
        'saved in D:\\OneDrive - Jane Smith', // public-tree-ok: a made-up value
        'C:\\Users\\dovah\\OneDrive\\Documents', // public-tree-ok: a made-up value
    ].join('\n'), WHO);
    assert.ok(!/Jane|Smith|Brien|Sons/.test(out), out);
    assert.ok(out.includes(`OneDrive - ${NAME_GONE}\\Documents\\My Games\\x.log`), out);
    assert.ok(out.includes(`OneDrive%20-%20${NAME_GONE}/x.txt`), out);
    assert.ok(out.includes(`\\OneDrive\\Documents`), out);
    assert.strictEqual(scrub(out, WHO), out);
});

test('ModRewind\'s own log is written without keys', () => {
    appLog.write(`request failed: apiKey=${KEY}`);
    const onDisk = fs.readFileSync(appLog.logFile(), 'utf8');
    assert.ok(onDisk.includes(`request failed: apiKey=${aiReport.GONE}`) && !onDisk.includes(KEY), onDisk);
});

test('this PC\'s own names are found', () => {
    const who = identity();
    assert.ok(who.users.length && who.computers.length);
});

const RUN = { id: 'r', label: 'Good run', result: 'good' };
const base = () => ({ model: null, run: RUN, view: { runs: [], pending: [] }, raw: { gameVersion: '1.6.1170', pluginVersion: '1.2.0', start: Date.now() }, modList: null, appVersion: '9.9.9', who: WHO });

test('the file: versions first, ModRewind\'s own log last, names out of both', () => {
    const text = sendLogs.build({ ...base(), appLog: 'read C:\\Users\\dovah\\x on WHITERUN-PC\n' }); // public-tree-ok: a made-up value
    assert.ok(text.startsWith('ModRewind report (ModRewind 9.9.9)\r\n\r\n=== Versions ===\r\nModRewind: 9.9.9\r\nSkyrim: 1.6.1170\r\nModRewind game plugin: 1.2.0\r\n'), text);
    assert.ok(text.indexOf("=== ModRewind's own log ===") > text.indexOf('=== Mods and load order ==='));
    assert.ok(!/dovah|WHITERUN/i.test(text));
    assert.ok(!text.includes('Left out'));
});

test('too big: cut to fit, and the file says what was left out', () => {
    const line = `a line of a very long record ${'x'.repeat(60)}\n`;
    const input = {
        ...base(),
        model: { kind: 'crash', rows: [], more: [], changes: null, full: { windows: [] }, label: 'Crashed' },
        report: { file: 'crash-1.log', text: `FIRST LINE\n${line.repeat(8000)}LAST LINE` },
        appLog: `OLDEST\n${line.repeat(5000)}NEWEST`,
    };
    const text = sendLogs.build({ ...input, maxBytes: 300000 });
    assert.ok(Buffer.byteLength(text) <= 300000, String(Buffer.byteLength(text)));
    assert.ok(text.includes("=== Left out to keep this file small enough to send ===\r\n- The end of Skyrim's crash report (crash-1.log).\r\n- The older lines of ModRewind's own log.\r\n"), text.slice(0, 600));
    assert.ok(text.includes('FIRST LINE') && !text.includes('LAST LINE'));
    assert.ok(text.includes('NEWEST') && !text.includes('OLDEST'));
    const tiny = sendLogs.build({ ...input, maxBytes: 5000 });
    assert.ok(Buffer.byteLength(tiny) <= 5000, String(Buffer.byteLength(tiny)));
    assert.ok(tiny.includes('- Everything after the point where this file stops.'));
});

test('the GitHub address holds only ModRewind\'s own words', () => {
    const read = (model) => {
        const u = new URL(sendLogs.issueUrl({ model, appVersion: '9.9.9' }));
        return { at: u.origin + u.pathname, title: u.searchParams.get('title'), body: u.searchParams.get('body') };
    };
    const crash = read({ kind: 'crash', crashType: { headline: 'A number was divided by zero' }, error: 'C:\\Users\\dovah' }); // public-tree-ok: a made-up value
    assert.deepStrictEqual(crash, { at: 'https://github.com/awesmdiver/modrewind/issues/new', title: 'Crash report: A number was divided by zero (ModRewind 9.9.9)', body: 'What were you doing when it happened?\n\n\n\nDrag the report file into this box.\n' });
    assert.strictEqual(read({ kind: 'crash' }).title, 'Crash report (ModRewind 9.9.9)');
    assert.strictEqual(read({ kind: 'freeze' }).title, 'Crash report: freeze (ModRewind 9.9.9)');
    assert.strictEqual(read(null).title, 'Problem report (ModRewind 9.9.9)');
});

test('ModRewind\'s own log: kept in its data folder, repeats counted', () => {
    appLog.write('one');
    appLog.write('one');
    appLog.write('one');
    assert.match(appLog.read(), /one\n {4}\(the line above repeated 2 more times\)/);
    appLog.write('two');
    assert.strictEqual(appLog.read().match(/ one$/gm).length, 1);
    assert.match(appLog.read(), /two\n$/);
    assert.ok(appLog.logFile().startsWith(dirs.data));
});

function call(port, method, p, body) {
    return new Promise((resolve, reject) => {
        const data = body === undefined ? null : JSON.stringify(body);
        const headers = method === 'GET' ? {} : { 'X-ModRewind': '1', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) };
        const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
            let t = '';
            res.on('data', (c) => { t += c; });
            res.on('end', () => resolve({ status: res.statusCode, json: (() => { try { return JSON.parse(t); } catch { return null; } })() }));
        });
        req.on('error', reject);
        req.end(data || undefined);
    });
}

test('routes: a crashed run, the newest run, and Open GitHub writing the very same file', async () => {
    const s = writeStory();
    // A memory dump beside the story's crash data: its contents must never be read into the report.
    for (const d of s.dumps) {
        const f = path.join(dirs.crashDumps, d.name);
        fs.writeFileSync(f, 'DUMP-CONTENTS');
        fs.utimesSync(f, new Date(d.time), new Date(d.time));
    }
    const { startFakeBridge } = require('./fake-bridge');
    const bridge = await startFakeBridge({ entries: s.entries, picture: s.picture });
    process.env.MODREWIND_BRIDGE_URL = bridge.url;
    const { buildApp } = require('../server');
    appLog.write('read C:\\Users\\dovah\\x'); // public-tree-ok: a made-up value
    const server = buildApp({ identity: WHO }).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    try {
        const crash = await call(port, 'POST', '/api/send-logs', { runId: 'run-3-pid1003' });
        assert.strictEqual(crash.status, 200, JSON.stringify(crash.json));
        assert.match(crash.json.fileName, /^ModRewind report \d{4}-\d\d-\d\d \d{1,2}-\d\d [AP]M\.txt$/);
        for (const part of ['=== Versions ===', '=== What ModRewind found ===', '=== Mods and load order ===', "=== ModRewind's own log ==="]) assert.ok(crash.json.text.includes(part), part);
        assert.ok(!crash.json.text.includes('DUMP-CONTENTS'));
        assert.ok(!/dovah/i.test(crash.json.text));
        assert.match(crash.json.url, /^https:\/\/github\.com\/awesmdiver\/modrewind\/issues\/new\?title=Crash/);

        const newest = await call(port, 'POST', '/api/send-logs', { runId: null });
        assert.strictEqual(newest.status, 200, JSON.stringify(newest.json));
        assert.ok(newest.json.text.includes("=== ModRewind's own log ==="));

        assert.ok(!fs.existsSync(sendLogs.reportsDir()), 'nothing is written until Open GitHub');
        assert.strictEqual((await call(port, 'POST', '/api/send-logs/open', { id: crash.json.id })).status, 200);
        assert.strictEqual(fs.readFileSync(path.join(sendLogs.reportsDir(), crash.json.fileName), 'utf8'), crash.json.text);

        assert.strictEqual((await call(port, 'POST', '/api/send-logs', { runId: '..\\x' })).status, 400);
        assert.strictEqual((await call(port, 'POST', '/api/send-logs/open', { id: '../x' })).status, 400);
        assert.strictEqual((await call(port, 'POST', '/api/send-logs/open', { id: '0000000000000000' })).status, 404);
    } finally {
        server.close();
        await bridge.close();
        process.env.MODREWIND_BRIDGE_URL = 'http://127.0.0.1:1';
    }
});
