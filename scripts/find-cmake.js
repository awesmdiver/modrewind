'use strict';
// cmake.exe for the build scripts: CMAKE when set, else the one on PATH, else the one inside Visual Studio.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

module.exports = function findCmake() {
    if (process.env.CMAKE) return process.env.CMAKE;
    try { execFileSync('cmake', ['--version'], { stdio: 'ignore' }); return 'cmake'; } catch { /* not on PATH */ }
    const vswhere = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
    if (fs.existsSync(vswhere)) {
        const vs = execFileSync(vswhere, ['-latest', '-products', '*', '-property', 'installationPath'], { encoding: 'utf8' }).trim();
        const c = path.join(vs, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake', 'CMake', 'bin', 'cmake.exe');
        if (vs && fs.existsSync(c)) return c;
    }
    throw new Error('cmake.exe not found: install Visual Studio with the C++ workload, or set CMAKE.');
};
