'use strict';
// Freeze reports other mods wrote, shown in See why as their own evidence, with credit. Read only, and the player sees
// the text as it was written. Only Crash Logger's are also read for marks (crashlogger-records.js): its source says what
// they hold. The others' formats are theirs (BlackBox's is not documented at all).
//
//   Crash Logger         threaddump-*.log and freezedump-*.log beside its crash reports (lib/paths.js). It can write
//                        one minutes into a freeze, so its window is longer.
//   BlackBox             <Documents>\My Games\<game>\SKSE\BlackBox\Hang_<date>.txt (its mod page;
//                        no source published)
//   Tullius CTD Logger   SkyrimDiag_Hang_<time>_SkyrimDiagReport.txt in its output folder: "Tullius Ctd Logs" beside its
//                        helper (Data\SKSE\Plugins\ when installed through Vortex), else
//                        %LOCALAPPDATA%\SkyrimDiag\Tullius Ctd Logs (its README and helper/src/Config.cpp, GPL-3.0). Mod Organizer 2 puts it in MO2's overwrite
//                        folder, which ModRewind does not know yet.
// A report belongs to a run when the file was written between the run's start and five minutes after its last line, and
// before the next run began.
// MODREWIND_BLACKBOX_DIR and MODREWIND_TULLIUS_DIR point at other folders (tests).

const fs = require('fs');
const path = require('path');
const paths = require('../paths');

const AFTER_MS = 5 * 60 * 1000;
const MAX_BYTES = 512 * 1024;
const CRASHLOGGER_AFTER_MS = 15 * 60 * 1000;

const SOURCES = {
    crashlogger: { name: 'Crash Logger', pattern: require('./crashlogger-records').FILE, afterMs: CRASHLOGGER_AFTER_MS, maxBytes: 8 * 1024 * 1024 },
    blackbox: { name: 'BlackBox', pattern: /^Hang_.*\.txt$/i },
    tullius: { name: 'Tullius CTD Logger', pattern: /^SkyrimDiag_.*Hang.*_SkyrimDiagReport\.txt$/i },
};

function folders(source, run) {
    if (source === 'crashlogger') return paths.crashReportFolders();
    if (source === 'blackbox') {
        if (process.env.MODREWIND_BLACKBOX_DIR) return [process.env.MODREWIND_BLACKBOX_DIR];
        const docs = paths.documentsFolder();
        return docs ? paths.GAME_FOLDERS.map((g) => path.join(docs, 'My Games', g, 'SKSE', 'BlackBox')) : [];
    }
    if (process.env.MODREWIND_TULLIUS_DIR) return [process.env.MODREWIND_TULLIUS_DIR];
    const out = [];
    if (run && run.gamePath) out.push(path.join(path.dirname(run.gamePath), 'Data', 'SKSE', 'Plugins', 'Tullius Ctd Logs'));
    if (process.env.LOCALAPPDATA) out.push(path.join(process.env.LOCALAPPDATA, 'SkyrimDiag', 'Tullius Ctd Logs'));
    return out;
}

// The reports for one run: [{ source, name, file, time }], newest last. nextStart: when the run after it began.
function forRun(run, { nextStart = null } = {}) {
    if (!run || !Number.isFinite(run.start)) return [];
    const last = run.end || run.lastWrite || run.start;
    const out = [];
    for (const [source, def] of Object.entries(SOURCES)) {
        let until = last + (def.afterMs || AFTER_MS);
        if (nextStart !== null) until = Math.min(until, nextStart);
        for (const dir of folders(source, run)) {
            let names;
            try { names = fs.readdirSync(dir); } catch { continue; }
            for (const n of names) {
                if (!def.pattern.test(n)) continue;
                let st;
                try { st = fs.statSync(path.join(dir, n)); } catch { continue; }
                if (!st.isFile() || st.mtimeMs < run.start || st.mtimeMs > until) continue;
                out.push({ source, name: def.name, file: n, dir, time: st.mtimeMs });
            }
        }
    }
    return out.sort((a, b) => a.time - b.time);
}

// One report's text (cut at 512 KB; Crash Logger's list every thread, so 8 MB), or null.
function read(run, source, file) {
    const hit = forRun(run).find((r) => r.source === source && r.file === file);
    if (!hit) return null;
    try {
        const fd = fs.openSync(path.join(hit.dir, hit.file), 'r');
        try {
            const max = SOURCES[source].maxBytes || MAX_BYTES;
            const buf = Buffer.alloc(max);
            const n = fs.readSync(fd, buf, 0, max, 0);
            return buf.subarray(0, n).toString('utf8');
        } finally { fs.closeSync(fd); }
    } catch { return null; }
}

module.exports = { forRun, read, SOURCES };
