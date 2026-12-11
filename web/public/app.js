// ModRewind, Screen 1: the change history. Draws what /api/state sends and asks again every few seconds with the
// version it has (ModPacer's poll, ported), so a new run or a new change shows up without a reload.
// Every name on this page comes from mods and saves, so text is only ever set with textContent, never as HTML.
'use strict';

var POLL_MS = 3000;
var state = { version: 0, view: null };
var openBatches = {};       // batch id -> true when the player opened it
var openGroups = {};        // group key -> true | false: the player's own opens and closes (forgotten on reload)
var searchOpened = {};      // the same while Find or a Show chip is on, cleared when the search changes
var lastSearch = '';
var showOlder = false;      // "Show older history" was clicked
var openMenu = null;       // run id whose ⋯ menu is open
var editingNote = null;     // run id whose note is being edited
var noteDraft = null;       // what has been typed in it, so a redraw never loses it
var serverDown = false;     // ModRewind's own server can't be reached (the first load failed, or 3 polls in a row)
var failedPolls = 0;
var preparing = 0;          // files being made for the player: page-open.js never reloads meanwhile

// ---------------------------------------------------------------- small helpers

function el(tag, attrs) {
  var node = document.createElement(tag);
  if (attrs) {
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') node.textContent = v;
      else if (k === 'class') node.className = v;
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    });
  }
  for (var i = 2; i < arguments.length; i++) {
    var c = arguments[i];
    if (c === null || c === undefined || c === false) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

function api(method, url, body) {
  var opts = { method: method, headers: {} };
  if (method !== 'GET') opts.headers['X-ModRewind'] = '1'; // the server refuses a change without it
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  return fetch(url, opts).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  });
}

// The time words live in history-groups.js (the tests load them there); see-why.js uses these names too.
var clock = HistoryGroups.clock;
function dayAndClock(ms) { return HistoryGroups.dayAndClock(ms); }
var howLong = HistoryGroups.howLong;
function runLine(run) { return HistoryGroups.runLine(run); }


// ---------------------------------------------------------------- open one change in the history (See why's "See and undo")

var focusSeq = null;   // the change to scroll to and highlight once the history shows

// Where a change sits: its batch (a folded group of rows) and the folded row holding it as a step, if any.
function locateSeq(rows, seq) {
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (r.type === 'batch') {
      var inner = locateSeq(r.rows || [], seq);
      if (inner) return { batch: r.id, step: inner.step };
    } else if (r.seq === seq) {
      return {};
    } else if ((r.steps || []).some(function (s) { return s.seq === seq; })) {
      return { step: r.openKey || 'f' + r.seq };
    }
  }
  return null;
}

// Opens the group and the folds around the change (and clears Find and the chips that would hide it), then goes to the
// history; showHistory() scrolls to it. Only reads and moves the view: nothing is undone here.
function openChangeInHistory(seq) {
  var view = state.view;
  if (!view) return;
  var groups = [{ key: 'pending', rows: view.pending || [] }].concat((view.runs || []).map(function (r) { return { key: r.id, rows: r.rows || [], run: r }; }));
  var hit = null;
  var cut = -1;
  groups.forEach(function (g, i) { if (g.run && g.run.id === view.lastGoodRunId) cut = i; });
  groups.forEach(function (g, i) {
    var at = hit ? null : locateSeq(g.rows, seq);
    if (at) { hit = at; hit.group = g.key; hit.older = cut !== -1 && i > cut; }
  });
  if (!hit) return;
  document.getElementById('find').value = '';
  filters.show = 'all';
  filters.hideMoves = false;
  drawFilters();
  openGroups[hit.group] = true;
  searchOpened = {};
  if (hit.older) showOlder = true;
  if (hit.batch) openBatches[hit.batch] = true;
  if (hit.step) openSteps[hit.step] = true;
  focusSeq = seq;
  draw();
  if (location.hash) location.hash = ''; else showFocusedChange();
}

function showFocusedChange() {
  if (focusSeq === null) return;
  var seq = focusSeq;
  focusSeq = null;
  var row = document.querySelector('[data-seq="' + seq + '"]');
  if (!row) return;
  row.classList.add('focused');
  row.scrollIntoView({ block: 'center' });
  setTimeout(function () { row.classList.remove('focused'); }, 4000);
}

// ---------------------------------------------------------------- find a mod

function query() { return document.getElementById('find').value.trim().toLowerCase(); }

function rowMatches(row, q) {
  if (!q) return true;
  return (String(row.name || '') + ' ' + String(row.detail || '') + ' ' + String(row.plugin || '')).toLowerCase().indexOf(q) !== -1;
}

// The rows to show for this search: a batch with a match opens and shows only its matching rows.
function filterRows(rows, q) {
  if (!q) return rows;
  var out = [];
  rows.forEach(function (r) {
    if (r.type === 'batch') {
      var inner = r.rows.filter(function (x) { return rowMatches(x, q); });
      if (inner.length) out.push(Object.assign({}, r, { rows: inner, forceOpen: true }));
    } else if (r.fold === 'collection') {
      // "Collection changed": the mods in it that match, shown open.
      var mods = r.steps.filter(function (x) { return rowMatches(x, q); });
      if (mods.length) out.push(Object.assign({}, r, { steps: mods, forceOpen: true, detail: mods.length === 1 ? '1 mod' : mods.length + ' mods' }));
    } else if (rowMatches(r, q)) {
      out.push(r);
    }
  });
  return out;
}

// ---------------------------------------------------------------- drawing

// A row's Undo: quiet until the row is hovered or focused (style.css .undo); "Undo to last good run" stays bright.
function undoButton(ask) {
  return el('button', { class: 'undo', type: 'button', disabled: undoBusy() ? true : null,
    onclick: function (e) { e.preventDefault(); e.stopPropagation(); askPlan(ask); } }, 'Undo');
}

// ---------------------------------------------------------------- the undo (Screens 2, 2b and 3)

var undoPoll = null;   // the timer following a running undo
var undoGen = 0;       // moves when the player closes a lost undo's pop-up, so its answers stop counting
var undoTitle = 'Undoing…';
var undoLost = null;   // closes the pop-up shown when ModRewind stops answering mid-undo, or null
var modalOpener = null; // what had the keyboard before the pop-up opened
var shownPlan = null;  // the plan the confirm shows

function undoBusy() { return !!(state.view && state.view.undo && state.view.undo.running); }

// Before a pop-up is drawn: remember where the keyboard was, to give it back when the pop-up closes.
function rememberFocus(box) { if (box.hidden) modalOpener = document.activeElement; }

