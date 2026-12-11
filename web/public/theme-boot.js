// The saved dark/light choice, applied before the page is drawn (Vortex Collection Tools' theme bootstrap, moved into a
// file because the page policy allows no inline script). No choice saved means "same as Windows": style.css follows
// prefers-color-scheme then. ?theme=dark|light overrides it for one load (used for the screenshots).
(function () {
  var q = /[?&]theme=(dark|light)/.exec(location.search);
  var t = q ? q[1] : null;
  if (!t) { try { t = localStorage.getItem('modrewind-theme'); } catch (e) { t = null; } }
  if (t === 'dark' || t === 'light') document.documentElement.setAttribute('data-theme', t);
})();
