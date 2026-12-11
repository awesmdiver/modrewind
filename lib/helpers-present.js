'use strict';
// Are the helper programs there? Antivirus can remove one, and the feature it does would then be quietly missing.
// Asked once as the app starts (server.js); the page says which feature is off (web/public/app.js).

const fs = require('fs');

const HELPERS = [
    { file: 'modrewind-dump-reader.exe', cannot: 'read Windows crash data', where: () => require('./evidence/dump-reader').readerPath() },
    { file: 'modrewind-freeze-reader.exe', cannot: 'check a frozen game', where: () => require('./freeze-clues').readerPath() },
    { file: 'modrewind-freeze-notice.exe', cannot: 'show the freeze and crash pop-ups', where: () => require('./freeze-notice').helperPath() },
    { file: 'modrewind-pc-watch.exe', cannot: 'note what else was busy on your PC', where: () => require('./pc-watch').helperPath() },
];

function missing(exists = fs.existsSync) {
    return HELPERS.filter((h) => !exists(h.where())).map((h) => ({ file: h.file, cannot: h.cannot }));
}

module.exports = { missing, HELPERS };