function closeModal() {
  var box = document.getElementById('modal');
  var wasOpen = !box.hidden;
  box.hidden = true;
  box.textContent = '';
  if (wasOpen && modalOpener && modalOpener !== document.body && document.contains(modalOpener)) modalOpener.focus({ preventScroll: true });
}

// Tab stays inside the open pop-up.
function trapTab(e) {
  var box = document.getElementById('modal');
  if (e.key !== 'Tab' || box.hidden) return;
  var all = Array.prototype.filter.call(box.querySelectorAll('button, a[href], input, select, summary, [tabindex]'), function (n) {
    return !n.disabled && n.getClientRects().length > 0;
  });
  if (!all.length) { e.preventDefault(); return; }
  var i = all.indexOf(document.activeElement);
  var to = e.shiftKey ? (i <= 0 ? all.length - 1 : -1) : (i === -1 || i === all.length - 1 ? 0 : -1);
  if (to !== -1) { e.preventDefault(); all[to].focus(); }
}

// One pop-up at a time. parts: the nodes inside; buttons: [{ label, primary, onclick }].
function showModal(title, parts, buttons) {
  var box = document.getElementById('modal');
  rememberFocus(box);
  box.textContent = '';
  var modal = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, el('h3', { text: title }));
  parts.forEach(function (p) { if (p) modal.appendChild(p); });
  var foot = el('div', { class: 'foot' });
  buttons.forEach(function (b) {
    foot.appendChild(el('button', { class: 'btn' + (b.primary ? ' p' : ''), type: 'button', onclick: b.onclick }, b.label));
  });
  if (buttons.length) modal.appendChild(foot);
  box.appendChild(el('div', { class: 'overlay' }, modal));
  box.hidden = false;
  var first = foot.querySelector('.btn.p') || foot.querySelector('.btn');
  if (first) first.focus();
  else if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); // never a button behind
}

function sentence(text) { return el('p', { class: 'sub', text: text }); }
function plainLine(text) { return el('p', { class: 'plain', text: text }); }
// Only a web address becomes a link or opens a tab.
function webLink(url) { return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null; }
function nexusLink(link) {
  if (!webLink(link)) return null;
  return el('p', { class: 'sub' }, el('a', { href: link, target: '_blank', rel: 'noopener noreferrer', text: 'Open its Nexus page' }));
}
function lineList(lines) {
  var ul = el('ul', { class: 'mlist' });
  lines.forEach(function (l) { ul.appendChild(el('li', { text: l.name + ' — ' + l.action })); });
  return ul;
}
function lowerFirst(t) { return t.charAt(0).toLowerCase() + t.slice(1); }

function sayProblem(title, line) {
  showModal(title, [sentence(line)], [{ label: 'OK', primary: true, onclick: closeModal }]);
}

function askPlan(ask) {
  if (undoBusy()) return;
  api('POST', '/api/undo/plan', ask).then(function (r) {
    if (r.plan) return confirmPlan(r.plan);
    if (r.nothing) return sayProblem('Nothing to undo', r.nothing);
    sayProblem("Can't undo this", r.error || "ModRewind couldn't work out this undo.");
  }).catch(function () { sayProblem("Can't undo this", "ModRewind couldn't work out this undo. Try again."); });
}

// Screen 2: the confirm.
function confirmPlan(plan) {
  shownPlan = plan;
  var sub = plan.sub.replace('{time}', plan.time ? lowerFirst(dayAndClock(plan.time)) : '');
  var parts = [sentence(sub)];
  (plan.later || []).forEach(function (l) {
    parts.push(el('p', { class: 'warn', text: '⚠️ ' + l.name + ' was changed again later (' + lowerFirst(dayAndClock(Date.parse(l.time))) + '). Undoing this undoes that too.' }));
  });
  // The serious register: a write into another program's folder is named (security review S3).
  if (plan.mayDownload) {
    parts.push(el('p', { class: 'warn' }, '⚠️ ModRewind may download missing older versions from Nexus into Vortex\'s downloads folder' + (plan.downloadFolder ? ' (' : '.'),
      plan.downloadFolder ? el('code', { text: plan.downloadFolder }) : null, plan.downloadFolder ? ').' : null));
  }
  parts.push(lineList(plan.lines));
  showModal(plan.title, parts, [
    { label: 'Cancel', onclick: closeModal },
    { label: plan.button, primary: true, onclick: function () { startUndo(function () { return api('POST', '/api/undo/start', { planId: plan.id }); }); } },
  ]);
}

var BLOCKED_TITLES = {
  skyrim: 'Close Skyrim first',
  'vortex-closed': 'Open Vortex first',
  'vortex-busy': 'Vortex is busy',
  'bridge-old': 'Update the Vortex Bridge',
  'other-game': 'Switch Vortex to Skyrim',
};

// Starts (or finishes) an undo. send: a function making the request, so Try again sends it again.
function startUndo(send) {
  send().then(function (r) {
    if (r.view) apply(r);
    if (r.blocked) {
      var buttons = [
        { label: 'Cancel', onclick: closeModal },
        { label: 'Try again', primary: true, onclick: function () { startUndo(send); } },
      ];
      var checks = (state.view && state.view.checks) || {};
      if (r.blocked.kind === 'bridge-old' && checks.bridgeZip) {
        buttons.splice(1, 0, { label: 'How to update', onclick: function () { openBridgeSteps('old', checks, r.blocked.requires); } });
      }
      return showModal(BLOCKED_TITLES[r.blocked.kind] || "Can't undo yet", [sentence(r.blocked.line)], buttons);
    }
    if (r.busy) return sayProblem('Already undoing', 'Another undo is running. Wait for it to finish.');
    if (r.error) return sayProblem("Can't undo this", r.error);
    if (r.started) followUndo();
  }).catch(function () { sayProblem("Can't undo this", "ModRewind couldn't start the undo. Try again."); });
}

function progressText(run) {
  if (run.phase === 'fetching') return 'Getting the files the undo needs' + (run.total ? ' (' + run.index + ' of ' + run.total + ')' : '') + (run.text ? ': ' + run.text : '');
  if (run.phase === 'deploying') return 'Deploying in Vortex… This can take a while.';
  return (run.text || 'Working') + ' (' + run.index + ' of ' + run.total + ')';
}

function showProgress(run) {
  undoTitle = 'Undoing ' + (run.total === 1 ? '1 change' : run.total + ' changes') + '…';
  showModal(undoTitle, [
    plainLine(progressText(run)),
    sentence("Keep Vortex open until it's done."),
  ], []);
}

