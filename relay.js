/* © 2026 أحمد قمر — ريلاي الصوت: بديل لما مفيش طريق مباشر بين التليفونين.
   بيشتغل على WebSocket عادي (TLS 443) فبيعدي أي شبكة، والصوت بيتبعت بس وقت الكلام. */
(function () {
  'use strict';
  var URL_BASE = 'wss://isma3ni-relay.onrender.com/rtc';
  var SR = 16000, OUT_SR = 8000, FRAME = 128;   // 128 عينة = 16ms عند 8k → ~62 إطار/ثانية مهما كانت سرعة الجهاز
  var R = { ws: null, on: false, code: null, burst: [], coldAtTalk: false, resendT: null, acked: false, keys: [], chain: null, ctx: null, src: null, proc: null, playAt: 0,
            jitter: 120, rtt: 0, queue: [], mode: 'idle', bytes: 0, sent: 0, recv: 0, stop: false };

  function abs() { return performance.timeOrigin + performance.now(); }
  function b64uToBytes(b64) {
    var s = b64.replace(/-/g, '+').replace(/_/g, '/');
    var bin = atob(s + '==='.slice((s.length + 3) % 4));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64u(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function newKeyB64() {
    var b = new Uint8Array(32);
    (window.crypto || window.msCrypto).getRandomValues(b);
    return bytesToB64u(b);
  }
  async function importKey(b64) {
    try {
      return await crypto.subtle.importKey('raw', b64uToBytes(b64), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    } catch (e) { return null; }
  }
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

  // ---------- التقاط الصوت على خيط الصوت نفسه (AudioWorklet) ----------
  // السبب: ScriptProcessor بيشتغل على الخيط الرئيسي، فأي شغل في الصفحة بيوقّع منه بلوكات
  // والصوت بيطلع ناقص. الـworklet بيتنفّذ جوه محرك الصوت، فمفيش بلوك بيضيع.
  var WORKLET_SRC = [
    "function lin2ulaw(x){var B=0x84,C=32635,s=Math.max(-C,Math.min(C,x));var sg=s<0?0x80:0;if(s<0)s=-s;s+=B;var e=7,m;for(m=0x4000;(s&m)===0&&e>0;m>>=1)e--;var mt=(s>>(e+3))&0x0f;return (~(sg|(e<<4)|mt))&0xff;}",
    "class HtsCap extends AudioWorkletProcessor{",
    "constructor(){",
    "super();",
    "this.step=sampleRate/8000;",              // 16000→2 بالظبط، 48000→6، 44100→5.5125
    "this.acc=0;this.sum=0;this.cnt=0;this.gain=1;this.on=false;",
    "this.ul=new Uint8Array(128);this.un=0;this.stat=0;",
    "this.port.onmessage=function(e){var d=e.data||{};if(d.t==='on')this.on=!!d.on;}.bind(this);",
    "}",
    "process(inputs){",
    "var inp=inputs[0]&&inputs[0][0];",
    "if(!inp)return true;",
    "var i,x,a,pk=0,sq=0;",
    "for(i=0;i<inp.length;i++){x=inp[i];a=x<0?-x:x;if(a>pk)pk=a;sq+=x*x;}",
    "var rms=Math.sqrt(sq/inp.length);",
    "var out=[];",
    "if(this.on){",
    "if(rms>0.0005){var w=0.12/rms;w=w<1?1:(w>6?6:w);this.gain=this.gain*0.85+w*0.15;}",
    "if(pk>0.001){var cp=0.95/pk;if(this.gain>cp)this.gain=cp;}",
    "var g=this.gain;",
    "for(i=0;i<inp.length;i++){",
    "this.sum+=inp[i];this.cnt++;this.acc+=1;",
    "if(this.acc>=this.step){",
    "this.acc-=this.step;",
    "var v=(this.sum/this.cnt)*g;this.sum=0;this.cnt=0;",
    "var s=Math.round((v>1?1:(v<-1?-1:v))*32767);",
    "this.ul[this.un++]=lin2ulaw(s);",
    "if(this.un===128){var b=this.ul;this.ul=new Uint8Array(128);this.un=0;out.push(b.buffer);}",
    "}",
    "}",
    "}",
    "this.stat++;",
    "if(out.length||this.stat>=12){this.stat=0;this.port.postMessage({pk:pk,rms:rms,g:this.gain,ch:(inputs[0]||[]).length,n:inp.length,f:out},out);}",
    "return true;",
    "}",
    "}",
    "registerProcessor('hts-cap',HtsCap);"
  ].join('\n');

  function onCapMsg(ev) {
    var d = ev.data || {};
    if (typeof d.pk === 'number') { R.capPeak = d.pk; R.capRms = d.rms; R.gainUsed = d.g; }
    var fl = d.f || [];
    for (var i = 0; i < fl.length; i++) {
      var out = new ArrayBuffer(8 + FRAME), dv = new DataView(out), u8 = new Uint8Array(out, 8);
      dv.setFloat64(0, abs());
      u8.set(new Uint8Array(fl[i]));
      R.bytes += out.byteLength;
      if (R.ws && R.ws.readyState === 1) {
        R.ft = R.ft || []; R.ft.push(performance.now()); if (R.ft.length > 900) R.ft.shift();
        R.fpsN = (R.fpsN || 0) + 1; sendFrame(out); R.sent++;
        if (R.burst.length < 900) R.burst.push(out);
      } else if (R.queue.length < 900) R.queue.push(out);
    }
  }

  function startCapture(stream) {
    try { R.src = R.ctx.createMediaStreamSource(stream); } catch (e) { return; }
    R.ctxRate = R.ctx.sampleRate;
    R.ratio = Math.max(1, Math.round((R.ctx.sampleRate || SR) / OUT_SR));
    var settled = false;
    function fallback() { if (settled) return; settled = true; R.cap = 'script'; startScriptProcessor(stream); }
    try {
      if (!R.ctx.audioWorklet || !window.AudioWorkletNode) return fallback();
      var url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
      R.ctx.audioWorklet.addModule(url).then(function () {
        if (settled) return;
        try {
          var node = new AudioWorkletNode(R.ctx, 'hts-cap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
          node.port.onmessage = onCapMsg;
          R.src.connect(node); node.connect(R.ctx.destination);
          R.node = node; R.cap = 'worklet'; settled = true;
          try { node.port.postMessage({ t: 'on', on: !!R.on }); } catch (e) {}
        } catch (e) { fallback(); }
      }).catch(fallback);
    } catch (e) { fallback(); }
  }

  // خطة الاحتياط: لو الـworklet مش مدعوم
  var SOCKETS = [];
  function connect() {
    if (!R.code || R.stop) return;
    if (R.ws && R.ws.readyState <= 1) return;              // سوكت شغال خلاص: مفيش تاني
    try { R.ws = new WebSocket(URL_BASE + '?room=' + R.code); } catch (e) { return; }
    SOCKETS.push(R.ws);
    // اقفل أي سوكت قديم لنفس الروم لسه مفتوح
    SOCKETS.forEach(function (w) { if (w !== R.ws && w.readyState <= 1) { try { w.close(); } catch (e) {} } });
    SOCKETS = SOCKETS.filter(function (w) { return w.readyState <= 1; });
    R.ws.binaryType = 'arraybuffer';
    R.openAt = Date.now(); R.opened = false; R.slow = false;
    clearTimeout(R.openT);
    R.openT = setTimeout(function () {
      if (R.opened || !R.ws || R.ws.readyState === 1) return;
      R.slow = true;                                       // بطيء بس لسه بنحاول — مش بنقفل السوكت
      if (R.onState) { try { R.onState('slow'); } catch (e) {} }
    }, 6000);
    R.openHardT = setTimeout(function () {                 // الرندر الحر بياخد لحد ٥٠ ثانية يصحى
      if (R.opened || !R.ws || R.ws.readyState === 1) return;
      R.openRetry = (R.openRetry || 0) + 1;
      try { R.ws.close(); } catch (e) {}
      if (R.openRetry <= 4) setTimeout(connect, 2000);
    }, 45000);
    R.ws.onopen = function () { if (R.onState) { try { R.onState('open'); } catch (e) {} } R.opened = true; R.slow = false; R.slowHard = false; clearTimeout(R.openT); clearTimeout(R.openHardT); R.openRetry = 0; R.retryN = 0; R.mode = 'relay'; try { R.ws.send(JSON.stringify({ t: 'hi', name: R.name || '' })); } catch (e) {} flush(); setInterval(function () {
      try { R.ws.send(JSON.stringify({ t: 'ping', at: abs() })); } catch (e) {} }, 2500); };
    R.ws.onclose = function () { if (R.onState) { try { R.onState('close'); } catch (e) {} } R.mode = 'down'; R.reconnects = (R.reconnects || 0) + 1; clearTimeout(R.openT); clearTimeout(R.openHardT);
      if (!R.stop) { R.retryN = (R.retryN || 0) + 1; setTimeout(connect, Math.min(30000, 1500 * Math.pow(2, R.retryN - 1))); } };   // ١٫٥ → ٣ → ٦ → ١٢ → ٣٠ ثانية
    R.ws.onerror = function () { if (R.onState) { try { R.onState('error'); } catch (e) {} } };
    R.ws.onmessage = function (e) {
      if (typeof e.data === 'string') {
        try {
          var m = JSON.parse(e.data);
          if (m.t === 'pong') { R.rtt = abs() - m.at; R.jitter = Math.max(100, Math.min(600, Math.round(R.rtt * 0.9))); }
          else if (m.t === 'talk') { if (R.onTalk) R.onTalk(!!m.on); }
          else if (m.t === 'heard') { R.acked = true; clearTimeout(R.resendT); if (R.onHeard) R.onHeard(m); }
          else if (m.t === 'knock') { if (R.onKnock) R.onKnock(m); }
          else if (m.t === 'blocked') { R.blocked = true; R.retryN = 4; if (R.onBlocked) R.onBlocked(); }
          else if (m.t === 'join') { R.pending++; if (R.keys.length > 1) { R.sendIdx = R.keys.length - 1; sendKeyTo(); } }
          else if (m.t === 'key') { gotKey(m.v); }
          else if (m.t === 'keyok') { if (R.pending > 0) R.pending--; if (R.pending === 0 && R.keys.length > 1) R.sendIdx = 0; }
        } catch (err) {}
        return;
      }
      var raw = new Uint8Array(e.data); R.bin = (R.bin||0)+1;
      if (R.keys.length && raw.length > 12) {
        var iv = raw.slice(0, 12), ct = raw.slice(12), ks = R.keys, done = false;
        (function tryKey(i) {
          if (done || i >= ks.length) { if (!done) R.bad = (R.bad||0)+1; return; }
          crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, ks[i], ct).then(function (pt) {
            done = true; playPlain(new Uint8Array(pt));
          }).catch(function () { tryKey(i + 1); });
        })(0);
        return;
      }
      playPlain(raw);
    };
  }
  var SEEN = {}, SEEN_N = 0;
  function playPlain(bytes) {
    if (!bytes || bytes.length < 9) return;
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var tsKey = dv.getFloat64(0).toFixed(3);
    if (SEEN[tsKey]) { R.dup = (R.dup || 0) + 1; return; }   // نفس الإطار وصل مرتين: بنشغّله مرة
    SEEN[tsKey] = 1;
    if (++SEEN_N > 4000) { SEEN = {}; SEEN_N = 0; }
    var u8 = bytes.subarray(8);
    R.recv++;
    if (!R.ctx) return;
    var t = R.ctx.currentTime;                       // ساعة الـ AudioContext مش ساعة الحائط
    if (!R.playAt || R.playAt < t || R.playAt > t + 0.5) R.playAt = t + (R.jitter || 120) / 1000;
    var buf = R.ctx.createBuffer(1, u8.length, OUT_SR), ch = buf.getChannelData(0);
    for (var i = 0; i < u8.length; i++) ch[i] = ulaw2lin(u8[i]) / 32768;
    var s = R.ctx.createBufferSource(); s.buffer = buf;
    s.connect(R.an || R.ctx.destination);
    var at = R.playAt;
    s.start(at); R.playAt += u8.length / OUT_SR;
  }
  function peak() {
    try {
      if (!R.an) return 0;
      var a = new Float32Array(R.an.fftSize);
      R.an.getFloatTimeDomainData(a);
      var m = 0; for (var i = 0; i < a.length; i++) { var v = a[i] < 0 ? -a[i] : a[i]; if (v > m) m = v; }
      R.peak = m;
      return m;
    } catch (e) { return 0; }
  }
  // مفتاح الروم بيسافر مع اللينك؛ اللي داخل بالكود بياخده مشفّر بمفتاح الكود
  function sendKeyTo() {
    if (!R.linkKey || R.keys.length < 2 || !R.ws || R.ws.readyState !== 1) return;
    var codeKey = R.keys[R.keys.length - 1], iv = new Uint8Array(12);
    (window.crypto || window.msCrypto).getRandomValues(iv);
    var pt = new TextEncoder().encode(R.linkKey);
    crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, codeKey, pt).then(function (ct) {
      var b = new Uint8Array(ct), out = '';
      for (var i = 0; i < b.length; i++) out += String.fromCharCode(b[i]);
      var v = bytesToB64u(iv) + '.' + btoa(out).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      try { R.ws.send(JSON.stringify({ t: 'key', v: v })); } catch (e) {}
    }).catch(function () {});
  }
  function gotKey(v) {
    if (!v || !R.keys.length) { try { R.ws.send(JSON.stringify({ t: 'keyok' })); } catch (e) {} return; }
    try {
      var parts = v.split('.'), iv = b64uToBytes(parts[0]);
      var bin = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((parts[1].length + 3) % 4));
      var ct = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) ct[i] = bin.charCodeAt(i);
      crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, R.keys[R.keys.length - 1], ct).then(function (pt) {
        var k = new TextDecoder().decode(pt);
        return importKey(k).then(function (key) {
          if (key) { R.keys = [key].concat(R.keys); R.linkKey = k; }
          try { R.ws.send(JSON.stringify({ t: 'keyok' })); } catch (e) {}
        });
      }).catch(function () { try { R.ws.send(JSON.stringify({ t: 'keyok' })); } catch (e) {} });
    } catch (e) {}
  }
  function sendFrame(plain) {
    if (!R.keys.length) { try { R.ws.send(plain); } catch (e) {} return; }
    var iv = new Uint8Array(12);
    (window.crypto || window.msCrypto).getRandomValues(iv);
    var copy = new Uint8Array(plain);
    var t0 = performance.now();
    R.chain = (R.chain || Promise.resolve()).then(function () {
      return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, R.keys[R.sendIdx] || R.keys[0], copy).then(function (ct) {
        var dt = performance.now() - t0; R.encMax = Math.max(R.encMax || 0, dt); R.encLast = dt;
        var out = new Uint8Array(12 + ct.byteLength);
        out.set(iv, 0); out.set(new Uint8Array(ct), 12);
        if (R.ws && R.ws.readyState === 1) { try { R.ws.send(out); } catch (e) {} }
      }).catch(function () {});
    });
  }
  function flush() {
    var q = R.queue; R.queue = [];
    q.forEach(function (f) { try { R.ws.send(f); R.sent++; } catch (e) {} });
  }

  function start(code, stream, name, keyB64) {  // keyB64: array of base64url keys, strongest first
    if (R.code === code && R.ws && R.ws.readyState <= 1 && !R.stop) return;   // متوصلين أو بنتوصل: مفيش سوكت تاني
    stop();
    R.stop = false; R.code = code; R.name = name || ''; R.playAt = 0; R.queue = [];
    R.keys = []; R.chain = null; R.sendIdx = 0; R.pending = 0; R.acc = []; R.startedAt = Date.now(); R.opened = false; R.slow = false; R.slowHard = false;
    if (!R.fpsT) R.fpsT = setInterval(function () { if (R.fpsN) { R.fpsSent = R.fpsN; R.fpsN = 0; } }, 1000);   // بيسيب آخر ثانية فيها كلام
    if (!R.monitor) R.monitor = setInterval(function () {
      if (!R.code || R.stop) return;
      var age = Date.now() - (R.startedAt || Date.now());
      if (!R.opened && age > 6000 && !R.slow) { R.slow = true; if (R.onState) { try { R.onState('slow'); } catch (e) {} } }
      if (!R.opened && age > 13000 && !R.slowHard) { R.slowHard = true; if (R.onState) { try { R.onState('dead'); } catch (e) {} } }
      if (R.opened) { R.slow = false; R.slowHard = false; }
    }, 1000);
    R.linkKey = (keyB64 && keyB64.link) || '';
    var want = (keyB64 && keyB64.keys) ? keyB64.keys : (keyB64 || []);
    Promise.all(want.map(function (b) { return importKey(b); })).then(function (ks) {
      R.keys = ks.filter(function (k) { return !!k; });
    });
    try {
      R.longTasks = 0; R.longMax = 0;
      if (window.PerformanceObserver) {
        R.po = new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { R.longTasks++; if (e.duration > R.longMax) R.longMax = e.duration; }); });
        R.po.observe({ entryTypes: ['longtask'] });
      }
    } catch (e) {}
    R.ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR });
    try {
      R.an = R.ctx.createAnalyser(); R.an.fftSize = 256; R.an.connect(R.ctx.destination);
      if (!R.watch) R.watch = setInterval(function () {
        var lvl = peak();
        if (lvl > 0.01) {
          R.sound = (R.sound || 0) + 1;
          if (R.onFrame) { try { R.onFrame(); } catch (e) {} }   // الإيصال يعني: صوت خرج من السماعة
        }
      }, 40);
      document.addEventListener('pointerdown', function () {
        try { if (R.ctx && R.ctx.state === 'suspended') R.ctx.resume(); } catch (e) {}
      }, { passive: true });
    } catch (e) { R.an = null; }
    connect();
    if (!stream) return;
    startCapture(stream);
  }

  function startScriptProcessor(stream) {
    try {
      R.proc = R.ctx.createScriptProcessor(256, 1, 1);
      var silent = R.ctx.createGain(); silent.gain.value = 0;
      R.proc.onaudioprocess = function (ev) {
        if (!R.on) return;
        R.blocks = (R.blocks || 0) + 1;
        var inp = ev.inputBuffer.getChannelData(0);
        var ratio = Math.max(1, Math.round((R.ctx.sampleRate || SR) / OUT_SR));   // النسبة الحقيقية مش ٢ على العموم
        R.ratio = ratio; R.ctxRate = R.ctx.sampleRate;
        var nOut = Math.floor(inp.length / ratio);
        // مستوى المايك الحقيقي: بنقيس قبل أي معالجة
        var pk = 0, sq = 0, opk = 0;
        for (var k = 0; k < inp.length; k++) { var a = inp[k] < 0 ? -inp[k] : inp[k]; if (a > pk) pk = a; sq += inp[k] * inp[k]; }
        var rms = Math.sqrt(sq / inp.length);
        R.capPeak = pk; R.capRms = rms; R.outPeak = opk;
        if (!R.gain) R.gain = 1;
        if (rms > 0.0005) {                       // تحكم تلقائي في المستوى: صوت واطي يترفع، عالي ينزل
          var want = 0.12 / rms;
          want = Math.max(1, Math.min(6, want));   // بيرفع الصوت الواطي بس — عمره ما بينزّل صوت طبيعي
          R.gain = R.gain * 0.85 + want * 0.15;
        }
        if (pk > 0.001) R.gain = Math.min(R.gain, 0.95 / pk);   // عمره ما يقصّ الإشارة
        R.gainUsed = R.gain;
        for (var i = 0; i < nOut; i++) {
          var sum = 0, base = i * ratio;
          for (var j = 0; j < ratio; j++) sum += inp[base + j] || 0;
          var v = (sum / ratio) * R.gain;                        // متوسط قبل التنزيل = فلتر ضد التداخل
          var av = v < 0 ? -v : v; if (av > opk) opk = av;
          R.acc.push(lin2ulaw(Math.round(Math.max(-1, Math.min(1, v)) * 32767)));
        }
        R.outPeak = opk;
        while (R.acc.length >= FRAME) {
          var chunk = R.acc.splice(0, FRAME);
          var out = new ArrayBuffer(8 + FRAME), dv = new DataView(out), u8 = new Uint8Array(out, 8);
          dv.setFloat64(0, abs());
          for (var q = 0; q < FRAME; q++) u8[q] = chunk[q];
          R.bytes += out.byteLength;
          if (R.ws && R.ws.readyState === 1) { R.ft = R.ft || []; R.ft.push(performance.now()); if (R.ft.length > 900) R.ft.shift(); R.fpsN = (R.fpsN || 0) + 1; sendFrame(out); R.sent++; if (R.burst.length < 900) R.burst.push(out); }
          else if (R.queue.length < 900) R.queue.push(out);
        }
      };
      R.src.connect(R.proc); R.proc.connect(silent); silent.connect(R.ctx.destination);
    } catch (e) {}
  }
  function stop() {
    R.stop = true; R.on = false; R.code = null; R.mode = 'idle';
    SEEN = {}; SEEN_N = 0;
    try { if (R.ws) R.ws.close(); } catch (e) {}
    try { SOCKETS.forEach(function (w) { try { w.close(); } catch (e) {} }); } catch (e) {}
    SOCKETS = [];
    R.ws = null;
    try { if (R.node) { R.node.port.onmessage = null; R.node.disconnect(); } } catch (e) {}
    try { if (R.proc) { R.proc.disconnect(); R.proc.onaudioprocess = null; } } catch (e) {}
    try { if (R.src) R.src.disconnect(); } catch (e) {}
    try { if (R.ctx) R.ctx.close(); } catch (e) {}
    R.ctx = null; R.proc = null; R.src = null; R.node = null; R.queue = [];
  }
  function talk(on) {
    R.on = !!on;
    try { if (R.node) R.node.port.postMessage({ t: 'on', on: !!on }); } catch (e) {}
    if (on) { R.burst = []; R.acked = false; R.coldAtTalk = (R.mode !== 'relay'); }
    else {
      clearTimeout(R.resendT);
      var cold = R.coldAtTalk, frames = R.burst.slice();
      R.resendT = setTimeout(function () {
        if (R.acked || !cold || !frames.length || !R.ws || R.ws.readyState !== 1) return;
        frames.forEach(function (f) { try { R.ws.send(f); R.sent++; } catch (e) {} });   // الخط كان بارد: نعيد الدفعة مرة واحدة
        R.resends = (R.resends || 0) + 1;
        R.coldAtTalk = false;
      }, 1600);
    }
    try { if (R.ws && R.ws.readyState === 1) R.ws.send(JSON.stringify({ t: 'talk', on: !!on })); } catch (e) {}
    if (on && R.ctx && R.ctx.state === 'suspended') R.ctx.resume().catch(function () {});
  }

  function knock(msg) { try { if (R.ws && R.ws.readyState === 1) R.ws.send(JSON.stringify(msg || { t: 'knock' })); } catch (e) {} }
  function heard() { try { if (R.ws && R.ws.readyState === 1) R.ws.send(JSON.stringify({ t: 'heard' })); } catch (e) {} }
  window.RELAY = { start: start, stop: stop, talk: talk, heard: heard, knock: knock, newKey: newKeyB64, state: R, url: URL_BASE };
})();
