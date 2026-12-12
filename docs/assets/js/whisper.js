/* NeuroAssist high-accuracy engine: speech recognition that runs in this page, on this device.
   It downloads an open speech model once (from the model host), then listens to the microphone or to a shared
   browser tab. Audio is never uploaded. It uses WebGPU where the browser has it, and WebAssembly otherwise.
   Captions appear when you pause or every few seconds, so they trail the speaker a little more than the
   browser's own recognizer. */
(function () {
  "use strict";
  var LIB = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.6";
  var MODELS = {
    en: { fast: "onnx-community/whisper-tiny.en", accurate: "onnx-community/whisper-base.en" },
    multi: { fast: "onnx-community/whisper-tiny", accurate: "onnx-community/whisper-base" }
  };
  var RATE = 16000, MIN_SPEECH_S = 0.25, END_SILENCE_MS = 700, MAX_UTT_S = 14, INTERIM_EVERY_S = 2;
  var cache = {}; // model id + device -> Promise<pipeline>
  var lib = null;

  function supported() {
    return !!(window.WebAssembly && (window.AudioContext || window.webkitAudioContext) && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }
  function tabAudioSupported() { return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia); }
  function webgpu() { return !!navigator.gpu; }

  function load(lang, quality, onProgress) {
    var en = lang === "en", id = (en ? MODELS.en : MODELS.multi)[quality === "accurate" ? "accurate" : "fast"];
    var gpu = webgpu(), key = id + (gpu ? "|gpu" : "|wasm");
    if (cache[key]) return cache[key];
    var files = {};
    function progress(p) {
      if (!p || p.status !== "progress" || !p.file) return;
      files[p.file] = { l: p.loaded || 0, t: p.total || 0 };
      var l = 0, t = 0; for (var f in files) { l += files[f].l; t += files[f].t; }
      if (t && onProgress) onProgress(Math.min(100, Math.round(100 * l / t)));
    }
    function build(device, dtype) {
      return lib.pipeline("automatic-speech-recognition", id, { device: device, dtype: dtype, progress_callback: progress });
    }
    cache[key] = (lib ? Promise.resolve() : import(LIB).then(function (m) { lib = m; if (lib.env) lib.env.allowLocalModels = false; }))
      .then(function () {
        if (!gpu) return build("wasm", "q8");
        return build("webgpu", { encoder_model: "fp32", decoder_model_merged: "q4" }).catch(function () { return build("wasm", "q8"); });
      })
      .then(function (p) { return { asr: p, id: id, en: en, gpu: gpu }; })
      .catch(function (e) { delete cache[key]; throw e; });
    return cache[key];
  }

  /* linear resampler that keeps its place between blocks */
  function makeResampler(inRate) {
    var ratio = inRate / RATE, pos = 0;
    return function (block) {
      var out = [], n = block.length;
      while (pos < n) {
        var i = Math.floor(pos), f = pos - i, s0 = block[i], s1 = i + 1 < n ? block[i + 1] : s0;
        out.push(s0 + (s1 - s0) * f); pos += ratio;
      }
      pos -= n;
      return Float32Array.from(out);
    };
  }
  function rms(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i] * a[i]; return Math.sqrt(s / (a.length || 1)); }
  function concat(chunks) {
    var n = 0, i; for (i = 0; i < chunks.length; i++) n += chunks[i].length;
    var o = new Float32Array(n), p = 0; for (i = 0; i < chunks.length; i++) { o.set(chunks[i], p); p += chunks[i].length; }
    return o;
  }
  /* Whisper writes things like [BLANK_AUDIO] or (music) when it hears no speech; those aren't captions */
  function clean(t) {
    t = String(t || "").replace(/\s+/g, " ").trim();
    if (!t) return "";
    if (/^[\[(*♪\s]*[^\])]*[\])*♪\s]*$/.test(t) && /^[\[(*♪]/.test(t)) return "";
    return t;
  }

  function getStream(source) {
    if (source === "tab") {
      return navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }).then(function (s) {
        if (!s.getAudioTracks().length) {
          s.getTracks().forEach(function (t) { t.stop(); });
          var e = new Error("no-tab-audio"); e.code = "no-tab-audio"; throw e;
        }
        return s;
      });
    }
    return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  }

  function start(o) {
    var ctrl = { stopped: false }, stream, ctx, proc, src;
    ctrl.stop = function () {
      if (ctrl.stopped) return; ctrl.stopped = true;
      try { if (ctrl.flush) ctrl.flush(); } catch (e) {}
      try { if (proc) { proc.onaudioprocess = null; proc.disconnect(); } if (src) src.disconnect(); } catch (e) {}
      try { if (ctx) ctx.close(); } catch (e) {}
      try { if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
    };
    function status(m) { if (o.onStatus) o.onStatus(m); }
    status("Getting the speech model ready.");
    return load(o.lang, o.quality, function (p) { status("Downloading the speech model once: " + p + "%"); }).then(function (m) {
      if (ctrl.stopped) return ctrl;
      return getStream(o.source).then(function (s) {
        if (ctrl.stopped) { s.getTracks().forEach(function (t) { t.stop(); }); return ctrl; }
        stream = s;
        var AC = window.AudioContext || window.webkitAudioContext;
        ctx = new AC();
        if (ctx.state === "suspended") ctx.resume();
        src = ctx.createMediaStreamSource(new MediaStream(s.getAudioTracks()));
        proc = ctx.createScriptProcessor(4096, 1, 1);
        var resample = makeResampler(ctx.sampleRate);
        var pre = [], preLen = 0, buf = [], bufLen = 0, voiced = 0, active = false, silence = 0, lastInterimAt = 0, nf = 0.004;
        var busy = false, queue = [];
        function runJob(job) {
          busy = true;
          var opts = { return_timestamps: false, chunk_length_s: 30 };
          if (!m.en) { opts.language = o.lang; opts.task = "transcribe"; }
          Promise.resolve(m.asr(job.audio, opts)).then(function (r) {
            var t = clean(r && (Array.isArray(r) ? r[0].text : r.text));
            if (job.final) { if (t && o.onFinal) o.onFinal(t); else if (o.onInterim) o.onInterim(""); }
            else if (!ctrl.stopped && t && o.onInterim) o.onInterim(t);
          }).catch(function () { if (job.final && o.onInterim) o.onInterim(""); })
            .then(function () { busy = false; if (queue.length) runJob(queue.shift()); });
        }
        function submit(job) { if (busy) { if (job.final) queue.push(job); } else runJob(job); }
        function finish() {
          if (voiced / RATE >= MIN_SPEECH_S) submit({ audio: concat(buf), final: true });
          else if (o.onInterim) o.onInterim("");
          buf = []; bufLen = 0; voiced = 0; active = false; silence = 0; lastInterimAt = 0;
        }
        proc.onaudioprocess = function (e) {
          if (ctrl.stopped) return;
          var blk = resample(e.inputBuffer.getChannelData(0)); if (!blk.length) return;
          var level = rms(blk), thr = Math.max(0.012, nf * 3), ms = 1000 * blk.length / RATE;
          if (level > thr) {
            if (!active) { active = true; buf = pre.slice(); bufLen = preLen; if (o.onSpeechStart) o.onSpeechStart(); }
            silence = 0; voiced += blk.length;
          } else {
            nf = nf * 0.95 + level * 0.05;
            if (active) silence += ms;
          }
          if (active) {
            buf.push(blk); bufLen += blk.length;
            if (silence >= END_SILENCE_MS || bufLen / RATE >= MAX_UTT_S) finish();
            else if (bufLen / RATE - lastInterimAt >= INTERIM_EVERY_S && !busy && voiced / RATE >= MIN_SPEECH_S) {
              lastInterimAt = bufLen / RATE; submit({ audio: concat(buf), final: false });
            }
          } else {
            pre.push(blk); preLen += blk.length;
            while (preLen > RATE * 0.4 && pre.length > 1) preLen -= pre.shift().length;
          }
        };
        src.connect(proc); proc.connect(ctx.destination);
        ctrl.flush = function () { if (active) finish(); };
        s.getTracks().forEach(function (t) { t.addEventListener("ended", function () { if (!ctrl.stopped && o.onEnded) o.onEnded(o.source === "tab" ? "tab-ended" : "mic-ended"); }); });
        status(m.gpu ? "High accuracy is running on this device with your graphics chip." : "High accuracy is running on this device.");
        return ctrl;
      });
    }).then(function () { return ctrl; });
  }

  window.NAWhisper = { supported: supported, tabAudioSupported: tabAudioSupported, webgpu: webgpu, start: start, _clean: clean };
})();
