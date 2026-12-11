// ModRewind: the history's filter chips: Show All, Mod changes or Updates and
// rollbacks, and Hide plugin moves (on by default: most re-sorting is Vortex or the game, rarely a crash cause).
// The choice is remembered in this browser. Also loaded by the tests (tests/test-history-look.js), so no page globals.
'use strict';

var HistoryFilters = (function () {
  var KEY = 'modrewind-history-filter';
  var SHOWS = ['all', 'mod', 'version'];
  function defaults() { return { show: 'all', hideMoves: true }; }

  function load(storage) {
    var f = defaults();
    try {
      var saved = JSON.parse((storage && storage.getItem(KEY)) || 'null');
      if (saved && SHOWS.indexOf(saved.show) !== -1) f.show = saved.show;
      if (saved && typeof saved.hideMoves === 'boolean') f.hideMoves = saved.hideMoves;
    } catch (e) { /* a broken saved value: the defaults */ }
    return f;
  }

  function save(storage, f) {
    try { if (storage) storage.setItem(KEY, JSON.stringify({ show: f.show, hideMoves: f.hideMoves })); } catch (e) { /* private window */ }
  }

  // cat (lib/timeline.js): 'version' (updates and rollbacks), 'mod' (other changes to a mod), 'move' (plugin moves),
  // 'other' (rules, plugins on or off, profile switches, gaps).
  function rowVisible(row, f) {
    var cat = row.cat || 'other';
    if (f.hideMoves && cat === 'move') return false;
    if (f.show === 'mod') return cat === 'mod' || cat === 'version';
    if (f.show === 'version') return cat === 'version';
    return true;
  }

  // The rows to show: a folded batch keeps only its rows that pass, and goes when none do.
  function apply(rows, f) {
    var out = [];
    (rows || []).forEach(function (r) {
      if (r.type === 'batch') {
        var inner = r.rows.filter(function (x) { return rowVisible(x, f); });
        if (inner.length === r.rows.length) out.push(r);
        else if (inner.length) out.push(Object.assign({}, r, { rows: inner, count: inner.length }));
      } else if (rowVisible(r, f)) {
        out.push(r);
      }
    });
    return out;
  }

  return { KEY: KEY, defaults: defaults, load: load, save: save, rowVisible: rowVisible, apply: apply };
}());

if (typeof module !== 'undefined' && module.exports) module.exports = HistoryFilters;
