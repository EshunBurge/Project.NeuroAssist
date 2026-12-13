/* NeuroAssist service worker: keeps the site's own files on this device so it opens without a connection.
   It never touches microphone audio or transcripts. */
var CACHE = "neuroassist-v10";
var FILES = ["./", "index.html", "captions.html", "transcripts.html", "privacy.html", "watch.html", "why.html", "404.html", "manifest.webmanifest",
  "assets/css/site.css", "assets/js/common.js","assets/js/reel.js", "assets/js/captions.js", "assets/js/share.js", "assets/js/whisper.js", "assets/js/watch.js", "assets/logo.png", "assets/favicon.png", "assets/singer.webp", "assets/fonts/atkinson-hyperlegible-next-latin-400-normal.woff2", "assets/fonts/atkinson-hyperlegible-next-latin-600-normal.woff2", "assets/fonts/atkinson-hyperlegible-next-latin-700-normal.woff2", "assets/fonts/atkinson-hyperlegible-next-latin-800-normal.woff2", "assets/fonts/atkinson-hyperlegible-next-latin-ext-400-normal.woff2", "assets/fonts/atkinson-hyperlegible-next-latin-ext-700-normal.woff2", "assets/fonts/instrument-serif-latin-400-normal.woff2", "assets/fonts/instrument-serif-latin-ext-400-normal.woff2",
  "assets/icon-192.png", "assets/icon-512.png"];
self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  if (e.request.method !== "GET") return;
  var u = new URL(e.request.url), same = u.origin === location.origin, font = u.hostname === "cdn.jsdelivr.net";
  if (!same && !font) return;
  e.respondWith(caches.open(CACHE).then(function (c) {
    return c.match(e.request, { ignoreSearch: true }).then(function (hit) {
      var net = fetch(e.request).then(function (r) { if (r && (r.ok || r.type === "opaque")) c.put(e.request, r.clone()); return r; }).catch(function () { return hit || (same ? c.match("404.html") : Response.error()); });
      return hit || net;
    });
  }));
});
