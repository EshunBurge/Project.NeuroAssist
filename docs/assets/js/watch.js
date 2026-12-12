/* NeuroAssist viewer: read captions someone else is sharing. Also the overlay for OBS and other streaming tools. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var VKEY = "neuroassist.viewer.v1";
  var v = { size: 44, cc: "theme" };
  try { Object.assign(v, JSON.parse(NA.get(VKEY) || "{}")); } catch (e) {}
  var CC = ["theme", "white", "yellow", "black", "cream"];
  var segs = [], byId = {}, box, interimEl, link = null, gotAny = false, timer = null, hostGone = false, maxLines = 0;

  function params() {
    var o = {}; (location.hash || "").replace(/^#/, "").split("&").forEach(function (p) { var kv = p.split("="); if (kv[0]) o[kv[0]] = decodeURIComponent(kv[1] || ""); });
    return o;
  }
  function atBottom() { return box.scrollHeight - box.scrollTop - box.clientHeight < 80; }
  function status(m, cls) { var s = $("vstatus"); s.textContent = m; s.className = "badge " + (cls || ""); }
  function save() { NA.set(VKEY, JSON.stringify(v)); }
  function apply() {
    var st = $("vstage");
    [st, box].forEach(function (el) { el.style.setProperty("--cap-size", v.size + "px"); el.style.setProperty("--cap-lh", "1.45"); });
    box.setAttribute("data-cc", v.cc === "theme" ? "" : v.cc);
    if (v.cc === "theme") box.removeAttribute("data-cc");
    $("vsize").textContent = v.size + " px"; $("vcc").value = v.cc;
  }
  function lineHTML(seg) {
    return (seg.who ? '<span class="who s' + (seg.si || 1) + '">' + NA.esc(seg.who) + "</span>" : "") + '<span class="tx">' + NA.esc(seg.text) + "</span>" +
      (seg.tr ? '<span class="tr" lang="' + NA.esc(seg.tlang || "en") + '">' + NA.esc(seg.tr) + "</span>" : "");
  }
  function paint(seg) {
    var p = box.querySelector('p[data-id="' + seg.id + '"]');
    if (!p) { p = document.createElement("p"); p.dataset.id = seg.id; box.insertBefore(p, interimEl); }
    p.innerHTML = lineHTML(seg);
    p.classList.toggle("flagged", !!seg.flag);
    if (seg.flag) { var t = document.createElement("span"); t.className = "tag"; t.textContent = "Marked unclear"; p.appendChild(t); }
    if (maxLines) { var ps = box.querySelectorAll("p[data-id]"); for (var i = 0; i < ps.length - maxLines; i++) ps[i].remove(); }
  }
  function addSeg(seg) {
    if (!seg || !seg.id || byId[seg.id]) { if (seg && byId[seg.id]) { Object.assign(byId[seg.id], seg); paint(byId[seg.id]); } return; }
    var stick = atBottom(); var e = box.querySelector(".empty"); if (e) e.remove();
    byId[seg.id] = seg; segs.push(seg); paint(seg);
    $("vcount").textContent = segs.length;
    if (stick) box.scrollTop = box.scrollHeight;
  }
  function setInterim(t, who) {
    var stick = atBottom(); var e = box.querySelector(".empty"); if (e) e.remove();
    interimEl.textContent = t ? (who ? who + ": " : "") + t : ""; interimEl.hidden = !t;
    if (stick) box.scrollTop = box.scrollHeight;
  }
  function got() {
    if (!gotAny) { gotAny = true; clearTimeout(timer); }
    hostGone = false; status("Connected. You are reading live captions.", "local");
    ["vcopy", "vsave"].forEach(function (id) { var b = $(id); if (b) b.disabled = !segs.length; });
  }
  function onmsg(m) {
    if (!m || typeof m !== "object") return;
    if (m.t === "hello" || m.t === "sync") got();
    if (m.t === "sync" && Array.isArray(m.segs)) { m.segs.forEach(addSeg); got(); }
    else if (m.t === "seg") { got(); addSeg(m.seg); setInterim(""); }
    else if (m.t === "int") { got(); setInterim(String(m.text || ""), m.who); }
    else if (m.t === "flag" && byId[m.id]) { byId[m.id].flag = !!m.flag; paint(byId[m.id]); }
    else if (m.t === "clear") { segs = []; byId = {}; box.querySelectorAll("p[data-id]").forEach(function (n) { n.remove(); }); setInterim(""); $("vcount").textContent = 0; }
    else if (m.t === "bye") { hostGone = true; status("The host stopped sharing.", "online"); setInterim(""); }
    ["vcopy", "vsave"].forEach(function (id) { var b = $(id); if (b) b.disabled = !segs.length; });
  }
  function join(code) {
    if (!NAShare.validCode(code)) { $("vform-err").textContent = "That code doesn't look right. Codes use letters and numbers, 6 to 24 characters."; $("vform-err").hidden = false; return; }
    $("vform").hidden = true; $("vstage").hidden = false;
    status("Connecting.", "");
    link = NAShare.open(code, onmsg);
    var ask = function () { link.send({ t: "need" }); };
    ask(); var tries = 0, iv = setInterval(function () { if (gotAny || ++tries > 8) { clearInterval(iv); return; } ask(); }, 2500);
    link.net.then(function (r) { if (r === "failed") $("vnote").textContent = "The connection to other devices couldn't load, so only captions from this same browser can arrive."; });
    timer = setTimeout(function () { if (!gotAny) status("No host found yet. Check the code, and that the host has pressed Share.", "online"); }, 15000);
  }

  document.addEventListener("DOMContentLoaded", function () {
    box = $("vcaptions"); interimEl = document.createElement("p"); interimEl.className = "interim"; interimEl.hidden = true; interimEl.setAttribute("aria-hidden", "true"); box.appendChild(interimEl);
    var p = params();
    if (p.size && +p.size >= 18 && +p.size <= 160) v.size = +p.size;
    if (CC.indexOf(p.cc) > -1) v.cc = p.cc;
    if (p.lines && +p.lines > 0 && +p.lines <= 12) maxLines = +p.lines | 0;
    if (p.overlay === "1") document.documentElement.classList.add("overlay");
    var e = document.createElement("p"); e.className = "empty"; e.textContent = "Waiting for captions from the host."; box.insertBefore(e, interimEl);
    apply();
    $("vsmaller").onclick = function () { v.size = Math.max(18, v.size - 4); save(); apply(); };
    $("vbigger").onclick = function () { v.size = Math.min(160, v.size + 4); save(); apply(); };
    $("vcc").onchange = function (e) { v.cc = e.target.value; save(); apply(); };
    $("vfull").onclick = function () { var s = $("vstage"); if (document.fullscreenElement) document.exitFullscreen(); else if (s.requestFullscreen) s.requestFullscreen(); else NA.toast("Full screen isn't available in this browser", s); };
    $("vcopy").onclick = function () {
      var t = NA.toTXT(segs, false);
      (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { NA.toast("Copied transcript", $("vstage")); }, function () { NA.toast("Couldn't copy.", $("vstage")); });
    };
    $("vsave").onclick = function () {
      if (!segs.length) return;
      var ok = NA.sessions.upsert({ id: "w" + Date.now().toString(36), title: "Shared captions " + new Date().toLocaleString([], { dateStyle: "medium", timeStyle: "short" }), created: Date.now(), lang: "en-US", durationMs: segs[segs.length - 1].end || 0, segments: segs });
      NA.toast(ok ? "Saved to Transcripts" : "Couldn't save. Browser storage is full or blocked.", $("vstage"));
    };
    $("vleave").onclick = function () { if (link) link.close(); location.hash = ""; location.reload(); };
    $("vform").onsubmit = function (ev) { ev.preventDefault(); var c = $("vcode").value.trim().toLowerCase(); location.hash = "room=" + c; join(c); };
    if (p.room) join(String(p.room).toLowerCase());
    else $("vform").hidden = false;
    addEventListener("hashchange", function () { var q = params(); if (q.room && !link) join(String(q.room).toLowerCase()); });
  });
})();
