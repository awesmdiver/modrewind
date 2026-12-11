'use strict';
// Who this folder's TEST installer is. Every checkout (each terminal's worktree) gets its own, worked out from where it
// is, so two can run installer tests at once without seeing, closing or deleting each other's. Never used by the real
// installer, whose identity is fixed in installer\modrewind.iss.
//
//   node scripts/test-identity.js     prints it as JSON (for tests\installer-pictures.ps1)

const crypto = require('crypto');
const path = require('path');

// MODREWIND_WORK_DIR moves the test installers' folders (else the system temp folder).
const TEMP = path.win32.normalize(process.env.MODREWIND_WORK_DIR || require('os').tmpdir());

function identity(root = path.join(__dirname, '..')) {
    const full = path.win32.resolve(root).toLowerCase();
    const hash = crypto.createHash('sha1').update(full).digest('hex');
    const folder = path.win32.basename(full).replace(/[^a-z0-9-]+/g, '-').slice(0, 24);
    const tag = `${folder}-${hash.slice(0, 6)}`;
    const h = hash.toUpperCase();
    const work = path.win32.join(TEMP, 'modrewind-installer', tag);
    return {
        tag,
        name: `ModRewind Test ${tag}`, // the app's name, so its window titles and shortcuts
        guid: `{${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}}`,
        port: 48000 + 2 * (parseInt(hash.slice(32), 16) % 500), // this one for the lifecycle run, the next for pictures
        key: `Software\\ModRewindTest\\${tag}`,
        work, // the lifecycle run's install and work folders
        data: path.win32.join(work, 'local', 'ModRewind'),
        looks: path.win32.join(TEMP, 'installer-look', tag), // the picture run's folders and pictures
    };
}

// What the installer script is compiled with for a test build.
function defines(id = identity()) {
    return { TestDataDir: id.data, TestName: id.name, TestGuid: id.guid, TestTag: id.tag };
}

if (require.main === module) console.log(JSON.stringify(identity()));

module.exports = { identity, defines, TEMP };