// Follows a running undo until it ends, then shows how it ended.
function followUndo() {
  if (undoPoll) return;
  var gen = undoGen;
  var misses = 0;
  var tick = function () {
    api('GET', '/api/undo/status').then(function (st) {
      if (gen !== undoGen) return;
      misses = 0;
      undoLost = null;
      if (st.running) { showProgress(st.running); undoPoll = setTimeout(tick, 1000); return; }
      undoPoll = null;
      var last = st.last;
      api('GET', '/api/state').then(function (d) {
        apply(d);
        showUndoOnWhy(last);
      }).catch(function () { /* the next poll */ });
      if (last && last.state === 'abandoned') {
        // Screen 2b: stopped before any change.
        return showModal('Undo stopped', [sentence(last.line || 'The undo stopped.'), plainLine('No changes were undone.'), nexusLink(last.link)],
          [{ label: 'OK', primary: true, onclick: closeModal }]);
      }
      closeModal();
    }).catch(function () {
      if (gen !== undoGen) return;
      if (++misses === 3) showUndoLost();
      undoPoll = setTimeout(tick, 2000);
    });
  };
  undoPoll = setTimeout(tick, 0); // set at once, so a second call never starts a second loop
}

// An undo ended while See why was open: redraw it (its Undo button and what it lists have changed). A part-done undo
// shows in the history's own header; See why has none, so it opens What's left.
function showUndoOnWhy(last) {
  if (typeof whyShown === 'undefined' || !whyShown) return;
  refreshWhy(true).catch(function () { /* the page stays as it was */ });
  var left = last && ((state.view && state.view.runs) || []).filter(function (r) { return r.type === 'undo' && r.id === last.id && r.canFinish; })[0];
  if (left && document.getElementById('modal').hidden) showLeft(left);
}

// ModRewind stopped answering mid-undo: say so and let the player close the pop-up. It is still followed meanwhile.
function showUndoLost() {
  serverDown = true;
  state.version = 0; // a restarted ModRewind counts from the start again: ask for the whole view
  drawChecks(state.view);
  undoLost = function () {
    undoGen++;
    clearTimeout(undoPoll);
    undoPoll = null;
    undoLost = null;
    closeModal();
  };
  showModal(undoTitle, [warnLine(warnings((state.view && state.view.checks) || {})[0], false)],
    [{ label: 'Close', primary: true, onclick: undoLost }]);
}

// What a stopped undo did not do yet, from its journal.
function showLeft(u) {
  var parts = [];
  if (u.reason) parts.push(sentence(u.reason));
  parts.push(plainLine(u.done + ' of ' + u.total + ' changes undone. Still to do:'));
  parts.push(lineList(u.left || []));
  if (u.link) parts.push(nexusLink(u.link));
  showModal("What's left", parts, [
    { label: 'Close', onclick: closeModal },
    { label: 'Finish the undo', primary: true, onclick: function () { finishUndo(u); } },
  ]);
}

function finishUndo(u) {
  startUndo(function () { return api('POST', '/api/undo/finish', { id: u.id }); });
}

// Screen 3: an undo's own header in the history.
function undoHeader(u) {
  var right = el('span', { class: 'right' });
  if (u.canFinish) {
    right.appendChild(el('button', { class: 'btn s', type: 'button', onclick: function () { showLeft(u); } }, "See what's left"));
    right.appendChild(el('button', { class: 'btn s', type: 'button', disabled: undoBusy() ? true : null, onclick: function () { finishUndo(u); } }, 'Finish the undo'));
  }
  var head = el('div', { class: 'run', 'data-undo': u.id, 'data-group': u.id },
    el('span', { class: 'dot ' + u.dot }),
    el('b', { text: u.label }),
    el('span', { class: 'muted', text: dayAndClock(u.time) + ' · ' + u.line }),
    right);
  if (u.reason) head.appendChild(el('p', { class: 'reasonline', text: u.reason }));
  return head;
}

// The kind's pill: a grey pill with a coloured dot and the word (Option B); no dot for quiet kinds.
function whatPill(r) {
  return el('span', { class: 'what' }, r.dot ? el('span', { class: 'dot ' + r.dot }) : null, r.what);
}

// A crash's mark (Strong, Likely, Possible) with its dot: the same words See why uses.
var MARK_DOTS = { Strong: 'r', Likely: 'a', Possible: 'n' };
function markPillSmall(mark) {
  return el('span', { class: 'mk' }, el('span', { class: 'dot ' + (MARK_DOTS[mark] || 'n') }), mark);
}

// The version chip: old struck through → new; only one side when that's all there is.
function versionChip(v) {
  if (!v) return null;
  if (v.from && v.to) return el('span', { class: 'ver' }, el('s', { text: v.from }), ' → ', el('b', { text: v.to }));
  if (v.from) return el('span', { class: 'ver' }, el('s', { text: v.from }));
  return el('span', { class: 'ver', text: v.to });
}

function detailCell(r) {
  // See why's Turn off: its mods, and a quiet note of the crash it came from.
  if (r.fold === 'turnOff' && r.fromCrash) return el('span', { class: 'detail', text: r.detail + ' · from the ' + clock(Date.parse(r.fromCrash) || r.fromCrash) + ' crash' });
  if (!r.ver) return el('span', { class: 'detail', text: r.detail });
  return el('span', { class: 'detail' }, versionChip(r.ver), r.turnedOn ? ' · enabled' : null);
}

var openSteps = {}; // folded row (its newest step's number) -> true when the player opened its steps
var searchSteps = {}; // rows a search opens by itself -> false when the player closed one; cleared with the search

function changeRow(r, opts) {
  var folded = r.steps && r.steps.length;
  var collection = r.fold === 'collection'; // "Collection changed": each mod inside keeps its own Undo
  var key = folded ? (r.openKey || 'f' + r.seq) : null;
  var forced = !!(r.forceOpen || (opts && opts.forceOpen));
  var open = folded && (forced ? searchSteps[key] !== false : !!openSteps[key]);
  var name = el('span', { class: 'name' }, r.name);
  var node; // what this call returns
  if (r.crashMark) name.appendChild(markPillSmall(r.crashMark));
  if (folded) {
    var label = collection ? (open ? '▾ Hide' : '▸ Show all')
      : r.type === 'sorted' ? (open ? '▾ hide' : '▸ show') : (open ? '▾ ' : '▸ ') + r.steps.length + ' steps';
    name.appendChild(el('button', { class: 'steps', type: 'button', 'aria-expanded': open ? 'true' : 'false',
      onclick: function (e) {
        e.stopPropagation();
        (forced ? searchSteps : openSteps)[key] = !open;
        // See why's list is not drawn by draw() (that redraws the hidden history): swap this row where it is.
        if (!node.closest('#why')) { draw(); return; }
        var next = changeRow(r, opts);
        node.replaceWith(next);
        next.querySelector('button.steps').focus();
      } }, label));
  }
  var ask = folded ? { seqs: r.seqs } : { seq: r.seq };
  var cls = 'hrow' + (r.type === 'sorted' || r.kind === 'loadOrderMoved' ? ' quiet' : '') + (r.tint ? ' tint-' + r.tint : '');
  var row = el('div', { class: cls, 'data-seq': r.seq },
    el('span', { class: 'time', title: new Date(r.time).toLocaleString(), text: clock(Date.parse(r.time)) }),
    whatPill(r),
    name,
    detailCell(r),
    r.undoable && !(opts && opts.noUndo) ? undoButton(ask) : el('span'));
  if (!open) { node = row; return node; }
  // The raw steps, as Vortex recorded them: undone together through the folded row's Undo.
  var inner = el('div', { class: 'inner steplist' });
  r.steps.forEach(function (s) { inner.appendChild(changeRow(s, { noUndo: !collection })); });
  node = el('div', { class: 'fold' }, row, inner);
  return node;
}

