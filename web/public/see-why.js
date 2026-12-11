// ModRewind, Screens 4 and 5: See why for a crashed or froze run, its evidence pop-ups, Full reports, and the pop-up
// right after a crash. Draws what /api/runs/:id/see-why sends (the words
// are worked out on the server, lib/see-why.js). Uses app.js's helpers (el, api, clock, dayAndClock, howLong,
// showModal, closeModal, askPlan, rowsInto). Text is only ever set with textContent.
'use strict';

var whyShown = null;   // the run id See why shows, or null for the history
var whyModel = null;
var whyDrawn = null;   // the model on screen, as text: the same answer again is not redrawn

// ---------------------------------------------------------------- where we are: #why/<run id>

function whyFromHash() {
  var m = /^#why\/(.+)$/.exec(location.hash);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch (e) { return null; } // a mangled address shows the history
}

function openWhy(runId) { location.hash = '#why/' + encodeURIComponent(runId); }

function showHistory() {
  whyShown = null;
  whyModel = null;
  document.getElementById('why').hidden = true;
  document.getElementById('top').hidden = false;
  document.getElementById('history').hidden = false;
  document.getElementById('sendLogs').hidden = false;
  showFocusedChange(); // See why's "See and undo": only now can the history be scrolled to the change
}

function route() {
  stopTurnPoll(); // the page being left stops asking
  whyDrawn = null;
  var id = whyFromHash();
  if (!id) { showHistory(); return; }
  whyShown = id;
  document.getElementById('top').hidden = true;
  document.getElementById('history').hidden = true;
  document.getElementById('sendLogs').hidden = true; // See why has its own button, for the run it shows
  var box = document.getElementById('why');
  box.hidden = false;
  box.textContent = '';
  box.appendChild(backLink());
  box.appendChild(el('p', { class: 'sub', text: 'Looking at the evidence…' }));
  // Looking at it now: its notice has nothing left to say (a POST: reading never changes anything).
  api('POST', '/api/runs/' + encodeURIComponent(id) + '/seen', {}).catch(function () { /* the notice just stays */ });
  api('GET', '/api/runs/' + encodeURIComponent(id) + '/see-why').then(function (m) {
    if (whyShown !== id) return;
    whyModel = m;
    drawWhy(m);
  }).catch(function () {
    if (whyShown !== id) return;
    box.textContent = '';
    box.appendChild(backLink());
    box.appendChild(el('p', null, warnTag("ModRewind couldn't open See why for this run.")));
  });
}

function backLink() {
  return el('p', { class: 'back' }, el('a', { class: 'ev', href: '#', onclick: function (e) { e.preventDefault(); location.hash = ''; } }, '‹ Back to history'));
}

// ---------------------------------------------------------------- small pieces

function evLink(text, fn) {
  return el('a', { class: 'ev', href: '#', onclick: function (e) { e.preventDefault(); fn(); } }, text);
}

// What each mark means, shown when the pointer is on the pill. A freeze has its own meanings.
var MARK_HELP = {
  Strong: 'Two sources agree, and it repeats.',
  Likely: "Repeats in one source, or Skyrim crashed while this mod's code was running.",
  Possible: 'It was involved.',
};
var FREEZE_MARK_HELP = { Likely: "Skyrim's main task was in this mod's code at every check of this freeze.", Possible: 'It was involved.' };
var markKind = null; // the kind of the run on the page

function markPill(mark, extra) {
  var help = (markKind === 'freeze' ? FREEZE_MARK_HELP : MARK_HELP)[mark];
  return el('span', { class: 'what mark-' + mark.toLowerCase() + (extra ? ' ' + extra : ''), title: help || null, text: mark });
}

// A quiet button (the evidence links, Save a report, Full reports, Copy summary).
function quietBtn(text, fn, cls) {
  return el('button', { class: cls || 'evb', type: 'button', onclick: function (e) { e.preventDefault(); fn(e); } }, text);
}

function heading(text) { return el('h3', { class: 'whyh', text: text }); }

// The warning tag: ⚠️ and the words, amber on a soft amber tint.
function warnTag(text) { return el('span', { class: 'wtag', title: text }, '⚠️ ' + text); }

// A reserved warning line: empty, or one tag. Its height never changes, so nothing below it moves.
function setWarn(box, text) {
  box.textContent = '';
  if (text) box.appendChild(warnTag(text));
}

function card(cls) { return el('div', { class: 'card' + (cls ? ' ' + cls : '') }); }

function cell(label, child) {
  var s = el('span', { 'data-l': label });
  if (typeof child === 'string') s.textContent = child; else if (child) s.appendChild(child);
  return s;
}

