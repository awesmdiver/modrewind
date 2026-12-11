'use strict';
// Ask your AI and Save a report (lib/ai-report.js, GET /api/runs/:id/report): the keys cleaner on real-shaped text,
// the file's order, the pop-up's list, the file names, Mod Organizer 2's profile reader, and the route on the
// stand-in story (tests/fixtures/story.js). Never the real game, Vortex, MO2 or mods.
const { dirs, writeStory } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const aiReport = require('../lib/ai-report');
const mo2 = require('../lib/mo2');
const seeWhy = require('../lib/see-why');
const records = require('../lib/freeze-clues/crashlogger-records');

// ---------------------------------------------------------------- the keys cleaner

test('keys cleaner: takes out keys, tokens and passwords, in nested output too', () => {
    const openai = 'sk-proj-AbC123dEf456GhI789jKl012MnO345'; // public-tree-ok: a made-up value
    const google = 'AIzaSyD-1234567890abcdefghijKLMNOPQRSTu'; // public-tree-ok: a made-up value
    const or = 'sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef'; // public-tree-ok: a made-up value
    const text = [
        'SKSE plugin SkyrimNet.dll: config loaded',
        `[2026-12-04 13:26:01] {"provider":"openrouter","apiKey":"${or}","model":"gpt-x","maxTokens":4096}`,
        // A JSON string inside a JSON string (an analyzer's nested output), quotes escaped twice.
        `{"log":"{\\"api_key\\": \\"${openai}\\", \\"temperature\\": 0.7}"}`,
        `sOpenRouterKey=${or}`,
        `GoogleKey = ${google}`,
        'password: hunter2isnotsafe',
        'Authorization: Bearer abcdefghijklmnop0123456789', // public-tree-ok: a made-up value
        'https://player:s3cretpass@example.com/api?key=abcdef123456&model=x',
        'client_secret="with spaces inside"',
        'ghp_abcdefghijklmnopqrstuvwxyz0123456789AB', // public-tree-ok: a made-up value
        '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nabc\n-----END RSA PRIVATE KEY-----',
    ].join('\n');
    const out = aiReport.cleanKeys(text);
    for (const secret of [openai, google, or, 'hunter2isnotsafe', 'abcdefghijklmnop0123456789', 's3cretpass', 'abcdef123456', 'with spaces inside', 'ghp_', 'MIIEow']) {
        assert.ok(!out.includes(secret), `${secret} should be gone:\n${out}`);
    }
    assert.match(out, /"apiKey":"\[key removed\]"/);
    assert.match(out, /\\"api_key\\": \\"\[key removed\]\\"/);
    assert.match(out, /sOpenRouterKey=\[key removed\]/);
    assert.match(out, /"maxTokens":4096/, 'a number is a setting, not a key');
    assert.match(out, /\\"temperature\\": 0\.7/);
    assert.match(out, /https:\/\/player:\[key removed\]@example\.com\/api\?key=\[key removed\]&model=x/);
    assert.ok(!/\[key removed\] removed\]/.test(out), 'never cleaned twice');
});

test('keys cleaner: names, folders, save names and ordinary settings stay', () => {
    const text = [
        'C:\\Users\\Dovahkiin\\Documents\\My Games\\Skyrim Special Edition\\Saves\\Save 12 - Lydia  Whiterun.ess', // public-tree-ok: a made-up value
        'E:\\SteamLibrary\\steamapps\\common\\Skyrim Special Edition\\SkyrimSE.exe', // public-tree-ok: a made-up value
        'iHotkey=0x3B',
        'sToggleKey=Insert',
        'bUseKeyboard: true',
        'KeyboardLayout=us',
        'RSP+18 0x1F2 (TESObjectREFR*) Name: "Ulfric Stormcloak" FormID: 0x0001414D',
        'Monkey=Banana',
        'token: 0',
        'max_tokens=2048',
    ].join('\n');
    assert.strictEqual(aiReport.cleanKeys(text), text);
});

