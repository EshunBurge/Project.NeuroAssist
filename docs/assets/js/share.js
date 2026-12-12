/* NeuroAssist room sharing. Only caption text moves, never audio.
   Two paths run at once:
   - the same browser (BroadcastChannel): a second window or screen, works offline;
   - other devices and OBS (WebRTC through the Trystero library): devices find each other through public relays,
     then connect directly and swap caption text peer to peer. No NeuroAssist server is involved.
   The room code is the only key. Anyone who has the link can read the captions. */
(function () {
  "use strict";
  var APP = "neuroassist-captions-v1";
  var TRYSTERO = "https://cdn.jsdelivr.net/npm/trystero@0.21.6/+esm";
  var ALPHA = "abcdefghjkmnpqrstuvwxyz23456789"; // no look-alike letters

  function newCode() {
    var a = new Uint8Array(10), s = "";
    (window.crypto || window.msCrypto).getRandomValues(a);
    for (var i = 0; i < a.length; i++) s += ALPHA[a[i] % ALPHA.length];
    return s;
  }
  function validCode(c) { return /^[a-z0-9]{6,24}$/.test(String(c || "")); }

  /* open(code, onmessage, onpeers) -> { send(obj), close(), net: Promise<"ok"|"failed"> } */
  function open(code, onmessage, onpeers) {
    var me = Math.random().toString(36).slice(2, 10), seq = 0, seen = {}, closed = false, bc = null, room = null, sendNet = null, peers = {};
    function deliver(m) {
      if (!m || closed || m.from === me) return;
      if (m.k) { if (seen[m.k]) return; seen[m.k] = 1; var ks = Object.keys(seen); if (ks.length > 400) delete seen[ks[0]]; }
      onmessage(m);
    }
    try {
      if ("BroadcastChannel" in window) { bc = new BroadcastChannel("na-" + code); bc.onmessage = function (e) { deliver(e.data); }; }
    } catch (e) {}
    var net = import(TRYSTERO).then(function (mod) {
      if (closed) return "ok";
      room = mod.joinRoom({ appId: APP, password: "na:" + code }, code);
      var pair = room.makeAction("caption");
      sendNet = pair[0];
      pair[1](function (m) { deliver(m); });
      room.onPeerJoin(function (id) { peers[id] = 1; if (onpeers) onpeers(Object.keys(peers).length, "join"); });
      room.onPeerLeave(function (id) { delete peers[id]; if (onpeers) onpeers(Object.keys(peers).length, "leave"); });
      return "ok";
    }).catch(function () { return "failed"; });
    return {
      me: me,
      net: net,
      send: function (obj) {
        if (closed) return;
        var m = Object.assign({ from: me, k: me + ":" + (++seq) }, obj);
        if (bc) { try { bc.postMessage(m); } catch (e) {} }
        if (sendNet) { try { sendNet(m); } catch (e) {} }
      },
      close: function () {
        closed = true;
        try { if (bc) bc.close(); } catch (e) {}
        try { if (room) room.leave(); } catch (e) {}
      }
    };
  }

  window.NAShare = { newCode: newCode, validCode: validCode, open: open };
})();
