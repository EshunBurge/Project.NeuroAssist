/* Scroll reel: the film is drawn frame by frame as you scroll, and short lines of text pop in as the scene changes. */
(function () {
  "use strict";
  var root = document.querySelector("[data-reel]");
  if (!root) return;
  var N = +root.getAttribute("data-frames") || 240;
  var track = root.querySelector(".reel-track"), stick = root.querySelector(".reel-stick");
  var cv = root.querySelector("canvas"), ctx = cv.getContext("2d");
  var beats = [].slice.call(root.querySelectorAll(".beat"));
  /* where each line begins, as a share of the scroll */
  /* the film itself runs from 5% to 95% of the scroll; the start screen and the hand-off to the page fill the rest */
  var F0 = 0.05, F1 = 0.95;
  var STARTS = [0.08, 0.2, 0.285, 0.43, 0.7, 0.86];
  var intro = root.querySelector(".reel-intro");
  var imgs = [], loaded = 0, started = false, cur = 0, target = 0, raf = 0, beat = -1, lastDraw = -1, live = true;

  function motionOn() { return document.documentElement.getAttribute("data-motion") !== "off"; }
  function pad(n) { return ("00" + n).slice(-3); }

  function load() {
    if (started) return; started = true;
    for (var i = 1; i <= N; i++) (function (i) {
      var im = new Image(); im.decoding = "async";
      im.onload = function () { loaded++; if (i === 1 || loaded === N) { lastDraw = -1; draw(cur * (N - 1)); } };
      im.src = "assets/reel/f" + pad(i) + ".webp"; imgs[i - 1] = im;
    })(i);
  }
  function ok(im) { return im && im.complete && im.naturalWidth; }
  function nearest(i) { for (var d = 1; d < N; d++) { if (ok(imgs[i - d])) return imgs[i - d]; if (ok(imgs[i + d])) return imgs[i + d]; } return null; }
  function draw(f) {
    if (!live) return;
    var i = Math.max(0, Math.min(N - 1, Math.round(f)));
    if (i === lastDraw) return; lastDraw = i;
    var a = ok(imgs[i]) ? imgs[i] : nearest(i); if (!a) return;
    ctx.drawImage(a, 0, 0, cv.width, cv.height); root.classList.add("is-ready");
  }
  function progress() {
    var r = track.getBoundingClientRect(), range = r.height - stick.clientHeight;
    return range <= 0 ? 0 : Math.max(0, Math.min(1, -r.top / range));
  }
  function setBeat(b) {
    if (b === beat) return; beat = b;
    beats.forEach(function (el, i) { el.classList.toggle("on", i === b); el.classList.toggle("past", i < b); });
  }
  function beatFor(p) { var b = 0; for (var i = 0; i < STARTS.length; i++) if (p >= STARTS[i]) b = i; return b; }
  function fades(p) {
    if (intro) { var t = Math.max(0, Math.min(1, p / 0.06)); intro.style.opacity = String(1 - t); intro.style.transform = "translateY(" + (-t * 24) + "px)"; intro.style.visibility = t >= 1 ? "hidden" : "visible"; }
    root.style.setProperty("--end", String(Math.max(0, Math.min(1, (p - 0.95) / 0.05))));
  }
  function tick() {
    raf = 0;
    var d = target - cur; cur += Math.abs(d) < 0.0004 ? d : d * 0.14;
    draw(Math.max(0, Math.min(1, (cur - F0) / (F1 - F0))) * (N - 1)); setBeat(target < STARTS[0] ? -1 : beatFor(target)); fades(cur);
    if (Math.abs(target - cur) > 0.0004) raf = requestAnimationFrame(tick);
  }
  function onScroll() { if (!live) return; target = progress(); if (!raf) raf = requestAnimationFrame(tick); }
  function setLive(on) {
    live = on; root.classList.toggle("is-static", !on);
    var po = root.querySelector(".reel-poster");
    if (on) { if (po) po.src = "assets/reel/f001.webp"; load(); lastDraw = -1; cur = target = progress(); onScroll(); setBeat(target < STARTS[0] ? -1 : beatFor(target)); fades(cur); }
    else { root.classList.remove("is-ready"); beats.forEach(function (el) { el.classList.remove("on", "past"); }); if (po) po.src = "assets/reel/f100.webp"; beat = -1; }
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", function () { lastDraw = -1; onScroll(); });
  document.addEventListener("na-motion", function () { setLive(motionOn()); });
  var po0 = root.querySelector(".reel-poster");
  function shown() { root.classList.add("is-in"); }
  if (po0 && !po0.complete) { po0.addEventListener("load", shown); po0.addEventListener("error", shown); } else shown();
  setTimeout(shown, 1500);
  load(); setLive(motionOn());
})();
