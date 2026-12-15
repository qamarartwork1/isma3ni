/* © 2026 أحمد قمر — ريلاي الصوت: بديل لما مفيش طريق مباشر بين التليفونين.
   بيشتغل على WebSocket عادي (TLS 443) فبيعدي أي شبكة، والصوت بيتبعت بس وقت الكلام. */
(function () {
  'use strict';
  var URL_BASE = 'wss://isma3ni-relay.onrender.com/rtc';
  var SR = 16000, OUT_SR = 8000;
  var R = { ws: null, on: false, code: null, burst: [], coldAtTalk: false, resendT: null, acked: false, ctx: null, src: null, proc: null, playAt: 0,
            jitter: 120, rtt: 0, queue: [], mode: 'idle', bytes: 0, sent: 0, recv: 0, stop: false };

  function abs() { return performance.timeOrigin + performance.now(); }
  function lin2ulaw(x) {
    var BIAS = 0x84, CLIP = 32635, s = Math.max(-CLIP, Math.min(CLIP, x));
    var sign = s < 0 ? 0x80 : 0; if (s < 0) s = -s; s += BIAS;
    var exp = 7, m; for (m = 0x4000; (s & m) === 0 && exp > 0; m >>= 1) exp--;
    var mant = (s >> (exp + 3)) & 0x0f; return (~(sign | (exp << 4) | mant)) & 0xff;
  }
  function ulaw2lin(u) {
    u = ~u & 0xff; var sign = u & 0x80, exp = (u >> 4) & 0x07, mant = u & 0x0f;
    var s = ((mant << 3) + 0x84) << exp; s -= 0x84; return sign ? -s : s;
  }

  function connect() {
    if (!R.code || R.stop) return;
    try { R.ws = new WebSocket(URL_BASE + '?room=' + R.code); } catch (e) { return; }
    R.ws.binaryType = 'arraybuffer';
    R.ws.onopen = function () { R.mode = 'relay'; try { R.ws.send(JSON.stringify({ t: 'hi', name: R.name || '' })); } catch (e) {} flush(); setInterval(function () {
      try { R.ws.send(JSON.stringify({ t: 'ping', at: abs() })); } catch (e) {} }, 2500); };
    R.ws.onclose = function () { R.mode = 'down'; if (!R.stop) setTimeout(connect, 1500); };
    R.ws.onerror = function () {};
    R.ws.onmessage = function (e) {
      if (typeof e.data === 'string') {
        try {
          var m = JSON.parse(e.data);
          if (m.t === 'pong') { R.rtt = abs() - m.at; R.jitter = Math.max(100, Math.min(600, Math.round(R.rtt * 0.9))); }
          else if (m.t === 'talk') { if (R.onTalk) R.onTalk(!!m.on); }
          else if (m.t === 'heard') { R.acked = true; clearTimeout(R.resendT); if (R.onHeard) R.onHeard(m); }
          else if (m.t === 'knock') { if (R.onKnock) R.onKnock(m); }
        } catch (err) {}
        return;
      }
      var dv = new DataView(e.data), ts = dv.getFloat64(0), u8 = new Uint8Array(e.data, 8);
      R.recv++;
      if (R.onFrame) { try { R.onFrame(); } catch (err) {} }
      if (!R.ctx) return;
      var now = abs(); if (R.playAt < now) R.playAt = now + R.jitter;
      var buf = R.ctx.createBuffer(1, u8.length, OUT_SR), ch = buf.getChannelData(0);
      for (var i = 0; i < u8.length; i++) ch[i] = ulaw2lin(u8[i]) / 32768;
      var s = R.ctx.createBufferSource(); s.buffer = buf; s.connect(R.ctx.destination);
      s.start(R.playAt / 1000); R.playAt += (u8.length / OUT_SR) * 1000;
    };
  }
  function flush() {
    var q = R.queue; R.queue = [];
    q.forEach(function (f) { try { R.ws.send(f); R.sent++; } catch (e) {} });
  }

  function start(code, stream, name) {
    stop();
    R.stop = false; R.code = code; R.name = name || ''; R.playAt = 0; R.queue = [];
    R.ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR });
    connect();
    if (!stream) return;
    try {
      R.src = R.ctx.createMediaStreamSource(stream);
      R.proc = R.ctx.createScriptProcessor(256, 1, 1);
      var silent = R.ctx.createGain(); silent.gain.value = 0;
      R.proc.onaudioprocess = function (ev) {
        if (!R.on) return;
        var inp = ev.inputBuffer.getChannelData(0), n8 = inp.length >> 1;
        var out = new ArrayBuffer(8 + n8), dv = new DataView(out), u8 = new Uint8Array(out, 8);
        dv.setFloat64(0, abs());
        for (var i = 0; i < n8; i++) { var v = (inp[i * 2] + inp[i * 2 + 1]) * 0.5; u8[i] = lin2ulaw(Math.round(Math.max(-1, Math.min(1, v)) * 32767)); }
        R.bytes += out.byteLength;
        if (R.ws && R.ws.readyState === 1) { try { R.ws.send(out); R.sent++; if (R.burst.length < 900) R.burst.push(out); } catch (e) {} }
        else if (R.queue.length < 900) R.queue.push(out);   // بيتخزن لحد ما الخط يرجع
      };
      R.src.connect(R.proc); R.proc.connect(silent); silent.connect(R.ctx.destination);
    } catch (e) {}
  }
  function stop() {
    R.stop = true; R.on = false; R.code = null; R.mode = 'idle';
    try { if (R.ws) R.ws.close(); } catch (e) {}
    R.ws = null;
    try { if (R.proc) { R.proc.disconnect(); R.proc.onaudioprocess = null; } } catch (e) {}
    try { if (R.src) R.src.disconnect(); } catch (e) {}
    try { if (R.ctx) R.ctx.close(); } catch (e) {}
    R.ctx = null; R.proc = null; R.src = null; R.queue = [];
  }
  function talk(on) {
    R.on = !!on;
    if (on) { R.burst = []; R.acked = false; R.coldAtTalk = (R.mode !== 'relay'); }
    else {
      clearTimeout(R.resendT);
      var cold = R.coldAtTalk, frames = R.burst.slice();
      R.resendT = setTimeout(function () {
        if (R.acked || !cold || !frames.length || !R.ws || R.ws.readyState !== 1) return;
        frames.forEach(function (f) { try { R.ws.send(f); R.sent++; } catch (e) {} });   // الخط كان بارد: نعيد الدفعة مرة واحدة
        R.coldAtTalk = false;
      }, 1600);
    }
    try { if (R.ws && R.ws.readyState === 1) R.ws.send(JSON.stringify({ t: 'talk', on: !!on })); } catch (e) {}
    if (on && R.ctx && R.ctx.state === 'suspended') R.ctx.resume().catch(function () {});
  }

  function knock(msg) { try { if (R.ws && R.ws.readyState === 1) R.ws.send(JSON.stringify(msg || { t: 'knock' })); } catch (e) {} }
  function heard() { try { if (R.ws && R.ws.readyState === 1) R.ws.send(JSON.stringify({ t: 'heard' })); } catch (e) {} }
  window.RELAY = { start: start, stop: stop, talk: talk, heard: heard, knock: knock, state: R, url: URL_BASE };
})();