function batchRow(b) {
  var details = el('details', { class: 'hrow', open: b.forceOpen || openBatches[b.id] ? true : null });
  details.addEventListener('toggle', function () { if (!b.forceOpen) openBatches[b.id] = details.open; });
  // Rules folded together (lib/timeline.js foldRules) undo by their numbers: most have no batch id.
  var btn = b.undoable ? undoButton(b.seqs ? { seqs: b.seqs } : { batch: b.id }) : el('span');
  details.appendChild(el('summary', null,
    el('span', { class: 'time', text: clock(Date.parse(b.time)) }),
    el('span', { class: 'what', text: b.what }),
    el('span', { class: 'name' }, el('b', { text: b.countText || (b.count + ' changes') }), ' ',
      el('span', { class: 'detail' }, b.label ? b.label + ' · ' : '', el('span', { class: 'show', text: details.open ? 'Show less' : 'Show all' }))),
    btn));
  var inner = el('div', { class: 'inner' });
  b.rows.forEach(function (r) { inner.appendChild(changeRow(r)); });
  details.appendChild(inner);
  details.addEventListener('toggle', function () {
    var show = details.querySelector('summary .show');
    if (show) show.textContent = details.open ? 'Show less' : 'Show all';
  });
  return details;
}

// A run's stutters (lib/stutters.js): one row in the batch row's look, opened to one line per stutter with the
// programs that were busiest then. Program names are file names, so they sit in code formatting.
var openStutters = {}; // run id -> true when the player opened its stutters
// "Alienware Command Center (AWCC.UCSubAgent.exe)", or the file alone when its application isn't known.
function programName(name, app) {
  var file = el('code', { text: name });
  return app ? [app + ' (', file, ')'] : [file];
}
function programList(busy) {
  var out = [];
  busy.forEach(function (p, i) {
    if (i) out.push(', ');
    out.push.apply(out, programName(p.name, p.app).concat(' ' + Math.round(p.pct) + '%'));
  });
  return out;
}
function stutterRow(run) {
  var s = run.stutters;
  var details = el('details', { class: 'hrow', open: openStutters[run.id] ? true : null });
  details.addEventListener('toggle', function () {
    openStutters[run.id] = details.open;
    var show = details.querySelector('summary .show');
    if (show) show.textContent = details.open ? 'Show less' : 'Show all';
  });
  var detail = el.apply(null, ['span', { class: 'detail' }]
    .concat(s.often ? ['Often busy: '].concat(programName(s.often, s.oftenApp), ' · ') : [])
    .concat([el('span', { class: 'show', text: details.open ? 'Show less' : 'Show all' })]));
  details.appendChild(el('summary', null,
    el('span', { class: 'time', text: clock(s.lines[0].at) }),
    el('span', { class: 'what', text: 'Stutters' }),
    el('span', { class: 'name' }, el('b', { text: s.label }), ' ', detail),
    el('span')));
  var inner = el('div', { class: 'inner' });
  s.lines.forEach(function (l) {
    // Time · length · what was busy (in the wide column, so three program names fit on one line).
    var words = (l.also ? ['+' + l.also + ' more close by'] : [])
      .concat(l.also && l.busy && l.busy.length ? [' · '] : [])
      .concat(l.busy && l.busy.length ? ['busy: '].concat(programList(l.busy)) : []);
    inner.appendChild(el('div', { class: 'hrow' },
      el('span', { class: 'time', title: new Date(l.at).toLocaleString(), text: clock(l.at) }),
      el('b', { class: 'len', text: (Math.round(l.ms / 100) / 10).toFixed(1) + ' s' }),
      el.apply(null, ['span', { class: 'detail' }].concat(words)),
      el('span'),
      el('span')));
  });
  details.appendChild(inner);
  return details;
}

function rowsInto(box, rows) {
  rows.forEach(function (r) { box.appendChild(r.type === 'batch' ? batchRow(r) : changeRow(r)); });
}

function setMark(run, mark) {
  openMenu = null;
  api('POST', '/api/runs/' + encodeURIComponent(run.id) + '/mark', { mark: mark }).then(apply).catch(function () { draw(); });
}

function saveNote(run, text) {
  editingNote = null;
  noteDraft = null;
  api('POST', '/api/runs/' + encodeURIComponent(run.id) + '/note', { note: text || null }).then(apply).catch(function () { draw(); });
}

function runMenu(run) {
  var menu = el('div', { class: 'menu', role: 'menu' });
  var item = function (label, fn) { menu.appendChild(el('button', { type: 'button', role: 'menuitem', onclick: fn }, label)); };
  if (run.mark !== 'good') item('Mark as good', function () { setMark(run, 'good'); });
  if (run.mark !== 'problem') item('Mark as a problem run', function () { setMark(run, 'problem'); });
  if (run.mark) item('Clear my mark', function () { setMark(run, null); });
  item(run.note ? 'Change the note' : 'Add a note', function () { openMenu = null; editingNote = run.id; noteDraft = null; draw(); });
  return menu;
}

function noteEditor(run) {
  var input = el('input', { type: 'text', maxlength: '500', 'aria-label': 'Note', value: noteDraft !== null ? noteDraft : run.note || '' });
  input.addEventListener('input', function () { noteDraft = input.value; });
  var cancel = function () { editingNote = null; noteDraft = null; draw(); };
  var done = function () { saveNote(run, input.value); };
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') done();
    if (e.key === 'Escape') cancel();
  });
  setTimeout(function () { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }, 0);
  return el('div', { class: 'noteedit' }, input,
    el('button', { class: 'btn s', type: 'button', onclick: done }, 'Save'),
    el('button', { class: 'btn s', type: 'button', onclick: cancel }, 'Cancel'));
}

