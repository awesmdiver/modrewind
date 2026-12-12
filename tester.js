/* Tester page: the web page testers use. Plain JavaScript, no framework, no build step.
 *
 * Two halves in one file:
 *   1. Pure functions (building the report, the link, the filter, ...). Also loadable from Node
 *      for tests: `module.exports` at the bottom.
 *   2. The page itself (DOM), only started when a `document` exists.
 *
 * Safety rules the code keeps on purpose:
 *   - Every string from data.json goes in with textContent / setAttribute, never as HTML.
 *   - Links to GitHub are built only from `repo` after it passes isValidRepo().
 *   - The only thing stored in the browser is the tester's own picks, notes, build and theme.
 *   - No network calls except reading data.json from the same folder.
 */
(function (root) {
  "use strict";

  var MAX_LINK = 6000; // GitHub prefill links longer than this get a Copy fallback
  var MAX_NOTE = 300;
  var MAX_BUILD = 40;
  var DISCORD_LIMIT = 1900; // Discord stops at 2000 characters

  // What kind of change an item is: [id, name, icon shapes]. The icons are drawn here from these shapes (no image files, no HTML).
  // Same ids, names and shapes as src/lib/review.ts on the board.
  var KINDS = [
    ["new", "New feature", [["path", { d: "M8 1.5L9.6 6.4L14.5 8L9.6 9.6L8 14.5L6.4 9.6L1.5 8L6.4 6.4Z" }]]],
    ["changed", "Changed", [["line", { x1: 2, y1: 5, x2: 4.2, y2: 5 }], ["circle", { cx: 6, cy: 5, r: 1.8 }], ["line", { x1: 7.8, y1: 5, x2: 14, y2: 5 }],
      ["line", { x1: 2, y1: 11, x2: 8.7, y2: 11 }], ["circle", { cx: 10.5, cy: 11, r: 1.8 }], ["line", { x1: 12.3, y1: 11, x2: 14, y2: 11 }]]],
    ["ui", "UI change", [["rect", { x: 2, y: 2.5, width: 12, height: 11, rx: 2 }], ["line", { x1: 2, y1: 6, x2: 14, y2: 6 }], ["line", { x1: 6.5, y1: 6, x2: 6.5, y2: 13.5 }]]],
    ["bug", "Bug fix", [["rect", { x: 5, y: 4.5, width: 6, height: 8, rx: 3 }], ["path", { d: "M6.5 4.5V3.5a1.5 1.5 0 0 1 3 0v1" }], ["line", { x1: 5, y1: 8, x2: 11, y2: 8 }],
      ["path", { d: "M5 6.5L2.5 5M5 9H2M5 11.5L2.5 13M11 6.5L13.5 5M11 9H14M11 11.5L13.5 13" }]]],
    ["perf", "Performance", [["path", { d: "M9 1.5L3.5 9H8L7 14.5L12.5 7H8L9 1.5Z" }]]],
    ["exp", "Experimental", [["path", { d: "M6 2h4M7 2v3.5L3.2 12.2A1.2 1.2 0 0 0 4.3 14h7.4a1.2 1.2 0 0 0 1.1-1.8L9 5.5V2" }], ["line", { x1: 5, y1: 10, x2: 11, y2: 10 }]]]
  ];

  function kindName(id) {
    for (var i = 0; i < KINDS.length; i++) if (KINDS[i][0] === id) return KINDS[i][1];
    return "";
  }

  /** Items of any of the picked kinds; nothing picked = everything. An item with no kind matches no pick. */
  function filterKinds(items, picked) {
    if (!picked || !picked.length) return items;
    return items.filter(function (it) { return picked.indexOf(it.change) !== -1; });
  }

  /** The kind buttons for a list: [{ id, name, count, on }] in the fixed order. A kind with nothing in the list has no button, unless
   *  it is picked (so it can always be switched off again). */
  function kindButtons(items, picked) {
    return KINDS.map(function (k) {
      return { id: k[0], name: k[1], count: items.filter(function (it) { return it.change === k[0]; }).length, on: (picked || []).indexOf(k[0]) !== -1 };
    }).filter(function (b) { return b.count > 0 || b.on; });
  }

  // ---------- pure functions ----------

  /** "Quick Test: pick moods" -> "Quick Test"; no colon -> "Other". */
  function splitArea(title) {
    var t = String(title == null ? "" : title);
    var i = t.indexOf(":");
    if (i <= 0) return "Other";
    var a = t.slice(0, i).trim();
    return a || "Other";
  }

  /** "owner/name" with only characters GitHub allows. */
  function isValidRepo(repo) {
    return typeof repo === "string" && /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(repo) &&
      repo.split("/").every(function (p) { return p !== "." && p !== ".."; });
  }

  /** Build names: letters, digits, dots and dashes, 1..40. Anything else gives "". */
  function cleanBuild(v) {
    var s = String(v == null ? "" : v).trim();
    return /^[A-Za-z0-9.-]+$/.test(s) && s.length <= MAX_BUILD ? s : "";
  }

  /** "5.2.0-test7" -> { nums: [5, 2, 0], pre: "test7" }; a name that is not a version number gives null. */
  function parseVersion(s) {
    var m = /^v?(\d+(?:\.\d+)*)(?:-([A-Za-z0-9.-]+))?$/i.exec(s);
    return m ? { nums: m[1].split(".").map(Number), pre: (m[2] || "").toLowerCase() } : null;
  }

  /** Above 0 when version `a` is newer than `b`. A release is newer than its own test builds; test10 is newer than test9. */
  function compareVersions(a, b) {
    for (var i = 0; i < Math.max(a.nums.length, b.nums.length); i++) {
      var d = (a.nums[i] || 0) - (b.nums[i] || 0);
      if (d) return d;
    }
    if (!a.pre || !b.pre) return (a.pre ? -1 : 0) + (b.pre ? 1 : 0);
    return a.pre.localeCompare(b.pre, "en", { numeric: true });
  }

  /** Is there an update? The latest build is known and the installed one is empty or older than it. When either name is not a version
   *  number the two cannot be ordered, so any other name counts as an update. */
  function updateAvailable(installed, latest) {
    var l = cleanBuild(latest);
    if (!l) return false;
    var i = cleanBuild(installed);
    if (!i) return true;
    var have = parseVersion(i);
    var newest = parseVersion(l);
    return have && newest ? compareVersions(newest, have) > 0 : i !== l;
  }

  /** Reads ?build=<version> from a query string such as "?build=5.1.0-test7". Bad value -> "". */
  function buildFromQuery(search) {
    var m = /(?:^|[?&])build=([^&#]*)/.exec(String(search || ""));
    if (!m) return "";
    var raw;
    try { raw = decodeURIComponent(m[1].replace(/\+/g, " ")); } catch (e) { return ""; }
    return cleanBuild(raw);
  }

  /** https://github.com/<owner>/<repo>/releases/... for exactly this repo. */
  function isReleaseUrl(repo, url) {
    if (typeof url !== "string" || /\s/.test(url) || url.length > 300 || url.indexOf("..") !== -1) return false;
    var prefix = "https://github.com/" + repo + "/releases/";
    return url.length > prefix.length && url.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase();
  }

  /** The optional Discord details from data.json: { link, channel, post, handle }, each "" when missing or not acceptable.
   *  The link has to be an https invite on Discord's own sites; the rest is single-line plain text. */
  function cleanDiscord(o) {
    var d = o && typeof o === "object" ? o : {};
    function text(v, n) { return typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n) : ""; }
    var link = text(d.link, 200);
    if (!/^https:\/\/(discord\.gg|discord\.com)\/[A-Za-z0-9\/_-]+$/.test(link)) link = "";
    return { link: link, channel: text(d.channel, 40), post: text(d.post, 80), handle: text(d.handle, 40) };
  }

  /**
   * The line under "Copy my join message", as pieces the page turns into text, one link and bold words (never HTML):
   * [{ kind: "text" | "link" | "bold", text, href? }]. Words by what is filled in; nothing filled in: "Paste it to whoever invited you."
   */
  function discordLine(dc) {
    var d = dc || {};
    var parts = [];
    function t(s) { parts.push({ kind: "text", text: s }); }
    if (d.link) {
      t("Open ");
      parts.push({ kind: "link", text: (d.channel || "Discord") + " ↗", href: d.link });
      if (d.post) { t(", pick "); parts.push({ kind: "bold", text: d.post }); t(", and paste it there"); }
      else t(" and paste it there");
      if (d.handle) { t(", or DM "); parts.push({ kind: "bold", text: d.handle }); }
      t(".");
    } else if (d.handle) {
      t("DM "); parts.push({ kind: "bold", text: d.handle }); t(" on Discord.");
    } else t("Paste it to whoever invited you.");
    return parts;
  }

  /** The product name for the welcome heading: the page's project name without a trailing " Review". */
  function productName(project) {
    var n = String(project || "").replace(/(^|\s+)Review\s*$/i, "").trim();
    return n || "this project";
  }

  /** Keeps only well-formed items from data.json; everything is plain text. */
  function normalizeData(data) {
    var d = data && typeof data === "object" ? data : {};
    var items = Array.isArray(d.items) ? d.items : [];
    var seen = {};
    var out = [];
    items.forEach(function (it) {
      if (!it || typeof it !== "object") return;
      var id = typeof it.id === "string" ? it.id : "";
      if (!/^[A-Za-z0-9_.-]{1,60}$/.test(id) || seen[id]) return;
      var title = typeof it.title === "string" ? it.title.trim() : "";
      if (!title) return;
      seen[id] = true;
      var fixedIn = typeof it.fixedIn === "string" ? it.fixedIn.trim().slice(0, 60) : "";
      // "" = waiting to be tested. "retest" and "confirmed" only mean something with the build that fixed it.
      var status = it.status === "working" || it.status === "resolved" ? it.status : fixedIn && (it.status === "retest" || it.status === "confirmed") ? it.status : "";
      out.push({
        id: id,
        title: title.slice(0, 300),
        look: typeof it.look === "string" ? it.look.slice(0, 600) : "",
        area: typeof it.area === "string" && it.area.trim() ? it.area.trim().slice(0, 60) : "Other",
        firstIn: typeof it.firstIn === "string" ? it.firstIn.slice(0, 60) : "",
        status: status,
        fixedIn: status === "retest" || status === "confirmed" ? fixedIn : "",
        change: kindName(it.change) ? it.change : ""
      });
    });
    // Only a release page of the project's own repo (a Download button must not lead anywhere else).
    var repoOk = isValidRepo(d.repo) ? d.repo : "";
    var dl = repoOk && isReleaseUrl(repoOk, d.downloadUrl) ? d.downloadUrl : "";
    // Optional: build names oldest to newest. Without it the order the builds first appear in `items` is used (newest last).
    var order = [];
    (Array.isArray(d.buildOrder) ? d.buildOrder : []).slice(0, 200).forEach(function (b) {
      var c = cleanBuild(b);
      if (c && order.indexOf(c) === -1) order.push(c);
    });
    // The installs the board knows (pending or approved): only their ids are needed here.
    var testers = (Array.isArray(d.testers) ? d.testers : []).filter(function (x) {
      return x && (x.status === "pending" || x.status === "approved");
    }).map(function (x) { return cleanInstallId(x.id); }).filter(Boolean);
    return {
      testers: testers,
      discord: cleanDiscord(d.discord),
      longName: cleanField(d.longName, 80),
      buildOrder: order,
      project: typeof d.project === "string" && d.project.trim() ? d.project.trim().slice(0, 80) : "Tester",
      repo: isValidRepo(d.repo) ? d.repo : "",
      updatedAt: typeof d.updatedAt === "string" ? d.updatedAt.slice(0, 40) : "",
      latestBuild: cleanBuild(d.latestBuild),
      downloadUrl: dl,
      testerNote: typeof d.testerNote === "string" ? d.testerNote.slice(0, 2000).trim() : "",
      items: out
    };
  }

  /** The page an item is on (each is on one only): "resolved" once a build fixed it or its problem was settled, else "open". */
  function pageOf(it) { return it.status === "retest" || it.status === "confirmed" || it.status === "resolved" ? "resolved" : "open"; }

  function pageItems(items, page) { return items.filter(function (it) { return pageOf(it) === page; }); }

  /** Does the item get Works / Issue? Not while it is being worked on, and not once it is confirmed. */
  function canAnswer(it) { return !it.status || it.status === "retest"; }

  var STATUS_ORDER = ["", "working", "retest", "confirmed", "resolved"];

  function statusLabel(status, fixedIn) {
    if (status === "working") return "Being worked on";
    if (status === "resolved") return "Resolved";
    if (status === "retest" || status === "confirmed") return "Fixed in " + fixedIn + " · " + status;
    return "";
  }

  /**
   * The items of one build group under their status lines: [{ status, label, items }], one entry per different line, so a status is
   * said once. Items waiting to be tested come first (no line), so they never read as part of the line above them. Newer fix first.
   */
  function statusRuns(items) {
    var runs = [];
    var map = {};
    items.forEach(function (it) {
      var status = it.status || "";
      var k = status + "\t" + (it.fixedIn || "");
      var r = map[k];
      if (!r) { r = map[k] = { status: status, fixedIn: it.fixedIn || "", label: statusLabel(status, it.fixedIn), items: [] }; runs.push(r); }
      r.items.push(it);
    });
    runs.sort(function (a, b) {
      return STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || b.fixedIn.localeCompare(a.fixedIn, "en", { numeric: true });
    });
    return runs;
  }

  /** build name -> rank (higher = newer). From `buildOrder` when the data has one, else the order the builds first appear in the items. */
  function buildRanks(items, buildOrder) {
    var ranks = {};
    var n = 0;
    (buildOrder || []).forEach(function (b) { if (!(b in ranks)) ranks[b] = n++; });
    items.forEach(function (it) { if (it.firstIn && !(it.firstIn in ranks)) ranks[it.firstIn] = n++; });
    return ranks;
  }

  /** Newer = bigger. A build's rank first, then the item's place in the list (the list runs oldest to newest). */
  function recency(it, index, ranks) {
    var r = it.firstIn && it.firstIn in ranks ? ranks[it.firstIn] : -1;
    return r * 100000 + index;
  }

  /**
   * One card per area: [{ area, items, newest }]. Items inside a card are newest first. Cards: the area holding the newest item first,
   * then by area name; "Other" (items with no area) last. `all` is the full list (ranks and places are read from it), `items` the
   * ones to show (all of them, or the search matches).
   */
  function groupItems(items, all, buildOrder) {
    var ranks = buildRanks(all, buildOrder);
    var place = {};
    all.forEach(function (it, i) { place[it.id] = i; });
    var map = {};
    var groups = [];
    items.forEach(function (it) {
      var k = recency(it, place[it.id] || 0, ranks);
      var g = map[it.area];
      if (!g) { g = map[it.area] = { area: it.area, items: [], newest: -Infinity }; groups.push(g); }
      g.items.push({ it: it, k: k });
      if (k > g.newest) g.newest = k;
    });
    groups.forEach(function (g) {
      g.items.sort(function (a, b) { return b.k - a.k; });
      g.items = g.items.map(function (x) { return x.it; });
    });
    groups.sort(function (a, b) {
      if ((a.area === "Other") !== (b.area === "Other")) return a.area === "Other" ? 1 : -1;
      if (a.newest !== b.newest) return b.newest - a.newest;
      return a.area < b.area ? -1 : a.area > b.area ? 1 : 0;
    });
    return groups;
  }

  /**
   * The items of one area card under build headings, newest build first: [{ build, label, items }]. An item sits under its own
   * firstIn build; items with none go last in a group called "Earlier". Inside a group the items keep their (newest first) order.
   */
  function groupBuilds(items, all, buildOrder) {
    var ranks = buildRanks(all, buildOrder);
    var map = {};
    var groups = [];
    items.forEach(function (it) {
      var b = it.firstIn && it.firstIn in ranks ? it.firstIn : "";
      var g = map[b];
      if (!g) { g = map[b] = { build: b, label: b || "Earlier", items: [], rank: b ? ranks[b] : -1 }; groups.push(g); }
      g.items.push(it);
    });
    groups.sort(function (a, b) { return b.rank - a.rank; });
    return groups;
  }

  function foldKey(area, build) { return area + "\t" + build; }

  /** Open: while searching (never saved), else the tester's own choice for this group, else open only for the newest build's group. */
  function groupOpen(folds, area, build, isNewest, searching) {
    if (searching) return true;
    var v = folds && folds[foldKey(area, build)];
    return typeof v === "boolean" ? v : !!isNewest;
  }

  /** A copy of `folds` with the tester's choice for one group. */
  function withFold(folds, area, build, open) {
    var o = {};
    Object.keys(folds || {}).forEach(function (k) { if (typeof folds[k] === "boolean") o[k] = folds[k]; });
    o[foldKey(area, build)] = !!open;
    return o;
  }

  /** An answer a tester can give. "idea" = it works, and here is a suggestion. */
  function isAnswer(p) { return p === "works" || p === "idea" || p === "off"; }

  var ANSWER_WORDS = { works: "Works", idea: "Idea", off: "Issue" };

  /** { total, can, checked } for a card: can = items with Works / Idea / Issue, checked = those answered. */
  function cardCounts(items, picks) {
    var can = 0;
    var checked = 0;
    items.forEach(function (it) {
      if (!canAnswer(it)) return;
      can++;
      if (isAnswer(picks && picks[it.id])) checked++;
    });
    return { total: items.length, can: can, checked: checked };
  }

  /** A card is open only when the tester opened it (opened[area] === true). While searching every shown card is open so the matches
   *  show; that is never saved. Nothing else (answers, counts) opens or closes a card. */
  function cardOpen(opened, area, searching) {
    return !!searching || !!(opened && opened[area] === true);
  }

  /** What the tester chose for one card: a copy of `opened` with the card set open (kept) or closed (dropped). */
  function withChoice(opened, area, open) {
    var o = {};
    Object.keys(opened || {}).forEach(function (k) { if (opened[k] === true) o[k] = true; });
    if (open) o[area] = true; else delete o[area];
    return o;
  }

  /** The saved picks, notes and opened cards from the stored text. Only an `opened` map written by this version counts: the earlier
   *  `collapsed` map mixed hand choices with automatic ones, so it is ignored and every card starts closed. */
  function parseSaved(raw, ids) {
    var out = { picks: {}, notes: {}, opened: {}, folds: {}, submitted: {}, fixes: {} };
    try {
      var o = JSON.parse(raw || "{}") || {};
      Object.keys(o.picks || {}).forEach(function (k) {
        if (ids[k] && isAnswer(o.picks[k])) out.picks[k] = o.picks[k];
      });
      Object.keys(o.submitted || {}).forEach(function (k) {
        var s = o.submitted[k];
        if (ids[k] && s && isAnswer(s.answer)) out.submitted[k] = { answer: s.answer, at: typeof s.at === "string" ? s.at.slice(0, 40) : "" };
      });
      Object.keys(o.opened || {}).forEach(function (k) {
        if (o.opened[k] === true) out.opened[k] = true;
      });
      Object.keys(o.folds || {}).forEach(function (k) {
        if (typeof o.folds[k] === "boolean") out.folds[k] = o.folds[k];
      });
      Object.keys(o.fixes || {}).forEach(function (k) {
        if (ids[k] && typeof o.fixes[k] === "string") out.fixes[k] = o.fixes[k].slice(0, 60);
      });
      Object.keys(o.notes || {}).forEach(function (k) {
        if (ids[k] && typeof o.notes[k] === "string") out.notes[k] = o.notes[k].slice(0, MAX_NOTE);
      });
    } catch (e) { /* ignore a damaged saved value */ }
    return out;
  }

  function itemWord(n) { return n + (n === 1 ? " item" : " items"); }

  /** The quiet count on a card or build heading: "6 items · 2 checked", or on Resolved Issues "4 items · 2 to retest". With nothing to
   *  act on it is just the item count. */
  function cardLabel(counts, page) {
    var text = itemWord(counts.total);
    if (page === "resolved") return counts.can > counts.checked ? text + " · " + (counts.can - counts.checked) + " to retest" : text;
    return counts.can ? text + " · " + counts.checked + " checked" : text;
  }

  /** The line beside the build: what is left to act on, on this page. */
  function bannerCount(items, page) {
    var n = items.filter(canAnswer).length;
    if (page === "resolved") return n ? n + " to retest" : "";
    return itemWord(n) + " to check";
  }

  var KNOWN_AREAS = ["Quick Test", "Voices", "Local models", "Providers", "Overview and devices", "General"];
  /** 1..6 for the six areas with their own colour; 0 = neutral for any other. */
  function areaColor(name) {
    var i = KNOWN_AREAS.indexOf(name);
    return i === -1 ? 0 : i + 1;
  }

  /** Area chips: [{ name, count }] in first-seen order. */
  function areaCounts(items) {
    var order = [];
    var map = {};
    items.forEach(function (it) {
      if (!(it.area in map)) { map[it.area] = 0; order.push(it.area); }
      map[it.area]++;
    });
    return order.map(function (n) { return { name: n, count: map[n] }; });
  }

  /** area "" = all; query matches title, the what-to-check line and the area, any case. */
  function filterItems(items, area, query) {
    var q = String(query || "").trim().toLowerCase();
    return items.filter(function (it) {
      if (area && it.area !== area) return false;
      if (!q) return true;
      return (it.title + " " + it.look + " " + it.area).toLowerCase().indexOf(q) !== -1;
    });
  }

  /** A toggle: pressing the answer that is on turns it off (untested); pressing the other one switches. Changes `picks`, returns the new answer or "". */
  function togglePick(picks, id, which) {
    if (picks[id] === which) { delete picks[id]; return ""; }
    picks[id] = which;
    return which;
  }

  /** { works, idea, off, untested } for the picks over the current items. */
  function countPicks(items, picks) {
    var c = { works: 0, idea: 0, off: 0, untested: 0 };
    items.forEach(function (it) {
      var p = picks && picks[it.id];
      if (isAnswer(p)) c[p]++;
      else c.untested++;
    });
    return c;
  }

  /** "Works 2 · Issue 1"; Idea is named only when there is one. */
  function countLine(c) { return "Works " + c.works + (c.idea ? " · Idea " + c.idea : "") + " · Issue " + c.off; }

  /** True when the item was sent and its answer has not changed since. */
  function isSubmitted(it, picks, submitted) {
    var s = submitted && submitted[it.id];
    return !!s && !!picks && picks[it.id] === s.answer;
  }

  /** The items still to send or check: everything not submitted (a submitted item whose answer changed counts again). */
  function unsent(items, picks, submitted) {
    return items.filter(function (it) { return !isSubmitted(it, picks, submitted); });
  }

  /** One key per project, so picks outlive a publish. What no longer applies is dropped item by item (loadSaved). */
  function storageKey(data) { return "tester:picks:" + data.project; }

  /** Earlier pages saved under "tester:<project>:<latest build>:<publish time>". The newest of those: { key, build }, or null. */
  function lastOldKey(keys, project) {
    var prefix = "tester:" + project + ":";
    var best = null;
    keys.forEach(function (k) {
      if (typeof k !== "string" || k.indexOf(prefix) !== 0) return;
      var m = /^([A-Za-z0-9.-]+):(-|\d{4}-.*)$/.exec(k.slice(prefix.length));
      if (m && (!best || m[2] > best.at)) best = { key: k, build: m[1], at: m[2] };
    });
    return best;
  }

  /** An old save does not say which fixes it had seen: those already out in its build count as seen. */
  function fixesSeenBy(items, savedBuild, buildOrder) {
    var ranks = buildRanks(items, buildOrder);
    var out = {};
    items.forEach(function (it) {
      var f = it.fixedIn;
      if (!f) return;
      var had = savedBuild in ranks && f in ranks ? ranks[savedBuild] >= ranks[f] : savedBuild.localeCompare(f, "en", { numeric: true }) >= 0;
      if (had) out[it.id] = f;
    });
    return out;
  }

  /**
   * What this browser has saved that still applies. An item that left the list loses its answer, and so does one with a fix the
   * answer was given before (`fixes`: item id -> the last fix seen for it). `get` reads a stored value, `keys` lists the stored names.
   */
  function loadSaved(data, get, keys) {
    var ids = {};
    data.items.forEach(function (it) { ids[it.id] = true; });
    var raw = get(storageKey(data));
    var old = raw == null ? lastOldKey(keys, data.project) : null;
    var out = parseSaved(old ? get(old.key) : raw, ids);
    if (old) out.fixes = fixesSeenBy(data.items, old.build, data.buildOrder);
    data.items.forEach(function (it) {
      if (!it.fixedIn || out.fixes[it.id] === it.fixedIn) return;
      delete out.picks[it.id];
      delete out.notes[it.id];
      delete out.submitted[it.id];
      out.fixes[it.id] = it.fixedIn;
    });
    return out;
  }

  /** The two result maps the report sends. Only real answers; only known items; notes (Idea and Issue) capped. */
  function reportMaps(items, picks, notes) {
    var results = {};
    var out = {};
    items.filter(canAnswer).forEach(function (it) {
      var p = picks && picks[it.id];
      if (isAnswer(p)) results[it.id] = p;
      var n = notes && typeof notes[it.id] === "string" ? notes[it.id].trim().slice(0, MAX_NOTE) : "";
      if (n && (p === "off" || p === "idea")) out[it.id] = n;
    });
    return { results: results, notes: out };
  }

  /** The issue body: one fenced json block, then a short human summary. */
  function buildReportBody(data, build, picks, notes, submitted) {
    var items = unsent(data.items, picks, submitted);
    var maps = reportMaps(items, picks, notes);
    var payload = { schema: 1, project: data.project, build: cleanBuild(build), results: maps.results, notes: maps.notes };
    var c = countPicks(items.filter(canAnswer), picks);
    var lines = [];
    lines.push("```json");
    lines.push(JSON.stringify(payload, null, 2));
    lines.push("```");
    lines.push("");
    lines.push("**" + data.project + " test results, build " + (payload.build || "unknown") + "**");
    lines.push(countLine(c));
    ["idea", "off"].forEach(function (answer) {
      items.forEach(function (it) {
        if (maps.results[it.id] === answer) {
          lines.push("- " + ANSWER_WORDS[answer] + ": " + it.title + (maps.notes[it.id] ? " — " + maps.notes[it.id] : ""));
        }
      });
    });
    return lines.join("\n");
  }

  function issueBase(repo) { return "https://github.com/" + repo + "/issues/new"; }

  function q(params) {
    return Object.keys(params).filter(function (k) { return params[k] !== "" && params[k] != null; })
      .map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(params[k]); }).join("&");
  }

  /** Link that opens the prefilled results form. { url, tooLong } ; tooLong -> show Copy results. */
  function buildReportLink(data, build, picks, notes, submitted) {
    if (!isValidRepo(data.repo)) return { url: "", tooLong: false, body: "" };
    var body = buildReportBody(data, build, picks, notes, submitted);
    var url = issueBase(data.repo) + "?" + q({
      template: "test-report.yml",
      title: "Test results: " + (cleanBuild(build) || "build"),
      report: body
    });
    return { url: url, tooLong: url.length > MAX_LINK, body: body };
  }

  /** The prefilled form's address; a note that would make it too long is left out. */
  function formLink(repo, params, noteField, note) {
    if (note && String(note).trim()) params[noteField] = String(note).trim().slice(0, MAX_NOTE);
    var url = issueBase(repo) + "?" + q(params);
    if (url.length > MAX_LINK) {
      delete params[noteField];
      url = issueBase(repo) + "?" + q(params);
    }
    return url;
  }

  /** Link that opens the bug form with the item and build filled in. */
  function buildBugLink(data, item, build, note) {
    if (!isValidRepo(data.repo)) return "";
    var params = {
      template: "bug.yml",
      title: item ? "Bug: " + item.title.slice(0, 120) : "Bug: ",
      build: cleanBuild(build)
    };
    if (item) {
      params.item = item.title + " [" + item.id + "]";
      params.first_in = item.firstIn;
    }
    return formLink(data.repo, params, "what_happened", item ? note : "");
  }

  /** Link that opens the feature request form about one item, with the build filled in. */
  function buildIdeaLink(data, item, build, note) {
    if (!isValidRepo(data.repo)) return "";
    return formLink(data.repo, {
      template: "feature.yml",
      title: "Idea: " + item.title.slice(0, 120),
      item: item.title + " [" + item.id + "]",
      build: cleanBuild(build)
    }, "idea", note);
  }

  /** Link that opens the feature request form with the build filled in. */
  function buildFeatureLink(data, build) {
    if (!isValidRepo(data.repo)) return "";
    return issueBase(data.repo) + "?" + q({ template: "feature.yml", build: cleanBuild(build) });
  }

  /** Short plain summary to paste in Discord. */
  function buildDiscordSummary(data, build, picks, notes, submitted) {
    var items = unsent(data.items, picks, submitted);
    var maps = reportMaps(items, picks, notes);
    var works = [];
    var ideas = [];
    var off = [];
    items.forEach(function (it) {
      var line = "- " + it.title + (maps.notes[it.id] ? ": " + maps.notes[it.id] : "");
      if (maps.results[it.id] === "works") works.push(it.title);
      if (maps.results[it.id] === "idea") ideas.push(line);
      if (maps.results[it.id] === "off") off.push(line);
    });
    var lists = [];
    if (ideas.length) lists.push("Idea (" + ideas.length + "):\n" + ideas.join("\n"));
    if (off.length) lists.push("Issue (" + off.length + "):\n" + off.join("\n"));
    var head = data.project + " test results, build " + (cleanBuild(build) || "unknown");
    var parts = [head];
    if (works.length) parts.push("Works (" + works.length + "): " + works.join("; "));
    var text = parts.concat(lists).join("\n");
    if (text.length > DISCORD_LIMIT) {
      // Drop the long "works" list first, keep the ideas and problems.
      parts = [head];
      if (works.length) parts.push("Works: " + works.length + " items");
      text = parts.concat(lists).join("\n");
      if (text.length > DISCORD_LIMIT) text = text.slice(0, DISCORD_LIMIT - 1) + "…";
    }
    return text;
  }

  // ---------- joining the testers (first visit) ----------

  var CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, no 1/I

  /** A typed or pasted invite code, as four, dash, four. Anything that is not one is "". */
  function normalizeCode(s) {
    var t = String(s == null ? "" : s).replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    if (t.length !== 8) return "";
    for (var i = 0; i < 8; i++) if (CODE_LETTERS.indexOf(t.charAt(i)) < 0) return "";
    return t.slice(0, 4) + "-" + t.slice(4);
  }

  /** The invite code in the address fragment (#code=K7M2-QX9R). The fragment never leaves the browser. */
  function codeFromHash(hash) {
    var m = /(?:^#|&)code=([^&]*)/.exec(String(hash || ""));
    if (!m) return "";
    try { return normalizeCode(decodeURIComponent(m[1])); } catch (e) { return ""; }
  }

  /** Has this browser sent a join request? Skipping is not sending. Takes the two stored values (null = not stored); a join reminder in
   *  any state means a request was opened before "sent" was remembered on its own. */
  function joinSent(sentValue, noteValue) {
    return sentValue === "yes" || noteValue != null;
  }

  /** Is Join the testers offered? With an install id in the link only the published list decides (never what the browser remembers);
   *  without one, until this browser has sent a request. An invite code that was skipped keeps it too. */
  function joinOffered(linkId, testers, sent, skippedCode) {
    return !!skippedCode || (linkId ? testers.indexOf(linkId) === -1 : !sent);
  }

  /** "welcome" or "list" on loading the page. An invite code this browser has not been welcomed with always gets the welcome. Without
   *  one, an install the list doesn't know gets the sign-up every time; with no id in the link, only a first visit does. */
  function startView(linkId, testers, welcomeDone, sent, newCode) {
    return newCode || (joinOffered(linkId, testers, sent) && (!!linkId || !welcomeDone)) ? "welcome" : "list";
  }

  /** The invite codes this browser has been welcomed with: { code: "skip" | "sent" }. */
  function parseCodes(raw) {
    var out = {};
    try {
      var o = JSON.parse(raw || "{}") || {};
      Object.keys(o).forEach(function (k) { if (normalizeCode(k) === k && (o[k] === "skip" || o[k] === "sent")) out[k] = o[k]; });
    } catch (e) { /* ignore a damaged saved value */ }
    return out;
  }

  /** MultiProxy's install id: letters and digits only, up to 12 (anything else is dropped). Not secret. */
  function cleanInstallId(s) {
    return String(s == null ? "" : s).replace(/[^A-Za-z0-9]/g, "").slice(0, 12);
  }

  /** The install id in the address fragment (#id=k7Q2mXz9, or #code=...&id=... in either order). */
  function idFromHash(hash) {
    var m = /(?:^#|&)id=([^&]*)/.exec(String(hash || ""));
    if (!m) return "";
    try { return cleanInstallId(decodeURIComponent(m[1])); } catch (e) { return ""; }
  }

  /** A typed first name or Discord handle: one line of plain text, up to 40 characters (or `max`). */
  function cleanField(s, max) {
    return String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").trim().slice(0, max || 40).trim();
  }

  /** The name or Discord handle an invite link carries in the fragment (#code=...&discord=...&name=...). Plain text, or "". */
  function fieldFromHash(hash, key) {
    var m = new RegExp("(?:^#|&)" + key + "=([^&]*)").exec(String(hash || ""));
    if (!m) return "";
    try { return cleanField(decodeURIComponent(m[1])); } catch (e) { return ""; }
  }

  /** Send join request needs a first name and a GitHub name that was found (or GitHub could not be asked). */
  function canSendJoin(first, ghName, checkState) {
    return !!cleanField(first) && isGithubName(ghName) && (checkState === "found" || checkState === "unreachable");
  }

  /** Yes, I do and No, I don't need a first name and a Discord handle. */
  function hasDetails(first, handle) {
    return !!cleanField(first) && !!cleanField(handle);
  }

  /** GitHub's own rule for a user name: 1 to 39 letters, digits and hyphens, not starting or ending with a hyphen. */
  function isGithubName(s) {
    return typeof s === "string" && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(s);
  }

  /** The join request's body: one fenced json block. The board trusts who SENT the issue, not what this says about itself. */
  function buildJoinBody(data, ghName, code, who) {
    var payload = { schema: 1, kind: "join", project: data.project, name: String(ghName || "").slice(0, 39), code: normalizeCode(code) };
    // Optional: who they are and which MultiProxy install they came from. Only the ones with a value.
    var w = who || {};
    if (cleanInstallId(w.id)) payload.id = cleanInstallId(w.id);
    if (cleanField(w.first)) payload.first = cleanField(w.first);
    if (cleanField(w.discord)) payload.discord = cleanField(w.discord);
    return "```json\n" + JSON.stringify(payload, null, 2) + "\n```\n\n**Join request for " + data.project + "**";
  }

  /** Link that opens the prefilled join form on GitHub, or "" when the name is not a GitHub name or the page has no repo. */
  function buildJoinLink(data, ghName, code, who) {
    if (!isValidRepo(data.repo) || !isGithubName(ghName)) return "";
    var body = buildJoinBody(data, ghName, code, who);
    // `join` fills the form's field; `body` is what a plain blank issue uses when the repo has no join form yet, so it is never empty.
    return issueBase(data.repo) + "?" + q({
      template: "join-tester.yml",
      title: "Join request: " + ghName,
      join: body,
      body: body
    });
  }

  /** What someone without a GitHub account pastes in Discord. */
  function buildJoinMessage(data, code, who) {
    var c = normalizeCode(code);
    var w = who || {};
    return "Hi! I'd like to join the " + data.project + " testers.\n" +
      (cleanField(w.first) ? "My first name: " + cleanField(w.first) + "\n" : "") +
      (cleanField(w.discord) ? "My Discord handle: " + cleanField(w.discord) + "\n" : "") +
      (cleanInstallId(w.id) ? "My install ID: " + cleanInstallId(w.id) + "\n" : "") +
      (c ? "My invite code: " + c + "\n" : "I don't have an invite code yet.\n") +
      "I don't have a GitHub account, so I'll send my results here on Discord.";
  }

  /**
   * One public look-up of a GitHub name (no token). fetchFn is fetch, or a stand-in in tests.
   * Resolves "found", "notfound" (not a possible name, or GitHub says there is no such user) or "unreachable".
   */
  function checkGithubName(name, fetchFn) {
    if (!isGithubName(name)) return Promise.resolve("notfound");
    try {
      return Promise.resolve(fetchFn("https://api.github.com/users/" + encodeURIComponent(name), { headers: { Accept: "application/vnd.github+json" } }))
        .then(function (r) { return r && r.status === 200 ? "found" : r && r.status === 404 ? "notfound" : "unreachable"; },
          function () { return "unreachable"; });
    } catch (e) { return Promise.resolve("unreachable"); }
  }

  /** The first-visit steps: "ask" -> "name" (yes) | "nogh" (no) | "done" (skip); "nogh" goes on to "name" once the account is made, or to "done" after the Discord message. */
  function joinStep(step, action) {
    var next = {
      ask: { yes: "name", no: "nogh", skip: "done" },
      name: { back: "ask", send: "done", skip: "done" },
      nogh: { back: "ask", created: "name", sent: "done" }
    };
    return (next[step] && next[step][action]) || step;
  }

  /** Who this person is, kept once for every project (the tester pages share one address, so one browser key): "tester:me". Untrusted data:
   *  one line of plain text each, capped, never HTML. Gives { first, discord, github } or null when it cannot be used to join (no first
   *  name, or no GitHub name that could be real). */
  function parseMe(raw) {
    var o;
    try { o = JSON.parse(raw || ""); } catch (e) { return null; }
    if (!o || typeof o !== "object") return null;
    var me = { first: cleanField(o.first, 40), discord: cleanField(o.discord, 40), github: cleanField(o.github, 80) };
    return me.first && isGithubName(me.github) ? me : null;
  }

  /** What is saved under "tester:me", or "" when these details could not join anything. */
  function buildMe(first, discord, github) {
    var me = { first: cleanField(first, 40), discord: cleanField(discord, 40), github: cleanField(github, 80) };
    return me.first && isGithubName(me.github) ? JSON.stringify(me) : "";
  }

  /** "again" (the Welcome back card) when this browser knows the person, else "ask" (the first screen, as ever). */
  function welcomeStep(me) {
    return me ? "again" : "ask";
  }

  var api = {
    parseMe: parseMe, buildMe: buildMe, welcomeStep: welcomeStep,
    joinSent: joinSent, joinOffered: joinOffered, startView: startView, parseCodes: parseCodes, fieldFromHash: fieldFromHash,
    normalizeCode: normalizeCode, codeFromHash: codeFromHash,isGithubName: isGithubName, buildJoinBody: buildJoinBody,
    buildJoinLink: buildJoinLink, buildJoinMessage: buildJoinMessage, checkGithubName: checkGithubName, joinStep: joinStep, cleanDiscord: cleanDiscord, discordLine: discordLine, cleanInstallId: cleanInstallId, idFromHash: idFromHash, cleanField: cleanField, canSendJoin: canSendJoin, hasDetails: hasDetails, productName: productName,
    KINDS: KINDS, kindName: kindName, filterKinds: filterKinds, kindButtons: kindButtons,
    splitArea: splitArea, isValidRepo: isValidRepo, cleanBuild: cleanBuild, buildFromQuery: buildFromQuery,
    isReleaseUrl: isReleaseUrl, normalizeData: normalizeData, areaCounts: areaCounts, filterItems: filterItems, countPicks: countPicks, togglePick: togglePick,
    updateAvailable: updateAvailable, buildRanks: buildRanks, groupItems: groupItems, cardCounts: cardCounts, cardOpen: cardOpen, withChoice: withChoice, groupBuilds: groupBuilds, groupOpen: groupOpen, withFold: withFold, parseSaved: parseSaved, cardLabel: cardLabel, areaColor: areaColor,
    pageOf: pageOf, pageItems: pageItems, canAnswer: canAnswer, statusRuns: statusRuns, bannerCount: bannerCount,
    storageKey: storageKey, loadSaved: loadSaved, isSubmitted: isSubmitted, unsent: unsent, reportMaps: reportMaps, buildReportBody: buildReportBody,
    buildReportLink: buildReportLink, buildBugLink: buildBugLink, buildIdeaLink: buildIdeaLink, buildFeatureLink: buildFeatureLink,
    buildDiscordSummary: buildDiscordSummary, MAX_LINK: MAX_LINK
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof document === "undefined") return;

  // ---------- the page ----------

  var $ = function (id) { return document.getElementById(id); };
  var store = {
    get: function (k) { try { return root.localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { root.localStorage.setItem(k, v); } catch (e) { /* private mode: picks just aren't remembered */ } },
    keys: function () {
      var out = [];
      try { for (var i = 0; i < root.localStorage.length; i++) out.push(root.localStorage.key(i)); } catch (e) { return []; }
      return out;
    }
  };

  var data = null;
  var key = "";
  var picks = {};
  var notes = {};
  var submitted = {}; // item id -> { answer, at }: sent by the tester ("I've submitted"); saved with the ticks
  var SUB = "~submitted"; // the fold key of the Submitted card
  var area = ""; // the chip last chosen ("" = All)
  var kinds = []; // the kind buttons that are on (none = everything); not saved, like the search
  var page = "open"; // "open" (Open Issues) or "resolved" (Resolved Issues)
  var opened = {}; // area -> true: the cards the tester opened by hand (saved); a card not in here is closed
  var fixes = {}; // item id -> the last fix seen for it (saved): a different one means the answer is out of date
  var folds = {}; // "area<TAB>build" -> true/false: the tester's own choice for a build group inside an area card; unset = newest open, older closed
  var cards = {}; // area -> { section, head, count, list, items }
  var query = "";
  var build = "";
  var rows = {}; // item id -> { el, update() }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function setTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    var b = $("theme");
    var name = t === "dark" ? "Light" : "Dark";
    b.textContent = t === "dark" ? "\u2600\uFE0E" : "\u263E"; // sun / moon
    b.title = name;
    b.setAttribute("aria-label", name);
  }

  function initTheme() {
    var saved = store.get("tester:theme");
    setTheme(saved === "light" || saved === "dark" ? saved : "dark");
    $("theme").addEventListener("click", function () {
      var next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      store.set("tester:theme", next);
      setTheme(next);
    });
  }

  function savePicks() { store.set(key, JSON.stringify({ picks: picks, notes: notes, opened: opened, folds: folds, submitted: submitted, fixes: fixes })); }

  function loadPicks() {
    var o = loadSaved(data, store.get, store.keys());
    fixes = o.fixes;
    picks = o.picks;
    notes = o.notes;
    opened = o.opened;
    folds = o.folds;
    submitted = o.submitted;
    savePicks(); // so what was dropped stays dropped, even if the item comes back
  }

  // What this page's list still holds. Cards and folds are remembered per page (Open Issues keeps the plain area name).
  function act() { return unsent(pageItems(data.items, page), picks, submitted); }
  function cardKey(name) { return (page === "resolved" ? "~r:" : "") + name; }

  // One kind's icon, in the text's own colour.
  function kindIcon(id) {
    var NS = "http://www.w3.org/2000/svg";
    var make = function (tag, attrs) {
      var n = document.createElementNS(NS, tag);
      Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
      return n;
    };
    var svg = make("svg", { width: 13, height: 13, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": 1.5,
      "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", focusable: "false" });
    KINDS.forEach(function (k) {
      if (k[0] === id) k[2].forEach(function (shape) { svg.appendChild(make(shape[0], shape[1])); });
    });
    return svg;
  }

  // An item's title, with its kind's icon in front (the name on hover and for screen readers).
  function titleLine(it) {
    var box = el("div", "item-title");
    var name = kindName(it.change);
    if (name) {
      var icon = el("span", "ct");
      icon.title = name;
      icon.setAttribute("role", "img");
      icon.setAttribute("aria-label", name);
      icon.appendChild(kindIcon(it.change));
      box.appendChild(icon);
    }
    box.appendChild(document.createTextNode(it.title));
    return box;
  }

  // What the box under an item says for each answer that has one.
  var REPORT_BOX = {
    idea: {
      label: "What would make this better? (Marked as working.)",
      button: "Open a prefilled feature request",
      cls: "out-idea",
      caption: "Opens a separate GitHub request with this item and your build filled in. It still counts as working in Send my results below.",
      link: buildIdeaLink
    },
    off: {
      label: "What went wrong? (optional)",
      button: "Open a prefilled bug report",
      cls: "out-warn",
      caption: "Opens a separate GitHub bug report with this item and your build filled in. Your passes still go in Send my results below.",
      link: buildBugLink
    }
  };

  function makeRow(it) {
    var li = el("li", "item");
    var main = el("div", "item-main");
    main.appendChild(titleLine(it));
    if (it.look) main.appendChild(el("div", "item-look", it.look));
    if (!canAnswer(it)) {
      li.appendChild(main);
      return li;
    }

    var offBox = el("div", "off-box");
    offBox.hidden = true;
    var noteLbl = el("label", "sr-or-small");
    var nid = "note-" + it.id;
    noteLbl.setAttribute("for", nid);
    var note = el("textarea", "input note");
    note.id = nid;
    note.rows = 2;
    note.maxLength = MAX_NOTE;
    note.value = notes[it.id] || "";
    var link = el("a");
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    offBox.appendChild(noteLbl);
    offBox.appendChild(note);
    offBox.appendChild(link);
    var caption = el("div", "tiny");
    offBox.appendChild(caption);
    main.appendChild(offBox);

    var seg = el("div", "seg");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Result for " + it.title);
    var opts = [["works", "Works"], ["idea", "Idea"], ["off", "Issue"]];
    var btns = {};
    opts.forEach(function (o) {
      var b = el("button", "seg-opt seg-" + o[0], o[1]);
      b.type = "button";
      btns[o[0]] = b;
      b.addEventListener("click", function () {
        togglePick(picks, it.id, o[0]);
        update();
        afterPick(it.area);
        savePicks();
        renderBar();
      });
      seg.appendChild(b);
    });

    note.addEventListener("input", function () {
      notes[it.id] = note.value;
      savePicks();
      setHref();
    });

    function setHref() {
      var box = REPORT_BOX[picks[it.id]];
      if (box) link.href = box.link(data, it, build, notes[it.id] || "");
    }

    function update() {
      var p = picks[it.id] || "untested";
      opts.forEach(function (o) { btns[o[0]].setAttribute("aria-pressed", p === o[0] ? "true" : "false"); });
      li.className = "item" + (isAnswer(p) ? " is-" + p : "");
      var box = REPORT_BOX[p];
      offBox.hidden = !box;
      if (!box) return;
      noteLbl.textContent = box.label;
      link.textContent = box.button;
      link.className = "btn report-btn " + box.cls;
      caption.textContent = box.caption;
      setHref();
    }
    update();
    li.appendChild(main);
    li.appendChild(seg);
    rows[it.id] = { update: update };
    return li;
  }

  // The chips are quick jumps: they scroll to an area's card and open it. All goes back to the top of the list.
  function renderChips() {
    var box = $("chips");
    box.textContent = "";
    var searched = filterItems(act(), "", query);
    var shown = filterKinds(searched, kinds);
    var have = {};
    areaCounts(shown).forEach(function (a) { have[a.name] = a.count; });
    // Same sort as the cards (groupItems), so left to right matches top to bottom.
    var list = [{ name: "", label: "All", count: shown.length }].concat(
      groupItems(act(), data.items, data.buildOrder).map(function (g) { return { name: g.area, label: g.area, count: have[g.area] || 0 }; }));
    if (area && !have[area] && !list.some(function (c) { return c.name === area; })) area = "";
    // A picked kind lowers these counts: pad to the old width (figure spaces, same width as a digit) so no chip moves.
    var wide = {};
    areaCounts(searched).forEach(function (a) { wide[a.name] = String(a.count).length; });
    wide[""] = String(searched.length).length;
    list.forEach(function (c) {
      var n = String(c.count);
      while (kinds.length && n.length < (wide[c.name] || 1)) n = "\u2007" + n;
      var b = el("button", "chip" + (c.name === area ? " on" : ""), c.label + " " + n);
      b.type = "button";
      b.setAttribute("aria-pressed", c.name === area ? "true" : "false");
      if (c.name && c.count === 0) b.disabled = true;
      b.addEventListener("click", function () { jumpTo(c.name); });
      box.appendChild(b);
    });
    renderKinds(searched);
  }

  // The kind buttons: filters (pick one or several), with their icons and names, so they double as the key.
  function renderKinds(items) {
    var box = $("kinds");
    box.textContent = "";
    var list = kindButtons(items, kinds);
    box.hidden = list.length === 0;
    list.forEach(function (k) {
      var b = el("button", "chip" + (k.on ? " on" : ""));
      b.type = "button";
      b.setAttribute("aria-pressed", k.on ? "true" : "false");
      b.appendChild(kindIcon(k.id));
      b.appendChild(document.createTextNode(k.name + " " + k.count));
      b.addEventListener("click", function () {
        var at = kinds.indexOf(k.id);
        if (at === -1) kinds.push(k.id); else kinds.splice(at, 1);
        var left = box.scrollLeft;
        renderChips();
        renderList();
        // The row was rebuilt: keep where it was scrolled to, and the keyboard on the same button.
        box.scrollLeft = left;
        var again = kindButtons(items, kinds).map(function (x) { return x.id; }).indexOf(k.id);
        if (again !== -1 && box.children[again]) box.children[again].focus();
      });
      box.appendChild(b);
    });
  }

  // Height of whatever is pinned at the top right now (the wrapper, or the bits that stay pinned on a short window).
  function pinnedHeight() {
    var pin = $("pin"), cs = root.getComputedStyle;
    if (!pin || !cs) return 0;
    if (cs(pin).position === "sticky") return pin.offsetHeight;
    var h = 0;
    Array.prototype.forEach.call(pin.children, function (el) {
      if (!el.hidden && cs(el).position === "sticky") h += el.offsetHeight;
    });
    return h;
  }

  // Empty room under the last card (CSS `.room::after`) so it can scroll up under the pinned block like the others.
  // Only switched on when the page already scrolls, so a short page gets no scrollbar it did not need.
  function fitSpacer() {
    var box = $("list");
    if (!box || !root.document || !root.innerHeight) return;
    box.classList.remove("room");
    if (box.offsetParent === null) return;
    if (root.document.documentElement.scrollHeight > root.innerHeight + 1) box.classList.add("room");
  }

  function scrollBelowPin(el) {
    var top = el.getBoundingClientRect().top + (root.pageYOffset || 0) - pinnedHeight() - 8;
    root.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }

  function jumpTo(name) {
    area = name;
    if (name && cards[name]) {
      opened = withChoice(opened, cardKey(name), true);
      setOpen(name, true);
      savePicks();
      scrollBelowPin(cards[name].section);
    } else if (!name) {
      scrollBelowPin($("list"));
    }
    renderChips();
  }

  if (root.addEventListener) root.addEventListener("resize", function () { fitSpacer(); });

  function setOpen(name, open) {
    var c = cards[name];
    c.section.className = "acard" + (open ? " open" : "");
    c.head.setAttribute("aria-expanded", open ? "true" : "false");
    c.list.hidden = !open;
    fitSpacer();
  }

  function refreshCard(name) {
    var c = cards[name];
    if (!c) return;
    c.count.textContent = cardLabel(cardCounts(c.items, picks), page);
    groupBuilds(c.items, data.items, data.buildOrder).forEach(function (bg, i) {
      var h = c.list.children[i] && c.list.children[i].querySelector(".bhead-count");
      if (h) h.textContent = cardLabel(cardCounts(bg.items, picks), page);
    });
  }

  // Answering only updates the count: a card never opens or closes itself.
  function afterPick(name) {
    refreshCard(name);
  }

  // One build heading inside an area card, with its own fold. The heading is just the build name (or "Earlier").
  function makeBuildGroup(area, bg, isNewest) {
    var li = el("li", "bgroup");
    var head = el("button", "bhead");
    head.type = "button";
    var arrow = el("span", "bhead-arrow", "▸");
    var name = el("span", "bhead-name", bg.label);
    head.appendChild(arrow);
    head.appendChild(name);
    head.appendChild(el("span", "bhead-count", cardLabel(cardCounts(bg.items, picks), page)));
    var list = el("ul", "bgroup-list");
    list.id = "bg-" + Object.keys(rows).length + "-" + Math.floor(Math.random() * 1e6);
    head.setAttribute("aria-controls", list.id);
    statusRuns(bg.items).forEach(function (run) {
      if (run.label) {
        var line = el("li", "status-line status-" + run.status);
        line.appendChild(el("span", "sub-dot", ""));
        line.appendChild(document.createTextNode(" " + run.label));
        list.appendChild(line);
      }
      run.items.forEach(function (it) { list.appendChild(makeRow(it)); });
    });
    function show(open) {
      li.className = "bgroup" + (open ? " open" : "");
      head.setAttribute("aria-expanded", open ? "true" : "false");
      list.hidden = !open;
      fitSpacer();
    }
    show(groupOpen(folds, cardKey(area), bg.build, isNewest, narrowed()));
    head.addEventListener("click", function () {
      var open = !list.hidden;
      folds = withFold(folds, cardKey(area), bg.build, !open);
      show(!open);
      savePicks();
    });
    li.appendChild(head);
    li.appendChild(list);
    return li;
  }

  function makeCard(g) {
    var section = el("section", "acard");
    var colour = areaColor(g.area);
    section.setAttribute("data-colour", String(colour));
    var head = el("button", "acard-head");
    head.type = "button";
    var lid = "acard-" + Object.keys(cards).length;
    head.appendChild(el("span", "acard-name", g.area));
    var count = el("span", "acard-count", "");
    head.appendChild(count);
    head.appendChild(el("span", "acard-arrow", "▸"));
    head.setAttribute("aria-controls", lid);
    var ul = el("ul", "acard-list");
    ul.id = lid;
    groupBuilds(g.items, data.items, data.buildOrder).forEach(function (bg, i) { ul.appendChild(makeBuildGroup(g.area, bg, i === 0)); });
    section.appendChild(head);
    section.appendChild(ul);
    cards[g.area] = { section: section, head: head, count: count, list: ul, items: g.items };
    refreshCard(g.area);
    head.addEventListener("click", function () {
      var open = !cards[g.area].list.hidden;
      // While searching the cards are open for the matches; a click then still records what the tester chose.
      opened = withChoice(opened, cardKey(g.area), !open);
      setOpen(g.area, !open);
      savePicks();
    });
    return section;
  }

  // The Submitted card, always last: what the tester sent, with their answer. Closed unless they opened it.
  function renderSubmitted(box) {
    var done = filterKinds(pageItems(data.items, page), kinds).filter(function (it) { return isSubmitted(it, picks, submitted); });
    if (!done.length) return;
    var section = el("section", "acard");
    section.setAttribute("data-colour", "0");
    var head = el("button", "acard-head");
    head.type = "button";
    head.appendChild(el("span", "acard-name", "Submitted"));
    head.appendChild(el("span", "acard-count", done.length + (done.length === 1 ? " item" : " items")));
    head.appendChild(el("span", "acard-arrow", "▸"));
    var ul = el("ul", "acard-list");
    ul.id = "acard-submitted";
    head.setAttribute("aria-controls", ul.id);
    done.forEach(function (it) {
      var li = el("li", "item sub-item sub-" + submitted[it.id].answer);
      var main = el("div", "item-main");
      main.appendChild(titleLine(it));
      var st = el("div", "item-look");
      st.appendChild(el("span", "sub-dot", ""));
      st.appendChild(document.createTextNode(" " + it.area + " · " + ANSWER_WORDS[submitted[it.id].answer]));
      main.appendChild(st);
      var undo = el("button", "btn ghost", "Undo");
      undo.type = "button";
      undo.addEventListener("click", function () {
        delete submitted[it.id];
        savePicks();
        renderChips();
        renderList();
        renderBar();
        renderCount();
      });
      li.appendChild(main);
      li.appendChild(undo);
      ul.appendChild(li);
    });
    section.appendChild(head);
    section.appendChild(ul);
    cards[SUB] = { section: section, head: head, count: null, list: ul, items: done };
    head.addEventListener("click", function () {
      var open = !cards[SUB].list.hidden;
      opened = withChoice(opened, cardKey(SUB), !open);
      setOpen(SUB, !open);
      savePicks();
    });
    box.appendChild(section);
    setOpen(SUB, cardOpen(opened, cardKey(SUB), false));
  }

  function narrowed() { return !!query.trim() || kinds.length > 0; }

  function renderList() {
    var box = $("list");
    box.textContent = "";
    rows = {};
    cards = {};
    var shown = filterKinds(filterItems(act(), "", query), kinds);
    groupItems(shown, data.items, data.buildOrder).forEach(function (g) {
      var section = makeCard(g);
      box.appendChild(section);
      // While searching or filtering by kind every card with a match is open so the matches show (not saved); otherwise only what
      // the tester opened.
      setOpen(g.area, cardOpen(opened, cardKey(g.area), narrowed()));
    });
    renderSubmitted(box);
    $("nomatch").hidden = shown.length > 0 || act().length === 0;
    $("empty").hidden = page !== "open" || act().length > 0;
    $("tester-note").hidden = page !== "open" || !data.testerNote;
    var none = pageItems(data.items, page).length === 0;
    $("empty-resolved").hidden = page !== "resolved" || !none;
    $("has-items").hidden = none;
    fitSpacer();
  }

  function renderBar() {
    // Both pages' answers: that is what Send my results sends.
    var c = countPicks(unsent(data.items, picks, submitted).filter(canAnswer), picks);
    $("counts").textContent = countLine(c);
  }

  function show(view) {
    $("view-welcome").hidden = view !== "welcome";
    $("view-list").hidden = view !== "list";
    $("view-send").hidden = view !== "send";
    $("bar").hidden = view !== "list" || !data.items.some(canAnswer);
    $("filters").hidden = view !== "list" || pageItems(data.items, page).length === 0;
    $("searchbox").hidden = view !== "list" || data.items.length === 0;
    $("pages").hidden = $("searchbox").hidden;
    if (view === "send") { prepareSend(); $("send-title").focus(); }
    else root.scrollTo(0, 0);
  }

  function prepareSend() {
    var r = buildReportLink(data, build, picks, notes, submitted);
    var gh = $("open-gh");
    var copy = $("copy-results");
    var tooLong = $("too-long");
    if (!r.url) {
      gh.hidden = true;
      copy.hidden = true;
      tooLong.textContent = "This page isn't connected to a GitHub project, so use Copy results for Discord below.";
      return;
    }
    gh.hidden = r.tooLong;
    copy.hidden = !r.tooLong;
    tooLong.textContent = r.tooLong ? "Your results are too long for a link, so copy them and paste them into a new test report on GitHub." : "";
    if (!r.tooLong) gh.href = r.url;
    copy.onclick = function () { copyText(r.body, "copied-gh"); };
    $("copy-discord").onclick = function () { copyText(buildDiscordSummary(data, build, picks, notes, submitted), "copied-discord"); };
    $("copied-gh").textContent = "";
    $("copied-discord").textContent = "";
    var hasGh = !!data.repo;
    $("gh-section").hidden = !hasGh;
    $("gh-open-new").href = hasGh ? issueBase(data.repo) + "?" + q({ template: "test-report.yml" }) : "#";
    $("gh-open-new").hidden = !r.tooLong;
  }

  function copyText(text, statusId) {
    var s = $(statusId);
    function ok() { s.textContent = "Copied ✓"; }
    function fail() { s.textContent = "Couldn't copy. Select the text and copy it yourself."; fallbackShow(text, s); }
    if (root.navigator && root.navigator.clipboard && root.navigator.clipboard.writeText) {
      root.navigator.clipboard.writeText(text).then(ok, fail);
    } else fail();
  }

  function fallbackShow(text, s) {
    var ta = s.parentNode.querySelector("textarea.fallback");
    if (!ta) {
      ta = el("textarea", "input fallback");
      ta.readOnly = true;
      ta.rows = 6;
      s.parentNode.appendChild(ta);
    }
    ta.value = text;
    ta.focus();
    ta.select();
  }

  // The note to testers, as elements (note.js). What is saved is the text of the note the tester folded away, so a changed one
  // shows open again.
  function foldedNoteKey() { return "tester:notefolded:" + data.project; }

  function showNoteFold(open) {
    var b = $("tnote-toggle");
    var name = open ? "Hide note" : "Show note";
    b.title = name;
    b.setAttribute("aria-label", name);
    b.setAttribute("aria-expanded", open ? "true" : "false");
    $("tnote-body").hidden = !open;
    $("tnote-head").hidden = open;
  }

  function renderNote() {
    if (!data.testerNote || !root.TesterNote) return;
    $("tnote-body").appendChild(root.TesterNote.render(data.testerNote, document));
    var open = store.get(foldedNoteKey()) !== data.testerNote;
    showNoteFold(open);
    $("tnote-toggle").addEventListener("click", function () {
      open = !open;
      store.set(foldedNoteKey(), open ? "" : data.testerNote);
      showNoteFold(open);
      fitSpacer();
    });
  }

  function renderCount() { $("count").textContent = bannerCount(act(), page); }

  function renderPages() {
    ["open", "resolved"].forEach(function (p) {
      var b = $("page-" + p);
      b.className = "btn" + (p === page ? " primary" : "");
      b.setAttribute("aria-pressed", p === page ? "true" : "false");
    });
  }

  function showPage(p) {
    page = p;
    area = "";
    renderPages();
    renderChips();
    renderList();
    renderCount();
    show("list");
  }

  function renderBanner() {
    $("page-title").textContent = data.project + " tester page";
    document.title = data.project + " tester page";
    renderCount();
    $("latest").textContent = data.latestBuild ? "Latest build: " + data.latestBuild : "";
    var dl = $("download");
    if (data.downloadUrl) { dl.href = data.downloadUrl; dl.hidden = false; } else dl.hidden = true;
    // Latest build and Download show only when there is an update (the box is empty for a first-time visitor, so they can download).
    function showUpdate() { $("update").hidden = !updateAvailable(cleanBuild($("build").value), data.latestBuild); }

    var fromUrl = buildFromQuery(root.location.search);
    var saved = cleanBuild(store.get("tester:build:" + data.project) || "");
    // The box shows what the person has installed: empty until they type it or come from the link. Reports without one still name the
    // latest build, as before.
    build = fromUrl || saved || data.latestBuild;
    var inp = $("build");
    inp.value = fromUrl || saved;
    // A build that came from the link is known, so it is plain text, not an editable box. A new link replaces any saved value.
    if (fromUrl) {
      var fixed = $("build-fixed");
      fixed.textContent = fromUrl;
      fixed.hidden = false;
      inp.hidden = true;
      store.set("tester:build:" + data.project, fromUrl);
    }
    showUpdate();
    inp.addEventListener("input", function () {
      var v = cleanBuild(inp.value);
      build = v;
      inp.setAttribute("aria-invalid", v || !inp.value ? "false" : "true");
      if (v) store.set("tester:build:" + data.project, v);
      showUpdate();
      Object.keys(rows).forEach(function (id) { rows[id].update(); });
    });

    var bug = $("bug-link");
    var feat = $("feature-link");
    var bl = buildBugLink(data, null, build, "");
    var fl = buildFeatureLink(data, build);
    bug.hidden = !bl;
    feat.hidden = !fl;
    if (bl) bug.href = bl;
    if (fl) feat.href = fl;
    inp.addEventListener("change", function () {
      if (bl) bug.href = buildBugLink(data, null, build, "");
      if (fl) feat.href = buildFeatureLink(data, build);
    });
  }

  // The first visit: say whether you have a GitHub account, and send a join request if you do. Everything here is optional.
  var welcomeKey = "";
  var checkTimer = 0;
  var checkSeq = 0;
  var checkState = ""; // "", "found", "notfound", "unreachable"

  function welcomeDone() { return store.get(welcomeKey) === "done"; }

  function codeNow() {
    var c = normalizeCode($("join-code").value);
    if (c) store.set("tester:code:" + data.project, c);
    return c;
  }

  function setStep(step) {
    ["ask", "name", "nogh", "again"].forEach(function (s) { $("w-" + s).hidden = s !== step; });
    if (step === "name") { updateSend(); $("gh-name").focus(); }
    if (step === "nogh") setSignupPrimary(1);
  }

  // One primary button at a time: step 1 first; once "Create a GitHub account" was pressed the primary moves to step 2 (class change only).
  function setSignupPrimary(n) {
    $("gh-signup").className = "btn" + (n === 1 ? " primary" : "");
    $("w-created").className = "btn" + (n === 2 ? " primary" : "");
  }

  // The reminder under the list stays until Done is pressed (kept in the browser).
  function noteKey() { return "tester:joinnote:" + data.project; }
  function showJoinNote() { $("join-note").hidden = store.get(noteKey()) !== "open"; }

  function sentKey() { return "tester:joinsent:" + data.project; }
  function hasSentJoin() { return joinSent(store.get(sentKey()), store.get(noteKey())); }

  function codesKey() { return "tester:codes:" + data.project; }
  function welcomedCodes() { return parseCodes(store.get(codesKey())); }

  // Remember the link's code and the one in the box, so neither opens the welcome again. A sent one stays sent.
  function rememberCodes(how) {
    var codes = welcomedCodes();
    [codeFromHash(root.location.hash), codeNow()].forEach(function (c) { if (c && codes[c] !== "sent") codes[c] = how; });
    store.set(codesKey(), JSON.stringify(codes));
  }

  function skippedCode() {
    return welcomedCodes()[codeFromHash(root.location.hash) || normalizeCode(store.get("tester:code:" + data.project) || "")] === "skip";
  }

  function finishWelcome(joinOpened) {
    store.set(welcomeKey, "done");
    if (joinOpened) store.set(noteKey(), "open");
    showJoinNote();
    show("list");
  }

  // A request went out (GitHub or Discord). With no id in the link the header button goes, even where the browser can't remember it;
  // with one it stays until the published list knows the install.
  function sentJoin(onGitHub) {
    store.set(sentKey(), "yes");
    rememberCodes("sent");
    if (!idFromHash(root.location.hash)) $("join-link").hidden = true;
    finishWelcome(onGitHub);
  }

  function skipWelcome() {
    rememberCodes("skip");
    if (skippedCode()) $("join-link").hidden = false;
    finishWelcome(false);
  }

  // The person this browser already knows, kept once for every project.
  var ME = "tester:me";
  function knownMe() { return parseMe(store.get(ME)); }
  function rememberMe(first, discord, github) {
    var v = buildMe(first, discord, github);
    if (v) store.set(ME, v);
  }

  // The Welcome back card: their own saved details, written as text nodes. Join as <first name> opens the same pre-filled GitHub request.
  function renderAgain(me) {
    $("a-product").textContent = productName(data.project);
    var who = $("a-who");
    who.textContent = "";
    who.appendChild(el("b", null, me.first));
    who.appendChild(document.createTextNode(" \u00b7 GitHub "));
    who.appendChild(el("b", null, me.github));
    if (me.discord) {
      who.appendChild(document.createTextNode(" \u00b7 Discord "));
      who.appendChild(el("b", null, me.discord));
    }
    $("a-code").value = $("join-code").value;
    $("a-join").textContent = "Join as " + me.first + " \u2197";
    updateAgain(me);
  }

  function updateAgain(me) {
    var link = buildJoinLink(data, me.github, codeNow(), { first: me.first, discord: me.discord, id: installId });
    var a = $("a-join");
    if (link) { a.href = link; a.removeAttribute("aria-disabled"); }
    else { a.removeAttribute("href"); a.setAttribute("aria-disabled", "true"); }
  }

  function openWelcome() {
    var me = knownMe();
    setStep(welcomeStep(me));
    if (me) renderAgain(me);
    $("w-err").textContent = "";
    show("welcome");
    if (me) { $("again-title").focus(); return; }
    $(!cleanField($("w-first").value) ? "w-first" : !cleanField($("w-discord").value) ? "w-discord" : "welcome-title").focus();
  }

  // Step 1's two answers: both boxes first. The line has its space reserved.
  function answerAsk(action) {
    if (!hasDetails($("w-first").value, $("w-discord").value)) {
      $("w-err").textContent = "⚠️ Please enter your first name and Discord handle.";
      $(!cleanField($("w-first").value) ? "w-first" : "w-discord").focus();
      return;
    }
    $("w-err").textContent = "";
    setStep(joinStep("ask", action));
  }

  function nameKey() { return "tester:ghname:" + data.project; }

  // First name and Discord handle are asked once, on step 1; both paths read them.
  var installId = "";
  function whoKey(k) { return "tester:" + k + ":" + data.project; }
  function whoNow() { return { first: $("w-first").value, discord: $("w-discord").value, id: installId }; }

  // A changed name or handle means the copied message is out of date: the button offers the copy again.
  function resetCopied() {
    $("copy-join").textContent = "Copy my join message";
    $("copy-join").className = "btn";
  }

  function initWho() {
    // An invite link's details fill the boxes the first time its code is seen; after that what the tester typed wins.
    var code = codeFromHash(root.location.hash);
    var fresh = !!code && store.get(whoKey("linkcode")) !== code;
    if (fresh) store.set(whoKey("linkcode"), code);
    [["first", "name"], ["discord", "discord"]].forEach(function (f) {
      var key = whoKey(f[0]);
      var box = $("w-" + f[0]);
      var saved = cleanField(store.get(key) || "");
      var linked = fieldFromHash(root.location.hash, f[1]);
      box.value = (fresh ? linked || saved : saved || linked);
      if (box.value) store.set(key, box.value);
      box.addEventListener("input", function () {
        store.set(key, cleanField(box.value));
        if (hasDetails($("w-first").value, $("w-discord").value)) $("w-err").textContent = "";
        resetCopied();
        updateSend();
      });
    });
  }

  function setCheck(kind, text) {
    var c = $("gh-check");
    c.textContent = text;
    c.className = "check" + (kind ? " " + kind : "");
  }

  function updateSend() {
    var name = $("gh-name").value.trim();
    var link = buildJoinLink(data, name, codeNow(), whoNow());
    var a = $("join-send");
    var ok = !!link && canSendJoin($("w-first").value, name, checkState);
    if (ok) { a.href = link; a.removeAttribute("aria-disabled"); }
    else { a.removeAttribute("href"); a.setAttribute("aria-disabled", "true"); }
  }

  function onNameInput() {
    var name = $("gh-name").value.trim();
    checkState = "";
    checkSeq++;
    root.clearTimeout(checkTimer);
    setCheck("", "");
    updateSend();
    if (!name) return;
    if (!isGithubName(name)) { checkState = "notfound"; setCheck("warn", "That doesn't look like a GitHub name."); updateSend(); return; }
    store.set(nameKey(), name);
    var seq = checkSeq;
    // One look-up, a moment after the person stops typing.
    checkTimer = root.setTimeout(function () {
      checkGithubName(name, root.fetch.bind(root)).then(function (res) {
        if (seq !== checkSeq) return;
        checkState = res;
        if (res === "found") setCheck("ok", "✓ Found on GitHub");
        else if (res === "notfound") setCheck("warn", "⚠️ Not found, check the spelling.");
        else setCheck("", "Couldn't reach GitHub to check. You can carry on.");
        updateSend();
      });
    }, 500);
  }

  // The line under "Copy my join message": built from the settings' pieces as text nodes, one new-tab link and bold words.
  function renderDiscordLine() {
    var box = $("discord-line");
    box.textContent = "";
    discordLine(data.discord).forEach(function (p) {
      if (p.kind === "link") {
        var a = el("a", null, p.text);
        a.href = p.href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        box.appendChild(a);
      } else if (p.kind === "bold") box.appendChild(el("b", null, p.text));
      else box.appendChild(document.createTextNode(p.text));
    });
  }

  function copyJoinMessage() {
    var text = buildJoinMessage(data, codeNow(), whoNow());
    var s = $("copied-join");
    function ok() {
      $("copy-join").textContent = "Copied ✓";
      $("copy-join").className = "btn copied";
      $("w-sent").className = "btn primary";
      $("w-sent").removeAttribute("tabindex");
      s.textContent = "";
    }
    function fail() { s.textContent = "Couldn't copy. Select the text and copy it yourself."; fallbackShow(text, s); }
    if (root.navigator && root.navigator.clipboard && root.navigator.clipboard.writeText) root.navigator.clipboard.writeText(text).then(ok, fail);
    else fail();
  }

  function initWelcome() {
    welcomeKey = "tester:welcome:" + data.project;
    var code = codeFromHash(root.location.hash) || normalizeCode(store.get("tester:code:" + data.project) || "");
    $("join-code").value = code;
    $("w-product").textContent = productName(data.project);
    $("w-long").textContent = data.longName || productName(data.project);
    installId = idFromHash(root.location.hash) || cleanInstallId(store.get("tester:id:" + data.project) || "");
    if (installId) store.set("tester:id:" + data.project, installId);
    initWho();
    // A browser that sent a join request before the details were kept once: keep them now.
    if (!knownMe() && hasSentJoin()) rememberMe(store.get(whoKey("first")), store.get(whoKey("discord")), store.get(nameKey()));
    var savedName = store.get(nameKey()) || "";
    if (isGithubName(savedName)) { $("gh-name").value = savedName; onNameInput(); }
    renderDiscordLine();
    $("join-code").addEventListener("input", function () { codeNow(); resetCopied(); updateSend(); });
    $("w-yes").addEventListener("click", function () { answerAsk("yes"); });
    $("w-no").addEventListener("click", function () { answerAsk("no"); });
    $("w-skip").addEventListener("click", skipWelcome);
    $("w-skip2").addEventListener("click", skipWelcome);
    $("a-skip").addEventListener("click", skipWelcome);
    $("a-code").addEventListener("input", function () {
      $("join-code").value = $("a-code").value;
      var me = knownMe();
      if (me) updateAgain(me);
      resetCopied();
    });
    $("a-other").addEventListener("click", function () {
      store.set(ME, "");
      setStep("ask");
      $(!cleanField($("w-first").value) ? "w-first" : !cleanField($("w-discord").value) ? "w-discord" : "welcome-title").focus();
    });
    $("a-join").addEventListener("click", function (e) {
      if ($("a-join").getAttribute("aria-disabled") === "true") { e.preventDefault(); return; }
      sentJoin(true);
    });
    $("w-back").addEventListener("click", function () { setStep(joinStep("name", "back")); });
    $("w-back2").addEventListener("click", function () { setStep(joinStep("nogh", "back")); });
    $("gh-signup").addEventListener("click", function () { setSignupPrimary(2); });
    $("w-created").addEventListener("click", function () { setStep(joinStep("nogh", "created")); });
    $("w-sent").addEventListener("click", function () { codeNow(); sentJoin(false); });
    $("join-link").addEventListener("click", openWelcome);
    $("join-link").hidden = !joinOffered(idFromHash(root.location.hash), data.testers, hasSentJoin(), skippedCode());
    // Another invite link pasted into this tab only changes the fragment: load it like a fresh visit.
    if (root.addEventListener) root.addEventListener("hashchange", function () { root.location.reload(); });
    $("join-done").addEventListener("click", function () { store.set(noteKey(), "done"); showJoinNote(); });
    $("gh-name").addEventListener("input", onNameInput);
    // The tip shows on hover and focus (CSS). Some phones don't focus a button on tap, so do it here; Escape closes it.
    $("gh-info").addEventListener("click", function () { $("gh-info").focus(); });
    $("gh-info").addEventListener("keydown", function (e) { if (e.key === "Escape") $("gh-info").blur(); });
    // The link opens GitHub in a new tab; this page moves on to the list so it is waiting when they tab back.
    $("join-send").addEventListener("click", function (e) {
      if ($("join-send").getAttribute("aria-disabled") === "true" || !$("join-send").getAttribute("href")) { e.preventDefault(); return; }
      rememberMe($("w-first").value, $("w-discord").value, $("gh-name").value.trim());
      sentJoin(true);
    });
    $("copy-join").addEventListener("click", copyJoinMessage);
    setStep("ask");
  }

  function start(raw) {
    data = normalizeData(raw);
    key = storageKey(data);
    loadPicks();
    renderNote();
    renderBanner();
    renderPages();
    renderChips();
    renderList();
    renderBar();
    $("search").addEventListener("input", function (e) { query = e.target.value; renderChips(); renderList(); });
    $("page-open").addEventListener("click", function () { showPage("open"); });
    $("page-resolved").addEventListener("click", function () { showPage("resolved"); });
    showJoinNote();
    $("send").addEventListener("click", function () { show("send"); });
    $("back").addEventListener("click", function () { show("list"); });
    // The only thing that marks results as sent: the page never guesses. Answered items move to the Submitted card.
    $("submitted").addEventListener("click", function () {
      var at = new Date().toISOString();
      data.items.filter(canAnswer).forEach(function (it) {
        var p = picks[it.id];
        if (isAnswer(p) && !isSubmitted(it, picks, submitted)) submitted[it.id] = { answer: p, at: at };
      });
      savePicks();
      renderChips();
      renderList();
      renderBar();
      renderCount();
      show("list");
    });
    // Joining comes first for an unknown install or a first visit; a page with no GitHub project behind it has nothing to join.
    if (isValidRepo(data.repo)) {
      initWelcome();
      var linked = codeFromHash(root.location.hash);
      var newCode = !!linked && !welcomedCodes()[linked];
      if (startView(idFromHash(root.location.hash), data.testers, welcomeDone(), hasSentJoin(), newCode) === "welcome") { openWelcome(); return; }
    }
    show("list");
  }

  function fail() {
    $("page-title").textContent = "Tester page";
    $("has-items").hidden = true;
    $("tester-note").hidden = true;
    $("filters").hidden = true;
    $("searchbox").hidden = true;
    $("empty").hidden = true;
    $("empty-resolved").hidden = true;
    $("pages").hidden = true;
    $("bar").hidden = true;
    $("load-error").hidden = false;
    $("banner").hidden = true;
  }

  initTheme();
  fetch("data.json", { cache: "no-cache" }).then(function (r) {
    if (!r.ok) throw new Error("bad status");
    return r.json();
  }).then(start, fail);
})(typeof window !== "undefined" ? window : this);