test('keys cleaner: any spelling of Bearer, and a quoted secret with quotes inside it goes whole', () => {
    const clean = aiReport.cleanKeys;
    for (const line of ['Authorization: bearer abcdefghijklmnop', 'authorization: BEARER abcdefghijklmnop', '"Authorization":"bearer abcdefghijklmnop"',
        'Proxy-Authorization: basic dXNlcjpwYXNz', 'sent bearer abcdefghijklmnop0123456789', 'Authorization: Bearer abcdefghijklmnop']) { // public-tree-ok: a made-up value
        const out = clean(line);
        assert.ok(!/abcdefgh|dXNlcjpw/.test(out), `${line} -> ${out}`);
        assert.strictEqual(clean(out), out, 'cleaning again changes nothing');
    }
    assert.strictEqual(clean('Authorization: bearer abcdefghijklmnop'), 'Authorization: bearer [key removed]');
    assert.strictEqual(clean(String.raw`{"password":"ab\"cdSECRET","n":1}`), '{"password":"[key removed]","n":1}');
    assert.strictEqual(clean(`{"password":"it's SECRET","n":1}`), '{"password":"[key removed]","n":1}');
    assert.strictEqual(clean(String.raw`{"password":"SECRET\\","n":1}`), '{"password":"[key removed]","n":1}');
    assert.strictEqual(clean(String.raw`{"log":"{\"token\": \"ab\\\"cdSECRET\"}"}`), String.raw`{"log":"{\"token\": \"[key removed]\"}"}`);
    assert.strictEqual(clean(String.raw`{"log":"token=\"cut off SECRET"}`), String.raw`{"log":"token=\"[key removed]"}`);
    assert.strictEqual(clean('password="never closed SECRET\nnext line'), 'password="[key removed]\nnext line');
    const words = 'a basic understanding of token authentication';
    assert.strictEqual(clean(words), words, 'ordinary words stay');
});

// ---------------------------------------------------------------- the file

function crashModel() {
    const why = { label: 'Why this mark', text: "Both Skyrim's crash report and Windows crash data name it first in 3 of 3 crashes like this one." };
    return {
        kind: 'crash', runId: 'run-9', result: 'crashed', label: 'Crashed', start: Date.parse('2026-12-04T13:15:00'), end: Date.parse('2026-12-04T13:26:00'), doing: 'loading a save',
        error: "Error: Skyrim tried to use memory it couldn't reach.", sourcesNote: null,
        known: [{ line: 'A known crash in the havok code.', key: 'havok', link: 'https://example.com', fixOn: false }],
        rows: [{ mark: 'Strong', name: 'Locational Encounter Zones', file: 'LocationalEncounterZones.dll', notes: [], saw: ['First in the crash'], same: '3 of 3 crashes', unchanged: false, changedVer: { from: '1.0', to: '1.1' }, changed: 'Updated', popups: { 'crash-report': { rows: [why] } } }],
        more: [{ mark: 'Possible', name: 'SKSE', file: 'skse64_1_6_1170.dll', notes: ['A framework many mods run through: SKSE'], saw: [], same: 'This crash only', unchanged: true, changed: 'Unchanged', popups: {} }],
        noClearCause: false,
        other: [{ name: 'The graphics driver was reset', detail: 'Windows recorded it 1 min before the crash' }],
        loaded: [{ name: 'RivaTuner', file: 'RTSSHooks64.dll' }],
        changes: { count: 2, rows: [{ type: 'change', time: '2026-12-04T13:00:00Z', what: 'Updated', name: 'Locational Encounter Zones', detail: '1.0 → 1.1' }, { type: 'batch', rows: [{ time: '2026-12-04T12:59:00Z', what: 'Installed', name: 'SkyUI', detail: '' }] }] },
        full: { crashReport: true, windows: [{ id: 1000, time: Date.parse('2026-12-04T13:26:01'), module: 'SkyrimSE.exe', offset: '1a2b', code: 'c0000005' }], crashData: { file: 'SkyrimSE.exe.4242.dmp', technical: { error: 'EXCEPTION_ACCESS_VIOLATION', windows: null, steps: [{ module: 'LocationalEncounterZones.dll', offset: '0x10', fn: 'Zone::Load' }], records: [] } } },
        windowsRecords: [{ kind: 'driver-reset', time: Date.parse('2026-12-04T13:25:00') }],
        tryStep: 'Try disabling Locational Encounter Zones, then load the same save.',
    };
}

