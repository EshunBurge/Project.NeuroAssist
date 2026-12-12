/* NeuroAssist live captions: on-device or online speech recognition, comfort and layout settings, delay and pace readouts,
   pop-out window, unclear-line marking, sample mode. */
(function () {
  "use strict";
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var ON_DEVICE = !!(SR && typeof SR.available === "function" && typeof SR.install === "function");
  var $ = function (id) { return document.getElementById(id); };
  var SKEY = "neuroassist.settings.v1";
  var FONTS = { sans: 'var(--font)', system: 'system-ui,-apple-system,"Segoe UI",sans-serif', serif: 'Georgia,"Times New Roman",serif' };
  var PRESETS = {
    standard: { size: 40, lh: 1.45, font: "sans", width: 100, pos: "top" },
    large: { size: 64, lh: 1.6, font: "sans", width: 60, pos: "top" },
    compact: { size: 28, lh: 1.3, font: "sans", width: 100, pos: "top" }
  };
  var LOW = 0.65; // lines the recognizer was unsure about get a dotted underline
  var SAMPLE = [
    ["Maya", "Thanks for coming in. We have three things to cover today."],
    ["Maya", "First, the schedule for next week, then the budget, then questions."],
    ["Jon", "Can you go slower on the budget part? I'd like to read along."],
    ["Maya", "Of course. Captions are on, so you can follow at your own pace."]
  ];

  var st = { listening: false, wanted: false, preparing: false, rec: null, segs: [], t0: 0, interimStart: null, id: null, sample: false,
             local: false, timer: null, tick: null, wake: null, lastText: "", lastAt: 0, speechAt: 0, gotFirst: true, delays: [] };
  var cfg = { size: 40, lh: 1.45, font: "sans", lang: "en-US", stamps: false, tlang: "", keys: true,
              engine: "", width: 100, pos: "top", meter: true, mine: null,
              cc: "theme", source: "mic", quality: "fast", fix: "", hide: "", who: "",
              speakers: ["Speaker 1", "Speaker 2", "Speaker 3", "Speaker 4"] };
  var W = window.NAWhisper, HI = !!(W && W.supported());
  var share = { link: null, code: "", viewers: {}, lastInt: 0 };
  var tr = { obj: null, key: "" };
  var pop = { win: null };
  try { Object.assign(cfg, JSON.parse(NA.get(SKEY) || "{}")); } catch (e) {}
  if (cfg.engine === "whisper" && !HI) cfg.engine = "";
  if (cfg.engine !== "whisper") {
    if (!ON_DEVICE) cfg.engine = "online";
    else if (cfg.engine !== "device" && cfg.engine !== "online") cfg.engine = "device";
  }
  if (cfg.source === "tab" && cfg.engine !== "whisper") cfg.source = "mic";
  if (!Array.isArray(cfg.speakers) || cfg.speakers.length !== 4) cfg.speakers = ["Speaker 1", "Speaker 2", "Speaker 3", "Speaker 4"];
  cfg.who = ""; // who is talking is chosen fresh each visit

  function now() { return st.t0 ? Date.now() - st.t0 : 0; }
  function saveCfg() { NA.set(SKEY, JSON.stringify(cfg)); }
  function segById(id) { return st.segs.filter(function (s) { return s.id === id; })[0]; }

  /* ---------- your word lists: fix spellings, hide words ---------- */
  var fixes = [], hides = [];
  function reEsc(x) { return x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
  function compileWords() {
    fixes = []; hides = [];
    String(cfg.fix || "").split(/\n/).forEach(function (l) {
      var i = l.indexOf("="); if (i < 1) return;
      var a = l.slice(0, i).trim(), b = l.slice(i + 1).trim(); if (!a) return;
      fixes.push([new RegExp("(^|[^\\p{L}\\p{N}])" + reEsc(a) + "(?![\\p{L}\\p{N}])", "giu"), b]);
    });
    String(cfg.hide || "").split(/\n/).forEach(function (l) {
      l = l.trim(); if (!l) return;
      hides.push(new RegExp("(^|[^\\p{L}\\p{N}])(" + reEsc(l) + ")(?![\\p{L}\\p{N}])", "giu"));
    });
  }
  function applyWords(t) {
    if (!t) return t;
    fixes.forEach(function (f) { t = t.replace(f[0], function (m, pre) { return pre + f[1]; }); });
    hides.forEach(function (h) { t = t.replace(h, function (m, pre, w) { return pre + w.charAt(0) + new Array(w.length).join("*"); }); });
    return t;
  }

  /* ---------- speaker labels ---------- */
  function speakerIdx(seg) {
    if (seg.si) return seg.si;
    var names = [];
    st.segs.forEach(function (s) { if (s.who && names.indexOf(s.who) < 0) names.push(s.who); });
    var i = names.indexOf(seg.who); return (i < 0 ? 0 : i) % 4 + 1;
  }
  function setWho(i) {
    cfg.who = i ? String(i) : "";
    document.querySelectorAll("[data-who]").forEach(function (b) { b.setAttribute("aria-pressed", b.dataset.who === String(i || 0)); });
    var d = $("who-now"); d.textContent = i ? "Next lines are labelled " + cfg.speakers[i - 1] + "." : "Lines are not labelled.";
    if (interimEl.textContent) paintInterim();
  }
  function whoNow() { var i = +cfg.who; return i ? { who: cfg.speakers[i - 1], si: i } : null; }
  function paintWhoButtons() {
    document.querySelectorAll("[data-who]").forEach(function (b) {
      var i = +b.dataset.who; if (i) b.textContent = cfg.speakers[i - 1] || ("Speaker " + i);
    });
  }

  /* ---------- rendering ---------- */
  var box, interimEl;
  function atBottom() { return box.scrollHeight - box.scrollTop - box.clientHeight < 80; }
  function clearEmpty() { var e = box.querySelector(".empty"); if (e) e.remove(); }
  function lineHTML(seg) {
    return (cfg.stamps ? '<span class="t">' + NA.clock(seg.start) + "</span>" : "") +
      (seg.who ? '<span class="who s' + speakerIdx(seg) + '">' + NA.esc(seg.who) + "</span>" : "") +
      '<span class="tx">' + NA.esc(seg.text) + "</span>" +
      (seg.tr ? '<span class="tr" lang="' + NA.esc(seg.tlang || cfg.tlang || "en") + '">' + NA.esc(seg.tr) + "</span>" : "");
  }
  function paintFlag(p, seg) {
    p.classList.toggle("flagged", !!seg.flag);
    var tag = p.querySelector(".tag");
    if (seg.flag && !tag) { tag = document.createElement("span"); tag.className = "tag"; tag.textContent = "Marked unclear"; p.appendChild(tag); }
    if (!seg.flag && tag) tag.remove();
  }
  function addSegment(seg) {
    clearEmpty();
    var stick = atBottom();
    var p = document.createElement("p");
    p.innerHTML = lineHTML(seg);
    p.dataset.id = seg.id;
    p.title = "Click this line to mark it unclear";
    if (seg.conf && seg.conf < LOW) { p.classList.add("low"); }
    paintFlag(p, seg);
    box.insertBefore(p, interimEl);
    if (stick) box.scrollTop = box.scrollHeight;
  }
  var interimRaw = "";
  function paintInterim() {
    var w = sampleWho || whoNow(), stick = atBottom();
    interimEl.textContent = interimRaw ? (w ? w.who + ": " : "") + interimRaw : ""; interimEl.hidden = !interimRaw;
    if (stick) box.scrollTop = box.scrollHeight;
  }
  var sampleWho = null;
  function setInterim(text) {
    clearEmpty(); interimRaw = text || ""; paintInterim();
    if (text) shareInterim(text);
  }
  function renderAll() {
    box.querySelectorAll("p[data-id]").forEach(function (n) { n.remove(); });
    st.segs.forEach(addSegment);
    showEmpty();
  }
  function showEmpty() {
    if (!st.segs.length && !interimEl.textContent && !box.querySelector(".empty")) {
      var e = document.createElement("p"); e.className = "empty";
      e.textContent = SR ? "Press Start captions, allow the microphone, and speak. Captions appear here as words are recognized."
                         : "This browser can't listen for speech. Use Chrome, Edge or Firefox, or play the sample to see how captions look.";
      box.insertBefore(e, interimEl);
    }
  }

  /* ---------- privacy badge, pace and delay ---------- */
  function setBadge() {
    var b = $("badge"), t, cls;
    if (st.listening && st.sample) { t = "Sample captions. No microphone is in use."; cls = "local"; }
    else if (st.listening && st.preparing) { t = "Getting speech recognition ready."; cls = ""; }
    else if (st.listening) {
      if (st.local) { t = cfg.engine === "whisper" ? (cfg.source === "tab" ? "On this device, captioning a shared tab. The audio does not leave it." : "High accuracy, on this device. Your audio does not leave it.") : "On this device. Your audio does not leave it."; cls = "local"; }
      else { t = "Online service. Your audio is sent to your browser's speech service."; cls = "online"; }
    } else if (cfg.engine === "whisper") { t = "Ready: high accuracy on this device. A speech model downloads once."; cls = "local"; }
    else if (cfg.engine === "device") { t = "Ready to run on this device. Your audio will not leave it."; cls = "local"; }
    else if (!ON_DEVICE) { t = "This browser can't run on this device. It will use its online speech service."; cls = "online"; }
    else { t = "Set to use your browser's online speech service."; cls = "online"; }
    b.textContent = t; b.className = "badge " + cls;
  }
  function engineNote(m) { $("engine-note").textContent = m; }
  function median(a) { var s = a.slice().sort(function (x, y) { return x - y; }); return s.length ? s[Math.floor(s.length / 2)] : null; }
  function wpm() {
    var n = now(), from = n - 30000, w = 0, dur = 0;
    st.segs.forEach(function (s) {
      if (s.end >= from) { w += s.text.split(/\s+/).filter(Boolean).length; dur += Math.max(800, s.end - Math.max(s.start, from)); }
    });
    return w ? Math.round(w / (Math.max(dur, 3000) / 60000)) : null;
  }
  function updateMeta() {
    $("meta").hidden = !cfg.meter;
    if (!cfg.meter) return;
    var p = wpm(), pe = $("pace");
    if (p == null) pe.textContent = "Pace: waiting for speech";
    else pe.textContent = "Pace: " + p + " words a minute, " + (p <= 160 ? "comfortable to read" : p <= 190 ? "fast" : "very fast");
    pe.classList.toggle("hot", p != null && p > 190);
    var d = median(st.delays), de = $("delay");
    de.textContent = st.sample ? "Delay: not measured in the sample" : d == null ? "Delay to first words: measuring" : "Delay to first words: " + (d / 1000).toFixed(1) + " seconds";
  }
  function updateUI() {
    var sc = $("stage"); sc.classList.toggle("listening", st.listening);
    $("status").textContent = st.listening ? (st.sample ? "Playing sample" : st.preparing ? "Getting ready" : "Listening") : "Stopped";
    $("btn-toggle").textContent = st.listening ? "Pause" : "Start captions";
    $("btn-toggle").setAttribute("aria-pressed", st.listening);
    var has = st.segs.length > 0;
    ["btn-clear", "btn-save", "btn-copy", "btn-txt", "btn-srt", "btn-vtt", "btn-flag"].forEach(function (id) { $(id).disabled = !has; });
    $("seg-count").textContent = st.segs.length;
    $("word-count").textContent = NA.words(st.segs);
    $("flag-count").textContent = st.segs.filter(function (s) { return s.flag; }).length;
    $("len").textContent = NA.clock(now());
    setBadge(); updateMeta();
  }
  function applyCfg() {
    [$("stage"), box].forEach(function (el) {
      var s = el.style;
      s.setProperty("--cap-size", cfg.size + "px"); s.setProperty("--cap-lh", cfg.lh); s.setProperty("--cap-font", FONTS[cfg.font] || FONTS.sans);
      s.setProperty("--cap-w", cfg.width >= 100 ? "none" : cfg.width + "ch");
    });
    box.setAttribute("data-pos", cfg.pos);
    $("size").value = cfg.size; $("size-o").textContent = cfg.size + " px";
    $("lh").value = cfg.lh; $("lh-o").textContent = cfg.lh;
    $("width").value = cfg.width; $("width-o").textContent = cfg.width >= 100 ? "Full width" : cfg.width + " characters";
    $("pos").value = cfg.pos; $("meter").checked = cfg.meter;
    $("font").value = cfg.font; $("lang").value = cfg.lang; $("stamps").checked = cfg.stamps;
    $("tlang").value = cfg.tlang; $("keys").checked = cfg.keys; box.setAttribute("lang", NA.bcp(cfg.lang));
    $("engine").value = cfg.engine; $("quality").value = cfg.quality; $("source").value = cfg.source;
    $("q-field").hidden = cfg.engine !== "whisper";
    $("cc").value = cfg.cc; if (cfg.cc === "theme") box.removeAttribute("data-cc"); else box.setAttribute("data-cc", cfg.cc);
    $("btn-mine").disabled = !cfg.mine;
    document.querySelectorAll("[data-theme-set]").forEach(function (b) { b.setAttribute("aria-pressed", b.dataset.themeSet === document.documentElement.getAttribute("data-theme")); });
    if (pop.win) { try { pop.win.document.documentElement.setAttribute("data-theme", document.documentElement.getAttribute("data-theme")); } catch (e) {} }
    setBadge(); updateMeta();
  }

  /* ---------- translation (Chrome's on-device Translator API, where available) ---------- */
  var NAMES = { en: "English", es: "Spanish", fr: "French", de: "German", it: "Italian", pt: "Portuguese", nl: "Dutch", ru: "Russian", uk: "Ukrainian", pl: "Polish", tr: "Turkish", sv: "Swedish", zh: "Chinese", ja: "Japanese", ko: "Korean", hi: "Hindi", ar: "Arabic", he: "Hebrew", th: "Thai", vi: "Vietnamese", id: "Indonesian" };
  function srcBase() { return cfg.lang.indexOf("cmn") === 0 ? "zh" : cfg.lang.split("-")[0]; }
  function tnote(m) { $("tnote").textContent = m; }
  function setupTranslator() {
    tr.obj = null; var tgt = cfg.tlang, src = srcBase(), key = src + ">" + tgt;
    if (!tgt) { tnote(""); return Promise.resolve(); }
    if (!("Translator" in self)) { tnote("Translation needs Chrome 138 or newer on a computer. This browser shows the original captions only."); return Promise.resolve(); }
    if (src === tgt) { tnote("The spoken language and the translation language are the same."); return Promise.resolve(); }
    tr.key = key;
    return Translator.availability({ sourceLanguage: src, targetLanguage: tgt }).then(function (av) {
      if (av === "unavailable") { tnote("This browser can't translate " + NAMES[src] + " to " + NAMES[tgt] + "."); return; }
      tnote(av === "available" ? "Getting translation ready." : "Downloading the translation model. This happens once.");
      return Translator.create({ sourceLanguage: src, targetLanguage: tgt, monitor: function (m) {
        m.addEventListener("downloadprogress", function (e) { if (tr.key === key) tnote("Downloading the translation model: " + Math.round(e.loaded * 100) + "%"); });
      } }).then(function (t) { if (tr.key !== key) return; tr.obj = t; tnote("Translating " + NAMES[src] + " to " + NAMES[tgt] + " on this device."); });
    }).catch(function (e) { tnote("Translation couldn't start. " + (e && e.message ? e.message : "")); });
  }
  function translateSeg(seg) {
    if (!tr.obj) return;
    var key = tr.key, tl = cfg.tlang;
    tr.obj.translate(seg.text).then(function (t) {
      if (key !== tr.key || !t) return;
      seg.tr = t; seg.tlang = tl;
      var p = box.querySelector('p[data-id="' + seg.id + '"]');
      if (p && !p.querySelector(".tr")) {
        var s = document.createElement("span"); s.className = "tr"; s.lang = tl; s.textContent = t;
        var tag = p.querySelector(".tag"); p.insertBefore(s, tag || null);
        if (atBottom()) box.scrollTop = box.scrollHeight;
      }
      shareSeg(seg);
    }).catch(function () {});
  }

  /* ---------- core pipeline ---------- */
  function commit(text, extra) {
    text = (text || "").replace(/\s+/g, " ").trim();
    if (!text) return;
    var raw = !!(extra && extra.raw);
    if (!raw) text = applyWords(text.charAt(0).toUpperCase() + text.slice(1));
    var t = Date.now();
    if (!raw && text === st.lastText && t - st.lastAt < 1500) return; // Chrome on Android sometimes repeats finals
    st.lastText = text; st.lastAt = t;
    var end = now(), start = st.interimStart != null ? st.interimStart : Math.max(0, end - 1500);
    st.interimStart = null;
    var seg = { id: String(t) + st.segs.length, start: start, end: end, text: text };
    var w = extra && extra.who ? { who: extra.who } : whoNow();
    if (w) { seg.who = w.who; if (w.si) seg.si = w.si; }
    if (extra && extra.conf > 0) seg.conf = extra.conf;
    st.segs.push(seg); setInterim(""); addSegment(seg); updateUI(); translateSeg(seg); shareSeg(seg);
  }
  function interim(text) {
    if (text && st.interimStart == null) st.interimStart = now();
    setInterim(applyWords(text));
  }
  function firstText() {
    if (!st.gotFirst && st.speechAt) {
      st.gotFirst = true; st.delays.push(performance.now() - st.speechAt);
      if (st.delays.length > 10) st.delays.shift();
    }
  }

  /* ---------- recognition ---------- */
  function langName() { var o = $("lang").selectedOptions[0]; return o ? o.textContent : cfg.lang; }
  function prepare() {
    if (cfg.engine !== "device") return Promise.resolve(false);
    var opts = { langs: [cfg.lang], processLocally: true };
    return Promise.resolve().then(function () { return SR.available(opts); }).then(function (av) {
      if (av === "available") return true;
      if (av === "unavailable") throw new Error("local-unavailable");
      engineNote("Downloading the speech model for " + langName() + ". This happens once, then it works without a connection.");
      return SR.install(opts).then(function (ok) { if (!ok) throw new Error("local-unavailable"); return true; });
    }).catch(function () { throw new Error("local-unavailable"); });
  }
  function startRec() {
    var r = new SR();
    r.lang = cfg.lang; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
    if (st.local) r.processLocally = true;
    r.onspeechstart = function () { st.speechAt = performance.now(); st.gotFirst = false; };
    r.onresult = function (e) {
      firstText();
      var live = "";
      for (var i = e.resultIndex; i < e.results.length; i++) {
        var res = e.results[i], tx = res[0].transcript;
        if (res.isFinal) commit(tx, { conf: res[0].confidence }); else live += tx;
      }
      interim(live.trim());
    };
    r.onerror = function (e) {
      var m = { "not-allowed": "Microphone access is blocked. Allow it in the address bar, then press Start captions again.",
        "service-not-allowed": st.local ? "On-device recognition isn't ready for this language. Pick another language, or switch Recognition to the online service in Privacy." : "Speech recognition is blocked in this browser or by a setting. Check your browser's privacy settings.",
        "audio-capture": "No microphone was found. Plug one in or choose another input in your system settings.",
        "network": "Speech recognition needs an internet connection. Reconnect and press Start captions again, or switch Recognition to on-device in Privacy.",
        "language-not-supported": "This browser doesn't support that language. Pick another language in the settings." }[e.error];
      if (m) { stop(); showError(m); }
    };
    r.onend = function () { if (st.wanted) setTimeout(function () { if (st.wanted) { try { startRec(); } catch (x) {} } }, 250); };
    st.rec = r;
    try { r.start(); } catch (x) {}
  }

  /* ---------- sample mode ---------- */
  function playSample() {
    var i = 0;
    (function next() {
      if (!st.wanted) return;
      if (i >= SAMPLE.length) { stop(); return; }
      var w = SAMPLE[i][1].split(" "), n = 0, who = SAMPLE[i][0];
      sampleWho = { who: who };
      (function word() {
        if (!st.wanted) return;
        if (n < w.length) { n++; interim(w.slice(0, n).join(" ")); st.timer = setTimeout(word, 380); }
        else { commit(w.join(" "), { who: who }); sampleWho = null; i++; st.timer = setTimeout(next, 700); }
      })();
    })();
  }

  /* ---------- controls ---------- */
  function showError(m) { var a = $("alert"); a.textContent = m; a.className = "alert alert-err"; a.hidden = !m; }
  function start(sample) {
    showError("");
    if (!sample && !SR && cfg.engine !== "whisper") { showError("This browser can't listen for speech. Use Chrome, Edge or Firefox on a computer, or Chrome on Android, or play the sample."); return; }
    if (st.listening) return;
    if (!sample && cfg.tlang && !tr.obj) setupTranslator();
    if (!st.segs.length) st.t0 = Date.now(); else st.t0 = Date.now() - (st.segs[st.segs.length - 1].end || 0);
    st.wanted = true; st.listening = true; st.sample = !!sample; st.local = false; st.preparing = !sample;
    st.tick = setInterval(function () { $("len").textContent = NA.clock(now()); updateMeta(); }, 1000);
    if (navigator.wakeLock && !sample) navigator.wakeLock.request("screen").then(function (l) { st.wake = l; }).catch(function () {});
    updateUI();
    if (sample) { playSample(); return; }
    if (cfg.engine === "whisper") { startWhisper(); return; }
    prepare().then(function (local) {
      if (!st.wanted) return;
      st.local = local; st.preparing = false;
      engineNote(local ? "Recognition runs on this device. The speech model for " + langName() + " is installed." : "Recognition uses your browser's online speech service.");
      updateUI(); startRec();
    }).catch(function () {
      stop();
      showError("On-device recognition isn't available for " + langName() + " in this browser, so nothing was recorded. Pick another language, or switch Recognition to the online service in Privacy.");
      engineNote("");
    });
  }
  function startWhisper() {
    var token = st.wtoken = (st.wtoken || 0) + 1;
    W.start({
      source: cfg.source, lang: srcBase(), quality: cfg.quality,
      onStatus: function (m) { if (token === st.wtoken) engineNote(m); },
      onSpeechStart: function () { st.speechAt = performance.now(); st.gotFirst = false; },
      onInterim: function (t) { if (t) firstText(); interim(t); },
      onFinal: function (t) { firstText(); commit(t); },
      onEnded: function (r) { if (st.wanted && token === st.wtoken) { stop(); showError(r === "tab-ended" ? "Sharing the tab stopped, so captions stopped too." : "The microphone was disconnected, so captions stopped."); } }
    }).then(function (c) {
      if (!st.wanted || token !== st.wtoken) { c.stop(); return; }
      st.w = c; st.local = true; st.preparing = false; updateUI();
    }).catch(function (e) {
      if (token !== st.wtoken) return;
      stop();
      var n = e && e.name, m;
      if (e && e.code === "no-tab-audio") m = "No audio was shared. Press Start captions again, pick a browser tab, and turn on the option to share tab audio. Tab audio works in Chrome and Edge on a computer.";
      else if (n === "NotAllowedError" || n === "SecurityError") m = cfg.source === "tab" ? "Sharing was cancelled or blocked, so there is nothing to caption." : "Microphone access is blocked. Allow it in the address bar, then press Start captions again.";
      else if (n === "NotFoundError") m = "No microphone was found. Plug one in or choose another input in your system settings.";
      else m = "The high-accuracy speech model couldn't be downloaded or started. It needs a connection once to download. Check your connection and try again, or switch Recognition to On this device or the online service.";
      showError(m); engineNote("");
    });
  }
  function stop() {
    st.wtoken = (st.wtoken || 0) + 1; sampleWho = null;
    st.wanted = false; st.listening = false; st.preparing = false; clearTimeout(st.timer); clearInterval(st.tick);
    if (st.rec) { try { st.rec.abort(); } catch (e) {} st.rec = null; }
    if (st.wake) { try { st.wake.release(); } catch (e) {} st.wake = null; }
    if (st.w) { try { st.w.stop(); } catch (e) {} st.w = null; }
    if (interimRaw && st.sample === false) commit(interimRaw);
    setInterim(""); st.interimStart = null; updateUI(); showEmpty();
  }
  function engineHint() {
    if (cfg.engine === "whisper") engineNote("High accuracy downloads a speech model once, then runs on this device. Captions appear when the speaker pauses, so they arrive a little later than the browser's own recognizer.");
    else if (!ON_DEVICE) engineNote("On-device recognition from your browser isn't available here.");
    else if (cfg.engine === "device") engineNote("Your browser downloads a speech model for each language once. After that, captions work without a connection.");
    else engineNote("");
  }
  function restart() { if (st.listening && !st.sample) { stop(); start(false); } }
  function toggle() { st.listening ? stop() : start(false); }
  function clearAll() {
    if (st.listening) stop();
    st.segs = []; st.id = null; st.t0 = 0; renderAll(); updateUI();
    if (share.link) share.link.send({ t: "clear" });
  }
  function save() {
    if (!st.segs.length) return;
    st.id = st.id || Date.now().toString(36);
    var title = $("title").value.trim() || "Session " + new Date().toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    var ok = NA.sessions.upsert({ id: st.id, title: title, created: Date.now(), lang: cfg.lang, tlang: cfg.tlang, durationMs: st.segs[st.segs.length - 1].end, segments: st.segs });
    NA.toast(ok ? "Saved to Transcripts" : "Couldn't save. Browser storage is full or blocked. Export a file instead.", $("stage"));
  }
  function fname(ext) { return NA.slug($("title").value) + "." + ext; }

  /* ---------- situations: one tap sets the engine, size, layout and colours ---------- */
  var SCEN = {
    conversation: { d: "Large text, kept on this device. Nothing is stored unless you save it.", c: { size: 48, lh: 1.5, width: 100, pos: "top", stamps: false, cc: "theme" } },
    "class": { d: "More accurate captions with timestamps, so you can find a moment later. Save the transcript afterward.", acc: true, quality: "accurate", c: { size: 40, lh: 1.5, width: 100, pos: "top", stamps: true, cc: "theme" } },
    meeting: { d: "Timestamps on and the first speaker ready. Press 1 to 4 to change who is talking.", who: 1, c: { size: 36, lh: 1.45, width: 100, pos: "top", stamps: true, cc: "theme" } },
    video: { d: "Captions a browser tab that is playing sound. Pick the tab when your browser asks, then pop the captions out to keep them over the video.", acc: true, tab: true, c: { size: 36, lh: 1.45, width: 100, pos: "bottom", stamps: false, cc: "theme" } },
    stream: { d: "Big, centred text. Press Start sharing for a viewer link and an overlay link for OBS, and test them before you go live.", c: { size: 56, lh: 1.4, width: 60, pos: "bottom", stamps: false, cc: "white" } },
    large: { d: "Very large text, wide spacing and yellow on black for low vision.", c: { size: 72, lh: 1.7, width: 60, pos: "top", stamps: false, cc: "yellow" } }
  };
  function applyScen(k) {
    var sc = SCEN[k]; if (!sc) return;
    Object.assign(cfg, sc.c);
    var note = sc.d;
    cfg.engine = ON_DEVICE ? "device" : "online"; cfg.source = "mic";
    if (sc.acc && HI) { cfg.engine = "whisper"; if (sc.quality) cfg.quality = sc.quality; }
    else if (sc.acc && !HI) note += " The high-accuracy engine isn't available in this browser, so the standard engine is used.";
    if (sc.tab) { if (HI) cfg.source = "tab"; else note += " Tab captioning needs Chrome or Edge on a computer, so put a microphone near the speaker instead."; }
    setWho(sc.who || 0);
    saveCfg(); applyCfg(); engineHint(); renderAll();
    $("scen-note").textContent = note; NA.toast("Set up for " + k.replace("class", "a class"), $("stage"));
    if (st.listening && !st.sample) restart();
  }

  /* ---------- typed lines ---------- */
  function addTyped(text) {
    text = String(text || "").replace(/\s+/g, " ").trim(); if (!text) return;
    if (!st.listening) st.t0 = st.segs.length ? Date.now() - st.segs[st.segs.length - 1].end : Date.now();
    commit(text, { raw: true });
    var seg = st.segs[st.segs.length - 1]; if (seg) { seg.typed = true; }
    if ($("say").checked && window.speechSynthesis) {
      try { var u = new SpeechSynthesisUtterance(text); u.lang = cfg.lang; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) {}
    }
  }

  /* ---------- sharing captions with other screens ---------- */
  function pub(seg) {
    var o = { id: seg.id, start: seg.start, end: seg.end, text: seg.text };
    if (seg.who) { o.who = seg.who; o.si = seg.si || speakerIdx(seg); }
    if (seg.flag) o.flag = 1;
    if (seg.tr) { o.tr = seg.tr; o.tlang = seg.tlang; }
    return o;
  }
  function shareSeg(seg) { if (share.link) share.link.send({ t: "seg", seg: pub(seg) }); }
  function shareInterim(text) {
    if (!share.link) return;
    var n = Date.now();
    if (text && n - share.lastInt < 150) return;
    share.lastInt = n; var w = sampleWho || whoNow();
    share.link.send({ t: "int", text: text, who: w && w.who });
  }
  function shareSync() { if (share.link) share.link.send({ t: "sync", segs: st.segs.slice(-60).map(pub) }); }
  function shareBase() { return location.origin + location.pathname.replace(/[^\/]*$/, "") + "watch.html#room=" + share.code; }
  function paintShare() {
    var on = !!share.link;
    $("share-off").hidden = on; $("share-on").hidden = !on;
    if (!on) return;
    $("share-link").value = shareBase();
    $("share-obs").value = shareBase() + "&overlay=1&lines=3&size=56&cc=white";
    $("share-open").href = shareBase();
    var n = Object.keys(share.viewers).length;
    $("share-viewers").textContent = n ? n + (n === 1 ? " screen has" : " screens have") + " joined" : "No one has joined yet";
  }
  function startShare() {
    if (!window.NAShare) return;
    if (!/^https?:$/.test(location.protocol)) { NA.toast("Sharing needs this site opened from its web address, not from a file.", $("stage")); return; }
    share.code = NAShare.newCode(); share.viewers = {};
    share.link = NAShare.open(share.code, function (m) {
      if (m && m.t === "need") { share.viewers[m.from] = 1; paintShare(); shareSync(); }
    }, function (n, ev) { if (ev === "join") setTimeout(shareSync, 400); });
    share.link.send({ t: "hello" }); shareSync(); paintShare();
    $("share-note").textContent = "";
    share.link.net.then(function (r) { if (r === "failed" && share.link) $("share-note").textContent = "Other devices can't connect right now because the connection library didn't load. Windows in this same browser still work."; });
  }
  function stopShare() {
    if (!share.link) return;
    share.link.send({ t: "bye" }); var l = share.link; share.link = null; setTimeout(function () { l.close(); }, 300);
    share.code = ""; paintShare(); NA.toast("Sharing stopped", $("stage"));
  }
  function copyField(id, label) {
    var v = $(id).value;
    (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject()).then(function () { NA.toast(label + " copied", $("stage")); }, function () { $(id).select(); NA.toast("Press Ctrl or Cmd C to copy", $("stage")); });
  }

  /* what this browser can do */
  function renderCaps() {
    var ua = navigator.userAgent, chromium = /Chrome|Chromium|Edg\//.test(ua) && !/Mobi|Android/.test(ua);
    var rows = [
      ["Speech on this device", SR ? (ON_DEVICE ? "Yes" : "No, it uses the online service") : "No speech recognition"],
      ["High accuracy engine", HI ? (W.webgpu() ? "Yes, with graphics acceleration" : "Yes, slower without graphics acceleration") : "No"],
      ["Caption a browser tab", HI && W.tabAudioSupported() && chromium ? "Likely. Chrome and Edge on a computer" : "Not here. Chrome or Edge on a computer"],
      ["Floating caption window", window.documentPictureInPicture ? "Yes, stays on top" : "Yes, as a small window"],
      ["Translation", "Translator" in self ? "Yes, on this device" : "No. Chrome 138 or newer"],
      ["Share with other screens", /^https?:$/.test(location.protocol) ? "Yes" : "Open the site from its web address"],
      ["Works offline once installed", "serviceWorker" in navigator && /^https?:$/.test(location.protocol) ? "Yes" : "Not in this browser"]
    ];
    $("caps").innerHTML = rows.map(function (r) { return '<div class="stat"><span>' + NA.esc(r[0]) + "</span><strong>" + NA.esc(r[1]) + "</strong></div>"; }).join("");
  }

  /* mark a line unclear */
  function toggleFlag(seg) {
    if (!seg) return;
    seg.flag = !seg.flag;
    var p = box.querySelector('p[data-id="' + seg.id + '"]'); if (p) paintFlag(p, seg);
    if (share.link) share.link.send({ t: "flag", id: seg.id, flag: !!seg.flag });
    updateUI(); NA.toast(seg.flag ? "Marked unclear" : "Mark removed", $("stage"));
  }

  /* pop-out window: Document Picture-in-Picture where it exists, a small window elsewhere */
  function copyStyles(d) {
    document.querySelectorAll('link[rel="stylesheet"],style').forEach(function (n) {
      var c = n.cloneNode(true); if (n.href) c.href = n.href; d.head.appendChild(c);
    });
    d.documentElement.setAttribute("data-theme", document.documentElement.getAttribute("data-theme"));
    d.documentElement.setAttribute("data-motion", document.documentElement.getAttribute("data-motion"));
    d.documentElement.lang = "en";
  }
  function mountPop(w) {
    pop.win = w;
    var d = w.document; d.title = "NeuroAssist captions"; copyStyles(d);
    var wrap = d.createElement("div"); wrap.className = "popwin"; d.body.className = "pop-body"; d.body.appendChild(wrap);
    wrap.appendChild(box);
    $("popnote").hidden = false; $("btn-pop").textContent = "Bring captions back";
    w.addEventListener("pagehide", unmountPop);
  }
  function unmountPop() {
    if (!pop.win) return;
    pop.win = null; $("popnote").after(box); $("popnote").hidden = true; $("btn-pop").textContent = "Pop out captions";
    applyCfg();
  }
  function togglePop() {
    if (pop.win) { try { pop.win.close(); } catch (e) {} unmountPop(); return; }
    var open = window.documentPictureInPicture ? documentPictureInPicture.requestWindow({ width: 680, height: 300 })
                                               : Promise.resolve(window.open("", "na-captions", "popup=yes,width=680,height=320"));
    open.then(function (w) { if (!w) throw new Error("blocked"); mountPop(w); })
        .catch(function () { showError("Your browser blocked the pop-out window. Allow pop-ups for this site and try again."); });
  }

  function applyPreset(p, label) {
    Object.assign(cfg, { size: p.size, lh: p.lh, font: p.font, width: p.width, pos: p.pos });
    if (p.theme) NA.setTheme(p.theme);
    saveCfg(); applyCfg(); NA.toast(label + " applied", $("stage"));
  }

  function bind() {
    $("btn-toggle").onclick = toggle;
    $("btn-sample").onclick = function () { if (st.listening) stop(); clearAll(); start(true); };
    $("btn-clear").onclick = clearAll;
    $("btn-save").onclick = save;
    $("btn-flag").onclick = function () { toggleFlag(st.segs[st.segs.length - 1]); };
    $("btn-pop").onclick = togglePop;
    $("btn-copy").onclick = function () {
      var t = NA.toTXT(st.segs, cfg.stamps);
      (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { NA.toast("Copied transcript", $("stage")); }, function () { NA.toast("Couldn't copy. Use Export text instead.", $("stage")); });
    };
    $("btn-txt").onclick = function () { NA.download(fname("txt"), NA.toTXT(st.segs, cfg.stamps)); };
    $("btn-srt").onclick = function () { NA.download(fname("srt"), NA.toSRT(st.segs)); };
    $("btn-vtt").onclick = function () { NA.download(fname("vtt"), NA.toVTT(st.segs), "text/vtt"); };
    $("btn-full").onclick = function () {
      var s = $("stage");
      if (document.fullscreenElement) document.exitFullscreen(); else if (s.requestFullscreen) s.requestFullscreen(); else NA.toast("Full screen isn't available in this browser", s);
    };
    $("btn-bigger").onclick = function () { cfg.size = Math.min(96, cfg.size + 4); saveCfg(); applyCfg(); };
    $("btn-smaller").onclick = function () { cfg.size = Math.max(18, cfg.size - 4); saveCfg(); applyCfg(); };
    $("size").oninput = function (e) { cfg.size = +e.target.value; saveCfg(); applyCfg(); };
    $("lh").oninput = function (e) { cfg.lh = +e.target.value; saveCfg(); applyCfg(); };
    $("width").oninput = function (e) { cfg.width = +e.target.value; saveCfg(); applyCfg(); };
    $("pos").onchange = function (e) { cfg.pos = e.target.value; saveCfg(); applyCfg(); };
    $("meter").onchange = function (e) { cfg.meter = e.target.checked; saveCfg(); updateMeta(); };
    $("font").onchange = function (e) { cfg.font = e.target.value; saveCfg(); applyCfg(); };
    $("stamps").onchange = function (e) { cfg.stamps = e.target.checked; saveCfg(); renderAll(); };
    $("tlang").onchange = function (e) { cfg.tlang = e.target.value; saveCfg(); setupTranslator(); };
    $("keys").onchange = function (e) { cfg.keys = e.target.checked; saveCfg(); };
    $("engine").onchange = function (e) {
      cfg.engine = e.target.value; if (cfg.engine !== "whisper") cfg.source = "mic";
      saveCfg(); applyCfg(); engineHint(); setBadge(); restart();
    };
    $("quality").onchange = function (e) { cfg.quality = e.target.value; saveCfg(); restart(); };
    $("source").onchange = function (e) {
      cfg.source = e.target.value;
      if (cfg.source === "tab") {
        if (!HI) { cfg.source = "mic"; showError("Captioning a tab needs the high-accuracy engine, and this browser can't run it."); }
        else { cfg.engine = "whisper"; NA.toast("Tab audio uses the high-accuracy engine", $("stage")); }
      }
      saveCfg(); applyCfg(); engineHint(); restart();
    };
    $("cc").onchange = function (e) { cfg.cc = e.target.value; saveCfg(); applyCfg(); };
    $("fix").oninput = function (e) { cfg.fix = e.target.value; compileWords(); saveCfg(); };
    $("hide").oninput = function (e) { cfg.hide = e.target.value; compileWords(); saveCfg(); };
    document.querySelectorAll("[data-who]").forEach(function (b) { b.onclick = function () { setWho(+b.dataset.who); }; });
    [1, 2, 3, 4].forEach(function (i) {
      $("sp" + i).oninput = function (e) { cfg.speakers[i - 1] = e.target.value.trim() || "Speaker " + i; saveCfg(); paintWhoButtons(); setWho(+cfg.who); };
    });
    document.querySelectorAll("[data-scen]").forEach(function (b) { b.onclick = function () { applyScen(b.dataset.scen); }; });
    $("typeform").onsubmit = function (e) { e.preventDefault(); addTyped($("typed").value); $("typed").value = ""; $("typed").focus(); };
    $("say").onchange = function (e) { if (e.target.checked && st.listening && !st.sample) NA.toast("The microphone may hear the spoken line. Use headphones, or pause captions.", $("stage")); };
    $("share-start").onclick = startShare; $("share-stop").onclick = stopShare;
    $("share-copy").onclick = function () { copyField("share-link", "Link"); };
    $("share-copy-obs").onclick = function () { copyField("share-obs", "Overlay link"); };
    $("lang").onchange = function (e) {
      cfg.lang = e.target.value; saveCfg(); box.setAttribute("lang", NA.bcp(cfg.lang)); if (cfg.tlang) setupTranslator();
      restart();
    };
    document.querySelectorAll("[data-preset]").forEach(function (b) {
      b.onclick = function () { applyPreset(PRESETS[b.dataset.preset], b.textContent); };
    });
    $("btn-save-mine").onclick = function () {
      cfg.mine = { size: cfg.size, lh: cfg.lh, font: cfg.font, width: cfg.width, pos: cfg.pos, theme: document.documentElement.getAttribute("data-theme") };
      saveCfg(); applyCfg(); NA.toast("Saved as your preset", $("stage"));
    };
    $("btn-mine").onclick = function () { if (cfg.mine) applyPreset(cfg.mine, "Your preset"); };
    box.addEventListener("click", function (e) {
      var p = e.target.closest ? e.target.closest("p[data-id]") : null;
      if (!p || String(window.getSelection())) return;
      toggleFlag(segById(p.dataset.id));
    });
    document.querySelectorAll("[data-theme-set]").forEach(function (b) { b.onclick = function () { NA.setTheme(b.dataset.themeSet); }; });
    document.addEventListener("na-theme", applyCfg);
    var deferred = null, ib = $("btn-install");
    addEventListener("beforeinstallprompt", function (e) { e.preventDefault(); deferred = e; ib.hidden = false; });
    addEventListener("appinstalled", function () { ib.hidden = true; });
    ib.onclick = function () { if (deferred) { deferred.prompt(); deferred = null; ib.hidden = true; } };
    document.addEventListener("keydown", function (e) {
      var t = e.target, typing = t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save(); return; }
      if (typing || e.ctrlKey || e.metaKey || e.altKey || !cfg.keys) return;
      if (e.code === "Space" && !(t && t.tagName === "BUTTON")) { e.preventDefault(); toggle(); }
      else if (e.key === "Escape" && st.listening) stop();
      else if (e.key === "+" || e.key === "=") $("btn-bigger").click();
      else if (e.key === "-") $("btn-smaller").click();
      else if (e.key.toLowerCase() === "f") $("btn-full").click();
      else if (e.key.toLowerCase() === "u" && st.segs.length) toggleFlag(st.segs[st.segs.length - 1]);
      else if (/^[0-4]$/.test(e.key)) { var b = document.querySelector('[data-who="' + e.key + '"]'); if (b) b.click(); }
    });
    window.addEventListener("beforeunload", function (e) {
      if (pop.win) { try { pop.win.close(); } catch (x) {} }
      if (st.segs.length && !st.id) { e.preventDefault(); e.returnValue = ""; }
    });
    document.addEventListener("visibilitychange", function () { if (!document.hidden && st.listening && !st.sample && navigator.wakeLock) navigator.wakeLock.request("screen").then(function (l) { st.wake = l; }).catch(function () {}); });
  }

  document.addEventListener("DOMContentLoaded", function () {
    box = $("captions"); interimEl = document.createElement("p"); interimEl.className = "interim"; interimEl.hidden = true; interimEl.setAttribute("aria-hidden", "true"); box.appendChild(interimEl);
    var eo = $("engine").querySelector('[value="device"]'); if (!ON_DEVICE) eo.disabled = true;
    var wo = $("engine").querySelector('[value="whisper"]'); if (!HI) wo.disabled = true;
    $("fix").value = cfg.fix; $("hide").value = cfg.hide; compileWords();
    [1, 2, 3, 4].forEach(function (i) { $("sp" + i).value = cfg.speakers[i - 1]; }); paintWhoButtons(); setWho(0);
    renderCaps(); paintShare();
    if (!window.speechSynthesis) $("say-wrap").hidden = true;
    if (!SR && !HI) { var a = $("alert"); a.textContent = "Live listening works in Chrome, Edge and Firefox. This browser can still play the sample."; a.hidden = false; a.className = "alert alert-warn"; $("btn-toggle").disabled = true; }
    else if (!ON_DEVICE && cfg.engine !== "whisper") { var w = $("alert"); w.textContent = "This browser can't recognize speech on your device, so captions will use its online speech service. Chrome and Edge 139 or newer, and Firefox 160 or newer, can keep your audio on your device."; w.hidden = false; w.className = "alert alert-warn"; }
    bind(); applyCfg(); showEmpty(); updateUI();
    engineHint();
    if (location.hash === "#tab") {
      if (HI) { cfg.engine = "whisper"; cfg.source = "tab"; saveCfg(); applyCfg(); engineHint(); engineNote("Press Start captions, pick the tab that is playing sound, and turn on tab audio. " + $("engine-note").textContent); var rp = $("recognition"); if (rp) rp.scrollIntoView(); }
      else showError("Captioning a tab needs the high-accuracy engine, and this browser can't run it. Try Chrome or Edge on a computer.");
    }
    if (location.hash === "#sample") start(true);
    addEventListener("hashchange", function () { if (location.hash === "#sample" && !st.listening) start(true); });
    if (!("Translator" in self)) { $("tlang").disabled = true; tnote("Translation needs Chrome 138 or newer on a computer."); }
    else if (cfg.tlang) tnote("Translation will start when you press Start captions.");
    if (location.hash === "#sample") $("btn-sample").click();
  });
})();