// The pop-up behind a source link, and Full reports: a close button, scrolls inside the window.
function showPanel(title, parts, titleExtra) {
  var box = document.getElementById('modal');
  rememberFocus(box);
  box.textContent = '';
  var panel = el('div', { class: 'modal evid', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    el('button', { class: 'x', type: 'button', 'aria-label': 'Close', onclick: closeModal }, '×'),
    el('h3', null, el('span', { text: title }), titleExtra || null));
  var body = el('div', { class: 'evbody' });
  parts.forEach(function (p) { if (p) body.appendChild(p); });
  panel.appendChild(body);
  box.appendChild(el('div', { class: 'overlay', onclick: function (e) { if (e.target === e.currentTarget) closeModal(); } }, panel));
  box.hidden = false;
  panel.querySelector('.x').focus();
}

// The technical parts (lib/see-why.js technical()), one line each: the error, a Windows line, the numbered crash steps
// with their offsets in a muted column (the pop-up's own mod in the chain chip's amber), then the records.
function techLines(t) {
  var box = el('div', { class: 'techlines' });
  function part(lines, cls) {
    var p = el('div', { class: 'tpart' + (cls ? ' ' + cls : '') });
    lines.forEach(function (l) { p.appendChild(el('div', { text: l })); });
    return p;
  }
  var head = [t.error, t.windows].filter(Boolean);
  if (head.length) box.appendChild(part(head));
  if (t.author) box.appendChild(part(t.author));
  if (t.steps && t.steps.length) {
    var steps = el('div', { class: 'tpart tsteps' });
    t.steps.forEach(function (s, i) {
      steps.appendChild(el('span', { class: 'tn' + (s.mine ? ' h' : ''), text: (i + 1) + '.' }));
      steps.appendChild(el('span', { class: 'tm' + (s.mine ? ' h' : ''), text: s.module }));
      steps.appendChild(el('span', { class: 'to' + (s.mine ? ' h' : ''), text: '+' + s.offset }));
      // The function Crash Logger resolved, on one line (the full list of the step's functions on hover).
      var fnAttrs = { class: 'tf' + (s.mine ? ' h' : ''), text: s.fn || '' };
      if (s.fn) fnAttrs.title = (s.fns || [s.fn]).join('\n');
      steps.appendChild(el('span', fnAttrs));
    });
    box.appendChild(steps);
  }
  if (t.records && t.records.length) box.appendChild(part(t.records));
  if (t.report && t.report.length) box.appendChild(part(t.report));
  return box;
}

function technicalDetails(t) {
  if (!t) return null;
  return el('details', { class: 'tech' }, el('summary', { class: 'cap', text: 'Technical details' }), techLines(t));
}

// A freeze's wait chain: each mod a chip, the one it comes back to highlighted.
function chainChips(chain, highlight) {
  var box = el('div', { class: 'chain' });
  chain.forEach(function (n, i) {
    if (i) box.appendChild(el('span', { class: 'ar', text: '→' }));
    box.appendChild(el('span', { class: 'n' + (n === highlight ? ' h' : ''), text: n }));
  });
  return box;
}

// The pop-up's title: the mod, then its mark as a pill (mark: Strong / Likely / Possible, or none).
function evidencePopup(p, mark) {
  var table = el('table');
  p.rows.forEach(function (r) {
    var td = el('td');
    if (r.chain) {
      if (r.chain.length) td.appendChild(chainChips(r.chain, r.highlight));
      else td.textContent = 'No mods listed';
    } else {
      td.appendChild(document.createTextNode(r.text));
      if (r.times && r.times.length) {
        var list = el('div', { class: 'times', hidden: true, text: r.times.map(function (t) { return dayAndClock(t); }).join(' · ') });
        td.appendChild(document.createTextNode(' · '));
        var link = evLink('Show times', function () { list.hidden = !list.hidden; link.textContent = list.hidden ? 'Show times' : 'Hide times'; });
        td.appendChild(link);
        td.appendChild(list);
      }
    }
    table.appendChild(el('tr', null, el('th', { text: r.label }), td));
  });
  showPanel(p.name || p.title, [table, technicalDetails(p.technical)], mark ? markPill(mark, 'mkp') : null);
}

// The Changed cell: "Unchanged" in normal text; a change is the warning tag ("2.2.6 → 2.2.8", or the change's words).
function changedCell(r) {
  var v = r.changedVer;
  if (v && (v.from || v.to)) return el('span', { class: 'detail' }, el('span', { class: 'wtag chg', text: v.from && v.to ? v.from + ' → ' + v.to : (v.to || v.from) }));
  if (r.unchanged || !r.changed || r.changed === '—') return el('span', { class: 'detail', text: r.changed });
  return el('span', { class: 'detail' }, el('span', { class: 'wtag', text: r.changed }));
}

// num: the row's number in a first # column, 1 to N in the order shown, which is not always the crash's order (model
// orderNote says when it is); it is never the mod's place in the crash. A freeze has none.
// The real place in the crash stays in r.place for the report files.
function causeRow(r, num) {
  var numbered = num != null;
  var name = el('span', { class: 'name' }, el('span', { text: r.name }));
  r.notes.forEach(function (n) { name.appendChild(el('span', { class: 'detail block', text: n })); });
  var saw = el('span', null, el('code', { text: r.file }));
  if (r.inIts) saw.appendChild(el('span', { class: 'detail block' }, el('code', { text: r.inIts })));
  r.saw.forEach(function (t) { saw.appendChild(el('span', { class: 'detail block', text: t })); });
  var links = el('span', { 'data-l': 'Evidence', class: 'evlist' });
  r.sources.forEach(function (s) {
    links.appendChild(quietBtn(s.label + ' ›', function () { evidencePopup(r.popups[s.key], r.mark); }));
  });
  var row = el('div', { class: 'cause' + (numbered ? ' n' : '') });
  if (numbered) row.appendChild(el('span', { class: 'num', text: String(num) }));
  [el('span', null, markPill(r.mark)), name, saw,
    cell('Same finding in', el('span', { class: 'detail', text: r.same })),
    cell('Changed', changedCell(r)),
    links].forEach(function (c) { row.appendChild(c); });
  return row;
}

function causeHead(numbered) {
  var head = el('div', { class: 'cause head' + (numbered ? ' n' : '') });
  if (numbered) head.appendChild(el('span', { text: '#' }));
  [el('span'), el('span', { text: 'Mod' }), el('span', { text: 'Where we saw' }),
    el('span', { text: 'Same finding in' }), el('span', { text: 'Changed' }), el('span', { text: 'Evidence' })].forEach(function (c) { head.appendChild(c); });
  return head;
}

// "Named in the crash": the things the crash report names, one line each with the plugin it comes from.
function namedBox(named) {
  if (!named || !named.length) return null;
  var grid = el('div', { class: 'ngrid' });
  named.forEach(function (n) {
    grid.appendChild(el('span', { text: n.name }));
    grid.appendChild(n.plugin ? el('code', { text: n.plugin }) : el('span'));
  });
  return el('div', { class: 'namedbox' }, el('b', { text: 'Named in the crash' }), grid);
}

function rowsBlock(box, rows, more, showLabel, numbered) {
  if (rows.length) box.appendChild(causeHead(numbered));
  // "Show N more" counts on from where the visible rows stop.
  var at = function (i) { return numbered ? i + 1 : null; };
  rows.forEach(function (r, i) { box.appendChild(causeRow(r, at(i))); });
  if (!more.length) return;
  var extra = el('div', { hidden: true });
  if (!rows.length) extra.appendChild(causeHead(numbered));
  more.forEach(function (r, i) { extra.appendChild(causeRow(r, at(rows.length + i))); });
  var link = evLink(showLabel, function () { extra.hidden = !extra.hidden; link.textContent = extra.hidden ? showLabel : 'Show less'; });
  if (rows.length) box.appendChild(el('p', { class: 'sub indent' }, link));
  box.appendChild(extra);
  if (!rows.length) box.appendChild(el('p', { class: 'sub indent' }, link));
}

function plural(n, one, many) { return n === 1 ? one : many; }

function loadedPopup(m) {
  var table = el('table');
  m.loaded.forEach(function (o) { table.appendChild(el('tr', null, el('th', { text: o.name }), el('td', null, el('code', { text: o.file })))); });
  showPanel('Loaded software', [el('p', { class: 'cap', text: "Programs that attach to Skyrim while it runs. Being loaded doesn't mean they caused the crash." }), table]);
}

// What else was running (lib/see-why.js runningRow): how full PC memory was and Skyrim's share, then the other heavy
// programs, and Programs › when ModRewind was watching while it ran. The memory warning is the warning tag.
function runningRow(r) {
  var detail = el('span', { class: 'detail' });
  var p = r.processor;
  if (p) detail.appendChild(el('span', { class: 'blk', text: p.busy + (p.skyrim ? ' \u00b7 ' + p.skyrim : '') }));
  var line1 = el('span', { class: 'blk' });
  if (r.memory) line1.appendChild(el('span', { class: r.warn ? 'wtag' : 'plain', text: r.memory }));
  if (r.memory && r.skyrim) line1.appendChild(document.createTextNode(' \u00b7 '));
  if (r.skyrim) line1.appendChild(document.createTextNode(r.skyrim));
  if (r.memory || r.skyrim) detail.appendChild(line1);
  var g = r.graphics;
  if (g) {
    detail.appendChild(el('span', { class: 'blk' },
      el('span', { class: g.warn ? 'wtag' : 'plain', text: g.memory }), g.skyrim ? ' \u00b7 ' + g.skyrim : ''));
  }
  if (r.heavy.length) {
    var line2 = el('span', { class: 'blk' }, 'Other heavy apps: ');
    r.heavy.forEach(function (h, i) {
      if (i) line2.appendChild(document.createTextNode(' · '));
      programName(h.name, h.app).concat(' ' + h.size).forEach(function (part) {
        line2.appendChild(typeof part === 'string' ? document.createTextNode(part) : part);
      });
    });
    detail.appendChild(line2);
  }
  if (!r.programs) return el('div', { class: 'other two running' }, el('span', { class: 'name', text: r.name }), detail);
  return el('div', { class: 'other running' }, el('span', { class: 'name', text: r.name }), detail,
    el('span', null, quietBtn('Programs ›', function () { programsPopup(r.programs); })));
}

function programsPopup(p) {
  var sum = el('table');
  if (p.pc) sum.appendChild(el('tr', null, el('th', { text: 'PC memory' }), el('td', { text: p.pc })));
  if (p.skyrim) sum.appendChild(el('tr', null, el('th', { text: 'Skyrim' }), el('td', { text: p.skyrim })));
  if (p.graphics) sum.appendChild(el('tr', null, el('th', { text: 'Graphics memory' }), el('td', { text: p.graphics })));
  if (p.graphicsSkyrim) sum.appendChild(el('tr', null, el('th', { text: 'Skyrim' }), el('td', { text: p.graphicsSkyrim })));
  var memT = el('table');
  p.memory.forEach(function (x) { memT.appendChild(el('tr', null, el.apply(null, ['th', null].concat(programName(x.name, x.app))), el('td', { text: x.size }))); });
  var cpuT = el('table');
  p.processor.forEach(function (x) { cpuT.appendChild(el('tr', null, el.apply(null, ['th', null].concat(programName(x.name, x.app))), el('td', { text: x.pct }))); });
  showPanel('Programs', [
    el('p', { class: 'cap', text: 'What ModRewind saw at ' + clock(p.at) + ', its last look before Skyrim stopped.' }),
    sum,
    p.memory.length ? el('h4', { text: 'Using the most memory' }) : null, p.memory.length ? memT : null,
    p.processor.length ? el('h4', { text: 'Using the most processor' }) : null, p.processor.length ? cpuT : null,
  ]);
}

var RECORD_WORDS = { 'driver-reset': 'The graphics driver was reset', 'driver-hang': 'The graphics card stopped responding', 'driver-error': 'The graphics driver reported an error', 'low-memory': 'Windows ran low on memory', hang: 'Skyrim stopped responding' };

function windowsLine(w) {
  if (w.id === 1002) return 'Skyrim stopped responding (Windows event 1002)';
  var at = w.module ? ' in ' + w.module + (w.offset ? '+0x' + String(w.offset).replace(/^0x/i, '') : '') : '';
  return 'Skyrim crashed' + at + (w.code ? ', code 0x' + String(w.code).replace(/^0x/i, '') : '') + ' (Windows event 1000)';
}

function windowsPopup(m) {
  var table = el('table');
  m.full.windows.forEach(function (w) { table.appendChild(el('tr', null, el('th', { text: dayAndClock(w.time) }), el('td', { text: windowsLine(w) }))); });
  m.windowsRecords.forEach(function (w) {
    if (RECORD_WORDS[w.kind]) table.appendChild(el('tr', null, el('th', { text: dayAndClock(w.time) }), el('td', { text: RECORD_WORDS[w.kind] })));
  });
  var parts = [table];
  var crashes = m.other.filter(function (o) { return /(crash|crashes) (today|that day)$/.test(o.name); })[0];
  if (crashes) parts.unshift(el('p', { class: 'cap', text: crashes.name + '. ' + crashes.detail + '.' }));
  showPanel('Windows records', parts);
}

function fullReports(m) {
  var parts = [];
  if (m.full.crashReport) {
    var pre = el('pre', { class: 'report', text: 'Loading…' });
    parts.push(el('h4', { text: 'Skyrim crash report' }), pre);
    api('GET', '/api/crashes/' + encodeURIComponent(m.runId) + '/crash-report').then(function (r) { pre.textContent = r.text; })
      .catch(function () { pre.textContent = "ModRewind couldn't read the crash report."; });
  }
  if (m.full.crashData) {
    parts.push(el('h4', { text: 'Windows crash data' }), el('p', { class: 'cap', text: m.full.crashData.file }));
    if (m.full.crashData.technical) parts.push(techLines(m.full.crashData.technical));
  }
  if (m.full.windows.length || m.windowsRecords.length) {
    var table = el('table');
    m.full.windows.forEach(function (w) { table.appendChild(el('tr', null, el('th', { text: dayAndClock(w.time) }), el('td', { text: windowsLine(w) }))); });
    m.windowsRecords.forEach(function (w) {
      if (RECORD_WORDS[w.kind]) table.appendChild(el('tr', null, el('th', { text: dayAndClock(w.time) }), el('td', { text: RECORD_WORDS[w.kind] })));
    });
    parts.push(el('h4', { text: 'Windows records' }), table);
  }
  if (!parts.length) parts.push(el('p', { class: 'cap', text: 'No reports were saved for this crash.' }));
  showPanel('Full reports', parts);
}

function changesBlock(box, ch) {
  if (!ch || !ch.count) return;
  var d = el('details', { class: 'changes' }, el('summary', { text: 'Changed since your last good run (' + ch.count + ')' }));
  var inner = el('div');
  rowsInto(inner, ch.rows);
  d.appendChild(inner);
  box.appendChild(d);
}

// The footer's Undo: the main button when there's no Turn off card, a plain one with its count when there is. Hidden
// when there's nothing to undo (a count of 0). An older server without a count keeps the plain words.
function undoLabel(m) {
  var n = m.undoCount;
  if (typeof n !== 'number') return 'Undo to last good run';
  return 'Undo ' + n + ' ' + plural(n, 'change', 'changes') + ' to last good run';
}

// The buttons under the cards, for the whole crash (Version 4): Ask your AI (the page's one primary button), Copy
// summary, a thin divider, Full reports (crashes only), Save a report and Send logs; the Undo on the right, a plain button.
function whyButtons(m) {
  var bar = el('div', { class: 'whybar' });
  var ask = quietBtn('Ask your AI', function () { askYourAI(m, ask); }, 'btn p');
  bar.appendChild(ask);
  var copy = quietBtn('Copy summary', function () { copySummary(m, copy); }, 'btn');
  bar.appendChild(copy);
  bar.appendChild(el('span', { class: 'divider', 'aria-hidden': 'true' }));
  if (m.kind !== 'freeze') bar.appendChild(quietBtn('Full reports', function () { fullReports(m); }, 'btn'));
  var save = quietBtn('Save a report', function () { saveReport(m, save); }, 'btn');
  bar.appendChild(save);
  bar.appendChild(quietBtn('Send logs', function () { sendLogs(m.runId); }, 'btn'));
  if (m.undoCount !== 0) {
    bar.appendChild(el('button', { class: 'btn undo-main', type: 'button', disabled: m.canUndo && !undoBusy() && !turnOffBusy(m) ? null : true,
      title: m.canUndo ? null : 'No good run yet', onclick: function () { askPlan({ to: 'good' }); } }, undoLabel(m)));
  }
  return bar;
}

// Other findings: one row each; a detail that names several things (the loaded programs) is a short bulleted list.
function otherRow(o, m) {
  var detail;
  if (o.list && o.list.length) {
    detail = el('ul', { class: 'blist' });
    o.list.forEach(function (t) { detail.appendChild(el('li', { text: t })); });
  } else {
    detail = el('span', { class: 'detail', text: o.detail });
  }
  if (!o.label) return plainRow(o.name, detail);
  return el('div', { class: 'other' }, el('span', { class: 'name', text: o.name }), detail,
    el('span', null, quietBtn(o.label + ' ›', function () { if (o.source === 'loaded') loadedPopup(m); else windowsPopup(m); })));
}

// A row with nothing to click: two columns. detail: a node, or words.
function plainRow(name, detail) {
  return el('div', { class: 'other two' }, el('span', { class: 'name', text: name }),
    typeof detail === 'string' ? el('span', { class: 'detail', text: detail }) : detail);
}

// A button's words for a moment ("Couldn't copy"), then back to its own.
function flashLabel(btn, text) {
  var own = btn.getAttribute('data-label') || btn.textContent;
  btn.setAttribute('data-label', own);
  btn.textContent = text;
  setTimeout(function () { btn.textContent = own; }, 2000);
}

function reportFile(m, kind) {
  return api('GET', '/api/runs/' + encodeURIComponent(m.runId) + '/report?for=' + kind);
}

// Windows' own Save dialog (the browser's, in front of the app) with the name filled in. Resolves true once saved,
// false when the player cancels. A browser without one downloads the file the browser's usual way.
function saveText(name, text) {
  if (window.showSaveFilePicker) {
    return window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Text file', accept: { 'text/plain': ['.txt'] } }] })
      .then(function (handle) {
        return handle.createWritable().then(function (w) { return w.write(text).then(function () { return w.close(); }); });
      })
      .then(function () { return true; }, function (e) {
        if (e && e.name === 'AbortError') return false;
        if (e && (e.name === 'SecurityError' || e.name === 'NotAllowedError')) return downloadText(name, text);
        throw e;
      });
  }
  return Promise.resolve(downloadText(name, text));
}

function downloadText(name, text) {
  var url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  var a = el('a', { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
  return true;
}

// Ask your AI: what's in the file, what the AI is told first, Close and Download. After saving it closes; nothing
// else is said.
function askYourAI(m, btn) {
  btn.disabled = true;
  preparing++;
  reportFile(m, 'ai').then(function (r) {
    preparing--; // the pop-up holds the page from here
    btn.disabled = false;
    var list = el('ul', { class: 'contents' });
    r.contents.forEach(function (c) { list.appendChild(el('li', null, el('span', { text: c.label }), el('span', { text: c.value }))); });
    var what = m.kind === 'freeze' ? 'this freeze' : 'this crash';
    var told = el('details', { class: 'told' }, el('summary', { class: 'cap', text: 'What your AI sees first' }), el('div', { class: 'prompt-box', text: r.note }));
    var dl = null;
    showModal('Ask your AI', [plainLine('Everything we found about ' + what + ', in one file.'), plainLine('Download it, then drop it into ChatGPT, Claude, Gemini, or any AI chat.'), list, told], [ // public-tree-ok: the AI chats a player may use
      { label: 'Close', onclick: closeModal },
      { label: 'Download', primary: true, onclick: function (e) {
        dl = e.currentTarget;
        dl.disabled = true;
        saveText(r.fileName, r.text).then(function (saved) {
          if (saved) closeModal(); else dl.disabled = false;
        }).catch(function () { dl.disabled = false; flashLabel(dl, "Couldn't save"); });
      } },
    ]);
  }).catch(function () { preparing--; btn.disabled = false; flashLabel(btn, "Couldn't make the file"); });
}

// Save a report: the same file without the note to the AI, straight to the Save dialog.
function saveReport(m, btn) {
  btn.disabled = true;
  preparing++;
  reportFile(m, 'report').then(function (r) {
    return saveText(r.fileName, r.text);
  }).then(function () { preparing--; btn.disabled = false; }, function () { preparing--; btn.disabled = false; flashLabel(btn, "Couldn't save"); });
}

function copySummary(m, btn) {
  api('GET', '/api/runs/' + encodeURIComponent(m.runId) + '/summary').then(function (r) {
    return navigator.clipboard.writeText(r.text);
  }).then(function () {
    btn.textContent = 'Copied';
    setTimeout(function () { btn.textContent = 'Copy summary'; }, 2000);
  }).catch(function () {
    btn.textContent = "Couldn't copy";
    setTimeout(function () { btn.textContent = 'Copy summary'; }, 2000);
  });
}

// ---------------------------------------------------------------- What to try, with Turn off

var turnPoll = null;  // the timer while a Turn off card is on screen
var turnPollFollowing = false; // true while followTurnOff owns that timer
var turnGen = 0;      // moves when the timer changes hands: an answer from before it schedules nothing

function stopTurnPoll() {
  turnGen++;
  clearTimeout(turnPoll);
  turnPoll = null;
  turnPollFollowing = false;
}

function turnOffBusy(m) {
  var t = m.card && m.card.turnOff;
  return !!(t && t.state === 'running');
}

function turnOffLabel(c) {
  if (c.action === 'on') return 'Enable ' + c.mod.name;
  var n = c.needs.length;
  return n ? 'Disable ' + c.mod.name + ' and ' + n + ' ' + plural(n, 'mod', 'mods') + '…' : 'Disable ' + c.mod.name;
}

function spinnerLine(text) {
  return el('span', { class: 'working' }, el('span', { class: 'spin', 'aria-hidden': 'true' }), el('span', { text: text }));
}

// The card: the eyebrow, the main line, a reserved second line (a refusal, never moving the page), the button.
function tryCard(m) {
  var c = m.card;
  var t = c.turnOff;
  var main = el('div', { class: 'trymain' });
  var warn = el('div', { class: 'wl' });
  var right = el('div', { class: 'trybtns' });
  var amber = false;
  var on = c.action === 'on'; // a patch left on without its mod: the card turns that mod back on
  if (t && t.state === 'running') {
    main.appendChild(spinnerLine(t.phase === 'deploying' ? 'Deploying in Vortex…' : on ? 'Enabling in Vortex…' : 'Disabling in Vortex…'));
    right.appendChild(el('button', { class: 'btn', type: 'button', disabled: true }, 'Undo'));
  } else if (t && t.state === 'done') {
    main.appendChild(el('span', { class: 'dot g' }));
    main.appendChild(document.createTextNode(' ' + c.mod.name + (on ? ' is enabled' : ' is disabled') + '. ' + c.test));
    right.appendChild(turnOffUndo(m));
  } else if (t && t.state === 'partial' && t.unfinished) {
    // Not every mod was switched (a failure, or ModRewind closed): never worded as on or off.
    amber = true;
    var what = on ? 'Enabling ' + c.mod.name : 'Disabling ' + c.mod.name + (t.mods.length > 1 ? ' and dependent mods' : '');
    main.appendChild(document.createTextNode(what + " didn't finish."));
    setWarn(warn, t.line);
    right.appendChild(el('button', { class: 'btn p', type: 'button', onclick: function () { retryDeploy(m, t.id, warn); } }, on ? 'Finish enabling' : 'Finish disabling'));
    right.appendChild(turnOffUndo(m));
  } else if (t && t.state === 'partial') {
    amber = true;
    main.appendChild(document.createTextNode(c.mod.name + (on ? ' is enabled' : ' is disabled') + ", but Vortex hasn't finished deploying. Check Vortex for a waiting dialog or a rule cycle."));
    setWarn(warn, t.line);
    right.appendChild(el('button', { class: 'btn p', type: 'button', onclick: function () { retryDeploy(m, t.id, warn); } }, 'Retry deploy'));
    right.appendChild(turnOffUndo(m));
  } else if (c.already || c.gone) {
    main.appendChild(document.createTextNode(on ? (c.gone ? c.mod.name + " isn't installed anymore." : c.mod.name + ' is already enabled.') : c.mod.name + ' is already disabled.'));
  } else {
    main.appendChild(document.createTextNode(c.line));
    if (t && t.state === 'failed' && t.line) { warn.keep = t.line; setWarn(warn, t.line); }
    var btn = el('button', { class: 'btn p', type: 'button', disabled: undoBusy() ? true : null, onclick: function () { startTurnOff(m, btn, warn); } }, turnOffLabel(c));
    right.appendChild(btn);
    setTimeout(function () { checkLine(btn, warn); }, 0); // once the card is on the page
  }
  var left = el('div', { class: 'tryleft' }, el('div', { class: 'eb', text: 'What to try' }), main);
  if (c.needs.length && !(t && t.state !== 'failed')) {
    var list = el('ul', { class: 'mlist', hidden: true });
    c.needs.forEach(function (n) { list.appendChild(el('li', { text: n.name })); });
    var tog = el('button', { class: 'steps', type: 'button', 'aria-expanded': 'false', onclick: function () {
      list.hidden = !list.hidden; tog.setAttribute('aria-expanded', list.hidden ? 'false' : 'true');
      tog.textContent = (list.hidden ? '▸ ' : '▾ ') + needsWords(c);
    } }, '▸ ' + needsWords(c));
    left.appendChild(el('div', null, tog));
    left.appendChild(list);
  }
  left.appendChild(warn);
  return el('div', { class: 'try' + (amber ? ' partial' : '') }, left, right);
}

function needsWords(c) {
  var n = c.needs.length;
  return n + ' ' + plural(n, 'mod needs', 'mods need') + ' ' + c.mod.name;
}

// The Turn off's own Undo: the folded history row's steps, through the usual confirm.
function turnOffUndo(m) {
  var seqs = m.card.turnOff.seqs || [];
  return el('button', { class: 'btn', type: 'button', disabled: !seqs.length || undoBusy() ? true : null,
    onclick: function () { askPlan({ seqs: seqs }); } }, 'Undo');
}

// The reserved second line: asked now and every few seconds while the card shows; clears by itself.
function checkLine(btn, warn) {
  var gen = turnGen;
  var live = function () { return gen === turnGen && document.body.contains(btn); };
  var tick = function () {
    if (!live()) return;
    api('GET', '/api/turn-off/check').then(function (r) {
      if (!live() || btn.sending) return; // the button stays off while its own request is out
      setWarn(warn, r.ok ? warn.keep : r.line); // warn.keep: why the last try failed stays
      btn.disabled = !r.ok || undoBusy();
    }).catch(function () { /* the next tick */ }).then(function () {
      if (!turnPollFollowing && live()) turnPoll = setTimeout(tick, 3000);
    });
  };
  if (turnPollFollowing) return;
  clearTimeout(turnPoll);
  tick();
}

// force: redraw even when the answer is the same (the buttons depend on more than it).
function refreshWhy(force) {
  var id = whyShown;
  if (!id) return Promise.resolve();
  return api('GET', '/api/runs/' + encodeURIComponent(id) + '/see-why').then(function (m) {
    if (whyShown !== id) return;
    whyModel = m;
    // Unchanged: leave the page be, with its open details, focus and selected text.
    if (force || JSON.stringify(m) !== whyDrawn) drawWhy(m);
  });
}

// Follows a Turn off while it runs (its card shows the steps), and a Partial one until Vortex settles.
// drawn: the card on screen already shows this state; otherwise the first answer redraws it.
function followTurnOff(drawn) {
  stopTurnPoll();
  turnPollFollowing = true;
  if (!drawn) whyDrawn = null;
  var gen = turnGen;
  var tick = function () {
    refreshWhy().then(function () {
      if (gen !== turnGen) return;
      var t = whyModel && whyModel.card && whyModel.card.turnOff;
      if (whyShown && t && (t.state === 'running' || t.state === 'partial')) turnPoll = setTimeout(tick, t.state === 'running' ? 1000 : 5000);
      else { turnPoll = null; turnPollFollowing = false; }
    }).catch(function () { if (gen === turnGen) turnPoll = setTimeout(tick, 2000); });
  };
  turnPoll = setTimeout(tick, 500);
}

function startTurnOff(m, btn, warn) {
  btn.disabled = true;
  btn.sending = true;
  warn.keep = '';
  // Not started: the words, and the button back. keep: they outlast the next check.
  var no = function (line, keep) {
    if (keep) warn.keep = line;
    setWarn(warn, line);
    btn.sending = false;
    btn.disabled = false;
  };
  api('POST', '/api/turn-off/start', { runId: m.runId }).then(function (r) {
    if (r.view) apply(r);
    if (r.blocked) return no(r.blocked.line);
    if (r.busy) return no('Another change is running. Wait for it to finish.');
    if (r.error) return no(r.error, true);
    followTurnOff();
  }).catch(function () { no("ModRewind couldn't start this. Try again.", true); });
}

function retryDeploy(m, id, warn) {
  api('POST', '/api/turn-off/retry-deploy', { id: id }).then(function (r) {
    if (r.view) apply(r);
    if (r.blocked) { setWarn(warn, r.blocked.line); return; }
    if (r.busy) { setWarn(warn, 'Another change is running. Wait for it to finish.'); return; }
    if (r.error) { setWarn(warn, r.error); return; }
    followTurnOff();
  }).catch(function () { setWarn(warn, "ModRewind couldn't start this. Try again."); });
}

// ---------------------------------------------------------------- Screen 5

// The run bar: the result, when, the History button, and the error line as its second line.
function whyRunLine(m, errorText) {
  var bits = [dayAndClock(m.end)];
  bits.push(HistoryGroups.timeWords({ result: m.result || (m.kind === 'freeze' ? 'froze' : 'crashed'), start: m.start, end: m.end, doing: m.doing }));
  if (m.sourcesNote) bits.push(m.sourcesNote);
  var down = el('span', { class: 'downline' }); // its place is always there (error line, else the bar): nothing moves
  fillWhyDown(down);
  var bar = el('div', { class: 'run whyrun' }, el('span', { class: 'dot ' + m.dot }), el('b', { text: m.label }), el('span', { class: 'muted', text: bits.join(' · ') }),
    errorText ? null : down,
    el('span', { class: 'right' }, el('button', { class: 'btn s', type: 'button', onclick: function () { location.hash = ''; } }, '← History')));
  if (errorText) bar.appendChild(el('p', { class: 'errline' }, el('span', { text: errorText }), down));
  return bar;
}

// The history's "Can't reach ModRewind" warning, on See why's run bar (the history's warning line is hidden here).
function fillWhyDown(slot) {
  slot.textContent = '';
  if (!serverDown) return;
  var w = warnings((state.view && state.view.checks) || {})[0];
  var words = el.apply(null, ['span', null, '⚠️ '].concat(w.parts.map(function (p) { return typeof p === 'string' ? p : el('code', { text: p.code }); })));
  slot.appendChild(el('span', { class: 'wtag', title: warnText(w) }, words));
}

function showWhyDown() {
  var slot = document.querySelector('#why .downline');
  if (slot) fillWhyDown(slot);
}

function laterLine(m) {
  var l = m.later;
  if (!l) return null;
  return el('div', { class: 'later' }, el('span', { class: 'dot g' }),
    el('span', null, el('b', { text: 'Later:' }), ' after you disabled ' + l.name + ' at ' + clock(l.time) + ', your next ' + (l.count === 1 ? 'run was' : l.count + ' runs were') + ' good.'));
}

// Windows keeps no crash data for Skyrim (server.js dumpsOffFor). It arrives with the page, so nothing moves.
function dumpsOffLine(d) {
  return el('div', { class: 'dumpsoff' }, warnTag("Windows isn't saving crash data for Skyrim"),
    quietBtn('How to turn it on ›', function () { dumpsPopup(d.exe); }));
}

// The steps, for the player to do: ModRewind changes no Windows setting.
function dumpsPopup(exe) {
  function code(t) { return el('code', { text: t }); }
  function b(t) { return el('b', { text: t }); }
  function step() { return el.apply(null, ['li', null].concat(Array.prototype.slice.call(arguments))); }
  var steps = el('ol', { class: 'steps' },
    step('Press the Windows key, type ', code('regedit'), ', and open ', b('Registry Editor'), '. Choose ', b('Yes'), ' when Windows asks.'),
    step('Paste ', code('HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting'), ' into the bar at the top and press Enter.'),
    step('Right-click ', b('Windows Error Reporting'), ', choose ', b('New → Key'), ', and name it ', code('LocalDumps'), '. If it\'s already there, skip this step.'),
    step('Right-click ', b('LocalDumps'), ', choose ', b('New → Key'), ', and name it ', code(exe), '. If it\'s already there, click it.'),
    step('Right-click the empty space on the right, choose ', b('New → DWORD (32-bit) Value'), ', and name it ', code('DumpType'), '. Double-click it and set it to ', code('1'), ' (a small crash file).'),
    step('Add one more the same way, named ', code('DumpCount'), ', and set it to ', code('5'), ' (Windows keeps only the last 5).'),
    step('Close Registry Editor.'));
  showPanel('Turn on Windows crash data', [
    el('p', { class: 'cap', text: 'With this on, Windows saves a file when Skyrim crashes, and ModRewind can read it. It can\'t bring back this crash.' }),
    el('p', { class: 'cap', text: 'You need administrator rights. ModRewind doesn\'t change any Windows setting. Change only what\'s listed here: a wrong change in Registry Editor can break Windows.' }),
    steps,
    el('p', { class: 'cap' }, 'The two values apply to Skyrim only. If you had to make ', code('LocalDumps'), ', Windows will also start saving crash files for other programs.'),
    el('p', { class: 'cap', text: 'To turn it off later, delete the keys you added.' }),
  ]);
}

// ModRewind was not running for this game (lib/see-why.js notWatchedNote): said once, at the top.
function notWatchedLines(n) {
  var box = el('div', { class: 'sub notwatched' }, el('span', { text: n.lead }));
  if (n.items.length) box.appendChild(el.apply(null, ['ul', null].concat(n.items.map(function (i) { return el('li', { text: i }); }))));
  return box;
}

// The first card: the run bar with the error under it (and the green Later line when there is one).
function runCard(m, errorText) {
  var c = card('whycard');
  c.appendChild(whyRunLine(m, errorText));
  if (m.notWatched) c.appendChild(notWatchedLines(m.notWatched));
  if (m.dumpsOff) c.appendChild(dumpsOffLine(m.dumpsOff));
  var later = laterLine(m);
  if (later) c.appendChild(later);
  return c;
}

// The line under the mods heading: it names the crash order only when the rows really are in it.
function orderLine(m) { return m.orderNote ? 'Listed in the order they appear in the crash.' : null; }
var SHOW_OPEN = 6; // a no-clear-cause list shows this many, then "Show N more"

// The mods card's table on a no-clear-cause page: open, up to SHOW_OPEN rows, then the existing Show N more link.
function openRows(box, list, numbered) {
  var rest = list.slice(SHOW_OPEN);
  rowsBlock(box, list.slice(0, SHOW_OPEN), rest, 'Show ' + rest.length + ' more', numbered);
}

// The last cards and the buttons: what changed, What to try, then the buttons under everything.
function tailCards(box, m) {
  if (m.changes && m.changes.count) {
    var ch = card();
    changesBlock(ch, m.changes);
    box.appendChild(ch);
  }
  if (m.card) {
    box.appendChild(tryCard(m));
    var t = m.card.turnOff;
    if (t && (t.state === 'running' || t.state === 'partial') && !turnPollActive()) followTurnOff(true);
  } else if (m.tryStep) {
    var tc = card();
    tc.appendChild(heading('What to try'));
    tc.appendChild(el('p', { class: 'sub flush text', text: m.tryStep }));
    box.appendChild(tc);
  }
  box.appendChild(whyButtons(m));
}


// ---------------------------------------------------------------- what kind of crash, and what changed on its files

function typeCard(t) {
  var c = card('kindcard');
  c.appendChild(el('div', { class: 'kick', text: 'What kind of crash this is' }));
  c.appendChild(el('div', { class: 'big', text: t.headline }));
  t.sentences.forEach(function (x) { c.appendChild(el('p', { class: 'sub flush text', text: x })); });
  if (t.files.length) {
    var line = el('p', { class: 'sub flush text' }, 'The crash report names ');
    t.files.forEach(function (f, i) {
      if (i) line.appendChild(document.createTextNode(i === t.files.length - 1 ? ' and ' : ', '));
      line.appendChild(el('code', { text: f.file }));
      line.appendChild(el('span', { class: 'sub-inline', text: ' (' + f.what + ')' }));
    });
    line.appendChild(document.createTextNode('.'));
    c.appendChild(line);
  }
  c.appendChild(el('p', { class: 'sub flush how' }, 'How we know: the crash report says ', el('code', { text: t.technical }), '. ',
    evLink('What does this mean?', function () {
      showModal(t.headline, [sentence(t.meaning), sentence(t.explain), sentence('Technical name: ' + t.technical)], [{ label: 'Close', primary: true, onclick: closeModal }]);
    })));
  return c;
}

function changeCell(r) {
  var td = el('td', { class: 'fwhat' });
  td.appendChild(el('div', { class: 'a1' }, el('span', { class: 'fpill', text: r.pill }), r.direction ? ' ' + r.direction : null));
  if (r.other) td.appendChild(el('div', { class: 'a2', title: r.other, text: r.other }));
  return td;
}

function changeRowTr(file, r) {
  // "See and undo" opens the change in the history (the existing view, with its own undo and confirm); no button when
  // the history cannot open it.
  var btn = r.open === null || r.open === undefined ? null
    : el('button', { class: 'btn linkish', type: 'button', onclick: function () { openChangeInHistory(r.open); } }, 'See and undo');
  return el('tr', null, el('td', null, el('code', { text: file })), changeCell(r), el('td', { class: 'when', text: r.when }), el('td', { class: 'act' }, btn));
}

function fileChangesCard(list) {
  var c = card('fchanges');
  c.appendChild(el('div', { class: 'kick', text: 'What changed on the files named in the crash, since your last good run' }));
  var table = el('table', { class: 'ftable' });
  table.appendChild(el('tr', null, el('th', { text: 'File' }), el('th', { text: 'What changed' }), el('th', { text: 'When' }), el('th')));
  var olderRows = [];
  list.forEach(function (f) {
    if (!f.changes.length) {
      table.appendChild(el('tr', null, el('td', null, el('code', { text: f.file })), el('td', { class: 'none', colspan: 3, text: f.empty })));
    }
    f.changes.forEach(function (r) { table.appendChild(changeRowTr(f.file, r)); });
    f.older.forEach(function (r) { olderRows.push(changeRowTr(f.file, r)); });
  });
  c.appendChild(table);
  var foot = el('p', { class: 'sub flush text' }, 'Newest first. ', el('b', { text: 'See and undo' }),
    ' opens that change in the change history, where it is shown in full and can be undone with its confirm. Nothing is undone from this page.');
  if (olderRows.length) {
    var more = evLink('Show older changes', function () {
      olderRows.forEach(function (tr) { table.appendChild(tr); });
      more.remove();
    });
    foot.appendChild(document.createTextNode(' '));
    foot.appendChild(more);
  }
  c.appendChild(foot);
  return c;
}

function creditLine(t) {
  return el('p', { class: 'sub credit-note' }, 'Crash types from ',
    el('a', { class: 'ev', href: webLink(t.credit.url), target: '_blank', rel: 'noopener noreferrer', text: t.credit.name }), ' (GPL-3.0).');
}

function drawWhy(m) {
  var box = document.getElementById('why');
  box.textContent = '';
  whyDrawn = JSON.stringify(m);
  markKind = m.kind;
  if (m.kind === 'freeze') return drawFreeze(box, m);
  box.appendChild(runCard(m, m.error));
  // A missing master that stopped the game comes before everything else.
  var master = m.best && m.best.master;
  if (master) {
    var first = card();
    first.appendChild(el('p', { class: 'whylead' }, el('b', { text: m.best.title }), ' ' + m.best.text));
    box.appendChild(first);
  }
  // What kind of crash it is, and what changed on the files it names.
  if (m.crashType) box.appendChild(typeCard(m.crashType));
  if (m.crashType && m.fileChanges && m.fileChanges.length) box.appendChild(fileChangesCard(m.fileChanges));

  var mods = card();
  m.known.forEach(function (k) {
    mods.appendChild(heading('Known crash'));
    mods.appendChild(el('p', { class: 'sub flush text', text: k.line }));
    if (k.fixOn) mods.appendChild(el('p', { class: 'sub flush', text: k.fixLine }));
    else mods.appendChild(el('p', { class: 'sub flush' }, 'Crash Fix Compendium has a fix for this crash: ',
      el('a', { class: 'ev', href: webLink(k.link), target: '_blank', rel: 'noopener noreferrer' }, el('code', { text: k.key }))));
  });

  if (!master) mods.appendChild(m.best
    ? el('p', { class: 'whylead' }, el('b', { text: m.best.title }), ' ' + m.best.text)
    : el('p', { class: 'whylead' }, el('b', { text: 'No clear cause found.' }), ' Try undoing to your last good run, then bring changes back one at a time.'));
  if ((m.doingRows || []).length) {
    mods.appendChild(heading('What Skyrim was doing'));
    m.doingRows.forEach(function (d) { mods.appendChild(plainRow(d.name, d.detail)); });
  }
  if (m.rows.length || m.more.length) {
    mods.appendChild(heading('Mods in the crash'));
    if (orderLine(m)) mods.appendChild(el('p', { class: 'sub flush', text: orderLine(m) }));
    var named = namedBox(m.named);
    if (named) mods.appendChild(named);
    if (m.rows.length) rowsBlock(mods, m.rows, m.more, 'Show ' + m.more.length + ' more Possible ' + plural(m.more.length, 'mod', 'mods'), true);
    else openRows(mods, m.more, true);
  } else if ((m.named || []).some(function (n) { return n.gameFile; })) {
    // A crash with no mod in its steps can still name a mod's game file.
    mods.appendChild(namedBox(m.named));
  }
  if (mods.childNodes.length) box.appendChild(mods);
  if (m.crashType && m.crashType.credit) box.appendChild(creditLine(m.crashType));

  if (m.other.length || m.running) {
    var other = card();
    other.appendChild(heading('Other findings'));
    if (m.running) other.appendChild(runningRow(m.running));
    m.other.forEach(function (o) { other.appendChild(otherRow(o, m)); });
    box.appendChild(other);
  }

  tailCards(box, m);
}

function turnPollActive() { return turnPollFollowing; }

function drawFreeze(box, m) {
  var line = m.stoppedAt
    ? 'Skyrim froze at ' + clock(m.stoppedAt) + ', ' + howLong(m.stoppedAt - m.start) + ' in, and stayed frozen for ' + howLong(m.stuckMs) + ' until it was closed.'
    : 'Skyrim froze and never closed cleanly.';
  box.appendChild(runCard(m, line));

  var mods = card();
  if (!m.looked && m.refused) {
    mods.appendChild(el('p', { class: 'whylead', text: "Windows didn't let ModRewind check this freeze, so it can't tell which mod was involved." }));
    mods.appendChild(el('p', { class: 'whylead', text: 'This happens when Skyrim runs as administrator. Start Skyrim the normal way, and ModRewind can check the next freeze.' }));
  } else if (!m.looked) {
    mods.appendChild(el('p', { class: 'whylead', text: "ModRewind can't tell which mod was involved when Skyrim froze." }));
    if (!m.notWatched) mods.appendChild(el('p', { class: 'whylead', text: 'Keep ModRewind open while playing to catch the next freeze.' }));
  } else if (m.noClearCause) {
    mods.appendChild(el('p', { class: 'whylead' }, el('b', { text: 'No clear cause found.' }), " No mod's code stood out while Skyrim was frozen."));
    mods.appendChild(el('p', { class: 'whylead', text: 'Try going back to your last good run, then bring changes back one at a time.' }));
    if (m.more.length) {
      mods.appendChild(heading('Mods seen during the freeze'));
      openRows(mods, m.more, false);
    }
  } else {
    mods.appendChild(heading('Mods to check'));
    rowsBlock(mods, m.rows, m.more, 'Show ' + m.more.length + ' more Possible ' + plural(m.more.length, 'mod', 'mods'));
  }
  if (m.loggerHint) mods.appendChild(el('p', { class: 'sub flush', text: m.loggerHint }));
  box.appendChild(mods);

  var others = [];
  if (m.deadlock) others.push(plainRow('Tasks were waiting on each other', 'Windows saw a deadlock—tasks stuck waiting on each other—during the freeze.'));
  (m.reports || []).forEach(function (r) {
    others.push(el('div', { class: 'other' }, el('span', { class: 'name', text: r.name + ' saved a freeze report' }),
      el('span', { class: 'detail', text: dayAndClock(r.time) }),
      el('span', null, quietBtn(r.name + ' report ›', function () { otherReport(m, r); }))));
  });
  (m.other || []).forEach(function (o) { others.push(otherRow(o, m)); });
  if (m.running) others.unshift(runningRow(m.running));
  if (others.length) {
    var oc = card();
    oc.appendChild(heading('Other findings'));
    others.forEach(function (o) { oc.appendChild(o); });
    box.appendChild(oc);
  }

  tailCards(box, m);
}

// Another mod's freeze report, as it was written, with credit (lib/freeze-clues/other-reports.js).
function otherReport(m, r) {
  var pre = el('pre', { class: 'report', text: 'Loading…' });
  showPanel(r.name + ' report', [el('p', { class: 'cap', text: 'Written by ' + r.name + ', a separate mod, and shown just as it was written.' }), pre]);
  api('GET', '/api/runs/' + encodeURIComponent(m.runId) + '/freeze-report?source=' + encodeURIComponent(r.source) + '&file=' + encodeURIComponent(r.file))
    .then(function (x) { pre.textContent = x.text; })
    .catch(function () { pre.textContent = "ModRewind couldn't read this report."; });
}

// ---------------------------------------------------------------- Screen 4: right after a crash

var pageOpenedAt = Date.now();
var lastResults = null;   // run id -> result, from the previous view
var told = {};
var shownPopup = null;    // { id, node } of the last pop-up made here

// ids: runs a Windows notice announced (a crash or a freeze), or whose See why was opened (the server's crashSettled).
// They get no pop-up here, and one already up for them closes: one problem, one pop-up.
function settleCrashes(ids) {
  var box = document.getElementById('modal');
  (ids || []).forEach(function (id) {
    told[id] = true;
    if (shownPopup && shownPopup.id === id && !box.hidden && box.firstChild === shownPopup.node) closeModal();
  });
}

function crashPopup(run) {
  var at = 'At ' + clock(run.end || run.start) + '. ';
  if (run.result === 'crashed' || run.result === 'crashedClosing') {
    showModal('Skyrim crashed', [sentence(at + 'See what changed and what may have caused it.')], [
      { label: 'Dismiss', onclick: closeModal },
      { label: 'See why', primary: true, onclick: function () { closeModal(); openWhy(run.id); } },
    ]);
  } else if (run.result === 'froze') {
    showModal('Skyrim froze', [sentence(at + 'See what changed before the freeze.')], [
      { label: 'Dismiss', onclick: closeModal },
      { label: 'See why', primary: true, onclick: function () { closeModal(); openWhy(run.id); } },
    ]);
  } else {
    showModal('Skyrim closed unexpectedly', [sentence(at + "We couldn't tell why.")], [
      { label: 'Dismiss', onclick: closeModal },
      { label: 'View history', primary: true, onclick: function () { closeModal(); location.hash = ''; } },
    ]);
  }
}

var ENDED_BADLY = { crashed: 1, crashedClosing: 1, froze: 1, unknown: 1, taskManager: 1 };

// Called by app.js after each new view: a run that was running when this page last looked, or that ended after the
// page opened, and ended badly, gets the pop-up once.
function onView(view) {
  var now = {};
  (view.runs || []).forEach(function (r) { if (r.type !== 'undo') now[r.id] = r.result; });
  if (lastResults) {
    var hit = (view.runs || []).filter(function (r) {
      if (r.type === 'undo' || !ENDED_BADLY[r.result] || told[r.id]) return false;
      if (r.id === whyShown) { told[r.id] = true; return false; } // its See why is already open
      var was = lastResults[r.id];
      return was === 'running' || (was === undefined && (r.end || r.start) > pageOpenedAt);
    })[0];
    var box = document.getElementById('modal');
    if (hit && box.hidden) { told[hit.id] = true; crashPopup(hit); shownPopup = { id: hit.id, node: box.firstChild }; }
  }
  lastResults = now;
}

window.addEventListener('hashchange', route);
route();