const REPORT = {
    file: 'crash-2026-12-04-13-26-01.log', logger: 'Crash Logger',
    text: 'CrashLoggerSSE v1-17-0-0 Dec  1 2026\n\nUnhandled exception "EXCEPTION_ACCESS_VIOLATION" at 0x7FF6\n\tC:\\Users\\Dovahkiin\\AppData\\x.dll\n\tSkyrimNet: {"apiKey":"sk-or-v1-0123456789abcdef0123456789abcdef"}\n', // public-tree-ok: a made-up value
};
const MODS = { manager: 'Vortex', profile: 'Survival', mods: [{ name: 'SkyUI', version: '5.2', enabled: true }, { name: 'Old Mod', version: null, enabled: false }], plugins: [{ name: 'Skyrim.esm', enabled: true }, { name: 'Off.esp', enabled: false }, { name: 'SkyUI_SE.esp', enabled: true }] };

test('the file for your AI: the note first, then the sections in order, keys out, folders in', () => {
    const text = aiReport.build({ model: crashModel(), report: REPORT, raw: { start: Date.parse('2026-12-04T13:15:00'), gameVersion: '1.6.1170', mainMenu: true, saveLoaded: true, stops: [], end: Date.parse('2026-12-04T13:26:00') }, modList: MODS, forAI: true });
    const order = ['=== Note to the AI reading this file ===', '=== What ModRewind found ===', '=== Changed since the last good run (2) ===',
        "=== Skyrim's crash report (Crash Logger): crash-2026-12-04-13-26-01.log ===", '=== Windows crash data ===', '=== How the run went ===', '=== Mods and load order ==='];
    let at = -1;
    for (const h of order) {
        const i = text.indexOf(h);
        assert.ok(i > at, `${h} in order:\n${text}`);
        at = i;
    }
    assert.ok(text.includes(aiReport.NOTE.crash));
    assert.ok(text.includes("I'm playing modded Skyrim and my game crashed.\r\nThis file comes from the crash tool ModRewind and includes:\r\n- The mods it suspects and why\r\n"), 'the note is a list');
    assert.ok(text.includes("- My mod list and load order\r\n\r\nTell me the most likely cause in plain words, and what to try first."));
    assert.match(text, /- Strong: Locational Encounter Zones \(LocationalEncounterZones\.dll\)/);
    assert.match(text, /Why this mark: Both Skyrim's crash report/);
    assert.match(text, /Changed since the last good run: 1\.0 → 1\.1/);
    assert.match(text, /Installed: SkyUI/, 'a batch\'s own rows are listed');
    assert.match(text, /C:\\Users\\Dovahkiin\\AppData\\x\.dll/, 'folders stay'); // public-tree-ok: a made-up value
    assert.ok(!text.includes('sk-or-v1'), 'keys go, inside the crash report too');
    assert.match(text, /Mod manager: Vortex \(profile: Survival\)/);
    assert.match(text, /\[enabled \] SkyUI 5\.2/);
    assert.match(text, /\[disabled\] Old Mod/);
    assert.match(text, / {7}0 {2}Skyrim\.esm\r\ndisabled {2}Off\.esp\r\n {7}1 {2}SkyUI_SE\.esp/);
    assert.ok(!/[^\r]\n/.test(text), 'Windows line endings throughout');
});

test('a patch left on without its mod: its own lines, with the time and the shared files, not a second Other findings row', () => {
    const off = Date.parse('2026-12-04T13:02:00');
    const model = {
        ...crashModel(),
        other: [...crashModel().other, { name: 'Sample Detection was disabled, but Sample Detection menu crash fix needs it', detail: 'Disabled at 1:02 PM', source: 'changes', label: null }],
        patchesLeftOn: [{ mod: { id: 'm', name: 'Sample Detection' }, patch: { id: 'p', name: 'Sample Detection menu crash fix' }, kind: 'disabled', time: off, files: ['SKSE\\Plugins\\SampleDetection.dll'], points: true }],
    };
    const text = aiReport.build({ model, modList: MODS, forAI: true });
    assert.ok(text.includes('\r\nA patch left enabled without its mod:\r\n'
        + `- Sample Detection was disabled at 2026-12-04 1:02:00 PM, but Sample Detection menu crash fix is still enabled and needs it.\r\n`
        + "  Files both mods have (Sample Detection menu crash fix's copy is the one Skyrim used): SKSE\\Plugins\\SampleDetection.dll\r\n"
        + '  This crash points at Sample Detection menu crash fix.\r\n'), text);
    assert.ok(text.includes('- The graphics driver was reset: Windows recorded it 1 min before the crash'), 'the other findings stay');
    assert.ok(!text.includes('needs it: Disabled at'), 'not said twice');
    assert.ok(!/[^\r]\n/.test(text), 'Windows line endings throughout');
    assert.ok(!aiReport.build({ model: crashModel(), modList: MODS }).includes('A patch left enabled'), 'nothing added when there is no finding');
});

test('Save a report: the same file without the note to the AI', () => {
    const text = aiReport.build({ model: crashModel(), report: REPORT, modList: MODS, forAI: false });
    assert.ok(!text.includes('Note to the AI'));
    assert.ok(!text.includes(aiReport.NOTE.crash));
    assert.ok(text.includes('=== What ModRewind found ==='));
});

test('the pop-up\'s list and the file names', () => {
    const c = aiReport.contents({ model: crashModel(), report: REPORT, modList: MODS });
    assert.deepStrictEqual(c, [
        { label: 'What we found', value: '2 mods, 1 other finding, 1 known crash' },
        { label: 'Changed since your last good run', value: '2 changes' },
        { label: "Skyrim's crash report", value: 'Crash Logger' },
        { label: 'Windows crash data', value: '3 records' },
        { label: 'How the run went', value: 'crashed while loading a save' },
        { label: 'Your mods and load order', value: '2 mods, 3 plugins' },
    ]);
    const none = aiReport.contents({ model: { ...crashModel(), rows: [], more: [], other: [], known: [] }, report: null, modList: null });
    assert.strictEqual(none[0].value, 'no mods named');
    const m = crashModel();
    assert.strictEqual(aiReport.fileName(m, true), 'ModRewind crash 2026-12-04 1-26 PM - for your AI.txt');
    assert.strictEqual(aiReport.fileName(m, false), 'ModRewind report 2026-12-04 1-26 PM.txt');
    assert.strictEqual(aiReport.fileName({ ...m, kind: 'freeze' }, true), 'ModRewind freeze 2026-12-04 1-26 PM - for your AI.txt');
});

test('a freeze: no crash sections, its own note', () => {
    const model = { kind: 'freeze', result: 'froze', label: 'Froze', start: Date.parse('2026-12-04T13:00:00'), end: Date.parse('2026-12-04T13:20:00'), doing: 'playing', stoppedAt: Date.parse('2026-12-04T13:10:00'), stuckMs: 600000, changes: null };
    const text = aiReport.build({ model, modList: null, forAI: true });
    assert.ok(text.includes(aiReport.NOTE.freeze));
    assert.ok(text.includes("I'm playing modded Skyrim and my game froze.\r\nThis file comes from the crash tool ModRewind and includes:\r\n- When it froze\r\n"));
    assert.ok(!text.includes('Windows crash data'));
    assert.ok(!text.includes("Skyrim's crash report"));
    assert.match(text, /no good run before this one yet/);
    assert.match(text, /ModRewind has no mod list for this run/);
    const c = aiReport.contents({ model, report: null, modList: null });
    assert.deepStrictEqual(c.map((x) => x.label), ['What we found', 'Changed since your last good run', 'How the run went', 'Your mods and load order']);
});

// A made-up Crash Logger freeze record (the shapes are in test-crashlogger-records.js), with a key left in it.
const RECORD_KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef'; // public-tree-ok: a made-up value
const RECORD = [
    'THREAD DUMP (Automatic Freeze Detection)', 'FREEZE DUMP (automatic): the main thread (id 4242) has not run a queued task for 45 s', '',
    '===== THREAD 1 (ID: 4242) =====', `\tRCX 0x1 (char*) "apiKey=${RECORD_KEY}"`, '\tCALLSTACK:',
    '\t[ 0] 0x7FFE427C116A    LockMod.dll+0001234', '\t[ 1] 0x7FFE427C116A SettingsMod.dll+0000200', '',
].join('\r\n');
const FROZE = { id: 'run-f', result: 'froze', label: 'Froze', start: Date.parse('2026-12-04T13:00:00'), end: Date.parse('2026-12-04T13:20:00'), doing: 'playing' };
const MOD_OWNER = (file) => ({ file, mod: { id: file.toLowerCase(), name: file.replace(/\.dll$/i, '') } });

test('a freeze with mods found: what See why says, the same marks, and Crash Logger\'s record with keys out', () => {
    const found = records.analyseRecords([{ file: 'freezedump-x.log', time: FROZE.end, parsed: records.parse(RECORD) }], { owner: MOD_OWNER });
    const clues = {
        checks: 12, cycles: 1, mainStack: [], firstChain: null, firstHolders: [],
        suspects: [{ mark: 'Likely', why: 'lead-every-check', role: 'lead', module: 'lockmod.dll', mod: { id: 'lockmod.dll', name: 'LockMod' }, seenIn: 12, of: 12, state: 'blocked', changed: [] }],
    };
    const reports = [{ source: 'crashlogger', name: 'Crash Logger', file: 'freezedump-x.log', time: FROZE.end }];
    const model = seeWhy.forFreeze({ run: FROZE, raw: null, view: null, clues, records: found, reports });
    const files = [{ file: 'freezedump-x.log', text: RECORD }];
    const text = aiReport.build({ model, records: files, forAI: true });
    assert.ok(!text.includes("can't tell which mod"), text);
    assert.ok(text.includes('\r\nMods to check (clues, not proof):\r\n- Likely: LockMod (lockmod.dll)\r\n'), text);
    assert.ok(text.includes('- Possible: SettingsMod (SettingsMod.dll)'));
    assert.ok(text.includes("  Where we saw: Crash Logger's record shows it too"));
    assert.ok(text.includes("The data doesn't say what caused the freeze."));
    assert.ok(text.includes("it doesn't say what caused the freeze."), 'the record\'s own honesty too');
    assert.ok(text.includes("- Likely: Skyrim's main task was in this mod's code at every check of this freeze."));
    assert.ok(!text.includes('Strong:'), 'a freeze has no Strong');
    assert.ok(text.includes('- Tasks were waiting on each other:'));
    assert.ok(text.includes('- Crash Logger saved a freeze report: 2026-12-04 1:20:00 PM'));
    assert.ok(text.includes("=== Crash Logger's record of the freeze: freezedump-x.log ===\r\nWritten by Crash Logger, a separate mod, and shown just as it was written.\r\n"));
    assert.ok(text.includes('LockMod.dll+0001234'));
    assert.ok(!text.includes(RECORD_KEY) && text.includes(aiReport.GONE), 'keys go, inside the record too');
    assert.ok(!/[^\r]\n/.test(text), 'Windows line endings throughout');
    assert.ok(aiReport.noteFor(model, files).includes("- When it froze\r\n- The mods it suspects and why\r\n- Crash Logger's record of the freeze\r\n"));
    const c = aiReport.contents({ model, records: files, modList: null });
    assert.strictEqual(c[0].value, '2 mods, 2 other findings');
    assert.deepStrictEqual(c[2], { label: "Crash Logger's record", value: '1 record' });
});

test('a freeze with only Possible mods says no clear cause, and never calls them suspects', () => {
    const found = records.analyseRecords([{ file: 'threaddump-x.log', time: FROZE.end, parsed: records.parse(RECORD) }], { owner: MOD_OWNER });
    const model = seeWhy.forFreeze({ run: FROZE, raw: null, view: null, records: found });
    const text = aiReport.build({ model, forAI: true });
    assert.ok(text.includes("No clear cause found. No mod's code stood out while Skyrim was frozen.\r\nTry going back to your last good run, then bring changes back one at a time."), text);
    assert.ok(text.includes('Mods seen during the freeze (clues, not proof):\r\n- Possible: LockMod (LockMod.dll)'));
    assert.strictEqual(aiReport.noteFor(model), aiReport.NOTE.freeze.replace('- When it froze', '- When it froze\r\n- The mods seen during the freeze (clues, not proof)'));
});

// ---------------------------------------------------------------- Mod Organizer 2

test('MO2: a profile\'s mods (lowest priority first, no separators) and its load order', () => {
    const root = path.join(dirs.root, 'mo2-report');
    const profile = path.join(root, 'profiles', 'Default');
    const mods = path.join(root, 'mods');
    fs.mkdirSync(profile, { recursive: true });
    fs.mkdirSync(path.join(mods, 'SkyUI'), { recursive: true });
    fs.writeFileSync(path.join(mods, 'SkyUI', 'meta.ini'), '[General]\r\nversion=d5.2.0\r\n');
    fs.writeFileSync(path.join(profile, 'modlist.txt'), '# This file was automatically generated by Mod Organizer.\r\n+SkyUI\r\n-Old Mod\r\n+Gameplay_separator\r\n*DLC: Dawnguard\r\n');
    fs.writeFileSync(path.join(profile, 'plugins.txt'), '# This file was automatically generated by Mod Organizer.\r\n*Dawnguard.esm\r\nOld.esp\r\n*SkyUI_SE.esp\r\n');
    const list = mo2.readProfile(profile, { modsDir: mods });
    assert.deepStrictEqual(list, {
        manager: 'Mod Organizer 2', profile: 'Default',
        mods: [{ name: 'DLC: Dawnguard', version: null, enabled: true }, { name: 'Old Mod', version: null, enabled: false }, { name: 'SkyUI', version: '5.2.0', enabled: true }],
        plugins: [{ name: 'Dawnguard.esm', enabled: true }, { name: 'Old.esp', enabled: false }, { name: 'SkyUI_SE.esp', enabled: true }],
    });
    const text = aiReport.build({ model: crashModel(), modList: list, forAI: false });
    assert.match(text, /Mod manager: Mod Organizer 2 \(profile: Default\)/);
    assert.equal(mo2.readProfile(path.join(root, 'profiles', 'Missing')), null);
});

// ---------------------------------------------------------------- the route

function get(port, p) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: p }, (res) => {
            let t = '';
            res.on('data', (c) => { t += c; });
            res.on('end', () => resolve({ status: res.statusCode, json: (() => { try { return JSON.parse(t); } catch { return null; } })() }));
        }).on('error', reject);
    });
}

