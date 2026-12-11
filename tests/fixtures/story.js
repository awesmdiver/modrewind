'use strict';
// A made-up evening of modding and play, used by the unit tests and the stand-in screenshot. Every name is invented;
// nothing here comes from a real Vortex history or a real runs folder.
//
// base: the time of the first entry (ms). The tests use a fixed base; the screenshot shifts it so the story ends
// about now.

const MIN = 60 * 1000;

function story(base = Date.parse('2026-11-20T18:00:00.000Z')) {
    const at = (m) => new Date(base + m * MIN).toISOString();
    let seq = 0;
    const entries = [];
    const add = (m, kind, fields = {}) => {
        seq += 1;
        entries.push({
            seq, time: at(m), game: 'skyrimse', profileId: 'prof-default', profileName: 'Default',
            modId: null, modName: null, kind, before: null, after: null, source: 'unknown', batch: null, ...fields,
        });
        return seq;
    };

    add(0, 'recordingStarted');
    // A collection update: 48 mods in one batch.
    for (let i = 1; i <= 48; i++) {
        const n = String(i).padStart(2, '0');
        add(20, 'updated', {
            modId: `sample-${n}`, modName: `Sample Mod ${n}`, batch: 'collection-777-1000',
            before: { version: `1.0.${i}` }, after: { version: `1.1.${i}` },
        });
    }
    // Run 1 (31 to 99): a good run.
    add(105, 'removed', { modId: 'glimmer', modName: 'Glimmer Render Pipeline', before: { version: '0.4.2' } });
    add(107, 'updated', { modId: 'weaver', modName: 'Narrative Weaver', before: { version: '0.10.0' }, after: { version: '0.11.0' } });
    add(112, 'installed', { modId: 'presets2', modName: 'Camera Presets Pack (2)', after: { version: '1.0' } });
    add(118, 'disabled', { modId: 'smoothcam', modName: 'Smooth Camera Plus', before: { enabled: true }, after: { enabled: false } });
    add(118.5, 'ruleAdded', { modId: 'presets2', modName: 'Camera Presets Pack (2)', after: { type: 'after', reference: { id: 'smoothcam' } } });
    // Run 2 (121 to 123): froze.
    add(125, 'profileSwitched', { before: { profileId: 'prof-default', profileName: 'Default' }, after: { profileId: 'prof-survival', profileName: 'Survival' } });
    add(134, 'updated', { modId: 'shaders', modName: 'Bright Shaders', profileId: 'prof-survival', profileName: 'Survival', before: { version: '2.0.0' }, after: { version: '2.0.1' } });
    // Run 3 (134.5 to 137): crashed loading a save (Windows kept crash data).
    add(150, 'enabled', { modId: 'smoothcam', modName: 'Smooth Camera Plus', profileId: 'prof-survival', profileName: 'Survival', before: { enabled: false }, after: { enabled: true }, whileNotWatching: true, batch: 'startup-2000' });
    add(150, 'watchStarted', { after: { mods: 120 } });
    // Run 4 (160 to 171): crashed while closing (a Windows crash event).
    // Run 5 (180 to 190): no ending, no record: result unknown.
    // Run 6 (195 to 210): a stop while minimised, no ending: result unknown, not froze.
    // Run 7 (215 to 216): quit cleanly without loading anything: closed normally.
    // Run 8 (220 to now): still running.
    add(230, 'installed', { modId: 'lantern', modName: 'Lantern Glow', profileId: 'prof-survival', profileName: 'Survival', after: { version: '3.2' } });

    const runs = [];
    const run = (name, pid, startM, lines) => {
        const t0 = base + startM * MIN;
        const out = [{ seq: 1, t: new Date(t0).toISOString(), event: 'run_started', schema: 1, plugin_version: '1.0.0', pid, game_version: '1.6.1170.0', runtime: 'AE', game_path: 'C:\\Games\\Skyrim\\SkyrimSE.exe', skse_version: '2.2.6.0', heartbeat_s: 5, stop_after_s: 10, slow_load_s: 60 }];
        lines.forEach(([m, event, extra], i) => out.push({ seq: i + 2, t: new Date(base + m * MIN).toISOString(), event, ...(extra || {}) }));
        runs.push({ name: `run-${name}-pid${pid}.jsonl`, pid, text: out.map((o) => JSON.stringify(o)).join('\n') + '\n' });
    };
    run('1', 1001, 31, [[31.5, 'main_menu', { count: 1 }], [32, 'save_loaded', { save: 'Save 1', ok: true }], [90, 'save_made', { save: 'Save 2' }], [99, 'quit_started', { via: 'quit_game_flag' }], [99, 'clean_quit']]);
    run('2', 1002, 121, [[121.3, 'main_menu', { count: 1 }], [121.5, 'new_game'], [121.6, 'loading_started'], [122.5, 'loading_ended', { duration_ms: 54000 }], [123, 'stopped', { stopped_at: new Date(base + 122.8 * MIN).toISOString(), since_moved_ms: 12000, loading: false, minimised: false, background: false }], [123.5, 'heartbeat', { since_moved_ms: 42000 }]]);
    run('3', 1003, 134.5, [[135, 'main_menu', { count: 1 }], [136, 'loading_started'], [137, 'heartbeat', { since_moved_ms: 200 }]]);
    run('4', 1004, 160, [[160.5, 'main_menu', { count: 1 }], [161, 'save_loaded', { save: 'Save 3', ok: true }], [170, 'save_made', { save: 'Save 4' }], [171, 'quit_started', { via: 'quit_game_flag' }]]);
    run('5', 1005, 180, [[180.5, 'main_menu', { count: 1 }], [181, 'save_loaded', { save: 'Save 4', ok: true }], [190, 'heartbeat', { since_moved_ms: 100 }]]);
    run('6', 1006, 195, [[195.5, 'main_menu', { count: 1 }], [196, 'save_loaded', { save: 'Save 4', ok: true }], [200, 'stopped', { stopped_at: new Date(base + 199.8 * MIN).toISOString(), since_moved_ms: 11000, loading: false, minimised: true, background: true }], [210, 'heartbeat', { since_moved_ms: 600000 }]]);
    run('7', 1007, 215, [[215.5, 'main_menu', { count: 1 }], [216, 'quit_started', { via: 'quit_game_flag' }], [216, 'clean_quit']]);
    run('8', 1008, 220, [[220.5, 'main_menu', { count: 1 }], [221, 'save_loaded', { save: 'Save 5', ok: true }]]);

    const dumps = [{ name: 'SkyrimSE.exe.1003.dmp', time: base + 137.2 * MIN }];
    const events = [
        { id: 1000, time: new Date(base + 171.4 * MIN).toISOString(), exe: 'SkyrimSE.exe', pid: '0x3ec', module: 'SampleEngine.dll', code: 'c0000005' }, // 0x3ec = 1004
        { id: 1000, time: new Date(base + 137.3 * MIN).toISOString(), exe: 'SkyrimSE.exe', pid: '0x9999', module: 'x.dll', code: 'c0000005' }, // another process: never matched
    ];
    const picture = {
        format: 1, gameId: 'skyrimse', takenAt: at(150), seq: 60, activeProfileId: 'prof-survival',
        profiles: { 'prof-default': { name: 'Default', enabled: {} }, 'prof-survival': { name: 'Survival', enabled: {} } },
        mods: { smoothcam: { name: 'Smooth Camera Plus', version: '1.2' } }, plugins: { profileId: 'prof-survival', entries: {} },
    };
    return { base, entries, runs, dumps, events, picture, alivePid: 1008 };
}

module.exports = { story, MIN };
