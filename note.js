// @ts-nocheck
/* Tester page: the note to testers, from Markdown to elements.
 *
 * One renderer for the public page (a plain script, before tester.js) and the board's Preview (src/lib/testerNote.ts), so the two
 * cannot differ. Sets `TesterNote` on the global object.
 *
 * Safety rules the code keeps on purpose:
 *   - Everything is built with createElement / createTextNode, never from HTML, so typed tags show as text.
 *   - The only attributes ever set are a link's href, target and rel, and a numbered list's start.
 *   - A link must start with https://. Anything else, images included, stays as the characters that were typed.
 *   - No lookbehind in the patterns: an older phone browser would refuse the whole file.
 */
(function (root) {
  "use strict";

  var MAX = 2000;

  // Escape, code, image, link, bold italic, bold, bold, italic, italic.
  var INLINE = "\\\\([\\\\`*_\\[\\]()#+\\-.!>])" +
    "|`([^`\\n]+)`" +
    "|(!\\[[^\\]\\n]*\\]\\([^)\\n]*\\))" +
    "|\\[([^\\]\\n]+)\\]\\((https:\\/\\/(?:[^\\s()]|\\([^\\s()]*\\))+)\\)" +
    "|\\*\\*\\*(?=[^\\s*])([\\s\\S]*?[^\\s*])\\*\\*\\*" +
    "|\\*\\*(?=\\S)([\\s\\S]*?\\S)\\*\\*" +
    "|__(?=\\S)([\\s\\S]*?\\S)__(?![A-Za-z0-9_])" +
    "|\\*(?=[^\\s*])([\\s\\S]*?[^\\s*])\\*" +
    "|_(?=[^\\s_])([\\s\\S]*?[^\\s_])_(?![A-Za-z0-9_])";

  var HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/;
  var ITEM = /^([ \t]*)(?:([-*+])|(\d{1,3})[.)])[ \t]+(.*)$/;

  function make(doc, parent, tag) {
    var e = doc.createElement(tag);
    parent.appendChild(e);
    return e;
  }

  function text(doc, parent, s) {
    if (s) parent.appendChild(doc.createTextNode(s));
  }

  function inline(doc, parent, s) {
    var re = new RegExp(INLINE, "g");
    var done = 0;
    var m;
    while ((m = re.exec(s))) {
      // An underscore inside a word (file_name) is just an underscore.
      if ((m[8] != null || m[10] != null) && /[A-Za-z0-9_]/.test(s.charAt(m.index - 1))) {
        re.lastIndex = m.index + 1;
        continue;
      }
      text(doc, parent, s.slice(done, m.index));
      done = re.lastIndex;
      if (m[1] != null) text(doc, parent, m[1]);
      else if (m[2] != null) text(doc, make(doc, parent, "code"), m[2]);
      else if (m[3] != null) text(doc, parent, m[3]);
      else if (m[4] != null) {
        var a = make(doc, parent, "a");
        a.setAttribute("href", m[5]);
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
        // The recursion below uses its own pattern, so this one keeps its place.
        inline(doc, a, m[4]);
      } else if (m[6] != null) inline(doc, make(doc, make(doc, parent, "strong"), "em"), m[6]);
      else if (m[7] != null || m[8] != null) inline(doc, make(doc, parent, "strong"), m[7] != null ? m[7] : m[8]);
      else inline(doc, make(doc, parent, "em"), m[9] != null ? m[9] : m[10]);
    }
    text(doc, parent, s.slice(done));
  }

  // Lines that belong together, with a line break wherever one was typed.
  function lines(doc, parent, list) {
    list.forEach(function (line, i) {
      if (i) make(doc, parent, "br");
      inline(doc, parent, line);
    });
  }

  /** The note as a document fragment. `doc` is the document to build in. */
  function render(source, doc) {
    var out = doc.createDocumentFragment();
    var all = String(source == null ? "" : source).slice(0, MAX).replace(/\r\n?/g, "\n").split("\n");
    var para = [];
    var open = []; // the lists we are inside, outermost first: { indent, ordered, el, item, lines }

    function flushItem(level) {
      if (level && level.lines) {
        lines(doc, level.item, level.lines);
        level.lines = null;
      }
    }
    function closeLists() {
      flushItem(open[open.length - 1]);
      open = [];
    }
    function closePara() {
      if (para.length) lines(doc, make(doc, out, "p"), para);
      para = [];
    }

    all.forEach(function (raw) {
      var line = raw.replace(/\s+$/, "");
      if (!line) {
        closePara();
        closeLists();
        return;
      }
      var h = HEADING.exec(line);
      if (h) {
        closePara();
        closeLists();
        // The page's own title is the h1.
        inline(doc, make(doc, out, h[1].length === 1 ? "h2" : h[1].length === 2 ? "h3" : "h4"), h[2]);
        return;
      }
      var it = ITEM.exec(line);
      if (it) {
        closePara();
        var indent = it[1].replace(/\t/g, "    ").length;
        var ordered = it[3] != null;
        flushItem(open[open.length - 1]);
        while (open.length && indent < open[open.length - 1].indent) open.pop();
        var top = open[open.length - 1];
        if (top && indent < top.indent + 2 && top.ordered !== ordered) {
          open.pop();
          top = open[open.length - 1];
        }
        if (!top || indent >= top.indent + 2) {
          // A list inside a list sits in the item above it.
          var list = make(doc, top ? top.item : out, ordered ? "ol" : "ul");
          if (ordered && it[3] !== "1") list.setAttribute("start", String(Number(it[3])));
          top = { indent: indent, ordered: ordered, el: list };
          open.push(top);
        }
        top.item = make(doc, top.el, "li");
        top.lines = [it[4]];
        return;
      }
      var last = open[open.length - 1];
      if (last && /^[ \t]/.test(line) && last.lines) {
        last.lines.push(line.replace(/^[ \t]+/, ""));
        return;
      }
      closeLists();
      para.push(line.replace(/^[ \t]+/, ""));
    });
    closePara();
    closeLists();
    return out;
  }

  root.TesterNote = { render: render, MAX: MAX };
})(typeof window !== "undefined" ? window : globalThis);
