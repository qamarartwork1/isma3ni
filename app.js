/* © 2026 أحمد قمر — كل الحقوق محفوظة. ممنوع النسخ أو التعديل أو إعادة التوزيع من غير إذن مكتوب. الترخيص التجاري: qamarartwork@gmail.com */
'use strict';
/* «هل تسمعني» — خط صوت push-to-talk بين تليفونات.
   الصوت: WebRTC مباشر بين التليفونات. السيجنالنج: PeerJS العام المجاني.
   التليفون ممكن يكون في أكتر من غرفة، كل غرفة بكود، والكلام في الغرفة المفتوحة بس. */
(function () {

  var ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  var ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  var PC_CFG = { iceServers: ICE, iceCandidatePoolSize: 4, bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' };
  var OPUS = 'maxaveragebitrate=24000;usedtx=1;useinbandfec=1;stereo=0;sprop-stereo=0;ptime=20;minptime=10';
  var MAX_BITRATE = 24000;
  var TALK_LEVEL = 0.012;
  var STATS_EVERY = 1000;
  var ROOMS_KEY = 'hts_rooms_v1';

  var S = {
    mode: 'home', myName: '', localStream: null,
    rooms: new Map(), active: null,
    wakeLock: null, deferredInstall: null, notifyOn: false,
    keepAlive: null, audioCtx: null, lastBeep: 0, leaving: false
  };

  var $ = function (id) { return document.getElementById(id); };
  var el = {};

  function cacheEls() {
    el.receipt = $('receipt');
    el.codeHint = $('code-hint');
    el.bandTrack = $('band-track'); el.bandName = $('band-name'); el.bands = $('bands');
    ['screen-home', 'screen-room', 'name-input', 'create-btn', 'join-btn', 'code-input',
     'home-msg', 'install-btn', 'code-value', 'code-chip', 'share-btn', 'join-here-btn', 'leave-btn',
     'room-status', 'members', 'ptt', 'ptt-label', 'talker-line', 'talker-name',
     'quality', 'budget', 'toast', 'lv-out', 'lv-in', 'diag', 'notify-btn', 'vm-btn', 'vm-line', 'vm-time', 'dial', 'dial-freq',
     'rooms-list', 'rooms-empty', 'back-btn', 'room-title', 'line-wrap', 'web-nodes', 'web-edges', 'web-pulses', 'web-field', 'room-world', 'hint', 'room-foot', 'line-track', 'line-caption', 'vm-clear-btn', 'exit-btn', 'gate'].forEach(function (k) {
      el[k.replace(/-(\w)/g, function (m, c) { return c.toUpperCase(); })] = $(k);
    });
  }

  function randCode(n) {
    try {
      var buf = new Uint8Array(n), out = '';
      (window.crypto || window.msCrypto).getRandomValues(buf);
      for (var i = 0; i < n; i++) out += ALPHABET[buf[i] % ALPHABET.length];
      return out;
    } catch (e) {}
    var out = '', buf = new Uint8Array(n);
    (window.crypto || window.msCrypto).getRandomValues(buf);
    for (var i = 0; i < n; i++) out += ALPHABET[buf[i] % ALPHABET.length];
    return out;
  }
  var CODE_LEN = 6;
  function gateLen() {
    if (!el.gate) return;
    var v = el.codeInput ? cleanCode(el.codeInput.value) : '';
    el.gate.setAttribute('data-len', String(v.length));
  }

  function cleanCode(v) {
    return String(v || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[01OI]/g, '').slice(0, 8);
  }
  function lbl(b, t) {
    if (!b) return;
    var sp = b.querySelector('.lb');
    if (sp) sp.textContent = t; else b.textContent = t;
  }

  function toast(msg, ms) {
    el.toast.textContent = msg; el.toast.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.toast.hidden = true; }, ms || 2600);
  }
  function status(msg) { el.roomStatus.textContent = msg; }
  function nowMs() { return Date.now(); }
  function active() { return S.active ? S.rooms.get(S.active) : null; }
  function dirId(code) { return 'hts' + code + 'h'; }

  // ---------- المايك ----------
  function getMic() {
    if (S.localStream) return Promise.resolve(S.localStream);
    if (S.micP) return S.micP;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.reject(new Error('browser'));
    S.micP = navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, sampleRate: 48000, latency: 0.01 },
      video: false
    }).then(function (stream) {
      S.localStream = stream;
      stream.getAudioTracks().forEach(function (t) { t.enabled = true; });
      watchMic(stream);
      return stream;
    }).catch(function (e) { S.micP = null; throw e; });
    return S.micP;
  }
  function micTrack() { return S.localStream ? S.localStream.getAudioTracks()[0] : null; }

  // ---------- Opus ----------
  function tuneOpus(sdp) {
    try {
      var m = /a=rtpmap:(\d+) opus\/48000\/2/i.exec(sdp);
      if (!m) return sdp;
      var pt = m[1];
      var re = new RegExp('a=fmtp:' + pt + ' ([^\r\n]+)');
      if (re.test(sdp)) return sdp.replace(re, function (all, params) { return 'a=fmtp:' + pt + ' ' + params + ';' + OPUS; });
      return sdp.replace(new RegExp('a=rtpmap:' + pt + ' opus/48000/2'), function (all) { return all + '\r\na=fmtp:' + pt + ' ' + OPUS; });
    } catch (e) { return sdp; }
  }
  function tuneSender(call) {
    try {
      var pc = call.peerConnection; if (!pc) return;
      var sender = pc.getSenders().filter(function (s) { return s.track && s.track.kind === 'audio'; })[0];
      if (!sender) return;
      var p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = MAX_BITRATE;
      try { p.encodings[0].dtx = true; } catch (e) {}
      try { p.encodings[0].networkPriority = 'high'; p.encodings[0].priority = 'high'; } catch (e) {}
      sender.setParameters(p).catch(function () {});
    } catch (e) {}
  }

  // ---------- أصوات (محلية، صفر نت) ----------
  function audioCtx() {
    if (!S.audioCtx) {
      var C = window.AudioContext || window.webkitAudioContext;
      if (!C) return null;
      S.audioCtx = new C();
    }
    if (S.audioCtx.state === 'suspended') S.audioCtx.resume().catch(function () {});
    return S.audioCtx;
  }


  // ---------- إشعارات ----------
  function askNotify() {
    if (!('Notification' in window)) { toast('المتصفح ده مش بيعرف ينبّه'); return; }
    Notification.requestPermission().then(function (p) {
      S.notifyOn = p === 'granted';
      lbl(el.notifyBtn, S.notifyOn ? 'هنبّهك' : 'نبّهني'); el.notifyBtn.classList.toggle('is-on', !!S.notifyOn);
      toast(S.notifyOn ? 'هنبهك لما حد يتكلم' : 'مفيش إشعارات من غير إذن');
    }).catch(function () {});
  }
  function notify(title, body, tag) {
    if (document.visibilityState === 'visible') return;
    try { if (navigator.vibrate) navigator.vibrate([90, 60, 90]); } catch (e) {}
    if (!S.notifyOn || !('Notification' in window) || Notification.permission !== 'granted') return;
    var opts = { body: body, tag: tag || 'hts', renotify: true, dir: 'rtl', lang: 'ar' };
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        navigator.serviceWorker.ready.then(function (reg) {
          if (reg && reg.showNotification) reg.showNotification(title, opts);
          else new Notification(title, opts);
        }).catch(function () { try { new Notification(title, opts); } catch (e) {} });
      } else new Notification(title, opts);
    } catch (e) {}
  }

  // ---------- يفضل شغال والشاشة مقفولة ----------
  function keepAliveSrc() {
    try {
      var ctx = audioCtx(); if (!ctx) return null;
      var sr = ctx.sampleRate, n = Math.floor(sr * 2);
      var ab = new ArrayBuffer(44 + n * 2), view = new DataView(ab);
      function str(o, s) { for (var i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); }
      str(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
      view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
      view.setUint32(24, sr, true); view.setUint32(28, sr * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
      str(36, 'data'); view.setUint32(40, n * 2, true);
      for (var j = 0; j < n; j++) view.setInt16(44 + j * 2, Math.round((Math.random() * 2 - 1) * 20), true);
      return URL.createObjectURL(new Blob([ab], { type: 'audio/wav' }));
    } catch (e) { return null; }
  }
  function startKeepAlive() {
    if (S.keepAlive) return;
    var src = keepAliveSrc(); if (!src) return;
    try {
      var a = document.createElement('audio');
      a.loop = true; a.src = src; a.preload = 'auto'; a.setAttribute('playsinline', '');
      a.style.display = 'none';
      document.body.appendChild(a);
      S.keepAlive = a;
      a.play().catch(function () {});
    } catch (e) {}
  }
  function stopKeepAlive() {
    if (!S.keepAlive) return;
    try { S.keepAlive.pause(); S.keepAlive.remove(); } catch (e) {}
    S.keepAlive = null;
    try { if (navigator.mediaSession) navigator.mediaSession.metadata = null; } catch (e) {}
  }
  function setupMediaSession(r) {
    try {
      if (!('mediaSession' in navigator)) return;
      if (window.MediaMetadata) navigator.mediaSession.metadata = new window.MediaMetadata({
        title: 'هل تسمعني', artist: 'غرفة ' + r.code, album: 'دوس تتكلم'
      });
      navigator.mediaSession.setActionHandler('play', function () { requestTalk(); });
      navigator.mediaSession.setActionHandler('pause', function () { releaseTalk(); });
      navigator.mediaSession.setActionHandler('stop', function () { releaseTalk(); });
      navigator.mediaSession.playbackState = 'playing';
    } catch (e) {}
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && S.mode === 'room') { S.wakeLock = null; requestWakeLock(); }
  });
  function requestWakeLock() {
    try {
      if ('wakeLock' in navigator && !S.wakeLock) {
        navigator.wakeLock.request('screen').then(function (l) {
          S.wakeLock = l;
          l.addEventListener('release', function () { S.wakeLock = null; });
        }).catch(function () {});
      }
    } catch (e) {}
  }

  // ---------- مفاتيح التشفير (E2E) ----------
  var LINK_KEY = (function () {
    try {
      var m = /[#&]k=([A-Za-z0-9_-]{16,})/.exec(location.hash || '');
      return m ? m[1] : '';
    } catch (e) { return ''; }
  })();

  function pbkdf2Key(pass, salt) {
    try {
      var enc = new TextEncoder();
      return crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits'])
        .then(function (base) {
          return crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(salt), iterations: 200000, hash: 'SHA-256' }, base, 256);
        })
        .then(function (bits) {
          var b = new Uint8Array(bits), out = '';
          for (var i = 0; i < b.length; i++) out += String.fromCharCode(b[i]);
          return btoa(out).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        });
    } catch (e) { return Promise.resolve(''); }
  }

  // الروم ليها مفتاح من اللينك (لو موجود) + مفتاح احتياطي من الكود
  function roomKeys(code, linkKey) {
    var salt = 'isma3ni-e2e-v1';
    var lk = linkKey || LINK_KEY || '';
    var fromCode = pbkdf2Key(code, salt);
    if (!lk) return fromCode.then(function (k) { return k ? [k] : []; });
    return fromCode.then(function (codeKey) {
      return pbkdf2Key(code + ':' + lk, salt).then(function (k) {
        return [k, codeKey].filter(function (x) { return !!x; });
      });
    });
  }


  // ---------- مسجّل الجلسة: أرقام حقيقية تقراها من الجهاز ----------
  var REC = (function () {
    var K = 'hts_session', cur = null, t = null, warned = false, ticks = 0;
    function load() { try { return JSON.parse(localStorage.getItem(K) || 'null'); } catch (e) { return null; } }
    function save() { try { localStorage.setItem(K, JSON.stringify(cur)); } catch (e) {} }
    function sample() {
      if (!cur) return;
      var R = window.RELAY && window.RELAY.state;
      cur.dur = Math.round((Date.now() - cur.start) / 1000);
      cur.now = Date.now();
      if (R) {
        cur.sent = R.sent || 0; cur.recv = R.recv || 0; cur.bad = R.bad || 0;
        cur.resends = R.resends || 0; cur.reconnects = R.reconnects || 0; cur.mode = R.mode || '';
      }
      try {
        if (performance.memory) {
          var h = performance.memory.usedJSHeapSize / 1048576;
          cur.heap = +h.toFixed(2);
          if (!cur.heapPeak || h > cur.heapPeak) cur.heapPeak = +h.toFixed(2);
        }
      } catch (e) {}
      try {
        if (window.WORLD && window.WORLD.fps != null) {
          var f = window.WORLD.fps;
          cur.fpsN = (cur.fpsN || 0) + 1; cur.fpsSum = (cur.fpsSum || 0) + f;
          cur.fpsMin = cur.fpsMin == null ? f : Math.min(cur.fpsMin, f);
          cur.fps = +(cur.fpsSum / cur.fpsN).toFixed(1);
        }
      } catch (e) {}
      if (!warned && ((cur.bad || 0) > 0 || (cur.receiptFails || 0) > 0 || (cur.reconnects || 0) > 2)) {
        warned = true;
        try { hint('فيه حاجة مش مظبوطة في الخط — التفاصيل في سجل الجلسة', 7000); } catch (e) {}
      }
      save();
    }
    function begin(code) {
      var prev = load();
      if (prev && !prev.end && (Date.now() - (prev.now || prev.start)) < 6 * 3600e3) {
        cur = prev; cur.resumed = (cur.resumed || 0) + 1;
      } else {
        cur = { start: Date.now(), code: code, sent: 0, recv: 0, bad: 0, resends: 0, reconnects: 0, receiptFails: 0, resumed: 0 };
      }
      cur.code = code; cur.startedAt = new Date(cur.start).toISOString(); save();
      if (!t) t = setInterval(function () { sample(); if (++ticks % 12 === 0) beacon(); }, 5000);
      sample();
    }
    var sent_ = { dur: 0, sent: 0, recv: 0, bad: 0, resends: 0, reconnects: 0, receiptFails: 0 };
    function beacon() {
      if (!cur) return;
      var d = {
        dur: (cur.dur || 0) - sent_.dur, sent: (cur.sent || 0) - sent_.sent, recv: (cur.recv || 0) - sent_.recv,
        bad: (cur.bad || 0) - sent_.bad, resends: (cur.resends || 0) - sent_.resends,
        reconnects: (cur.reconnects || 0) - sent_.reconnects, receiptFails: (cur.receiptFails || 0) - sent_.receiptFails,
        mode: cur.mode || ''
      };
      if (d.dur <= 0 && d.sent <= 0 && d.recv <= 0) return;
      sent_ = { dur: cur.dur || 0, sent: cur.sent || 0, recv: cur.recv || 0, bad: cur.bad || 0,
                resends: cur.resends || 0, reconnects: cur.reconnects || 0, receiptFails: cur.receiptFails || 0 };
      try {
        fetch('https://isma3ni-relay.onrender.com/stat', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(d), keepalive: true }).catch(function () {});
      } catch (e) {}
    }
    function end() { if (cur) { cur.end = Date.now(); sample(); beacon(); } }
    function fail() { if (cur) { cur.receiptFails = (cur.receiptFails || 0) + 1; save(); } }
    return { begin: begin, end: end, fail: fail, get: load };
  })();
  window.__htsSession = function () { return REC.get(); };

  // ---------- غرفة ----------
  function newRoom(code, name) {
    return {
      code: code, name: name || '', linkKey: LINK_KEY || '', myId: 'htsm' + randCode(8),
      role: 'guest', peer: null, isDir: false, hostConn: null, hostRetry: 0, hostTimer: null, connectTimer: null,
      hostGone: false, hostDownAt: 0, hostGoneTimer: null,
      members: new Map(), talker: null, talkHintAt: 0, rec: null, recChunks: [], recStart: 0,
      vmQueue: [], vmIn: {}, vmPlaying: null, unread: 0,
      statsTimer: null, lastBytes: null, budget: 0, level: 0
    };
  }

  function enterRoom(code, name, asHost, remember) {
    code = cleanCode(code);
    if (code.length !== CODE_LEN) { el.homeMsg.textContent = 'الكود ' + arNum(CODE_LEN) + ' حروف — راجعه تاني.'; return; }
    var existing = S.rooms.get(code);
    if (!existing) {
      var r = newRoom(code, name);
      r.role = asHost ? 'host' : 'guest';
      r.mine = !!asHost;
      r.myId = asHost ? ('hts' + code + 'h') : ('hts' + code + randCode(5));
      S.rooms.set(code, r);
      if (remember) saveRooms();
      startRoomPeer(r);
      startStats(r);
    } else if (!existing.peer) {          // غرفة محفوظة من مرة فاتت: نوصّلها دلوقتي
      existing.left = false;
      existing.role = asHost ? 'host' : 'guest';
      existing.myId = asHost ? ('hts' + code + 'h') : ('hts' + code + randCode(5));
      startRoomPeer(existing);
      startStats(existing);
    }
    S.active = code;
    openRoomScreen();
    try { REC.begin(code); } catch (e) {}
    try { if (!hintSeen('copy-' + code)) { hintDone('copy-' + code); setTimeout(function () { hint('دوس على الكود تنسخه، وابعت اللينك لصاحبك', 7000); }, 1200); } } catch (e) {}
  }

  function leaveRoom(code, keepEntry) {
    var r = S.rooms.get(code); if (!r) return;
    try { if (r.hostConn && r.hostConn.open) r.hostConn.send({ t: 'bye', id: r.myId }); } catch (e) {}
    r.members.forEach(function (m, id) { dropMember(r, id); });
    clearTimeout(r.hostTimer);
    clearTimeout(r.connectTimer);
    clearTimeout(r.relayTimer);
    stopRelay(r);
    try { REC.end(); } catch (e) {}
    stopStats(r);
    destroyPeer(r);
    if (!keepEntry) { S.rooms.delete(code); saveRooms(); }
    else { r.left = true; r.lastBytes = null; r.budget = 0; }
    if (S.active === code) {
      S.active = null;
      var next = null;
      S.rooms.forEach(function (x) { if (!next && x.peer) next = x.code; });
      if (next) { S.active = next; openRoomScreen(); }
      else { backHome(); }
    }
    renderHome();
  }

  function switchRoom(code) {
    if (!S.rooms.has(code)) return;
    var rr = S.rooms.get(code);
    if (rr && !rr.peer) { enterRoom(code); return; }
    S.active = code;
    var r = S.rooms.get(code);
    r.unread = 0;
    openRoomScreen();
  }

  function saveRooms() {
    try {
      var list = [];
      S.rooms.forEach(function (r) { list.push({ code: r.code, name: r.name, mine: !!r.mine, linkKey: r.linkKey || '' }); });
      localStorage.setItem(ROOMS_KEY, JSON.stringify(list));
    } catch (e) {}
  }
  function loadRooms() {
    try {
      var list = JSON.parse(localStorage.getItem(ROOMS_KEY) || '[]');
      list.forEach(function (item) {
        if (!item || !item.code) return;
        var r = newRoom(cleanCode(item.code), item.name);
        r.mine = !!item.mine;
        if (r.code.length !== CODE_LEN) return;
        S.rooms.set(r.code, r);
      });
    } catch (e) {}
  }

  // ---------- بيّر الغرفة ----------
  function startRoomPeer(r) {
    destroyPeer(r);
    r.peer = new Peer(r.myId, { config: PC_CFG, debug: 1 });
    r.peer.on('open', function () {
      if (r.role === 'host') { r.isDir = true; broadcastRoster(r); render(); }
      else { connectToHost(r); }
    });
    r.peer.on('call', function (call) { onIncomingCall(r, call); });
    r.peer.on('connection', function (c) { setupConn(r, c, true); });
    r.peer.on('error', function (err) { onPeerError(r, err); });
    r.peer.on('disconnected', function () {
      if (S.leaving || !S.rooms.has(r.code)) return;
      setTimeout(function () {
        try { if (r.peer && r.peer.disconnected && !r.peer.destroyed) r.peer.reconnect(); } catch (e) {}
      }, 1200);
    });
  }
  function destroyPeer(r) { if (r.peer) { try { r.peer.destroy(); } catch (e) {} } r.peer = null; }

  function onPeerError(r, err) {
    var t = err && err.type;
    if (t === 'peer-unavailable') {
      if (r.role === 'guest') {
        status('مفيش روم بالكود ده');
        scheduleHostRetry(r);
      }
    } else if (t === 'unavailable-id') {
      if (r.role === 'host') {          // الكود اتحجز في نفس اللحظة: كود تاني
        var old = r.code;
        var fresh = randCode(CODE_LEN);
        S.rooms.delete(old);
        r.code = fresh; r.myId = 'hts' + fresh + 'h';
        S.rooms.set(fresh, r);
        if (S.active === old) S.active = fresh;
        saveRooms(); render(); toast('الكود اتغيّر لـ ' + fresh, 4000);
        startRoomPeer(r);
      } else {
        r.myId = 'hts' + r.code + randCode(5);
        startRoomPeer(r);
      }
    } else if (t === 'network' || t === 'server-error') {
      status('النت بيهنج… بنرجع');
    } else if (t === 'browser-incompatible') {
      status('المتصفح ده مش بيعرف');
    }
  }

  function connectToHost(r) {
    if (S.leaving || !r.peer || r.peer.destroyed || r.role === 'host') return;
    if (r.hostConn && r.hostConn.open) return;
    if (!r.peer.open) {
      clearTimeout(r.connectTimer);
      r.connectTimer = setTimeout(function () { connectToHost(r); }, 400);
      return;
    }
    var c;
    try { c = r.peer.connect('hts' + r.code + 'h', { reliable: true, metadata: { name: S.myName } }); } catch (e) { return; }
    setupConn(r, c, false);
  }
  function scheduleHostRetry(r) {
    if (S.leaving || r.role === 'host') return;
    clearTimeout(r.hostTimer);
    var d = Math.min(12000, 800 * Math.pow(2, Math.min(r.hostRetry++, 4)));
    r.hostTimer = setTimeout(function () {
      if (S.leaving || !S.rooms.has(r.code)) return;
      if (!r.hostConn || !r.hostConn.open) connectToHost(r);
    }, d);
  }

  function setupConn(r, conn, isHostSide) {
    conn.on('open', function () {
      if (isHostSide) return;
      r.hostConn = conn; r.hostRetry = 0;
      clearTimeout(r.hostGoneTimer); r.hostGone = false; r.hostDownAt = 0;
      try { conn.send({ t: 'hi', name: S.myName }); } catch (e) {}
      render();
    });
    conn.on('data', function (d) { onData(r, d, conn, isHostSide); });
    conn.on('close', function () {
      if (isHostSide) {
        if (r.members.has(conn.peer)) { r.members.delete(conn.peer); broadcastRoster(r); render(); }
      } else if (conn === r.hostConn) {
        r.hostConn = null;
        r.hostDownAt = nowMs();
        render();
        if (S.rooms.has(r.code) && !S.leaving) {
          scheduleHostRetry(r);
          clearTimeout(r.hostGoneTimer);
          r.hostGoneTimer = setTimeout(function () {
            if (S.leaving || !S.rooms.has(r.code)) return;
            if (r.hostConn && r.hostConn.open) return;
            r.hostGone = true;
            r.members.clear();
            r.talker = null;
            render();
            if (S.active === r.code) toast('اللي فتح الروم خرج', 4000);
          }, 8000);
        }
      }
    });
    conn.on('error', function () {});
  }

  function onData(r, d, conn, isHostSide) {
    if (!d || !d.t) return;
    if (d.t === 'hi' && isHostSide) {
      var m = addMember(r, conn.peer, d.name || 'تليفون');
      m.conn = conn;
      broadcastRoster(r);
    } else if (d.t === 'roster' && !isHostSide) {
      reconcile(r, d.members || []);
    } else if (d.t === 'talk') {
      onRemoteTalk(r, d.id || conn.peer, !!d.on);
      if (isHostSide) relayTalk(r, d.id || conn.peer, !!d.on, conn);
    } else if (d.t === 'vmp') {
      onVmPart(r, d, isHostSide ? conn : null);
    } else if (d.t === 'knock') {
      onKnock(r, d);
      if (isHostSide) relayHeard(r, d);
    } else if (d.t === 'heard') {
      if (d.for === r.myId) markHeard(r);
      if (isHostSide) relayHeard(r, d);
    } else if (d.t === 'bye' && isHostSide) {
      r.members.delete(d.id || conn.peer); broadcastRoster(r); render();
    }
  }

  function addMember(r, id, name) {
    var m = r.members.get(id);
    if (!m) { m = { id: id, name: name, call: null, calling: false, el: null, sender: null, level: 0, timer: null }; r.members.set(id, m); }
    if (name) m.name = name;
    render();
    return m;
  }
  function roster(r) {
    var list = [{ id: r.myId, name: S.myName }];
    r.members.forEach(function (m) { list.push({ id: m.id, name: m.name }); });
    return list;
  }
  function broadcastRoster(r) {
    if (!r.isDir) return;
    var list = roster(r);
    r.members.forEach(function (m) {
      if (m.conn && m.conn.open) { try { m.conn.send({ t: 'roster', members: list }); } catch (e) {} }
    });
    reconcile(r, list);
  }
  function relayTalk(r, id, on, fromConn) {
    if (!r.isDir) return;
    r.members.forEach(function (m) {
      if (m.conn && m.conn.open && m.conn !== fromConn) { try { m.conn.send({ t: 'talk', id: id, on: on }); } catch (e) {} }
    });
  }

  // ---------- شبكة الصوت ----------
  function reconcile(r, list) {
    var seen = {};
    list.forEach(function (item) {
      if (item.id === r.myId) return;
      seen[item.id] = 1;
      var m = addMember(r, item.id, item.name);
      var pc = m.call && m.call.peerConnection;
      var broken = !m.call || (pc && (pc.connectionState === 'failed' || pc.connectionState === 'closed'));
      if (broken && !m.calling) {
        if (r.myId < item.id) { m.calling = true; makeCall(r, item.id); }
        else {
          clearTimeout(m.timer);
          m.timer = setTimeout(function () { if (r.members.has(item.id) && !r.members.get(item.id).call) makeCall(r, item.id); }, 7000);
        }
      }
    });
    Array.from(r.members.keys()).forEach(function (id) { if (!seen[id]) dropMember(r, id); });
    render();
    if (r.vmQueue.length && r.members.size) flushVm(r);
  }

  function makeCall(r, id) {
    var m = r.members.get(id); if (!m || !r.peer || r.peer.destroyed) return;
    if (!S.localStream) {
      getMic().then(function () { var mm = r.members.get(id); if (mm && !mm.call && !S.leaving) makeCall(r, id); }).catch(function () {});
      return;
    }
    var call;
    try { call = r.peer.call(id, S.localStream, { metadata: { name: S.myName }, sdpTransform: tuneOpus }); }
    catch (e) { m.calling = false; return; }
    if (!call) { m.calling = false; return; }
    wireCall(r, call, id);
  }
  function wireCall(r, call, id) {
    var m = addMember(r, id);
    m.call = call; m.calling = false;
    call.on('stream', function (stream) {
      if (r.relayMode) return;            // الصوت ماشي على الريلاي — مش بنشغّل الاتنين مع بعض
      attachAudio(r, id, stream);
      tuneSender(call);
      setTimeout(function () { tuneSender(call); }, 1500);
      muteOut(r, id);                       // مش بنبعت غير وقت الكلام
    });
    call.on('close', function () { onCallClosed(r, id); });
    call.on('error', function () { onCallClosed(r, id); });
    if (call.peerConnection) {
      var pc = call.peerConnection, restarted = 0;
      call.peerConnection.addEventListener('connectionstatechange', function () {
        var st = pc.connectionState;
        if (st === 'disconnected') {
          clearTimeout(m.iceT);
          var wait = [2500, 5000, 8000][Math.min(restarted, 2)];   // خط القمر بيفصل ويرجع: بنستنى أطول قبل ما نتحرك
          m.iceT = setTimeout(function () {
            if (pc.connectionState !== 'disconnected') return;
            try { pc.restartIce(); restarted++; } catch (e) {}
            if (restarted > 2) onCallClosed(r, id);
          }, wait);
        } else if (st === 'failed') {
          if (restarted < 1) { try { pc.restartIce(); restarted++; } catch (e) { onCallClosed(r, id); } }
          else onCallClosed(r, id);
        } else if (st === 'connected' || st === 'completed') {
          clearTimeout(m.iceT);
          if (r.weak) { r.weak = false; render(); }
        }
        render();
      });
    }
  }
  function onIncomingCall(r, call) {
    addMember(r, call.peer, (call.metadata && call.metadata.name) || 'تليفون');
    var st = S.localStream;
    try { call.answer(st || new MediaStream(), { sdpTransform: tuneOpus }); } catch (e) {}
    wireCall(r, call, call.peer);
    if (!st) getMic().then(function () { render(); }).catch(function () {});
  }
  function onCallClosed(r, id) {
    var m = r.members.get(id); if (!m) return;
    m.call = null; m.calling = false; m.sender = null;
    if (m.el) { try { m.el.srcObject = null; } catch (e) {} }
    if (r.members.has(id) && !S.leaving) {
      clearTimeout(m.timer);
      r.callRetry = Math.min((r.callRetry || 0) + 1, 5);
      var wait = Math.min(8000, 700 * Math.pow(1.7, r.callRetry)) + Math.random() * 400;
      m.timer = setTimeout(function () { if (r.members.has(id) && !r.members.get(id).call) { r.members.get(id).calling = true; makeCall(r, id); } }, wait);
    }
    render();
  }
  function dropMember(r, id) {
    var m = r.members.get(id); if (!m) return;
    clearTimeout(m.timer);
    if (m.call) { try { m.call.close(); } catch (e) {} }
    if (m.el) { try { m.el.srcObject = null; m.el.remove(); } catch (e) {} }
    r.members.delete(id);
    if (r.talker === id) r.talker = null;
  }
  function attachAudio(r, id, stream) {
    var m = r.members.get(id); if (!m) return;
    if (!m.el) {
      var a = document.createElement('audio');
      a.autoplay = true; a.playsInline = true; a.setAttribute('playsinline', '');
      a.style.display = 'none';
      document.body.appendChild(a);
      m.el = a;
    }
    m.el.srcObject = stream;
    m.el.muted = (S.active !== r.code);
    var p = m.el.play();
    if (p && p.catch) p.catch(function () {});
  }
  function muteOut(r, id) {
    var m = r.members.get(id);
    if (!m || !m.call || !m.call.peerConnection) return;
    try {
      var sender = m.call.peerConnection.getSenders().filter(function (s) { return s.track && s.track.kind === 'audio'; })[0];
      if (sender) { m.sender = sender; sender.replaceTrack(null).catch(function () {}); }
    } catch (e) {}
  }
  function setRoomAudio(r, audible) {
    r.members.forEach(function (m) { if (m.el) m.el.muted = !audible; });
  }

  // ---------- الكلام ----------
  function requestTalk() {
    var rr = active();
    if (rr && rr.hostGone) return;
    var r = active(); if (!r) return;
    if (r.rec) return;
    if (r.talker && r.talker !== r.myId) { toast('لحظة — حد على الهوا'); return; }
    r.talker = r.myId; r.talkHintAt = nowMs();
    if (window.WORLD) window.WORLD.throttle = 1;   // وقت الكلام: العالم يقف ثابت عشان خيط الصوت
    r.burstStart = nowMs(); r.heardAt = 0;
    micOn(r, true);
    if (r.relayMode && window.RELAY) { try { window.RELAY.talk(true); } catch (e) {} }
    sendTalk(r, true);
    render();
  }
  function releaseTalk() {
    if (window.WORLD) window.WORLD.throttle = 0;
    var r = active(); if (!r) return;
    if (r.talker !== r.myId) return;
    r.talker = null;
    var burst = r.burstStart || 0;
    clearTimeout(r.heardTimer);
    r.heardTimer = setTimeout(function () {
      if (S.active !== r.code) return;
      if (r.members.size === 0) return;          // لوحدك في الروم: مفيش حد يسمعك، ومفيش إيصال أصلاً
      if (r.heardAt && r.heardAt >= burst) showReceipt('سمعك', false);
      else { showReceipt('مسمعكش', true); try { REC.fail(); } catch (e) {} }
    }, 3200);
    micOn(r, false);
    if (r.relayMode && window.RELAY) { try { window.RELAY.talk(false); } catch (e) {} }
    sendTalk(r, false);
    render();
  }
  function micOn(r, on) {
    var t = micTrack();
    if (on && !t) { getMic().then(function () { micOn(r, on); }).catch(function () {}); return; }
    r.members.forEach(function (m) {
      if (!m.sender) return;
      try { m.sender.replaceTrack(on ? t : null).catch(function () {}); } catch (e) {}
    });
    if (on) { try { if (navigator.vibrate) navigator.vibrate(25); } catch (e) {} }
  }
  function sendTalk(r, on) {
    var msg = { t: 'talk', id: r.myId, on: on };
    if (r.isDir) relayTalk(r, r.myId, on, null);
    else if (r.hostConn && r.hostConn.open) { try { r.hostConn.send(msg); } catch (e) {} }
  }
  function onRemoteTalk(r, id, on) {
    if (on) {
      if (r.talker === r.myId) { if (id < r.myId) { r.talker = id; micOn(r, false); render(); } return; }
      if (r.talker === id) return;
      r.talker = id; r.talkHintAt = nowMs(); r.ackPending = id;
      if (S.active === r.code) micOn(r, false);
      if (S.active !== r.code) { r.unread++; renderHome(); }
      notify(memberName(r, id) + ' بيتكلم', 'في غرفة ' + r.code, 'hts-' + r.code);
      render();
    } else if (r.talker === id) {
      r.talker = null;
      render();
    }
  }
  function memberName(r, id) {
    if (id === r.myId) return S.myName || 'انت';
    var m = r.members.get(id);
    return m ? m.name : 'حد';
  }

  // ---------- إحصائيات ----------
  function pollStats(r) {
    var sent = 0, recv = 0, rtts = [], lost = 0, got = 0, levels = {};
    var jobs = [];
    r.members.forEach(function (m) {
      var pc = m.call && m.call.peerConnection;
      if (!pc) { m.level = 0; return; }
      jobs.push(pc.getStats().then(function (report) {
        var level = 0;
        report.forEach(function (x) {
          if (x.type === 'outbound-rtp' && x.kind === 'audio') sent += (x.bytesSent || 0);
          if (x.type === 'inbound-rtp' && x.kind === 'audio') {
            recv += (x.bytesReceived || 0);
            lost += (x.packetsLost || 0); got += (x.packetsReceived || 0);
            if (typeof x.audioLevel === 'number') level = Math.max(level, x.audioLevel);
            if (typeof x.jitter === 'number') rtts.push(x.jitter * 1000);
          }
          if (x.type === 'candidate-pair' && x.state === 'succeeded' && typeof x.currentRoundTripTime === 'number') rtts.push(x.currentRoundTripTime * 1000);
        });
        m.level = level; levels[m.id] = level;
      }).catch(function () {}));
    });
    Promise.all(jobs).then(function () {
      if (!S.rooms.has(r.code)) return;
      var total = sent + recv;
      if (r.lastBytes) {
        r.budget = (total - r.lastBytes.total) / (STATS_EVERY / 3600000) / 1048576;
      }
      r.lastBytes = { total: total };
      if (S.active === r.code) {
        el.budget.textContent = '≈ ' + (r.budget || 0).toFixed(1) + ' ميجا/ساعة';
        if (rtts.length) {
          var avg = rtts.reduce(function (a, b) { return a + b; }, 0) / rtts.length;
          var lossPct = (lost + got) > 0 ? (lost / (lost + got)) * 100 : 0;
          var ms = Math.round(avg);
          el.quality.textContent = 'تأخير ' + (ms < 10 ? '<10' : ms) + ' ملى' + (lossPct > 1 ? ' • فقد ' + lossPct.toFixed(0) + '%' : ' • تمام');
          el.quality.className = lossPct > 5 ? 'q bad' : (lossPct > 1 ? 'q warn' : 'q ok');
          r.weak = (lossPct > 5 || ms > 400);
          adaptBitrate(r, lossPct, ms);
          if (S.active === r.code && el.lineWrap) el.lineWrap.classList.toggle('is-weak', !!r.weak);
        }
      }
      if (r.ackPending && (levels[r.ackPending] || 0) > TALK_LEVEL * 0.4) { var who = r.ackPending; r.ackPending = null; sendHeard(r, who); }
      if (!r.talker) {
        var loudest = null, best = TALK_LEVEL;
        Object.keys(levels).forEach(function (id) { if (levels[id] > best) { best = levels[id]; loudest = id; } });
        if (loudest) { onRemoteTalk(r, loudest, true); }
      } else if (r.talker !== r.myId && (nowMs() - r.talkHintAt > 2000)) {
        if ((levels[r.talker] || 0) < TALK_LEVEL * 0.5) { r.talker = null; render(); }
      }
    });
  }
  function adaptBitrate(r, lossPct, ms) {
    var target = 24000;
    if (lossPct > 4 || ms > 350) target = 12000;
    else if (lossPct > 1 || ms > 200) target = 16000;
    if (r.bitrateTarget === target) return;
    r.bitrateTarget = target;
    r.members.forEach(function (m) {
      var pc = m.call && m.call.peerConnection; if (!pc) return;
      try {
        pc.getSenders().forEach(function (sn) {
          if (!sn.track || sn.track.kind !== 'audio') return;
          var p = sn.getParameters();
          if (!p.encodings || !p.encodings.length) p.encodings = [{}];
          p.encodings[0].maxBitrate = target;
          sn.setParameters(p).catch(function () {});
        });
      } catch (e) {}
    });
  }
  function startStats(r) { stopStats(r); r.statsTimer = setInterval(function () { pollStats(r); }, STATS_EVERY); pollStats(r); }
  function stopStats(r) { if (r.statsTimer) { clearInterval(r.statsTimer); r.statsTimer = null; } }

  // ---------- رسالة صوتية ----------
  function tickRec(r) {
    if (!r.rec) return;
    var s = Math.floor((nowMs() - r.recStart) / 1000);
    if (S.active === r.code) el.vmTime.textContent = '● ' + s + ' ث';
    if (s >= 45) { stopRec(r); return; }
    setTimeout(function () { tickRec(r); }, 500);
  }
  function toggleRec() {
    var r = active(); if (!r) return;
    if (r.rec) { stopRec(r); return; }
    if (r.talker && r.talker !== r.myId) { toast('لحظة — حد على الهوا دلوقتي'); return; }
    if (typeof MediaRecorder === 'undefined') { toast('المتصفح ده مش بيسجّل'); return; }
    var opts = { audioBitsPerSecond: 16000 };
    try {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) opts.mimeType = 'audio/webm;codecs=opus';
      r.rec = new MediaRecorder(S.localStream, opts);
    } catch (e) { toast('التسجيل مش راضي يشتغل هنا'); r.rec = null; return; }
    r.recChunks = []; r.recStart = nowMs();
    r.rec.ondataavailable = function (ev) { if (ev.data && ev.data.size) r.recChunks.push(ev.data); };
    r.rec.onstop = function () { onRecStop(r); };
    r.rec.start(1000);
    micOn(r, true);
    el.vmBtn.classList.add('is-rec');
    lbl(el.vmBtn, 'سيب'); el.vmBtn.classList.add('is-on');
    tickRec(r);
  }
  function stopRec(r) { if (!r.rec) return; try { r.rec.stop(); } catch (e) {} }
  function onRecStop(r) {
    var ms = nowMs() - r.recStart;
    var chunks = r.recChunks || [];
    r.rec = null; r.recChunks = [];
    micOn(r, false);
    el.vmBtn.classList.remove('is-rec');
    lbl(el.vmBtn, 'رسالة صوتية'); el.vmBtn.classList.remove('is-on');
    el.vmTime.textContent = '';
    var blob = new Blob(chunks, { type: 'audio/webm' });
    if (ms < 700 || !blob.size) { toast('التسجيل قصير أوي — دوس واتكلم شوية'); return; }
    if (r.members.size) { sendVm(r, { id: randCode(8), name: S.myName || 'انت', ms: ms, blob: blob }); toast('وصلت'); }
    else { r.vmQueue.push({ id: randCode(8), name: S.myName || 'انت', ms: ms, blob: blob }); toast('محدش سامع. الرسالة محفوظة — تتبعت أول ما حد يدخل', 5000); }
  }
  function flushVm(r) {
    if (!r.vmQueue.length || !r.members.size) return;
    var q = r.vmQueue; r.vmQueue = [];
    q.forEach(function (vm) { sendVm(r, vm); });
  }
  function b64(blob) {
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () { var s = String(fr.result || ''); res(s.slice(s.indexOf(',') + 1)); };
      fr.onerror = rej;
      fr.readAsDataURL(blob);
    });
  }
  function sendVm(r, vm) {
    b64(vm.blob).then(function (data) {
      var CH = 24000, n = Math.ceil(data.length / CH) || 1, parts = [];
      for (var i = 0; i < n; i++) parts.push({ t: 'vmp', id: vm.id, i: i, n: n, name: vm.name, ms: vm.ms, d: data.slice(i * CH, (i + 1) * CH) });
      deliverVm(r, parts);
    }).catch(function () {});
  }
  function deliverVm(r, parts) {
    if (r.isDir) {
      r.members.forEach(function (m) { if (m.conn && m.conn.open) { parts.forEach(function (p) { try { m.conn.send(p); } catch (e) {} }); } });
    } else if (r.hostConn && r.hostConn.open) {
      parts.forEach(function (p) { try { r.hostConn.send(p); } catch (e) {} });
    }
  }
  function onVmPart(r, d, fromConn) {
    if (r.isDir && fromConn) {
      r.members.forEach(function (m) { if (m.conn && m.conn.open && m.conn !== fromConn) { try { m.conn.send(d); } catch (e) {} } });
    }
    var key = (d.id || '') + '|' + (d.name || '');
    var e = r.vmIn[key];
    if (!e) e = r.vmIn[key] = { parts: new Array(d.n || 1), got: 0, n: d.n || 1, name: d.name || 'حد', ms: d.ms || 0 };
    if (typeof d.i === 'number' && e.parts[d.i] === undefined) { e.parts[d.i] = d.d; e.got++; }
    if (e.got === e.n) { delete r.vmIn[key]; playVm(r, e); }
  }
  function playVm(r, e) {
    try {
      var bin = atob(e.parts.join('')), arr = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      var url = URL.createObjectURL(new Blob([arr], { type: 'audio/webm' }));
      if (r.vmPlaying) { try { r.vmPlaying.pause(); } catch (x) {} }
      var a = new Audio(url); a.playsInline = true;
      r.vmPlaying = a;
      a.play().catch(function () {});
      notify('رسالة صوتية من ' + e.name, 'في غرفة ' + r.code, 'hts-vm-' + r.code);
      if (S.active === r.code) showVm(e.name, e.ms, url);
      else { r.unread++; renderHome(); }
    } catch (x) {}
  }
  function showVm(name, ms, url) {
    if (!el.vmLine) return;
    var secs = Math.max(1, Math.round(ms / 1000));
    el.vmLine.hidden = false;
    if (el.vmClearBtn) el.vmClearBtn.hidden = false;
    el.vmLine.innerHTML = '';
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'vm-chip';
    b.textContent = '▶ من ' + name + ' · ' + secs + ' ث';
    b.addEventListener('click', function () { try { var a = new Audio(url); a.play(); } catch (e) {} });
    el.vmLine.appendChild(b);
  }

  // ---------- الواجهة ----------
  function renderHome() {
    if (window.WORLD && window.WORLD.set) window.WORLD.set('idle', 0.5, 0.30);
    if (!el.roomsList) return;
    var codes = Array.from(S.rooms.keys());
    el.roomsEmpty.hidden = codes.length > 0;
    el.roomsList.innerHTML = '';
    codes.forEach(function (code) {
      var r = S.rooms.get(code);
      var li = document.createElement('li');
      li.className = 'room-row' + (S.active === code ? ' is-active' : '');
      var main = document.createElement('button');
      main.type = 'button'; main.className = 'room-open';
      var top = document.createElement('span'); top.className = 'room-code'; top.textContent = code;
      var sub = document.createElement('span'); sub.className = 'room-sub';
      var n = r.members.size + 1;
      var talking = r.talker ? (r.talker === r.myId ? 'بتتكلم' : memberName(r, r.talker) + ' بيتكلم') : '';
      sub.textContent = !r.peer ? 'خرجت — دوس ترجع' : ((r.members.size ? n + ' متصلين' : 'مستنية حد') + (talking ? ' · ' + talking : ''));
      main.appendChild(top); main.appendChild(sub);
      if (r.unread) {
        var b = document.createElement('span'); b.className = 'badge'; b.textContent = r.unread;
        main.appendChild(b);
      }
      main.addEventListener('click', function () { switchRoom(code); });
      var x = document.createElement('button');
      x.type = 'button'; x.className = 'room-x'; x.setAttribute('aria-label', 'اقفل الغرفة');
      x.textContent = '✕';
      x.addEventListener('click', function (e) { e.stopPropagation(); leaveRoom(code); });
      li.appendChild(main); li.appendChild(x);
      el.roomsList.appendChild(li);
    });
  }

  function render() {
    var r = active();
    if (!r) return;
    el.codeValue.textContent = r.code;
    el.roomTitle.textContent = 'روم ' + r.code;
    // الخط: كل واحد نقطة عليه
    var people = [{ id: r.myId, name: S.myName || 'انت', me: true, on: true }];
    r.members.forEach(function (m) {
      people.push({
        id: m.id, name: m.name, me: false,
        on: !!(m.call && m.call.peerConnection && m.call.peerConnection.connectionState === 'connected')
      });
    });
    if (el.webNodes) {
      var NS = 'http://www.w3.org/2000/svg';
      var PALETTE = ['#2bffb0', '#7bd6ff', '#ffd166', '#ff9ecd', '#b7a6ff', '#9dff8f'];
      var SPOTS = {
        1: [[160, 66]],
        2: [[94, 80], [226, 80]],
        3: [[78, 88], [160, 50], [242, 88]],
        4: [[66, 94], [124, 52], [196, 52], [254, 94]],
        5: [[60, 98], [110, 58], [160, 40], [210, 58], [260, 98]]
      };
      var mePos = [160, 146];
      var others = people.filter(function (p) { return !p.me; });
      var k = others.length;
      var spots;
      if (k <= 0) spots = [];
      else if (SPOTS[k]) spots = SPOTS[k];
      else {
        spots = [];
        for (var j = 0; j < k; j++) {
          var ang = Math.PI * (1.16 - 1.32 * (j / Math.max(1, k - 1)));
          spots.push([160 + Math.cos(ang) * 104, 100 + Math.sin(ang) * 56]);
        }
      }
      var pos = {};
      var si = 0;
      people.forEach(function (p) { pos[p.id] = p.me ? mePos : (spots[si++] || mePos); });

      function pathFor(a, b, kind) {
        var pa = pos[a], pb = pos[b];
        if (!pa || !pb) return '';
        var mx = (pa[0] + pb[0]) / 2, my = (pa[1] + pb[1]) / 2;
        var dx = pb[0] - pa[0], dy = pb[1] - pa[1];
        var off = kind === 'ring' ? -0.16 : 0.19;
        return 'M' + pa[0] + ' ' + pa[1] + ' Q' + (mx - dy * off).toFixed(1) + ' ' + (my + dx * off).toFixed(1) + ' ' + pb[0] + ' ' + pb[1];
      }

      var meId = people[0].id;
      var edges = [];
      others.forEach(function (p) { edges.push([meId, p.id, 'spoke']); });
      for (var q = 1; q < others.length; q++) edges.push([others[q - 1].id, others[q].id, 'ring']);

      var dead = r.members.size === 0;
      // الحقل: هالة بتكبر مع عدد اللي على الخط، وموجة بتطلع من اللي بيتكلم
      if (el.webField) {
        el.webField.innerHTML = '';
        var count = people.length;
        var fx = 160, fy = mePos[1] - 44;
        var aura = document.createElementNS(NS, 'circle');
        aura.setAttribute('cx', fx); aura.setAttribute('cy', fy);
        aura.setAttribute('r', 30 + Math.min(count, 6) * 11);
        aura.setAttribute('class', 'web-aura' + (count >= 3 ? ' collective' : ''));
        el.webField.appendChild(aura);
        if (count >= 3) {
          var aura2 = document.createElementNS(NS, 'circle');
          aura2.setAttribute('cx', fx); aura2.setAttribute('cy', fy);
          aura2.setAttribute('r', 52 + Math.min(count, 6) * 13);
          aura2.setAttribute('class', 'web-aura collective far');
          el.webField.appendChild(aura2);
        }
      }
      el.webEdges.innerHTML = '';
      el.webPulses.innerHTML = '';
      el.webNodes.innerHTML = '';
      edges.forEach(function (e) {
        var p = document.createElementNS(NS, 'path');
        p.setAttribute('d', pathFor(e[0], e[1], e[2]));
        p.setAttribute('class', 'web-edge' + (e[2] === 'ring' ? ' ring' : '') + (dead ? ' dead' : ''));
        el.webEdges.appendChild(p);
      });

      people.forEach(function (p, i) {
        var xy = pos[p.id] || mePos;
        var g = document.createElementNS(NS, 'g');
        g.setAttribute('class', 'web-gem' + (p.me ? ' me' : '') + (p.on ? ' on' : '') + (r.talker === p.id ? ' talking' : ''));
        var halo = document.createElementNS(NS, 'circle');
        halo.setAttribute('cx', xy[0]); halo.setAttribute('cy', xy[1]);
        halo.setAttribute('r', p.me ? 21 : 16);
        halo.setAttribute('fill', PALETTE[i % PALETTE.length]);
        halo.setAttribute('class', 'gem-halo');
        g.appendChild(halo);
        var sz = p.me ? 14 : 11;
        var poly = document.createElementNS(NS, 'polygon');
        poly.setAttribute('points', '0,' + (-sz) + ' ' + sz + ',0 0,' + sz + ' ' + (-sz) + ',0');
        poly.setAttribute('transform', 'translate(' + xy[0] + ' ' + xy[1] + ')');
        poly.setAttribute('class', 'gem-shape');
        g.appendChild(poly);
        var t = document.createElementNS(NS, 'text');
        t.setAttribute('x', xy[0]);
        t.setAttribute('y', xy[1] + (p.me ? 33 : 29));
        t.setAttribute('class', 'gem-label');
        t.textContent = p.me ? 'انت' : p.name;
        g.appendChild(t);
        el.webNodes.appendChild(g);
      });

      if (r.talker && pos[r.talker]) {
        edges.filter(function (e) { return e[0] === r.talker || e[1] === r.talker; }).forEach(function (e, i) {
          var d = pathFor(e[0], e[1], e[2]);
          var c = document.createElementNS(NS, 'circle');
          c.setAttribute('r', '3.2');
          c.setAttribute('class', 'web-pulse');
          var am = document.createElementNS(NS, 'animateMotion');
          am.setAttribute('dur', '1.1s');
          am.setAttribute('repeatCount', 'indefinite');
          am.setAttribute('begin', (i * 0.16).toFixed(2) + 's');
          am.setAttribute('path', d);
          if (e[1] === r.talker) {
            am.setAttribute('calcMode', 'linear');
            am.setAttribute('keyPoints', '1;0');
            am.setAttribute('keyTimes', '0;1');
          }
          c.appendChild(am);
          el.webPulses.appendChild(c);
        });
        if (el.webField) {
          var tp = pos[r.talker];
          var burst = document.createElementNS(NS, 'circle');
          burst.setAttribute('cx', tp[0]); burst.setAttribute('cy', tp[1]);
          burst.setAttribute('class', 'web-burst');
          var ar = document.createElementNS(NS, 'animate');
          ar.setAttribute('attributeName', 'r');
          ar.setAttribute('values', '6;36');
          ar.setAttribute('dur', '1.5s');
          ar.setAttribute('repeatCount', 'indefinite');
          var ao = document.createElementNS(NS, 'animate');
          ao.setAttribute('attributeName', 'opacity');
          ao.setAttribute('values', '.55;0');
          ao.setAttribute('dur', '1.5s');
          ao.setAttribute('repeatCount', 'indefinite');
          burst.appendChild(ar); burst.appendChild(ao);
          el.webField.appendChild(burst);
        }
      }
    }
    el.members.innerHTML = '';
    people.forEach(function (p) {
      var li = document.createElement('li');
      li.className = 'pill' + (r.talker === p.id ? ' is-talking' : '');
      li.textContent = p.name + (r.talker === p.id ? ' بيتكلم' : '');
      el.members.appendChild(li);
    });
    if (el.lineWrap) {
      el.lineWrap.classList.toggle('is-empty', r.members.size === 0);
      el.lineWrap.classList.toggle('is-live', r.members.size > 0 && !r.talker);
      el.lineWrap.classList.toggle('is-talking', !!r.talker);
      el.lineWrap.classList.toggle('is-collective', r.members.size + 1 >= 3);
      if (el.roomFoot) el.roomFoot.classList.toggle('is-weak', !!r.weak);
      if (window.WORLD && window.WORLD.set) {
        window.WORLD.set(r.talker ? 'talk' : (r.members.size + 1 >= 3 ? 'group' : 'idle'), 0.5, 0.30);
        window.WORLD.weak = r.weak ? 1 : 0;
      }
      if (el.roomWorld) {
        el.roomWorld.classList.toggle('state-transmit', !!r.talker);
        el.roomWorld.classList.toggle('state-collective', r.members.size + 1 >= 3 && !r.talker);
        el.roomWorld.classList.toggle('state-void', !!(r.weak));
      }
      el.lineWrap.classList.toggle('is-weak', !!(r.weak));
      if (el.screenRoom) el.screenRoom.classList.toggle('is-weak', !!r.weak);
      if (S.active === r.code) {
        if (r.weak) S._wasWeak = true;
        else if (S._wasWeak) { S._wasWeak = false; toast('الخط رجع', 2200); }
      }
      if (el.lineCaption) {
        el.lineCaption.textContent = r.hostGone
          ? 'الروم قفلت. ارجع وابعتله الكود تاني.'
          : (r.members.size === 0
            ? (r.role === 'host' ? 'الخط فاضي. ابعت الكود.' : 'بنوصل…')
            : '');
      }
    }
    var other = r.talker && r.talker !== r.myId;
    el.ptt.classList.toggle('is-locked', !!other);
    el.ptt.classList.toggle('is-talking', r.talker === r.myId);
    el.pttLabel.textContent = r.hostGone ? 'الروم قفلت' : (other ? 'استنى' : (r.talker === r.myId ? 'على الهوا' : 'اتكلم'));
    if (el.ptt) el.ptt.classList.toggle('is-dead', !!r.hostGone);
    if (el.diag && !el.diag.hidden) { /* بيتملا في الرندر */ }
    el.talkerLine.hidden = !other;
    if (other) el.talkerName.textContent = memberName(r, r.talker);
    var n = r.members.size + 1;
    var reconnecting = !r.isDir && !r.hostGone && !!r.hostDownAt && !(r.hostConn && r.hostConn.open);
    try {
      var RS = window.RELAY && window.RELAY.state;
      if (el.lvOut && RS) el.lvOut.style.width = Math.min(100, Math.round((RS.capPeak || 0) * 100)) + '%';
      if (el.lvIn && RS) el.lvIn.style.width = Math.min(100, Math.round((RS.peak || 0) * 100)) + '%';
      if (el.diag && !el.diag.hidden && RS) {
        el.diag.textContent = [
          'relay: ' + (RS.mode || '-') + ' ws=' + (RS.ws ? RS.ws.readyState : -1),
          'ctx: ' + (RS.ctx ? RS.ctx.state : '-') + '  rate=' + (RS.ctxRate || (RS.ctx ? RS.ctx.sampleRate : '-')) + '  ratio=' + (RS.ratio || '-') + '  cap=' + (RS.cap || '-'),
          'frames out: ' + (RS.sent || 0) + '   in: ' + (RS.recv || 0) + '  dup: ' + (RS.dup || 0) + '  bad: ' + (RS.bad || 0),
          'sent fps: ' + (RS.fpsSent || 0) + '   frame bytes: ' + (RS.bytes && RS.sent ? Math.round(RS.bytes / RS.sent) : '-'),
          'mic peak: ' + (RS.capPeak || 0).toFixed(3) + '  rms: ' + (RS.capRms || 0).toFixed(3) + '  gain: ' + (RS.gainUsed || 1).toFixed(2),
          'play peak: ' + (RS.peak || 0).toFixed(3) + '  played: ' + (RS.sound || 0),
          'fps: ' + (window.WORLD && window.WORLD.fps ? window.WORLD.fps : '-')
        ].join('\n');
      }
    } catch (e) {}
    var rws = (window.RELAY && window.RELAY.state && window.RELAY.state.ws) ? window.RELAY.state.ws.readyState : -1;
    var relayUp = r.relayMode && rws === 1, relayDown = r.relayMode && rws !== 1;
    status(r.hostGone ? 'اللي فتح الروم خرج'
      : relayDown ? (window.RELAY.state.slowHard ? 'الخط مش راجع — اقفل الصفحة وافتحها' : (window.RELAY.state.slow ? 'الخط بطيء — بنحاول تاني' : 'بنوصل بالريلاي…'))
      : relayUp ? (n > 1 ? n + ' على الخط • ريلاي' : 'على الريلاي — مستنيين حد')
      : (reconnecting || r.members.size === 0) ? (r.isDir ? 'الخط فاضي — ابعت الكود' : 'بنوصل…')
      : n + ' على الخط');
    renderBands(r);
    // المستمع كمان: العالم بيقف وقت ما حد بيتكلم، عشان الصوت ميتقطعش وهو بينزل
    if (window.WORLD) window.WORLD.throttle = r.talker ? 1 : 0;
    if (el.ptt) el.ptt.classList.toggle('is-talk', !!(r && r.talker === r.myId));
    lbl(el.notifyBtn, S.notifyOn ? 'هنبّهك' : 'نبّهني'); el.notifyBtn.classList.toggle('is-on', !!S.notifyOn);
  }

  function initOrb() {
    if (window.WORLD && S.mode !== 'room') window.WORLD.orbY = homeOrbY();
  }
  var RELAY_WAIT = 6000;
  function relayMaybe(r) {
    if (!r || r.relayMode) return;
    var ready = false;
    r.members.forEach(function (m) { if (m.call && m.call.peerConnection && m.call.peerConnection.connectionState === 'connected') ready = true; });
    if (ready) return;
    // مفيش خط مباشر: الاتنين — اللي فتح الروم واللي داخل بالكود — بينزلوا على الريلاي
    startRelay(r);
  }
  function startRelay(r) {
    if (!window.RELAY || r.relayMode) return;
    if (r.relayStarted) { r.relayMode = true; return; }   // مرة واحدة لكل روم
    r.relayStarted = true;
    r.relayMode = true;
    if (window.RELAY && window.RELAY.state) {
      window.RELAY.state.onTalk = function (on) { if (on) r.relayAckPending = true; };
      window.RELAY.state.onFrame = function () { if (r.relayAckPending) { r.relayAckPending = false; try { window.RELAY.heard(); } catch (e) {} } };
      window.RELAY.state.onHeard = function () { markHeard(r); };
      window.RELAY.state.onKnock = function (m) { onKnock(r, m || {}); };
      window.RELAY.state.onBlocked = function () { hint('محاولات كتير — استنى ٣ دقايق وجرب تاني', 9000); };
      window.RELAY.state.onState = function () { try { render(); } catch (e) {} };   // الشاشة تتحدث مع كل تغيير في الخط
    }
    function relayStart() {
      roomKeys(r.code, r.linkKey).then(function (keys) {
        if (!keys.length) { hint('مش قادرين نجهز مفتاح الروم — اقفل الصفحة وافتحها تاني', 9000); status('الخط مش جاهز'); return; }
        try { window.RELAY.start(r.code, S.localStream, S.myName, { keys: keys, link: keys.length > 1 ? keys[0] : '' }); } catch (e) {}
      });
    }
    if (S.localStream) { relayStart(); }
    else {
      getMic().then(function () { if (r.relayMode && window.RELAY && S.localStream) relayStart(); }).catch(function () {});
    }
    if (S.active === r.code) status('على الريلاي — الخط ماشي');
    render();
  }
  function stopRelay(r) {
    if (!r || !r.relayMode) return;
    r.relayMode = false;
    try {
      if (!window.RELAY) return;
      if (window.RELAY.state && window.RELAY.state.code && window.RELAY.state.code !== r.code) return;  // مش بنقفل خط روم تانية
      window.RELAY.stop();
    } catch (e) {}
  }
  function openRoomScreen() {
    S.mode = 'room';
    if (el.hint) el.hint.classList.remove('show');
    scanEnd();
    if (window.WORLD) window.WORLD.orbY = 0.600;
    el.screenHome.classList.remove('is-active');
    el.screenRoom.classList.add('is-active');
    var r = active();
    if (r) {
      setRoomAudio(r, true);
      S.rooms.forEach(function (x) { if (x !== r) setRoomAudio(x, false); });
      setupMediaSession(r);
      startKeepAlive();
      requestWakeLock();
      clearTimeout(r.relayTimer);
      startRelay(r);   // الريلاي شغال من أول لحظة، للاتنين: الصوت لازم يوصل مهما حصل
      el.vmLine.hidden = true;
      el.vmLine.innerHTML = '';
      if (el.vmClearBtn) el.vmClearBtn.hidden = true;
      render();
    }
  }
  var baseH = window.innerHeight;
  function homeOrbY() { return baseH < 660 ? 0.575 : 0.410; }
  function backHome() {
    S.mode = 'home';
    if (window.WORLD) window.WORLD.orbY = homeOrbY();
    el.screenRoom.classList.remove('is-active');
    el.screenHome.classList.add('is-active');
    renderHome();
  }

  // ---------- الدخول ----------
  function readName() {
    var v = (el.nameInput.value || '').trim().slice(0, 14);
    if (v) { S.myName = v; try { localStorage.setItem('hts_name', v); } catch (e) {} }
    return S.myName || '';
  }
  function needName() {
    var v = readName();
    if (v) return true;
    if (el.homeMsg) el.homeMsg.textContent = 'اكتب اسمك الأول — الروم من غير اسم ميفتحش.';
    try { el.nameInput.focus(); } catch (e) {}
    return false;
  }
  function watchMic(stream) {
    try {
      stream.getAudioTracks().forEach(function (t) {
        t.addEventListener('ended', function () {
          try { var r = active(); if (r && r.talker === r.myId) releaseTalk(); } catch (e) {}
          hint('المايك اتقفل — اديله إذن من جديد وافتح الصفحة', 9000);
        });
        t.addEventListener('mute', function () { hint('المايك بيتقفل لحظياً — استنى ثانية', 3000); });
      });
    } catch (e) {}
  }
  function micError(err) {
    var t = err && err.name;
    var msg = t === 'NotAllowedError' ? 'المتصفح عايز إذن المايك. اديله وجرب.'
      : t === 'NotFoundError' ? 'مفيش مايك هنا.'
      : (err && err.message === 'browser') ? 'المتصفح ده مش بيفتح مايك — جرّب Chrome.'
      : 'المايك مقفول. اقفل أي تطبيق بيستخدمه وجرب.';
    el.homeMsg.textContent = msg;
    toast(msg, 4000);
  }
  function netOk() {
    if (navigator.onLine === false) {
      if (el.homeMsg) el.homeMsg.textContent = 'مفيش نت — افتح الشبكة وجرب تاني.';
      toast('مفيش نت');
      return false;
    }
    return true;
  }
  function createRoom() {
    if (!netOk()) return;
    if (!needName()) return;
    var code = randCode(CODE_LEN);
    try { LINK_KEY = window.RELAY.newKey(); } catch (e) {}
    var mic = getMic();
    enterRoom(code, '', true, true);    // روم هو عملها: بتتحفظ عنده
    startKeepAlive();
    mic.then(function () { render(); }).catch(function (e) { micError(e); leaveRoom(code); });
  }
  function joinRoom() {
    if (!netOk()) return;
    var code = cleanCode(el.codeInput.value);
    if (code.length !== CODE_LEN) {
      el.homeMsg.textContent = code ? 'الكود ' + arNum(CODE_LEN) + ' حروف — ناقص ' + arNum(CODE_LEN - code.length) + '.' : 'مفيش كود — اكتب كود الروم.';
      try { el.codeInput.focus(); } catch (e) {}
      return;
    }
    if (!needName()) return;
    var mic = getMic();
    var invited = false;
    try { invited = (new URLSearchParams(location.search).get('r') || '') !== '' && cleanCode(new URLSearchParams(location.search).get('r')) === code; } catch (e) {}
    var own = S.rooms.get(code);
    if (own && (own.mine || own.role === 'host')) { enterRoom(code, own.name, true, true); return; }   // كودك انت: بترجع لرومك مش بتدخل ضيف
    enterRoom(code, '', false, invited);   // بالكود بس: بيدخل ومش بتتحفظ
    startKeepAlive();
    mic.then(function () { render(); }).catch(function (e) { micError(e); leaveRoom(code); });
  }

  var peekT = null;
  function peekCode(code) {
    clearTimeout(peekT);
    if (!el.codeHint) return;
    if (code.length !== CODE_LEN) { el.codeHint.textContent = ''; return; }
    peekT = setTimeout(function () {
      fetch('https://isma3ni-relay.onrender.com/presence?room=' + encodeURIComponent(code), { cache: 'no-store' })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (cleanCode(el.codeInput.value) !== code) return;
          var n = d && d.count ? d.count : 0;
          el.codeHint.textContent = n ? (n === 1 ? 'واحد على الكود' : arNum(n) + ' على الكود') : 'الكود فاضي';
        })
        .catch(function () { el.codeHint.textContent = ''; });
    }, 450);
  }

  function shareUrl(code) {
    var r = S.rooms && S.rooms.get(code), k = (r && r.linkKey) || LINK_KEY || '';
    return location.origin + location.pathname + '?r=' + code + (k ? '#k=' + k : '');
  }

  function hint(text, ms) {
    if (!el.hint) return;
    el.hint.textContent = text;
    el.hint.classList.add('show');
    clearTimeout(hint._t);
    hint._t = setTimeout(function () { el.hint.classList.remove('show'); }, ms || 6500);
  }
  function hintSeen(k) { try { return localStorage.getItem('hts-hint-' + k) === '1'; } catch (e) { return false; } }
  function hintDone(k) { try { localStorage.setItem('hts-hint-' + k, '1'); } catch (e) {} }

  function bind() {
    // مفيش أزرار ظاهرة: كل فعل بقى لمسة على العالم
    [el.createBtn, el.joinBtn, el.backBtn, el.exitBtn, el.leaveBtn, el.shareBtn].forEach(function (b) {
      if (b) b.classList.add('gone');
    });
    var origin = document.querySelector('.brand-mark');
    if (origin) {
      origin.style.cursor = 'pointer';
      origin.setAttribute('role', 'button');
      origin.setAttribute('aria-label', 'افتح روم');
      var pressed = false, downAt = 0;
      origin.addEventListener('pointerdown', function (e) {
        pressed = true; downAt = nowMs();
        origin.classList.add('is-press');
        try { if (navigator.vibrate) navigator.vibrate(8); } catch (err) {}
      }, { passive: true });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
        origin.addEventListener(ev, function () { origin.classList.remove('is-press'); }, { passive: true });
      });
      origin.addEventListener('pointerup', function (e) {
        if (!pressed) return;
        pressed = false;
        e.preventDefault();
        createRoom();                     // الروم بيفتح على رفع الصباع على طول، من غير انتظار الـ click
      });
      origin.addEventListener('click', function (e) { e.preventDefault(); });
    }
    var joinTimer = null;
    el.codeInput.addEventListener('input', function () {
      clearTimeout(joinTimer);
      if (cleanCode(el.codeInput.value).length === CODE_LEN) {
        joinTimer = setTimeout(function () {
          var home = document.getElementById('screen-home');
          if (home && home.classList.contains('is-active')) joinRoom();
        }, 380);
      }
    });
    // اسحب بصباعك ترجع
    var roomScreen = document.getElementById('screen-room');
    if (roomScreen) {
      var sx = 0, sy = 0, tracking = false;
      roomScreen.addEventListener('pointerdown', function (e) {
        if (e.target.closest && e.target.closest('#ptt')) return;
        sx = e.clientX; sy = e.clientY; tracking = true;
      });
      roomScreen.addEventListener('pointerup', function (e) {
        if (!tracking) return;
        tracking = false;
        var dx = e.clientX - sx, dy = e.clientY - sy;
        if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.6) backHome();
      });
    }
    // دوس مطول على اسم الروم تمسحه
    var wipeArmed = false, wipeT = null;
    function armWipe() {
      var r = active(); if (!r) return;
      if (!wipeArmed) {
        wipeArmed = true;
        toast('دوس مطول تاني تمسح الروم', 3000);
        clearTimeout(wipeT);
        wipeT = setTimeout(function () { wipeArmed = false; }, 3500);
        return;
      }
      clearTimeout(wipeT); wipeArmed = false;
      leaveRoom(r.code);
      toast('الروم اتمسح');
    }
    if (el.roomTitle) {
      var lp = null;
      el.roomTitle.addEventListener('pointerdown', function () { lp = setTimeout(armWipe, 700); });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
        el.roomTitle.addEventListener(ev, function () { clearTimeout(lp); });
      });
    }
    setTimeout(function () {
      if (!hintSeen('home')) hint('دوس على البلورة تفتح روم، والكود يدخلك لوحده', 7000);
      setTimeout(function () {
        if (S.mode !== 'home' || hintSeen('scan')) return;
        hintDone('scan'); hint('اسحب على البلورة تلف الموجة وتسمع نغمات', 6000);
      }, 9000);
    }, 2400);

    el.createBtn.addEventListener('click', createRoom);
    el.joinBtn.addEventListener('click', joinRoom);
    el.codeInput.addEventListener('input', function () {
      el.codeInput.value = cleanCode(el.codeInput.value);
      el.homeMsg.textContent = '';
      peekCode(el.codeInput.value);
    });
    el.codeInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') joinRoom(); });
    if (el.roomStatus) el.roomStatus.addEventListener('click', function () {
      if (!el.diag) return;
      el.diag.hidden = !el.diag.hidden;
      if (el.hint) { el.hint.classList.remove('show'); el.hint.style.display = el.diag.hidden ? '' : 'none'; }
      clearInterval(S.diagT);   // الأرقام بتتحدّث وهي مفتوحة، مش بتقف على آخر قراءة
      if (!el.diag.hidden) S.diagT = setInterval(function () { try { render(); } catch (e) {} }, 500);
      render();
    });
    el.backBtn.addEventListener('click', backHome);
    if (el.exitBtn) el.exitBtn.addEventListener('click', function () {
      var r = active(); if (!r) return;
      leaveRoom(r.code, true);
      toast('خرجت — الروم فاضلة لصحابك');
    });
    var armed = false, armTimer = null;
    el.leaveBtn.addEventListener('click', function () {
      var r = active(); if (!r) return;
      if (!armed) {
        armed = true;
        el.leaveBtn.classList.add('is-armed');
        lbl(el.leaveBtn, 'متأكد؟');
        clearTimeout(armTimer);
        armTimer = setTimeout(function () {
          armed = false; el.leaveBtn.classList.remove('is-armed'); lbl(el.leaveBtn, 'امسح الروم');
        }, 3500);
        return;
      }
      clearTimeout(armTimer); armed = false;
      el.leaveBtn.classList.remove('is-armed');
      lbl(el.leaveBtn, 'امسح الروم');
      leaveRoom(r.code);
      toast('الروم اتمسح');
    });

    if (el.vmClearBtn) el.vmClearBtn.addEventListener('click', function () {
      var r = active(); if (!r) return;
      if (r.vmPlaying) { try { r.vmPlaying.pause(); } catch (e) {} }
      r.vmIn = {};
      el.vmLine.hidden = true; el.vmLine.innerHTML = '';
      el.vmClearBtn.hidden = true;
    });
    el.codeChip.addEventListener('click', function () {
      var r = active(); if (!r) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(r.code).then(function () { toast('الكود اتنسخ — ' + r.code, 2600); }, function () { toast('الكود: ' + r.code, 4000); });
      } else toast('الكود: ' + r.code, 4000);
    });
    if (el.joinHereBtn) el.joinHereBtn.addEventListener('click', function () {
      var r = active(); if (!r) return;
      if (r.talker === r.myId) releaseTalk();
      backHome();
      setTimeout(function () {
        try { el.codeInput.value = ''; el.codeInput.focus(); } catch (e) {}
        try { el.gate.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
        if (el.homeMsg) el.homeMsg.textContent = 'اكتب الكود اللي وصلك وادخل بيه.';
      }, 260);
    });
    el.shareBtn.addEventListener('click', function () {
      var r = active(); if (!r) return;
      var url = shareUrl(r.code);
      if (navigator.share) navigator.share({ title: 'هل تسمعني', text: 'ادخل الغرفة بالكود ' + r.code, url: url }).catch(function () {});
      else toast('ابعت اللينك: ' + url, 5000);
    });
    scanWire();
    initOrb();
    window.addEventListener('orientationchange', function () {
      setTimeout(function () { baseH = window.innerHeight; initOrb(); }, 250);
    });
    el.notifyBtn.addEventListener('click', askNotify);
    el.vmBtn.addEventListener('click', toggleRec);

    var ptt = el.ptt;
    ptt.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      requestTalk();
      if (!hintSeen('talk')) { hintDone('talk'); hint('سيب صباعك تخرج من الكلام · اسحب بصباعك تخرج من الروم', 5000); }
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
      ptt.addEventListener(ev, function (e) { if (e) e.preventDefault(); releaseTalk(); });
    });
    ptt.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    window.addEventListener('blur', releaseTalk);

    window.addEventListener('beforeunload', function () {
      S.rooms.forEach(function (r) { try { if (r.hostConn && r.hostConn.open) r.hostConn.send({ t: 'bye', id: r.myId }); } catch (e) {} });
    });

    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault(); S.deferredInstall = e; el.installBtn.hidden = false;
    });
    el.installBtn.addEventListener('click', function () {
      if (S.deferredInstall) { S.deferredInstall.prompt(); S.deferredInstall = null; el.installBtn.hidden = true; }
    });

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      requestWakeLock();
      var r = active();
      if (r) {
        r.members.forEach(function (m) { if (m.el && m.el.paused) m.el.play().catch(function () {}); });
        if (!r.isDir && (!r.hostConn || !r.hostConn.open)) connectToHost(r);
      }
      if (S.keepAlive && S.keepAlive.paused) S.keepAlive.play().catch(function () {});
    });

    try {
      var q = new URLSearchParams(location.search).get('r');
      if (q) { var c = cleanCode(q); if (c.length === CODE_LEN) { el.codeInput.value = c; el.homeMsg.textContent = 'الكود متسجل — دوس «ادخل بالكود».'; } }
    } catch (e) {}
  }

  function init() {
    if (el.dial) { el.dial.classList.remove('is-on'); el.dial.style.display = 'none'; }
    if (el.codeInput) {
      ['input', 'change', 'keyup'].forEach(function (ev) { el.codeInput.addEventListener(ev, gateLen); });
      gateLen();
    }
    cacheEls();
    bind();
    try { S.myName = localStorage.getItem('hts_name') || ''; if (S.myName) el.nameInput.value = S.myName; } catch (e) {}
    loadRooms();
    renderHome();
    if ('Notification' in window && Notification.permission === 'granted') S.notifyOn = true;
    document.addEventListener('visibilitychange', function () {
      try {
        if (document.hidden) return;
        var r = active();
        if (!r) return;
        if (window.RELAY && window.RELAY.state && window.RELAY.state.ctx && window.RELAY.state.ctx.state === 'suspended') window.RELAY.state.ctx.resume().catch(function () {});
        if (r.relayMode && window.RELAY && (!window.RELAY.state.ws || window.RELAY.state.ws.readyState > 1)) { try { window.RELAY.stop(); } catch (e) {} r.relayMode = false; startRelay(r); }
        render();
      } catch (e) {}
    });
    // فتح التطبيق = انت داخل روم بكود جاهز، من غير أي كتابة
    setTimeout(function () {
      try {
        if (S.mode === 'room' || !S.myName) return;
        var q = '';
        try { q = cleanCode(new URLSearchParams(location.search).get('r') || ''); } catch (e) {}
        if (q && q.length === CODE_LEN) {               // لينك دعوة: بيدخل لوحده
          var inv = S.rooms.get(q);
          if (inv && (inv.mine || inv.role === 'host')) { enterRoom(q, inv.name, true, true); return; }
          enterRoom(q, '', false, true);
          return;
        }
        var last = null;
        S.rooms.forEach(function (r) { if (r.mine || r.role === 'host') last = r; });
        if (last) enterRoom(last.code, last.name, true, true);
        else if (navigator.onLine === false) { if (el.homeMsg) el.homeMsg.textContent = 'مفيش نت — افتح الشبكة وجرب تاني.'; }
        else createRoom();
      } catch (e) {}
    }, 1500);
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  function dismissSplash() {
    var sp = document.getElementById('splash');
    if (!sp) return;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var kill = function () { if (sp.parentNode) sp.parentNode.removeChild(sp); };
    if (reduce) { kill(); return; }
    setTimeout(function () {
      sp.classList.add('is-out');
      setTimeout(kill, 600);
    }, 620);
  }
  if (document.readyState === 'complete') dismissSplash();
  else window.addEventListener('load', dismissSplash);


  /* ---------- مسح الراديو: تلف بصباعك على العالم تلقط نطاق ---------- */
  var SCAN = { on: false, armed: false, x0: 0, band: 0, ctx: null, master: null, filt: null, osc: null, noise: null, off: null };
  var BANDS = [
    { f: 74.0,  q: 1.1,  tone: 0,   cut: 320 },
    { f: 86.5,  q: 1.8,  tone: 92,  cut: 520 },
    { f: 99.2,  q: 2.8,  tone: 146, cut: 760 },
    { f: 108.7, q: 3.8,  tone: 196, cut: 1050 },
    { f: 118.4, q: 5.2,  tone: 261, cut: 1400 },
    { f: 127.9, q: 7.0,  tone: 329, cut: 1850 },
    { f: 139.3, q: 9.5,  tone: 392, cut: 2400 },
    { f: 148.8, q: 12.0, tone: 523, cut: 3100 }
  ];
  var AR = ['٠','١','٢','٣','٤','٥','٦','٧','٨','٩'];
  function arNum(n) { return String(n).replace(/[0-9]/g, function (d) { return AR[+d]; }); }
  function arFreq(f) {
    var w = Math.floor(f), d = Math.round((f - w) * 10);
    return arNum(w) + '٫' + arNum(d);
  }
  function scanAudio() {
    if (SCAN.ctx) return;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    var ctx = new AC();
    var master = ctx.createGain(); master.gain.value = 0; master.connect(ctx.destination);
    var filt = ctx.createBiquadFilter(); filt.type = 'bandpass'; filt.frequency.value = 320; filt.Q.value = 1.1;
    filt.connect(master);
    var len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), ch = buf.getChannelData(0);
    for (var i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * 0.5;
    var noise = ctx.createBufferSource(); noise.buffer = buf; noise.loop = true; noise.connect(filt); noise.start();
    var osc = ctx.createOscillator(); osc.type = 'sine'; osc.frequency.value = 92;
    var og = ctx.createGain(); og.gain.value = 0.22; osc.connect(og); og.connect(master); osc.start();
    SCAN.ctx = ctx; SCAN.master = master; SCAN.filt = filt; SCAN.osc = osc;
  }
  function scanApply(b) {
    b = Math.max(0, Math.min(BANDS.length - 1, b));
    SCAN.band = b;
    var B = BANDS[b];
    if (el.dialFreq) el.dialFreq.textContent = arFreq(B.f);
    if (SCAN.filt) {
      var now = SCAN.ctx.currentTime;
      SCAN.filt.frequency.setTargetAtTime(B.cut, now, 0.06);
      SCAN.filt.Q.setTargetAtTime(B.q, now, 0.06);
      SCAN.osc.frequency.setTargetAtTime(B.tone || 60, now, 0.08);
    }
    if (window.WORLD) window.WORLD.band = b / (BANDS.length - 1);
    var rr = active();
    if (SCAN.room && rr) lockBand(rr, b / (BANDS.length - 1));
  }
  // ---------- الحضور: كل واحد واقف على نطاق، والموجة بتلقطه ----------
  function bandOf(id) {
    var h = 0;
    for (var i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
    return (Math.abs(h) % 1000) / 1000;
  }
  function renderBands(r) {
    if (!el.bandTrack || !r) return;
    var want = [];
    r.members.forEach(function (m, id) { want.push({ id: id, name: memberName(r, id), pos: bandOf(id), me: false }); });
    want.push({ id: r.myId, name: S.myName || 'انت', pos: bandOf(r.myId), me: true });
    var key = want.map(function (x) { return x.id; }).join(',');
    if (r._bandKey !== key) {
      r._bandKey = key;
      el.bandTrack.innerHTML = '';
      r._dots = {};
      want.forEach(function (x) {
        var d = document.createElement('i');
        d.className = 'band-dot' + (x.me ? ' is-me' : '');
        d.style.left = (x.pos * 100).toFixed(1) + '%';
        el.bandTrack.appendChild(d);
        r._dots[x.id] = d;
      });
      r._bandList = want;
    }
  }
  function lockBand(r, pos) {
    if (!r || !r._bandList) return null;
    var best = null, bd = 0.075;
    r._bandList.forEach(function (x) {
      var d = Math.abs(x.pos - pos);
      if (d < bd) { bd = d; best = x; }
    });
    r._bandList.forEach(function (x) {
      var d = r._dots[x.id]; if (!d) return;
      d.classList.toggle('is-near', !!best && best.id === x.id);
    });
    if (best && r.lockedId !== best.id) {
      r.lockedId = best.id;
      if (el.bandName) { el.bandName.textContent = best.me ? 'ده نطاقك' : best.name + ' هنا'; el.bandName.classList.add('show'); }
      lockBlip(best.me);
    }
    if (!best && r.lockedId) {
      r.lockedId = null;
      if (el.bandName) el.bandName.classList.remove('show');
    }
    return best;
  }
  // نبضة: جسم واطي + توافقي سريع الزوال، عشان تتسمع على سماعة موبايل مش تتخيّل
  function pulse(me, ctx) {
    ctx = ctx || SCAN.ctx; if (!ctx) return null;
    try {
      var t = ctx.currentTime;
      var body = ctx.createOscillator(), bodyG = ctx.createGain();
      body.type = 'sine';
      body.frequency.setValueAtTime(me ? 210 : 196, t);
      body.frequency.exponentialRampToValueAtTime(me ? 148 : 138, t + 0.07);
      bodyG.gain.setValueAtTime(0.0001, t);
      bodyG.gain.exponentialRampToValueAtTime(0.160, t + 0.010);
      bodyG.gain.exponentialRampToValueAtTime(0.0004, t + 0.15);

      var harm = ctx.createOscillator(), harmG = ctx.createGain();
      harm.type = 'sine';
      harm.frequency.setValueAtTime(me ? 420 : 392, t);
      harm.frequency.exponentialRampToValueAtTime(me ? 296 : 276, t + 0.05);
      harmG.gain.setValueAtTime(0.0001, t);
      harmG.gain.exponentialRampToValueAtTime(0.070, t + 0.008);
      harmG.gain.exponentialRampToValueAtTime(0.0003, t + 0.075);

      var hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 120; hp.Q.value = 0.7;
      var lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900; lp.Q.value = 0.6;
      body.connect(bodyG); harm.connect(harmG);
      bodyG.connect(hp); harmG.connect(hp); hp.connect(lp); lp.connect(ctx.destination);
      body.start(t); body.stop(t + 0.20);
      harm.start(t); harm.stop(t + 0.12);
      try { if (navigator.vibrate) navigator.vibrate(14); } catch (e) {}
      return { f0: me ? 210 : 196, f1: me ? 148 : 138, h0: me ? 420 : 392, peak: 0.23, dur: 0.15 };
    } catch (e) { return null; }
  }
  function lockBlip(me) { pulse(me); }

  // ---------- إيصال: سمعك ولا مسمعكش ----------
  function showReceipt(text, miss) {
    if (!el.receipt) return;
    el.receipt.textContent = text;
    el.receipt.classList.toggle('miss', !!miss);
    el.receipt.classList.add('show');
    clearTimeout(showReceipt._t);
    showReceipt._t = setTimeout(function () { el.receipt.classList.remove('show'); }, 2800);
  }
  function markHeard(r) {
    if (!r) return;
    r.heardAt = nowMs();
    if (S.active === r.code) showReceipt('سمعك', false);
  }
  function sendHeard(r, forId) {
    if (!r) return;
    if (r.relayMode) { try { window.RELAY.heard(); } catch (e) {} return; }
    var msg = { t: 'heard', for: forId, from: r.myId };
    if (r.isDir) { relayHeard(r, msg); }
    else if (r.hostConn && r.hostConn.open) { try { r.hostConn.send(msg); } catch (e) {} }
  }
  function sendKnock(r, toId) {
    if (!r || !toId || toId === r.myId) return;
    var msg = { t: 'knock', from: r.myId, name: S.myName || 'حد', to: toId };
    if (r.relayMode) { try { window.RELAY.knock(msg); } catch (e) {} }
    else if (r.isDir) { r.members.forEach(function (m) { if (m.conn && m.conn.open) { try { m.conn.send(msg); } catch (e) {} } }); }
    else if (r.hostConn && r.hostConn.open) { try { r.hostConn.send(msg); } catch (e) {} }
    r.knockedAt = nowMs();
    showReceipt('دقّيت على ' + memberName(r, toId), false);
  }
  function onKnock(r, d) {
    if (d.to && d.to !== r.myId) return;
    r.knockFrom = d.from; r.knockAt = nowMs();
    showReceipt((d.name || 'حد') + ' دقّ', false);
    pulse(false);
    render();
  }
  function relayHeard(r, msg) {
    r.members.forEach(function (m) {
      var c = m.conn; if (c && c.open) { try { c.send(msg); } catch (e) {} }
    });
  }

  function scanStart(e) {
    if (SCAN.ctx && SCAN.ctx.state === 'suspended') SCAN.ctx.resume();
    SCAN.on = true; SCAN.armed = false; SCAN.x0 = e.clientX;
    if (el.dial) {
      if (S.active) { el.dial.style.display = ''; el.dial.classList.add('is-on'); }
      else { el.dial.classList.remove('is-on'); el.dial.style.display = 'none'; }   // التردد جوه الروم بس
    }
    if (SCAN.master) SCAN.master.gain.setTargetAtTime(0.16, SCAN.ctx.currentTime, 0.05);
    scanApply(SCAN.band);
  }
  function scanMove(e) {
    if (!SCAN.on) {
      if (Math.abs(e.clientX - SCAN.x0) < 10) return;
      SCAN.armed = true;
      scanAudio();                       // الصوت بيتجهز وقت السحب بس، مش مع أول لمسة
      if (SCAN.master) SCAN.master.gain.setTargetAtTime(0.16, SCAN.ctx.currentTime, 0.05);
    }
    var w = Math.max(240, window.innerWidth);
    var step = (e.clientX - SCAN.x0) / (w * 0.62);
    scanApply(Math.round(SCAN.band + step * 4));
  }
  function scanEnd() {
    if (!SCAN.on) return;
    SCAN.on = false;
    var wasRoom = SCAN.room, dragged = SCAN.armed;
    SCAN.room = false;
    var rr = active();
    if (wasRoom && rr && rr.lockedId && !dragged) { sendKnock(rr, rr.lockedId); }   // دقة على النطاق
    if (rr) { rr.lockedId = null; if (el.bandName) el.bandName.classList.remove('show');
      if (rr._bandList) rr._bandList.forEach(function (x) { var d = rr._dots && rr._dots[x.id]; if (d) d.classList.remove('is-near'); }); }
    if (SCAN.master) SCAN.master.gain.setTargetAtTime(0.02, SCAN.ctx.currentTime, 0.25);
    clearTimeout(SCAN.off);
    SCAN.off = setTimeout(function () {
      if (el.dial) { el.dial.classList.remove('is-on'); if (!S.active) el.dial.style.display = 'none'; }
      if (SCAN.master) SCAN.master.gain.setTargetAtTime(0, SCAN.ctx.currentTime, 0.2);
    }, 1400);
  }
  function scanWire() {
    var room = el.screenRoom;
    if (room) {
      room.addEventListener('pointerdown', function (e) {
        if (S.mode !== 'room') return;
        var t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'BUTTON' || t.closest('button, a, input, label'))) return;
        SCAN.room = true;
        var tr = document.getElementById('band-track');
        if (tr) {
          var bb = tr.getBoundingClientRect();
          var pos = Math.max(0, Math.min(1, (e.clientX - bb.left) / (bb.width || 1)));
          SCAN.band = Math.round(pos * (BANDS.length - 1));   // الموجة تحت الصباع على طول
        }
        scanStart(e);
      }, { passive: true });
    }
    var home = el.screenHome;
    if (!home) return;
    home.addEventListener('pointerdown', function (e) {
      if (S.mode === 'room') return;
      var t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'BUTTON' || t.closest('button, a, input, label, .brand-mark'))) return;
      scanStart(e);
    }, { passive: true });
    window.addEventListener('pointermove', function (e) { if (SCAN.on) scanMove(e); }, { passive: true });
    window.addEventListener('pointerup', scanEnd, { passive: true });
    window.addEventListener('pointercancel', scanEnd, { passive: true });
  }

  window.__hts = {
    getPcs: function () { var r = active(); var out = []; if (r) r.members.forEach(function (m) { if (m.call && m.call.peerConnection) out.push(m.call.peerConnection); }); return out; },
    S: S, active: active, pulse: pulse, bandOf: bandOf, lockBand: lockBand, renderBands: renderBands, enterRoom: enterRoom, leaveRoom: leaveRoom, switchRoom: switchRoom,
    createRoom: createRoom, joinRoom: joinRoom, requestTalk: requestTalk, releaseTalk: releaseTalk,
    toggleRec: toggleRec, tuneOpus: tuneOpus, render: render, renderHome: renderHome
  };
})();
