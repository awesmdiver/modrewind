'use strict';
// Builds the native helpers with CMake and Visual Studio and puts the exes where the app looks for them:
//   helper/bin/modrewind-dump-reader.exe     reads Windows crash dumps (helper/dump-reader)
//   helper/bin/modrewind-freeze-reader.exe   looks at a frozen game from outside it (helper/freeze-reader)
//   helper/bin/modrewind-pc-watch.exe        what else is busy on the PC while a game runs (helper/pc-watch)
//   helper/bin/modrewind-freeze-notice.exe   the small "Skyrim looks frozen" / "Skyrim crashed" window (helper/freeze-notice)
//   helper/bin/ModRewind.exe                 the tray program that runs the app (helper/tray)
// The freeze reader's stand-in frozen game and its test build (tests only) stay in helper/build/freeze-reader/Release.
//   npm run build:helper   (CMAKE points at cmake.exe when it is not on PATH; otherwise Visual Studio's own is found)

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const findCmake = require('../scripts/find-cmake');

const bin = path.join(__dirname, 'bin');
const cmake = findCmake();
fs.mkdirSync(bin, { recursive: true });

// The dump reader keeps its old build folder (helper/build) so an existing build is reused.
const HELPERS = [
    { src: 'dump-reader', build: 'build', exe: 'modrewind-dump-reader.exe' },
    { src: 'freeze-reader', build: path.join('build', 'freeze-reader'), exe: 'modrewind-freeze-reader.exe' },
    { src: 'pc-watch', build: path.join('build', 'pc-watch'), exe: 'modrewind-pc-watch.exe' },
    { src: 'freeze-notice', build: path.join('build', 'freeze-notice'), exe: 'modrewind-freeze-notice.exe' },
    { src: 'tray', build: path.join('build', 'tray'), exe: 'ModRewind.exe' },
];

// --fresh: configure again, for a release build (a cache left by an older compiler fails otherwise).
const fresh = process.argv.includes('--fresh') ? ['--fresh'] : [];

for (const h of HELPERS) {
    const build = path.join(__dirname, h.build);
    execFileSync(cmake, [...fresh, '-S', path.join(__dirname, h.src), '-B', build, '-A', 'x64'], { stdio: 'inherit' });
    execFileSync(cmake, ['--build', build, '--config', 'Release'], { stdio: 'inherit' });
    try {
        fs.copyFileSync(path.join(build, 'Release', h.exe), path.join(bin, h.exe));
    } catch (e) {
        if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
        console.error(`Couldn't replace ${path.join(bin, h.exe)}: it is probably running. Quit ModRewind from its tray icon, then run npm run build:helper again.`);
        process.exit(1);
    }
    console.log(`Built ${path.join(bin, h.exe)}`);
}