// The last save a Closed normally run made, on the bar's own line: its words, then a small hover icon whose hover is the
// save's file name. Nothing (not even a gap) when the run made none or is not a Closed normally.
function runSave(run) {
  var words = run.result === 'closed' ? HistoryGroups.saveWords(run.lastSave) : '';
  if (!words) return document.createDocumentFragment();
  return el('span', { class: 'savebit' },
    el('span', { class: 'muted savetext', title: words, text: words }),
    el('span', { class: 'muted saveinfo', tabindex: '0', title: run.lastSave.file, 'aria-label': 'Save file: ' + run.lastSave.file }, 'ⓘ'));
}

function runHeader(run) {
  var right = el('span', { class: 'right' });
  if (run.note) right.appendChild(el('span', { class: 'note', text: '✎ “' + run.note + '”' }));
  // A run ModRewind couldn't tell: say how it went right here (⋯ keeps the override for the runs it marked itself).
  if (run.result === 'unknown') {
    right.appendChild(el('button', { class: 'tag', type: 'button', onclick: function (e) { e.stopPropagation(); setMark(run, 'good'); } }, 'Good'));
    right.appendChild(el('button', { class: 'tag', type: 'button', onclick: function (e) { e.stopPropagation(); setMark(run, 'crashed'); } }, 'Crashed'));
  }
  if (run.crashLine && run.crashLine.kind === 'unreadable') right.appendChild(el('button', { class: 'btn s', type: 'button', onclick: function () { openReport(run.id); } }, 'Open report'));
  if (run.seeWhy) right.appendChild(el('button', { class: 'btn s', type: 'button', onclick: function () { openWhy(run.id); } }, 'See why →'));
  right.appendChild(el('button', {
    class: 'btn s', type: 'button', title: 'Run options', 'aria-label': 'Run options', 'aria-haspopup': 'menu',
    onclick: function (e) { e.stopPropagation(); openMenu = openMenu === run.id ? null : run.id; draw(); },
  }, '⋯'));
  var head = el('div', { class: 'run', 'data-run': run.id, 'data-group': run.id },
    el('span', { class: 'dot ' + run.dot }),
    el('b', { text: run.label }),
    el('span', { class: 'muted', text: runLine(run) }),
    runSave(run),
    right);
  if (openMenu === run.id) head.appendChild(runMenu(run));
  return head;
}

// The crash's suspects under a Crashed or Froze run (mockup Part 3), in the same columns as the change rows below it:
// the crash's time, then one row per lead (its mark, the mod, "Changed since your last good run"), the source on the
// first row's right and "+N more" on the last row's right. The box always takes the height of the most leads a crash
// can show (lib/crash-line.js SHOW), empty while the evidence is read and under the newest run, so the history never
// jumps when a result arrives (principle 19).
// The "Looks like" row: the kind of crash, its first named file, and in amber only the count of rule changes on it.
function lookLikeRow(t) {
  var row = el('div', { class: 'crow looks' });
  var text = el('span', { class: 'lk' });
  if (t.unknown) {
    text.textContent = 'Crash type not recognised';
    text.classList.add('muted');
  } else {
    text.appendChild(document.createTextNode('Looks like: '));
    text.appendChild(el('code', { text: t.technical }));
    text.appendChild(document.createTextNode(', ' + t.short));
    if (t.file) {
      text.appendChild(document.createTextNode(', in '));
      text.appendChild(el('code', { text: t.file }));
      if (t.moreFiles) text.appendChild(document.createTextNode(' and ' + t.moreFiles + ' more'));
    }
    if (t.ruleChanges) text.appendChild(el('span', { class: 'lkwarn', text: ' · ' + t.ruleChanges + ' rule ' + (t.ruleChanges === 1 ? 'change' : 'changes') + ' on that file before this run' }));
  }
  row.title = text.textContent;
  row.appendChild(el('span'));
  row.appendChild(text);
  return row;
}

function crashLineRow(run) {
  var c = run.crashLine;
  var line = el('div', { class: 'crashline' });
  if (c && c.rows) line.style.height = (c.rows * 30) + 'px'; // exactly the rows it shows (or will most likely show)
  if (!c || c.kind === 'reserve' || c.kind === 'pending') { line.setAttribute('aria-hidden', 'true'); return line; }
  var when = run.end || run.start;
  var time = function (first) {
    return first && when ? el('span', { class: 'time', title: new Date(when).toLocaleString(), text: clock(new Date(when).getTime()) }) : el('span');
  };
  var add = function (row) { row.title = row.textContent; line.appendChild(row); };
  var source = c.source ? el('span', { class: 'src', text: c.source + (c.matchedByTime ? ' · matched by time' : '') }) : el('span');
  if (c.kind === 'freeze') {
    add(el('div', { class: 'crow says' }, time(true), el('span', { class: 'muted', text: 'The game stopped responding and was closed. No crash report, so no lead: check the changes below.' })));
    return line;
  }
  if (c.kind === 'unreadable') {
    var found = c.logger ? 'Crash report found (' + c.logger + "), but ModRewind can't read this kind yet" : "Crash report found, but ModRewind can't read this kind yet";
    add(el('div', { class: 'crow says' }, time(true), el('span', { class: 'muted', text: found + ' · matched by time' })));
    return line;
  }
  var leads = c.leads || [];
  if (!leads.length) {
    add(el('div', { class: 'crow says' }, time(true), el('span', { class: 'muted', text: 'Nothing in the crash records points at a mod.' }), source));
    if (c.type) add(lookLikeRow(c.type));
    return line;
  }
  leads.forEach(function (l, i) {
    var last = i === leads.length - 1;
    var right = i === 0 ? source : el('span');
    // "+N more" on the last row's right (on the first row's, next to the source, when there is only one row).
    if (last && c.more) {
      var more = run.seeWhy
        ? el('button', { class: 'morelink', type: 'button', onclick: function () { openWhy(run.id); } }, '+' + c.more + ' more')
        : el('span', { class: 'muted', text: '+' + c.more + ' more' });
      right = i === 0 && c.source ? el('span', { class: 'right' }, more, source) : el('span', { class: 'right' }, more);
    }
    add(el('div', { class: 'crow' },
      time(i === 0),
      markPillSmall(l.mark),
      el('b', { class: 'lead', text: l.name }),
      l.changed ? el('span', { class: 'detail' }, el('span', { class: 'chg', text: 'Changed since your last good run' })) : el('span'),
      right));
  });
  if (c.type) add(lookLikeRow(c.type));
  return line;
}

// Open report: the raw crash report, as it is, inside the app (see-why.js's panel).
function openReport(runId) {
  var pre = el('pre', { class: 'report', text: 'Loading…' });
  showPanel('Crash report', [pre]);
  api('GET', '/api/crashes/' + encodeURIComponent(runId) + '/crash-report').then(function (r) { pre.textContent = r.text; })
    .catch(function () { pre.textContent = "ModRewind couldn't read the crash report."; });
}

