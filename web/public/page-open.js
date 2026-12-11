// One page of ModRewind (lib/page-open.js): this page holds a line open to ModRewind, and when ModRewind is started
// again while it is open, it is this page that reloads instead of a second one opening. A reload never throws away
// something half done: then the page only catches up.
// Uses app.js's helpers (state, poll, query, undoBusy, editingNote, undoPoll, preparing, closeModal) and
// see-why.js's (shownPopup).
'use strict';

(function () {
  var TITLE = document.title;
  var boot = null;      // ModRewind's start this page belongs to
  var stale = false;    // ModRewind has restarted (or been updated) since: reload when nothing is half done
  var feed = null;
  var titleBack = null;

  // A pop-up (an open question, an undo or turn-off, a report), a note or a search being typed, a file being made.
  function halfDone() {
    return !document.getElementById('modal').hidden || !!document.getElementById('whereFile') ||
      !!editingNote || !!undoPoll || undoBusy() || !!query() || preparing > 0;
  }

  function catchUp() {
    failedPolls = 0;
    if (!editingNote) state.version = 0; // a restarted ModRewind counts from the start: ask for everything
    poll();
  }

  function reloadIfStale() {
    if (stale && !halfDone()) location.reload();
  }

  function asked(go) {
    document.title = TITLE;
    // "See why" asked for while only the crash pop-up is up: that is the answer to it.
    var box = document.getElementById('modal');
    if (go && shownPopup && !box.hidden && box.firstChild === shownPopup.node) closeModal();
    if (halfDone()) return catchUp();
    if (go) location.hash = go;
    location.reload();
  }

  function listen() {
    if (feed || !window.EventSource) return;
    feed = new EventSource('/api/page/line');
    feed.addEventListener('hello', function (e) {
      var now = JSON.parse(e.data).boot;
      if (boot && now !== boot) { stale = true; catchUp(); }
      boot = now;
      reloadIfStale();
    });
    // So that ModRewind can tell which browser window is showing this page.
    feed.addEventListener('mark', function (e) {
      document.title = JSON.parse(e.data).title;
      clearTimeout(titleBack);
      titleBack = setTimeout(function () { document.title = TITLE; }, 4000);
    });
    feed.addEventListener('asked', function (e) { asked(JSON.parse(e.data).go); });
  }

  // A page left behind (back and forward keep it alive) is not an open page.
  window.addEventListener('pagehide', function () {
    if (feed) feed.close();
    feed = null;
  });
  window.addEventListener('pageshow', listen);
  setInterval(reloadIfStale, 3000);
  listen();
})();
