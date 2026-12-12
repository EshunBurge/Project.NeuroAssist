/* NeuroAssist shared helpers: theme, menu, transcript storage, export formats. */
(function () {
  "use strict";
  var NA = (window.NA = window.NA || {});
  var THEME_KEY = "neuroassist.theme", SESS_KEY = "neuroassist.sessions.v1";
  var THEMES = ["light", "dark", "contrast"];
  var LABEL = { light: "Light", dark: "Dark", contrast: "High contrast" };

  function safeGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function safeSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  NA.get = safeGet; NA.set = safeSet;
  /* theme and motion also ride along in window.name, so they survive page changes even where storage is blocked */
  function nameGet(k) { try { var o = JSON.parse(window.name || "{}"); return o["na:" + k] || null; } catch (e) { return null; } }
  function nameSet(k, v) { try { var o = {}; try { o = JSON.parse(window.name || "{}") || {}; } catch (e) {} o["na:" + k] = v; window.name = JSON.stringify(o); } catch (e) {} }

  NA.getTheme = function () {
    var t = window.NA_PREF ? NA_PREF.rd(THEME_KEY) : (safeGet(THEME_KEY) || nameGet(THEME_KEY));
    return THEMES.indexOf(t) > -1 ? t : "light";
  };
  NA.setTheme = function (t) {
    if (THEMES.indexOf(t) < 0) t = "light";
    document.documentElement.setAttribute("data-theme", t);
    if (window.NA_PREF) NA_PREF.wr(THEME_KEY, t); else { safeSet(THEME_KEY, t); nameSet(THEME_KEY, t); }
    var b = document.getElementById("theme-btn");
    if (b) b.textContent = "Theme: " + LABEL[t];
    document.dispatchEvent(new CustomEvent("na-theme", { detail: t }));
  };
  document.documentElement.setAttribute("data-theme", NA.getTheme());

  /* motion: on by default unless the visitor asked their system for reduced motion; the header button overrides */
  var MOTION_KEY = "neuroassist.motion";
  NA.motion = function () { return document.documentElement.getAttribute("data-motion") !== "off"; };
  NA.setMotion = function (on) {
    document.documentElement.setAttribute("data-motion", on ? "on" : "off");
    if (window.NA_PREF) NA_PREF.wr(MOTION_KEY, on ? "on" : "off"); else { safeSet(MOTION_KEY, on ? "on" : "off"); nameSet(MOTION_KEY, on ? "on" : "off"); }
    var b = document.getElementById("motion-btn");
    if (b) b.textContent = "Motion: " + (on ? "On" : "Off");
    document.dispatchEvent(new CustomEvent("na-motion", { detail: on }));
  };
  /* keep every page and tab on the chosen mode: back/forward restores, other tabs, and storage that is blocked */
  function resync() {
    if (!window.NA_PREF) return;
    var r = NA_PREF.apply(), b = document.getElementById("theme-btn"), m = document.getElementById("motion-btn");
    if (b) b.textContent = "Theme: " + LABEL[r[0]];
    if (m) m.textContent = "Motion: " + (r[1] === "on" ? "On" : "Off");
  }
  window.addEventListener("pageshow", resync);
  window.addEventListener("storage", resync);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) resync(); });
  /* if nothing can be stored at all, carry the choice in the link itself */
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a[href]");
    if (!a || !window.NA_PREF || a.target === "_blank" || a.origin !== location.origin) return;
    var ok = false; try { localStorage.setItem("na.t", "1"); ok = localStorage.getItem("na.t") === "1"; } catch (x) {}
    if (ok) return;
    try { var u = new URL(a.href); u.searchParams.set("th", document.documentElement.getAttribute("data-theme")); u.searchParams.set("mo", document.documentElement.getAttribute("data-motion")); a.href = u.toString(); } catch (x) {}
  }, true);
  NA.bcp = function (l) { return String(l || "en").replace("cmn-Hans-CN", "zh-CN"); };

  /* sessions */
  NA.sessions = {
    list: function () { try { return JSON.parse(safeGet(SESS_KEY) || "[]"); } catch (e) { return []; } },
    saveAll: function (a) { return safeSet(SESS_KEY, JSON.stringify(a)); },
    get: function (id) { return NA.sessions.list().filter(function (s) { return s.id === id; })[0] || null; },
    upsert: function (s) {
      var a = NA.sessions.list(), i = a.findIndex(function (x) { return x.id === s.id; });
      if (i > -1) a[i] = s; else a.unshift(s);
      return NA.sessions.saveAll(a);
    },
    remove: function (id) { NA.sessions.saveAll(NA.sessions.list().filter(function (s) { return s.id !== id; })); }
  };

  /* formatting */
  function pad(n, w) { n = String(n); while (n.length < w) n = "0" + n; return n; }
  NA.clock = function (ms) {
    var s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return (h ? h + ":" + pad(m, 2) : m) + ":" + pad(s % 60, 2);
  };
  function srtTime(ms) {
    var h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
    return pad(h, 2) + ":" + pad(m, 2) + ":" + pad(s, 2) + "," + pad(Math.floor(ms % 1000), 3);
  }
  NA.toTXT = function (segs, stamps) {
    return segs.map(function (s) { return (stamps ? "[" + NA.clock(s.start) + "] " : "") + (s.who ? s.who + ": " : "") + (s.flag ? "(unclear) " : "") + s.text + (s.tr ? "\n    " + s.tr : ""); }).join("\n");
  };
  NA.toSRT = function (segs) {
    return segs.map(function (s, i) {
      var end = Math.max(s.end, s.start + 1200);
      return (i + 1) + "\n" + srtTime(s.start) + " --> " + srtTime(end) + "\n" + (s.who ? s.who + ": " : "") + s.text + (s.tr ? "\n" + s.tr : "") + "\n";
    }).join("\n");
  };
  NA.toVTT = function (segs) {
    return "WEBVTT\n\n" + segs.map(function (s, i) {
      var end = Math.max(s.end, s.start + 1200);
      return (i + 1) + "\n" + srtTime(s.start).replace(",", ".") + " --> " + srtTime(end).replace(",", ".") + "\n" + (s.who ? s.who + ": " : "") + s.text + (s.tr ? "\n" + s.tr : "") + "\n";
    }).join("\n");
  };
  NA.download = function (name, text, type) {
    var url = URL.createObjectURL(new Blob([text], { type: type || "text/plain" }));
    var a = document.createElement("a");
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  };
  NA.slug = function (s) { return (s || "transcript").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "transcript"; };
  NA.words = function (segs) { return segs.reduce(function (n, s) { return n + s.text.split(/\s+/).filter(Boolean).length; }, 0); };
  NA.esc = function (s) { var d = document.createElement("div"); d.textContent = s; return d.innerHTML; };
  NA.toast = function (msg, host) {
    var t = document.getElementById("toast");
    if (!t) { t = document.createElement("div"); t.id = "toast"; t.className = "toast"; t.setAttribute("role", "status"); (host || document.body).appendChild(t); }
    t.textContent = msg; t.classList.add("show");
    clearTimeout(t._h); t._h = setTimeout(function () { t.classList.remove("show"); }, 2400);
  };

  document.addEventListener("DOMContentLoaded", function () {
    NA.setTheme(NA.getTheme());
    var tb = document.getElementById("theme-btn");
    if (tb) tb.textContent = "Theme: " + LABEL[document.documentElement.getAttribute("data-theme")];
    if (tb) tb.addEventListener("click", function () {
      var cur = document.documentElement.getAttribute("data-theme");
      NA.setTheme(THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length]);
    });
    var mo = document.getElementById("motion-btn");
    if (mo) { mo.textContent = "Motion: " + (NA.motion() ? "On" : "Off"); mo.addEventListener("click", function () { NA.setMotion(!NA.motion()); }); }
    var mb = document.getElementById("menu-btn"), nav = document.getElementById("nav");
    if (mb && nav) mb.addEventListener("click", function () {
      var open = nav.classList.toggle("open"); mb.setAttribute("aria-expanded", open);
    });
    if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) { try { navigator.serviceWorker.register("sw.js").catch(function () {}); } catch (e) {} }
    var y = document.getElementById("year"); if (y) y.textContent = new Date().getFullYear();
  });
})();