test('route: the file, its name and its list for a crashed and a froze run on the stand-in story', async () => {
    const s = writeStory();
    const stopped = s.runs.find((r) => r.text.includes('"pid":1002')).text.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.event === 'stopped');
    const recordFile = path.join(dirs.crashReports, 'freezedump-2026-11-20-12-00-00.log');
    const recordAt = new Date(Date.parse(stopped.t) + 20000);
    fs.writeFileSync(recordFile, RECORD);
    fs.utimesSync(recordFile, recordAt, recordAt);
    const { startFakeBridge } = require('./fake-bridge');
    const bridge = await startFakeBridge({ entries: s.entries, picture: s.picture });
    process.env.MODREWIND_BRIDGE_URL = bridge.url;
    const { buildApp } = require('../server');
    const server = buildApp().listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    try {
        await get(port, '/api/state');
        const ai = await get(port, '/api/runs/run-3-pid1003/report?for=ai');
        assert.strictEqual(ai.status, 200, JSON.stringify(ai.json));
        assert.match(ai.json.fileName, /^ModRewind crash \d{4}-\d\d-\d\d \d{1,2}-\d\d [AP]M - for your AI\.txt$/);
        assert.ok(ai.json.text.includes(aiReport.NOTE.crash));
        assert.strictEqual(ai.json.note, aiReport.NOTE.crash);
        assert.ok(ai.json.text.includes('=== Mods and load order ==='));
        const mods = ai.json.contents.find((c) => c.label === 'Your mods and load order');
        assert.match(mods.value, /^\d+ mods?, \d+ plugins?$/, 'the Vortex mod list as it was at the run');
        assert.match(ai.json.text, /Mod manager: Vortex/);
        const rep = await get(port, '/api/runs/run-3-pid1003/report?for=report');
        assert.match(rep.json.fileName, /^ModRewind report .*\.txt$/);
        assert.ok(!rep.json.text.includes('Note to the AI'));
        const froze = await get(port, '/api/runs/run-2-pid1002/report?for=ai');
        assert.strictEqual(froze.status, 200);
        assert.ok(froze.json.note.includes("- Crash Logger's record of the freeze"), froze.json.note);
        assert.ok(froze.json.text.includes(froze.json.note));
        assert.ok(froze.json.text.includes("=== Crash Logger's record of the freeze: freezedump-2026-11-20-12-00-00.log ==="));
        assert.ok(!froze.json.text.includes(RECORD_KEY));
        assert.deepStrictEqual(froze.json.contents.find((c) => c.label === "Crash Logger's record"), { label: "Crash Logger's record", value: '1 record' });
        assert.strictEqual((await get(port, '/api/runs/run-3-pid1003/report?for=x')).status, 400);
    } finally {
        server.close();
        await bridge.close();
        process.env.MODREWIND_BRIDGE_URL = 'http://127.0.0.1:1';
    }
});
