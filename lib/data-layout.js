'use strict';
// Which layout the data folder is in: layout.json { layout, app }. A program that knows only an older layout leaves the
// folder alone instead of reading or rewriting it. Raise LAYOUT only when an older ModRewind could no longer read the
// data safely; a change of layout must keep the old files until the new ones are complete.

const { dataPath, writeJsonAtomic, readJson } = require('./data-dir');
const { APP_VERSION } = require('./app-version');

const LAYOUT = 2; // 2: the database
const NEWER_DATA = 'Your history was saved by a newer ModRewind. Install the newer version again.';
const file = () => dataPath('layout.json');

// True when this program may use the data folder, and notes the layout there. False: a newer one wrote it.
function claim() {
    const found = readJson(file(), null);
    const layout = found && Number.isInteger(found.layout) ? found.layout : 0;
    if (layout > LAYOUT) return false;
    if (layout < LAYOUT) writeJsonAtomic(file(), { layout: LAYOUT, app: APP_VERSION });
    return true;
}

module.exports = { LAYOUT, NEWER_DATA, claim };