// ---------------------------------------------------------------- the filter chips

var filters = HistoryFilters.load(window.localStorage);

function drawFilters() {
  Array.prototype.forEach.call(document.querySelectorAll('#filters .chip'), function (b) {
    var on = b.getAttribute('data-show') ? b.getAttribute('data-show') === filters.show : filters.hideMoves;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

// The missing masters show on the "Not played yet" bar; on this line only while that bar isn't on the page.
function masterWarnings(c) {
  return (c.masters || []).map(function (m) {
    var parts = [m.name + '. ' + m.detail];
    m.files.slice().sort(function (a, b) { return b.length - a.length; }).forEach(function (f) {
      parts = [].concat.apply([], parts.map(function (p) {
        if (typeof p !== 'string') return [p];
        var out = [];
        p.split(f).forEach(function (bit, i) { if (i) out.push({ code: f }); if (bit) out.push(bit); });
        return out;
      }));
    });
    return { parts: parts };
  });
}

function drawChecks(view) {
  // One reserved line: the most important warning, its button at the end,
  // and a "+N" pill whose hover or focus lists them all, each with its own button. Nothing wrong: the line stays empty.
  var box = document.getElementById('checks');
  box.textContent = '';
  if (typeof showWhyDown === 'function') showWhyDown(); // See why hides this line: it has its own place for "can't reach"
  var checks = (view && view.checks) || {};
  var list = warnings(checks);
  if (!document.querySelector('.run[data-group="pending"]')) list = masterWarnings(checks).concat(list);
  if (list.length) box.appendChild(warnRow(list));
}

// One warning line, and a "+N" pill whose hover or focus lists them all.
function warnRow(list) {
  var row = el('div', { class: 'warnrow' }, warnLine(list[0], true));
  if (list.length > 1) {
    var all = list.map(warnText).join('\n');
    // The list opens to the right of its pill; near the window's edge it moves left to stay in sight.
    var fit = function (e) {
      var wrap = e.currentTarget;
      var pop = wrap.lastChild;
      pop.style.left = '0px';
      var over = pop.getBoundingClientRect().right - (document.documentElement.clientWidth - 8);
      if (over > 0) pop.style.left = -Math.min(over, wrap.getBoundingClientRect().left - 8) + 'px';
    };
    row.appendChild(el('span', { class: 'morewrap', onmouseenter: fit, onfocusin: fit },
      el('span', { class: 'what more', tabindex: '0', title: all, 'aria-label': all }, '+' + (list.length - 1)),
      el('div', { class: 'warnpop' }, el.apply(null, ['div', { class: 'warnlist' }].concat(list.map(function (w) { return warnLine(w, false); }))))));
  }
  return row;
}

// The first-opening checklist: its own card while there are
// no game runs. Built again only when it would differ, so a redraw never takes the button from under the player.
function drawFirstSteps(view) {
  var box = document.getElementById('firstSteps');
  var c = (view && view.checks) || {};
  var want = !c.noRuns ? '' : c.pluginZip ? 'zip' : 'no-zip';
  box.hidden = !want;
  if (box.drawn === want) return;
  box.drawn = want;
  box.textContent = '';
  if (!want) return;
  box.appendChild(el('h2', { class: 'whyh', text: "Two steps and you're set" }));
  box.appendChild(el('ol', { class: 'firststeps' },
    el('li', null, el('b', { text: 'Install the game mod.' }), " Without it, ModRewind can't see your game.",
      want === 'zip' ? ' Drop the file into Vortex, then deploy.' : null,
      want === 'zip' ? showButton('Show the plugin', '/api/game-plugin/show', 'showPlugin') : null),
    el('li', null, el('b', { text: 'Play Skyrim once.' }), ' Your first game shows up here.')));
}

// The warnings, most important first: ModRewind itself, then the Bridge (not answering, too old, a newer one ready).
// parts: strings and { code } pieces; button: makes the line's button (a fresh one per place).
function warnings(c) {
  var w = [];
  if (serverDown && c.tray) w.push({ parts: ["Can't reach ModRewind. Open it from its icon in the tray."] });
  else if (serverDown) w.push({ parts: ["Can't reach ModRewind. Open it again from the Start menu."] });
  if (c.repaired) {
    w.push({ parts: [c.repaired.at
      ? 'Your history was damaged. Restored from ' + new Date(c.repaired.at).toLocaleString() + '.'
      : "History was damaged and couldn't be restored. Started a new one."] });
  }
  if (c.diaryElsewhere) w.push({ parts: ["The game plugin couldn't write to ModRewind's folder, so it's writing to ", { code: 'Documents' }, '.'] });
  (c.missingHelpers || []).forEach(function (h) {
    w.push({ parts: ["Part of ModRewind is missing, so it can't " + h.cannot + '. Your antivirus may have removed ', { code: h.file }, '.'] });
  });
  var how = function (label, kind) {
    return c.bridgeZip ? function () { return el('button', { class: 'btn s', type: 'button', 'data-zip': 'bridgeSteps', onclick: function () { openBridgeSteps(kind, c); } }, label); } : null;
  };
  if ((c.bridge === 'down' || c.bridge === 'busy') && c.bridgeNew) w.push({ parts: ["ModRewind hasn't heard from Vortex Bridge yet."], button: how('How to install', 'install') });
  else if (c.bridge === 'down' || c.bridge === 'busy') w.push({ parts: ["Vortex Bridge isn't answering. Open Vortex to bring in your latest mod changes."] });
  if (c.bridge === 'old' || c.bridge === 'no-history') w.push({ parts: ['Your Vortex Bridge is too old to keep a change history. Update it to ' + c.minBridgeVersion + ' or newer.'], button: how('How to update', 'old') });
  else if (c.bridgeUpdate) w.push({ parts: ['A newer Vortex Bridge is ready.'], button: how('How to update', 'newer') });
  return w;
}

// The Bridge's install or update steps (index.html's two templates). kind: 'install'; 'old' (too old for the job:
// requires says which version); 'newer' (an older one than we ship).
function openBridgeSteps(kind, c, requires) {
  var tpl = document.getElementById(kind === 'install' ? 'bridgeInstallTpl' : 'bridgeUpdateTpl');
  var body = el('div', { class: 'bridgesteps' });
  body.appendChild(tpl.content.cloneNode(true));
  if (kind !== 'install') {
    var versions = body.querySelector('.bridge-versions');
    var running = c.bridgeVersion;
    var wanted = kind === 'old' ? requires || c.minBridgeVersion : c.bridgeUpdate;
    if (running && wanted) {
      versions.appendChild(document.createTextNode('Vortex has Vortex Bridge '));
      versions.appendChild(el('code', { text: 'v' + running }));
      versions.appendChild(document.createTextNode(kind === 'old' ? ', but ModRewind needs ' : '; ModRewind includes '));
      versions.appendChild(el('code', { text: 'v' + wanted }));
      versions.appendChild(document.createTextNode(kind === 'old' ? ' or newer.' : '.'));
    } else versions.remove();
    // Only true when it is too old for the change history itself.
    if (kind !== 'old' || requires) body.querySelector('.bridge-until').remove();
    if (c.bridgeZipInPlugins) {
      var where = body.querySelector('.bridge-zip-where');
      where.textContent = '';
      where.appendChild(document.createTextNode('the '));
      where.appendChild(el('code', { text: 'plugins' }));
      where.appendChild(document.createTextNode(' folder inside your ModRewind folder'));
    }
  }
  showModal(kind === 'install' ? 'Install Vortex Bridge' : 'Update Vortex Bridge', [body], [{ label: 'Close', onclick: closeModal }]);
  var foot = document.querySelector('#modal .foot');
  var show = showButton('Show the Bridge', '/api/bridge-zip/show', 'showBridge');
  show.className = 'btn p';
  foot.appendChild(show);
  show.focus();
}

function warnText(w) {
  return w.parts.map(function (p) { return typeof p === 'string' ? p : p.code; }).join('');
}

// One warning: ⚠️ and its words (one line with an ellipsis in the reserved line, the whole text on hover), then its button.
function warnLine(w, oneLine) {
  var words = el.apply(null, ['span', { class: 'wtext', title: oneLine ? warnText(w) : null }, '⚠️ '].concat(w.parts.map(function (p) {
    return typeof p === 'string' ? p : el('code', { text: p.code });
  })));
  return el('p', { class: 'warn' }, words, w.button ? w.button() : null);
}

// Windows would not let the folder come to the front (r.inFront false): where the file is, floating under the button, so
// nothing on the page moves. It stays through redraws, until a click elsewhere or Esc.
function sayWhere(r, btn) {
  closeWhere();
  if (!r || r.inFront !== false || !r.path) return;
  var at = btn.getBoundingClientRect();
  var copy = el('button', { class: 'btn s', type: 'button' }, 'Copy');
  copy.addEventListener('click', function () {
    navigator.clipboard.writeText(r.path).then(function () { copy.textContent = 'Copied'; }, function () { copy.textContent = "Couldn't copy"; });
  });
  var box = el('div', { class: 'wherefile', id: 'whereFile', role: 'status' },
    el('span', { text: 'The file is here:' }), el('code', { text: r.path }), copy);
  document.body.appendChild(box);
  // Under the button, kept inside the window.
  var width = box.offsetWidth;
  var left = Math.min(at.left, document.documentElement.clientWidth - width - 12);
  var top = at.bottom + 6;
  if (top + box.offsetHeight > document.documentElement.clientHeight - 8) top = Math.max(8, at.top - box.offsetHeight - 6);
  box.style.left = Math.max(12, left) + window.scrollX + 'px';
  box.style.top = top + window.scrollY + 'px';
}

function closeWhere() {
  var box = document.getElementById('whereFile');
  if (box) box.remove();
}

document.addEventListener('click', function (e) {
  var box = document.getElementById('whereFile');
  if (box && !box.contains(e.target)) closeWhere();
});
document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeWhere(); });

// A small button that asks ModRewind to open Explorer on one of the zips it ships (the game plugin, the Vortex Bridge).
function showButton(label, url, id) {
  var btn = el('button', { class: 'btn s', type: 'button', 'data-zip': id }, label);
  btn.addEventListener('click', function () {
    btn.disabled = true;
    closeWhere();
    // Where the button is now: a refresh may have redrawn it by the time the answer comes.
    var at = btn.getBoundingClientRect();
    api('POST', url).then(function (r) { sayWhere(r, btn.isConnected ? btn : { getBoundingClientRect: function () { return at; } }); })
      .catch(function () { /* the zip went away: the next refresh drops the button */ })
      .then(function () { btn.disabled = false; });
  });
  return btn;
}

function drawUndo(view) {
  var btn = document.getElementById('undoGood');
  var reason = document.getElementById('undoReason');
  var none = !view.lastGoodRunId;
  btn.disabled = none || undoBusy();
  btn.title = none ? 'No good run yet' : '';
  // The muted "No good run yet" line was removed (director, 2026-12-03): it repeated the
  // warning line above; the greyed button's tooltip still says why.
  reason.hidden = true;
  reason.textContent = '';
}

// ---------------------------------------------------------------- the groups fold

function searching() { return !!query() || filters.show !== 'all'; }

function toggleGroup(g) {
  var map = searching() ? searchOpened : openGroups;
  map[g.key] = !g.open;
  var hadFocus = document.activeElement && document.activeElement.closest && document.activeElement.closest('.run');
  draw();
  if (hadFocus) {
    var again = document.querySelector('.run[data-group="' + CSS.escape(g.key) + '"] .fold-tg');
    if (again) again.focus();
  }
}

// Adds the ▸/▾ toggle at the bar's left and, while closed, a quiet count of the group's changes. A click on the bar's
// empty space folds it too; the bar's own buttons (See why →, Good, ⋯, ...) never do.
// A run whose only row is its stutters folds too (shown only when not searching).
function stuttersShown(g) { return !!(g.run && g.run.stutters && !searching()); }
function foldable(head, g) {
  if (!g.count && !stuttersShown(g)) {
    head.insertBefore(el('span', { class: 'fold-tg none', 'aria-hidden': 'true' }), head.firstChild);
    return head;
  }
  head.classList.add('foldable');
  head.insertBefore(el('button', {
    class: 'fold-tg', type: 'button', 'aria-expanded': g.open ? 'true' : 'false',
    'aria-label': (g.open ? 'Close' : 'Open') + ' this group (' + HistoryGroups.countWords(g.count) + ')',
    onclick: function (e) { e.stopPropagation(); toggleGroup(g); },
  }, g.open ? '▾' : '▸'), head.firstChild);
  if (!g.open && g.count) head.insertBefore(el('span', { class: 'gcount', text: HistoryGroups.countWords(g.count) }), head.querySelector('.right'));
  head.addEventListener('click', function (e) { if (!HistoryGroups.isBarControl(e.target)) toggleGroup(g); });
  return head;
}

function draw() {
  var view = state.view;
  if (!view) return;
  drawFirstSteps(view);
  drawUndo(view);
  var box = document.getElementById('history');
  box.textContent = '';
  var q = query();
  var key = q + '|' + filters.show;
  if (key !== lastSearch) { searchOpened = {}; searchSteps = {}; lastSearch = key; }
  var look = searching();

  drawFilters();
  // Missing masters show on the "Not played yet" bar (drawChecks takes them when that bar isn't there).
  var masters = (view.checks && view.checks.masters) || [];
  var p = HistoryGroups.plan(view, {
    q: q, searching: look, showOlder: showOlder, opened: look ? searchOpened : openGroups,
    rowsFor: function (rows) { return filterRows(HistoryFilters.apply(rows, filters), q); },
  });
  p.groups.forEach(function (g) {
    if (g.kind === 'pending') {
      var about = el('span', { class: 'muted', text: 'Changes since your last run' });
      if (masters.length) {
        about = warnRow(masterWarnings(view.checks));
        about.classList.add('mwarn');
      }
      box.appendChild(foldable(el('div', { class: 'run', 'data-group': 'pending' }, el('b', { text: 'Not played yet' }),
        about, el('span', { class: 'right' })), g));
    } else {
      var run = g.run;
      box.appendChild(foldable(run.type === 'undo' ? undoHeader(run) : runHeader(run), g));
      // The crash line stays when the group is closed, so a crash's leads stay in sight.
      if (run.type !== 'undo' && run.crashLine !== null && run.crashLine !== undefined) box.appendChild(crashLineRow(run));
      if (editingNote === run.id) box.appendChild(noteEditor(run));
    }
    if (g.open && stuttersShown(g)) box.appendChild(stutterRow(g.run));
    if (g.open) rowsInto(box, g.rows);
  });
  if (p.olderHidden) {
    box.appendChild(el('button', { class: 'older', type: 'button', onclick: function () { showOlder = true; draw(); } }, 'Show older history'));
  }
  drawChecks(view); // after the bars: it needs to know whether "Not played yet" is there
  if (!p.groups.length) box.appendChild(el('p', { class: 'empty', text: q ? 'No mod matches “' + document.getElementById('find').value.trim() + '”.' : 'Nothing here yet.' }));
}

function apply(data) {
  if (data && data.view) state = { version: data.version, view: data.view };
  else if (data && typeof data.version === 'number') state.version = data.version;
  draw();
  if (data && typeof settleCrashes === 'function') settleCrashes(data.crashSettled); // before onView
  if (data && data.view && typeof onView === 'function') onView(state.view); // see-why.js: the pop-up right after a crash
  if (undoBusy() && !undoPoll) followUndo(); // an undo is running (this page was opened, or reloaded, during it)
}

// ---------------------------------------------------------------- live

var polling = false; // one question at a time, so a slow old answer never lands on a newer one

function poll() {
  if (editingNote || polling) return; // never redraw under the player's typing
  polling = true;
  var asked = state.version;
  api('GET', '/api/state?have=' + asked).then(function (d) {
    polling = false;
    failedPolls = 0;
    if (serverDown) { serverDown = false; drawChecks(state.view); }
    // Dropped when something newer was drawn meanwhile, or a note is being typed now: the next poll asks again.
    if (d.view && state.version === asked && !editingNote) apply(d);
    else if (typeof settleCrashes === 'function') settleCrashes(d.crashSettled);
  }).catch(function () {
    polling = false;
    // The server is restarting or closed: try again next time; say so in the warning line after 3 misses in a row.
    failedPolls++;
    if (failedPolls >= 3 && !serverDown) { serverDown = true; drawChecks(state.view); }
  });
}

// ---------------------------------------------------------------- start

document.getElementById('find').addEventListener('input', draw);
document.getElementById('filters').addEventListener('click', function (e) {
  var b = e.target.closest('.chip');
  if (!b) return;
  if (b.getAttribute('data-show')) filters.show = b.getAttribute('data-show');
  else filters.hideMoves = !filters.hideMoves;
  HistoryFilters.save(window.localStorage, filters);
  draw();
});
drawFilters();
document.getElementById('undoGood').addEventListener('click', function () { askPlan({ to: 'good' }); });
document.addEventListener('keydown', function (e) {
  var box = document.getElementById('modal');
  if (e.key !== 'Escape' || box.hidden) return;
  if (undoLost) undoLost();
  else if (!undoPoll) closeModal();
});
document.addEventListener('keydown', trapTab);
document.addEventListener('click', function (e) {
  if (openMenu && !e.target.closest('.menu')) { openMenu = null; draw(); }
});
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape' && openMenu) { openMenu = null; draw(); }
});

