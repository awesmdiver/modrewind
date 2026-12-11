// Send logs: the pop-up behind See why's button and the link at the foot of the history.
// The server makes the report once (POST /api/send-logs), so Look at the report shows the very file Open GitHub saves.
// Uses app.js's helpers (el, api, showModal, closeModal, sentence) and see-why.js's (saveText, flashLabel).
'use strict';

// runId: See why's run, or null for the history's link (the newest run).
function sendLogs(runId) {
  var report = null;
  var parts = sendParts();
  showSendLogs(parts, function () { return report; });
  api('POST', '/api/send-logs', { runId: runId }).then(function (r) {
    report = r;
    parts.ready();
  }).catch(function () { parts.failed(); });
}

function sendParts() {
  function list(tag, items) {
    var box = el(tag);
    items.forEach(function (i) { box.appendChild(el('li', null, i)); });
    return box;
  }
  var body = el('div', { class: 'sendlogs' },
    el('h4', { text: 'In the report' }),
    list('ul', ['What ModRewind found', 'The crash or freeze records', 'Your mod list and recent changes', "ModRewind's own log"]),
    el('h4', { text: 'Next' }),
    list('ol', ['GitHub opens with your report started.', 'Drag in the file from the folder that opens.',
      el('span', null, 'Press ', el('b', { text: 'Create' }), '.')]),
    el('p', { class: 'sub' }, 'No GitHub account? Send the file to ', el('b', { text: 'awesmdiver' }), ' in a direct message on Discord.'));
  return { body: body, ready: function () {}, failed: function () {} };
}

function showSendLogs(parts, report) {
  var buttons = {};
  showModal('Send logs to help ModRewind', [parts.body], [
    { label: 'Look at the report', onclick: function () { lookAtReport(parts, report); } },
    { label: 'Cancel', onclick: closeModal },
    { label: 'Open GitHub', primary: true, onclick: function (e) { openGitHub(report(), e.currentTarget); } },
  ]);
  var found = document.querySelectorAll('#modal .foot .btn');
  buttons.look = found[0];
  buttons.open = found[2];
  var enable = function () {
    buttons.look.disabled = false;
    buttons.open.disabled = false;
  };
  if (report()) return;
  buttons.look.disabled = true;
  buttons.open.disabled = true;
  parts.ready = enable;
  parts.failed = function () { buttons.look.textContent = "Couldn't make the file"; };
}

// The report exactly as it will be sent, and a copy saved wherever the player chooses (for a Discord message).
function lookAtReport(parts, report) {
  var r = report();
  showModal(r.fileName, [el('pre', { class: 'report', text: r.text })], [
    { label: 'Back', onclick: function () { showSendLogs(parts, report); } },
    { label: 'Save a copy', primary: true, onclick: function (e) {
      var btn = e.currentTarget;
      btn.disabled = true;
      saveText(r.fileName, r.text).then(function () { btn.disabled = false; }, function () { btn.disabled = false; flashLabel(btn, "Couldn't save"); });
    } },
  ]);
  document.querySelector('#modal .modal').classList.add('evid');
}

// The file goes into the reports folder (which opens), then the new report opens on GitHub. The pop-up stays, so the
// steps are still there to follow.
function openGitHub(r, btn) {
  btn.disabled = true;
  // The tab is opened on the click itself and sent to GitHub once the file is saved: a tab opened later, from the
  // answer, can be blocked without a word.
  var url = webLink(r.url);
  var tab = url ? window.open('', '_blank') : null;
  if (tab) tab.opener = null;
  api('POST', '/api/send-logs/open', { id: r.id }).then(function (shown) {
    btn.disabled = false;
    sayWhere(shown, btn);
    if (tab && !tab.closed) tab.location.replace(url);
    else if (url) window.open(url, '_blank', 'noopener,noreferrer');
  }).catch(function () {
    if (tab) tab.close();
    btn.disabled = false;
    flashLabel(btn, "Couldn't save");
  });
}

document.getElementById('sendLogs').addEventListener('click', function (e) {
  e.preventDefault();
  sendLogs(null);
});