/* menu behaviour and the guided tour */
(function () {
  "use strict";
  document.addEventListener("DOMContentLoaded", function () {
    var mb = document.getElementById("menu-btn"), nav = document.getElementById("nav");
    function closeMenu(focus) { if (!nav) return; nav.classList.remove("open"); mb.setAttribute("aria-expanded", "false"); if (focus) mb.focus(); }
    if (mb && nav) {
      document.addEventListener("keydown", function (e) { if (e.key === "Escape" && nav.classList.contains("open")) { closeMenu(true); } });
      document.addEventListener("click", function (e) {
        if (!nav.classList.contains("open")) return;
        if (nav.contains(e.target) || mb.contains(e.target)) { var a = e.target.closest && e.target.closest("a"); if (a) closeMenu(false); return; }
        closeMenu(false);
      });
    }

    /* ---- tour ---- */
    var steps = window.NA_TOUR || [], i = 0, root = null, hole = null, card = null, opener = null;
    function visible(el) { return el && el.getClientRects().length > 0; }
    function live() { return steps.filter(function (s) { return visible(document.querySelector(s.sel)); }); }
    var list = [];
    function place() {
      var s = list[i], el = document.querySelector(s.sel); if (!el) return;
      var r = el.getBoundingClientRect(), pad = 8, vh = innerHeight, vw = innerWidth;
      hole.style.cssText = "top:" + (r.top - pad) + "px;left:" + (r.left - pad) + "px;width:" + (r.width + pad * 2) + "px;height:" + (r.height + pad * 2) + "px";
      var cw = Math.min(360, vw - 24), ch = card.offsetHeight, top;
      if (vw < 700) { card.style.cssText = "left:12px;right:12px;bottom:12px;top:auto;width:auto"; return; }
      var below = r.bottom + pad + 14, above = r.top - pad - 14 - ch;
      if (below + ch < vh - 12) top = below; else if (above > 12) top = above; else top = Math.max(12, vh - ch - 12);
      var left = Math.min(Math.max(12, r.left), vw - cw - 12);
      card.style.cssText = "top:" + top + "px;left:" + left + "px;width:" + cw + "px";
    }
    function show() {
      var s = list[i], el = document.querySelector(s.sel);
      card.querySelector("[data-t-step]").textContent = "Step " + (i + 1) + " of " + list.length;
      card.querySelector("[data-t-title]").textContent = s.title;
      card.querySelector("[data-t-body]").textContent = s.body;
      card.querySelector("[data-t-back]").hidden = i === 0;
      card.querySelector("[data-t-next]").textContent = i === list.length - 1 ? "Finish" : "Next";
      var smooth = NA.motion() ? "smooth" : "auto";
      el.scrollIntoView({ block: "center", behavior: smooth });
      setTimeout(place, NA.motion() ? 450 : 30); place();
      card.querySelector("[data-t-next]").focus();
    }
    function end() {
      if (!root) return;
      removeEventListener("resize", place); removeEventListener("scroll", place, true);
      root.remove(); root = null;
      if (opener && document.contains(opener) && visible(opener)) opener.focus(); else if (mb) mb.focus();
    }
    function start(from) {
      if (root) return;
      list = live(); if (!list.length) return;
      opener = from || document.activeElement; i = 0;
      root = document.createElement("div"); root.className = "tour";
      root.innerHTML = '<div class="tour-hole" aria-hidden="true"></div>' +
        '<div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-t" aria-describedby="tour-b">' +
        '<p class="tour-step" data-t-step></p><h2 id="tour-t" data-t-title></h2><p id="tour-b" data-t-body></p>' +
        '<div class="tour-actions"><button class="btn btn-line btn-sm" type="button" data-t-skip>Skip tour</button><span class="tour-gap"></span>' +
        '<button class="btn btn-line btn-sm" type="button" data-t-back>Back</button><button class="btn btn-primary btn-sm" type="button" data-t-next>Next</button></div></div>';
      document.body.appendChild(root); hole = root.querySelector(".tour-hole"); card = root.querySelector(".tour-card");
      card.querySelector("[data-t-skip]").onclick = end;
      card.querySelector("[data-t-back]").onclick = function () { if (i > 0) { i--; show(); } };
      card.querySelector("[data-t-next]").onclick = function () { if (i < list.length - 1) { i++; show(); } else end(); };
      card.addEventListener("keydown", function (e) {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); end(); return; }
        if (e.key === "Tab") {
          var f = [].filter.call(card.querySelectorAll("button"), function (b) { return !b.hidden; });
          var first = f[0], last = f[f.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
      });
      addEventListener("resize", place); addEventListener("scroll", place, true);
      show();
    }
    NA.startTour = start;
    var tb = document.getElementById("tour-btn");
    if (tb) tb.addEventListener("click", function () { closeMenu(false); start(mb); });
    document.querySelectorAll("[data-start-tour]").forEach(function (b) { b.addEventListener("click", function () { start(b); }); });
  });
})();
