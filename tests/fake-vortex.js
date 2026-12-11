'use strict';
// A stand-in Vortex Bridge that holds a small Vortex in memory and answers the undo's calls the way the real Bridge
// does (USING-THE-BRIDGE.md, section 2 and recipe 14): the reads, the six undo calls, removals, register-local, rule
// batches and the full deploy. It also records each change in its own history, like the Bridge's change recorder, so
// the app's history shows what the undo did. Never the real port: it listens on a port picked at run time.
//
// Failure on purpose: `failNext(route, answer)` makes the next call to that route answer `answer` (a status and body,
// or 'drop' to close the connection with no answer, after doing the work or not: { drop: true, apply: true }).

const http = require('http');
const { alreadyReading } = require('./fake-bridge');

function readBody(req) {
    return new Promise((resolve) => {
        let t = '';
        req.on('data', (c) => { t += c; });
        req.on('end', () => { try { resolve(t ? JSON.parse(t) : {}); } catch { resolve(null); } });
    });
}

const ruleKey = (r) => JSON.stringify({ type: r.type, reference: r.reference });

function startFakeVortex({ vortex, entries = [], picture = null, version = '0.34.0', gameId = 'skyrimse' }) {
    alreadyReading(gameId);
    const v = vortex; // { mods, profiles: { id: { name, enabled: { modId: true } } }, active, downloads, plugins: [{ name, enabled }], paths, choicesFor }
    v.deployCount = 0;
    const calls = [];
    const failures = new Map();
    // The running number is the file's last line, so a test can add the player's own changes to `entries`.
    const lastSeq = () => (entries.length ? entries[entries.length - 1].seq : 0);
    const record = (kind, fields) => {
        const seq = lastSeq() + 1;
        entries.push({ seq, time: new Date().toISOString(), game: gameId, profileId: v.active, profileName: v.profiles[v.active].name, modId: null, modName: null, kind, before: null, after: null, source: 'unknown', batch: null, ...fields });
    };
    const modState = (id) => {
        const m = v.mods[id];
        return { name: m.attributes.name, version: m.attributes.version, archiveId: m.archiveId || null, archiveName: null, fileId: null, source: 'unknown', installerChoices: m.attributes.installerChoices || null, rules: m.rules || [], state: m.state };
    };
    const enabledKeys = () => Object.keys(v.profiles[v.active].enabled).filter((k) => v.profiles[v.active].enabled[k]);

    const routes = {
        'GET /health': () => [200, { ok: true, gameId, version, id: 'vortex-bridge' }],
        'GET /history/info': () => [200, { gameId, recording: true, firstSeq: entries.length ? entries[0].seq : null, lastSeq: entries.length ? lastSeq() : null, fileSize: 1, recordingSince: null, gaps: [], waitingToWrite: 0 }],
        'GET /history/picture': () => (picture ? [200, picture] : [404, { error: 'no picture yet' }]),
        'GET /mods': () => [200, { gameId, profileId: v.active, enabledModKeys: enabledKeys(), mods: v.mods }],
        'GET /downloads': () => [200, { gameId, files: v.downloads }],
        'GET /paths': () => [200, { gameId, ...v.paths }],
        'GET /profiles': () => [200, { gameId, profiles: Object.entries(v.profiles).map(([profileId, p]) => ({ profileId, gameId, name: p.name })), activeProfileId: v.active }],
        'GET /mods/deploy-all/progress': () => [200, v.progress ? v.progress() : { active: false, done: true, error: null, percent: 100, text: '', externalChangesPending: !!v.externalChangesPending, blockingDialogs: v.dialogs || [], deployBlockedByCycles: false, needToDeploy: !!v.needToDeploy }],
        'GET /notifications': () => [200, { notifications: [] }],
        'POST /profiles/mods/set-enabled': (b) => {
            const p = v.profiles[b.profileId];
            if (!p) return [404, { error: `No profile "${b.profileId}" in Vortex.` }];
            if (!v.mods[b.modId]) return [404, { error: `No mod "${b.modId}" in ${gameId}.` }];
            const before = !!p.enabled[b.modId];
            if (b.enable) p.enabled[b.modId] = true; else delete p.enabled[b.modId];
            if (before !== b.enable) record(b.enable ? 'enabled' : 'disabled', { profileId: b.profileId, modId: b.modId, modName: v.mods[b.modId].attributes.name, before: { enabled: before }, after: { enabled: b.enable } });
            return [200, { ok: true, profileId: b.profileId, active: b.profileId === v.active, modId: b.modId, before: { enabled: before }, after: { enabled: b.enable }, changed: before !== b.enable }];
        },
        'POST /profiles/plugins/set-enabled': (b) => {
            const pl = v.plugins.find((x) => x.name.toLowerCase() === String(b.pluginName).toLowerCase());
            if (!pl) return [404, { error: `No plugin "${b.pluginName}".` }];
            const before = pl.enabled;
            pl.enabled = b.enabled;
            if (before !== b.enabled) record(b.enabled ? 'pluginEnabled' : 'pluginDisabled', { plugin: pl.name, pluginId: pl.name.toLowerCase(), before: { enabled: before }, after: { enabled: b.enabled } });
            return [200, { ok: true, profileId: b.profileId, active: true, where: 'vortex', pluginName: pl.name, before: { enabled: before }, after: { enabled: b.enabled }, changed: before !== b.enabled }];
        },
        'POST /profiles/plugins/set-order': (b) => {
            const names = v.plugins.map((p) => p.name);
            const missing = (b.order || []).filter((n) => !names.some((x) => x.toLowerCase() === n.toLowerCase()));
            if (missing.length) return [404, { error: `The profile does not list ${missing.join(', ')}.` }];
            const wanted = (b.order || []).map((n) => n.toLowerCase());
            const places = v.plugins.map((p, i) => (wanted.includes(p.name.toLowerCase()) ? i : -1)).filter((i) => i !== -1);
            const before = names.slice();
            const moving = wanted.map((w) => v.plugins.find((p) => p.name.toLowerCase() === w));
            places.forEach((place, k) => { v.plugins[place] = moving[k]; });
            // The Bridge's recorder writes one move per plugin that changed place.
            v.plugins.forEach((p, i) => {
                if (before[i] === p.name) return;
                const prev = i > 0 ? v.plugins[i - 1].name.toLowerCase() : null;
                record('loadOrderMoved', { plugin: p.name, pluginId: p.name.toLowerCase(), before: { loadOrder: before.indexOf(p.name) }, after: { loadOrder: i, after: prev } });
            });
            return [200, { ok: true, profileId: b.profileId, active: true, where: 'vortex', autoSortOn: false, before: { order: before }, after: { order: v.plugins.map((p) => p.name) }, changed: true }];
        },
        'POST /profiles/switch': (b) => {
            if (!v.profiles[b.profileId]) return [404, { error: 'No profile.' }];
            const before = { profileId: v.active, name: v.profiles[v.active].name };
            if (v.active !== b.profileId) { record('profileSwitched', { before: { profileId: v.active, profileName: v.profiles[v.active].name }, after: { profileId: b.profileId, profileName: v.profiles[b.profileId].name } }); v.active = b.profileId; }
            return [200, { ok: true, before, after: { profileId: v.active, name: v.profiles[v.active].name }, changed: before.profileId !== v.active }];
        },
        'POST /mods/install-archive': (b) => {
            const d = v.downloads[b.archiveId];
            if (!d) return [404, { error: 'No download.' }];
            if (b.modId && v.mods[b.modId]) return [409, { error: 'taken' }];
            const holder = Object.keys(v.mods).find((id) => v.mods[id].archiveId === b.archiveId);
            if (holder) return [409, { error: `already installed as ${holder}` }];
            const id = b.modId || d.localPath.replace(/\.[^.]+$/, '');
            const version = d.version || (v.versionOf && v.versionOf[b.archiveId]) || null;
            v.mods[id] = { id, state: 'installed', archiveId: b.archiveId, installationPath: id, attributes: { name: b.name || id, version, installerChoices: b.choices || null }, rules: [] };
            record('installed', { modId: id, modName: b.name || id, after: modState(id) });
            return [200, { ok: true, before: { mod: null }, after: { modId: id, name: b.name || id, state: 'installed', archiveId: b.archiveId, installerChoices: b.choices || null }, idMatched: b.modId ? id === b.modId : null, choicesMatched: b.choices ? true : null, gameId }];
        },
        'POST /mods/remove': (b) => {
            for (const id of b.modIds) {
                if (!v.mods[id]) return [500, { error: 'Mod not found' }];
                record('removed', { modId: id, modName: v.mods[id].attributes.name, before: modState(id) });
                delete v.mods[id];
                for (const p of Object.values(v.profiles)) delete p.enabled[id];
            }
            return [200, { ok: true }];
        },
        'POST /mods/remove-record-only': (b) => routes['POST /mods/remove'](b),
        'POST /downloads/register-local': (b) => {
            v.downloads[b.id] = { localPath: b.fileName, state: 'finished', size: b.fileSize, game: [gameId] };
            return [200, { ok: true, archiveId: b.id }];
        },
        'POST /rules/apply-batch': (b) => {
            const results = [];
            for (const it of b.items) {
                const m = v.mods[it.modId];
                if (!m) { results.push({ modId: it.modId, ok: false }); continue; }
                m.rules = m.rules || [];
                if (it.remove) { m.rules = m.rules.filter((r) => ruleKey(r) !== ruleKey(it.remove)); record('ruleRemoved', { modId: it.modId, before: it.remove }); }
                if (it.add && !(v.dropRules && v.dropRules(it))) { m.rules = m.rules.filter((r) => ruleKey(r) !== ruleKey(it.add)); m.rules.push(it.add); record('ruleAdded', { modId: it.modId, after: it.add }); }
                results.push({ modId: it.modId, ok: true });
            }
            return [200, { ok: true, results }];
        },
        // Vortex's setModAttributes merges; a top-level null clears the key. The recorder lists a version change only
        // from one real value to another (recipe 13), as "updated".
        'POST /mods/set-attributes': (b) => {
            if (!b || !b.modId || !b.attributes || typeof b.attributes !== 'object') return [400, { error: 'Body must include modId and an attributes object.' }];
            const m = v.mods[b.modId];
            if (!m) return [200, { ok: true }]; // the real Bridge dispatches blindly
            const before = modState(b.modId);
            for (const [k, val] of Object.entries(b.attributes)) { if (val === null) delete m.attributes[k]; else m.attributes[k] = val; }
            if (before.version && m.attributes.version && before.version !== m.attributes.version) {
                const pick = (s) => ({ version: s.version, archiveId: s.archiveId, archiveName: s.archiveName, fileId: s.fileId, installerChoices: s.installerChoices });
                record('updated', { modId: b.modId, modName: m.attributes.name, before: pick(before), after: pick(modState(b.modId)) });
            }
            return [200, { ok: true }];
        },
        'POST /mods/deploy-all': () => { v.deployCount += 1; v.needToDeploy = !!v.stillNeedsDeploy; return [200, { ok: true }]; },
    };

    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        const body = req.method === 'POST' ? await readBody(req) : null;
        let key = `${req.method} ${url.pathname}`;
        let arg = body;
        if (req.method === 'GET' && url.pathname === '/history') {
            const since = Number(url.searchParams.get('since') || 0);
            const after = entries.filter((e) => e.seq > since);
            const page = after.slice(0, 500);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ gameId, entries: page, lastSeq: page.length ? page[page.length - 1].seq : since, more: after.length > page.length }));
            return;
        }
        const one = /^\/mods\/([^/]+)$/.exec(url.pathname);
        if (req.method === 'GET' && one && one[1] !== 'deploy-all') {
            const id = decodeURIComponent(one[1]);
            key = 'GET /mods/:id';
            routes[key] = () => (v.mods[id] ? [200, { gameId, profileId: v.active, modId: id, enabled: !!v.profiles[v.active].enabled[id], state: v.mods[id].state, mod: v.mods[id] }] : [404, { error: 'unknown mod' }]);
        }
        const pl = /^\/plugins\/([^/]+)$/.exec(url.pathname);
        if (req.method === 'GET' && pl) {
            const name = decodeURIComponent(pl[1]);
            key = 'GET /plugins/:name';
            routes[key] = () => {
                const p = v.plugins.find((x) => x.name.toLowerCase() === name.toLowerCase());
                return [200, p ? { pluginName: name, found: true, id: name.toLowerCase(), name: p.name, enabled: p.enabled, loadOrder: v.plugins.indexOf(p) } : { pluginName: name, found: false }];
            };
        }
        calls.push({ key, body: arg });
        const fail = failures.get(key);
        if (fail) {
            failures.delete(key);
            if (fail.apply && routes[key]) routes[key](arg);
            if (fail.drop) { req.socket.destroy(); return; }
            res.writeHead(fail.status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(fail.body));
            return;
        }
        const fn = routes[key];
        const [status, out] = fn ? fn(arg) : [404, { error: 'Unknown route.' }];
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const url = `http://127.0.0.1:${server.address().port}`;
            resolve({
                url, calls, vortex: v, entries,
                failNext: (route, answer) => failures.set(route, answer),
                count: (route) => calls.filter((c) => c.key === route).length,
                close: () => new Promise((r) => { server.closeAllConnections && server.closeAllConnections(); server.close(r); }),
            });
        });
    });
}

module.exports = { startFakeVortex };