// The projects ModRewind uses or takes from, with their licences (THIRD-PARTY-NOTICES.md has the details).
var CREDITS = [
  ['Crash Fix Compendium', 'by Yuof (GPL-3.0-or-later): the known crashes and their fixes', 'https://github.com/Yuof/CrashFixCompendium'],
  ["Phostwood's Crash Analyzer", 'by Phostwood (GPL-3.0): the signs that name each kind of crash', 'https://github.com/Phostwood/crash-analyzer'],
  ['Tullius CTD Logger', 'by Tullius (GPL-3.0): the list of frameworks many mods run through', 'https://github.com/servaltullius/Tullius_ctd_loger'],
  ['CommonLibSSE-NG', 'MIT: the base of the game plugin', 'https://github.com/CharmedBaryon/CommonLibSSE-NG'],
  ['Address Library for SKSE Plugins', 'the game plugin needs it', 'https://www.nexusmods.com/skyrimspecialedition/mods/32444'],
  ['Express', 'MIT: the small web server inside ModRewind', 'https://github.com/expressjs/express'],
];
document.getElementById('credits').addEventListener('click', function (e) {
  e.preventDefault();
  var list = el('ul', { class: 'credits' });
  CREDITS.forEach(function (c) {
    list.appendChild(el('li', null, el('a', { href: c[2], target: '_blank', rel: 'noopener noreferrer', text: c[0] }), ' — ' + c[1]));
  });
  showModal('Credits', [sentence('ModRewind is free software (GPL-3.0). It builds on these projects:'), list], [{ label: 'Close', primary: true, onclick: closeModal }]);
});

var themeSelect = document.getElementById('theme');
try { themeSelect.value = localStorage.getItem('modrewind-theme') || 'system'; } catch (e) { themeSelect.value = 'system'; }
themeSelect.addEventListener('change', function () {
  var t = themeSelect.value;
  try { if (t === 'system') localStorage.removeItem('modrewind-theme'); else localStorage.setItem('modrewind-theme', t); } catch (e) { /* private window */ }
  if (t === 'dark' || t === 'light') document.documentElement.setAttribute('data-theme', t);
  else document.documentElement.removeAttribute('data-theme');
});

api('GET', '/api/state').then(apply).catch(function () {
  serverDown = true;
  drawChecks(state.view);
});
setInterval(poll, POLL_MS);
