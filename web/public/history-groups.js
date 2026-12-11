// ModRewind: the history's groups. A group is one run bar and the changes under it (or "Not played yet" and its changes).
// Works out which groups show and which are open, and the run bar's time words. Pure, so the tests load it too
// (tests/test-history-groups.js); app.js draws what it answers.
//
// The rules (director, 2026-12-03):
//   - Every group folds. The newest two start open ("Not played yet" counts as one when it has changes), the rest
//     closed, and every page load starts from that again (nothing is remembered).
//   - The history starts at the last good run: groups older than the newest Good run hide behind "Show older history".
//     With no good run yet, everything shows.
//   - Find a mod, and a "Show" chip other than All, search all of it: a group with a match shows and opens.
'use strict';

var HistoryGroups = (function () {
  var OPEN_BY_DEFAULT = 2;

  function clock(ms) {
    return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  function dayAndClock(ms, now) {
    var d = new Date(ms);
    var today = new Date(now === undefined ? Date.now() : now);
    var yesterday = new Date(today.getTime()); yesterday.setDate(today.getDate() - 1);
    var same = function (a, b) { return a.toDateString() === b.toDateString(); };
    if (same(d, today)) return 'Today ' + clock(ms);
    if (same(d, yesterday)) return 'Yesterday ' + clock(ms);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ', ' + clock(ms);
  }

  function howLong(ms) {
    var m = Math.round(ms / 60000);
    if (m < 1) return 'less than a minute';
    if (m === 1) return '1 minute';
    if (m < 120) return m + ' minutes';
    return Math.round(m / 60) + ' hours';
  }

  // What the game was doing, as a clue after "crashed" or "froze": "while loading a save", "at the main menu".
  function whereText(doing) {
    if (!doing) return '';
    return doing.indexOf('at ') === 0 ? doing : 'while ' + doing;
  }

  // The words after the run bar's label. Still running: "Playing for 2 minutes". Finished: "Played 18 minutes", and
  // for a crash or a freeze what the game was doing too ("Played 3 minutes · crashed while loading a save").
  // run: { result, start, end, doing }.
  function timeWords(run, now) {
    if (now === undefined) now = Date.now();
    if (run.result === 'running') return 'Playing for ' + howLong(now - run.start);
    var end = run.end || run.start;
    var words = 'Played ' + howLong(end - run.start);
    var where = whereText(run.doing);
    if (run.result === 'crashedClosing') words += ' · crashed while closing';
    else if ((run.result === 'crashed' || run.result === 'markedCrashed') && where) words += ' · crashed ' + where;
    else if (run.result === 'froze' && where) words += ' · froze ' + where;
    return words;
  }

  // The whole line: the date and time in front (when it started for a run that ended well, when it ended for the rest).
  function runLine(run, now) {
    var finishedWell = run.result === 'good' || run.result === 'closed';
    var when = run.result === 'running' || finishedWell ? run.start : (run.end || run.start);
    return dayAndClock(when, now) + ' · ' + timeWords(run, now);
  }

  // A Closed normally run's last save, after "Played N minutes": "Last save: Rowan, level 12, Riverwood, save 4, 10:52 PM".
  // A part the save's header left empty is left out; with no readable header it is just "Last save, 10:52 PM".
  // save: { name, level, location, number, at } (lib/last-save.js). Nothing for a run that made none.
  function saveWords(save) {
    if (!save || !Number.isFinite(save.at)) return '';
    var parts = [];
    if (save.name) parts.push(save.name);
    if (save.level) parts.push('level ' + save.level);
    if (save.location) parts.push(save.location);
    if (save.number) parts.push('save ' + save.number);
    var head = parts.length ? 'Last save: ' : 'Last save, ';
    parts.push(clock(save.at));
    return head + parts.join(', ');
  }

  // A mod added to or taken out of a collection (lib/timeline.js isCollectionRow): Vortex housekeeping, never counted.
  function isCollectionRow(r) {
    return !!r && (r.fold === 'collection' || r.kind === 'addedToCollection' || r.kind === 'removedFromCollection');
  }

  // How many changes a group holds: a folded batch counts each change in it; collection changes don't count.
  function changeCount(rows) {
    var n = 0;
    (rows || []).forEach(function (r) {
      if (r.type === 'batch') n += (r.rows || []).filter(function (x) { return !isCollectionRow(x); }).length;
      else if (!isCollectionRow(r)) n += 1;
    });
    return n;
  }

  function countWords(n) { return n === 1 ? '1 change' : n + ' changes'; }

  // view: /api/state's view. opts:
  //   rowsFor(rows)  the rows to show after the chips and Find (app.js: filterRows(HistoryFilters.apply(...)))
  //   q              what is typed in Find a mod ('' for nothing)
  //   searching      true while Find or a narrowing chip is on (a group with a match then opens)
  //   showOlder      true once "Show older history" was clicked
  //   opened         { group key: true | false } the player's own opens and closes
  // Answers { groups: [{ key, kind: 'pending'|'run'|'undo', run, rows, count, open, older }], olderHidden }:
  // only the groups to draw, newest first, and how many older ones wait behind "Show older history".
  function plan(view, opts) {
    var rowsFor = opts.rowsFor || function (r) { return r || []; };
    var opened = opts.opened || {};
    var all = [];
    var pending = rowsFor(view.pending || []);
    if (pending.length) all.push({ key: 'pending', kind: 'pending', run: null, rows: pending });
    (view.runs || []).forEach(function (run) {
      all.push({ key: run.id, kind: run.type === 'undo' ? 'undo' : 'run', run: run, rows: rowsFor(run.rows || []) });
    });

    var cut = -1;
    if (view.lastGoodRunId) {
      for (var i = 0; i < all.length; i++) if (all[i].kind === 'run' && all[i].key === view.lastGoodRunId) { cut = i; break; }
    }

    var out = [];
    var olderHidden = 0;
    all.forEach(function (g, i) {
      var older = cut !== -1 && i > cut;
      var matched = !!opts.searching && g.rows.length > 0;
      if (opts.q && !g.rows.length) return;                       // Find shows only the groups with a match
      if (older && !opts.showOlder && !matched) { olderHidden++; return; }
      var open = Object.prototype.hasOwnProperty.call(opened, g.key) ? !!opened[g.key] : (matched || i < OPEN_BY_DEFAULT);
      out.push({ key: g.key, kind: g.kind, run: g.run, rows: g.rows, count: changeCount(g.rows), open: open, older: older });
    });
    return { groups: out, olderHidden: olderHidden };
  }

  // A click on a run bar folds or opens its group, unless it landed on one of the bar's own controls.
  function isBarControl(target) {
    return !!(target && target.closest && target.closest('button, a, input, textarea, select, .menu, .morewrap'));
  }

  return {
    OPEN_BY_DEFAULT: OPEN_BY_DEFAULT, clock: clock, dayAndClock: dayAndClock, howLong: howLong, timeWords: timeWords,
    runLine: runLine, saveWords: saveWords, changeCount: changeCount, countWords: countWords, plan: plan, isBarControl: isBarControl,
  };
}());

if (typeof module !== 'undefined' && module.exports) module.exports = HistoryGroups;
