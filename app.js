/* © 2026 أحمد قمر — كل الحقوق محفوظة. ممنوع النسخ أو التعديل أو إعادة التوزيع من غير إذن مكتوب. الترخيص التجاري: qamarartwork@gmail.com */
'use strict';
/* «هل تسمعني» — خط صوت push-to-talk بين تليفونات.
   الصوت: WebRTC مباشر بين التليفونات. السيجنالنج: PeerJS العام المجاني.
   التليفون ممكن يكون في أكتر من غرفة، كل غرفة بكود، والكلام في الغرفة المفتوحة بس. */
(function () {

  var ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  var ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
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
    ['screen-home', 'screen-room', 'name-input', 'create-btn', 'join-btn', 'code-input',
     'home-msg', 'install-btn', 'code-value', 'code-chip', 'share-btn', 'leave-btn',
     'room-status', 'members', 'ptt', 'ptt-label', 'talker-line', 'talker-name',
     'quality', 'budget', 'toast', 'notify-btn', 'vm-btn', 'vm-line', 'vm-time',
     'rooms-list', 'rooms-empty', 'back-btn', 'room-title', 'line-wrap', 'line-nodes', 'line-track', 'line-caption', 'vm-clear-btn', 'waves', 'dial-ch', 'dial-state', 'static-btn'].forEach(function (k) {
      el[k.replace(/-(\w)/g, function (m, c) { return c.toUpperCase(); })] = $(k);
    });
  }

  function randCode(n) {
    var out = '', buf = new Uint8Array(n);
    (window.crypto || window.msCrypto).getRandomValues(buf);
    for (var i = 0; i < n; i++) out += ALPHABET[buf[i] % ALPHABET.length];
    return out;
  }
  function cleanCode(v) {
    return String(v || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[01OI]/g, '').slice(0, 4);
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
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.reject(new Error('browser'));
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, sampleRate: 48000, latency: 0.01 },
      video: false
    }).then(function (stream) {
      S.localStream = stream;
      stream.getAudioTracks().forEach(function (t) { t.enabled = true; });
      return stream;
    });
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
  function beep(freq, dur, gain) {
    try {
      var ctx = audioCtx(); if (!ctx) return;
      var t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain || 0.12, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + (dur || 0.09));
      o.connect(g); g.connect(ctx.destination);
      o.start(t); o.stop(t + (dur || 0.09) + 0.02);
    } catch (e) {}
  }
  function beepIncoming() { if (nowMs() - S.lastBeep < 700) return; S.lastBeep = nowMs(); beep(880, 0.09, 0.10); setTimeout(function () { beep(1180, 0.07, 0.07); }, 90); }
  function beepFree() { beep(660, 0.07, 0.06); }
  function beepBusy() { beep(240, 0.12, 0.09); }

  // ---------- ستاتيك اللاسلكي (محلي، صفر نت) ----------
  var STATIC = { src: null, gain: null, on: false };
  function staticStart() {
    if (STATIC.src) return;
    var ctx = audioCtx(); if (!ctx) return;
    var len = Math.floor(ctx.sampleRate * 2), buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * 0.45;
    var src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    var f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2400; f.Q.value = 0.7;
    var g = ctx.createGain(); g.gain.value = 0.0;
    src.connect(f); f.connect(g); g.connect(ctx.destination); src.start();
    STATIC.src = src; STATIC.gain = g; STATIC.on = true;
    staticLevel(0.011);
  }
  function staticLevel(v) {
    if (!STATIC.gain) return;
    try { STATIC.gain.gain.setTargetAtTime(v, audioCtx().currentTime, 0.06); } catch (e) {}
  }
  function staticStop() {
    if (STATIC.src) { try { STATIC.src.stop(); } catch (e) {} }
    STATIC.src = null; STATIC.gain = null; STATIC.on = false;
  }
  function toggleStatic() {
    if (STATIC.on) { staticStop(); toast('الستاتيك اتقفل'); }
    else { staticStart(); toast('ستاتيك — زي اللاسلكي'); }
    if (el.staticBtn) el.staticBtn.textContent = STATIC.on ? 'ستاتيك ✓' : 'ستاتيك';
  }
  var OVER = 0;
  function flashOver() {
    OVER = nowMs();
    if (el.dialState) el.dialState.textContent = 'أوفر';
  }

  // ---------- إشعارات ----------
  function askNotify() {
    if (!('Notification' in window)) { toast('المتصفح ده مش بيعرف ينبّه'); return; }
    Notification.requestPermission().then(function (p) {
      S.notifyOn = p === 'granted';
      el.notifyBtn.textContent = S.notifyOn ? 'هنبّهك ✓' : 'نبّهني';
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

  // ---------- غرفة ----------
  function newRoom(code, name) {
    return {
      code: code, name: name || '', myId: 'htsm' + randCode(8),
      role: 'guest', peer: null, isDir: false, hostConn: null, hostRetry: 0, hostTimer: null, connectTimer: null,
      members: new Map(), talker: null, talkHintAt: 0, rec: null, recChunks: [], recStart: 0,
      vmQueue: [], vmIn: {}, vmPlaying: null, unread: 0,
      statsTimer: null, lastBytes: null, budget: 0, level: 0
    };
  }

  function enterRoom(code, name, asHost) {
    code = cleanCode(code);
    if (code.length !== 4) { el.homeMsg.textContent = 'الكود ٤ حروف — راجعه تاني.'; return; }
    var existing = S.rooms.get(code);
    if (!existing) {
      var r = newRoom(code, name);
      r.role = asHost ? 'host' : 'guest';
      r.myId = asHost ? ('hts' + code + 'h') : ('hts' + code + randCode(5));
      S.rooms.set(code, r);
      saveRooms();
      startRoomPeer(r);
      startStats(r);
    } else if (!existing.peer) {          // غرفة محفوظة من مرة فاتت: نوصّلها دلوقتي
      existing.role = asHost ? 'host' : 'guest';
      existing.myId = asHost ? ('hts' + code + 'h') : ('hts' + code + randCode(5));
      startRoomPeer(existing);
      startStats(existing);
    }
    S.active = code;
    openRoomScreen();
  }

  function leaveRoom(code) {
    var r = S.rooms.get(code); if (!r) return;
    try { if (r.hostConn && r.hostConn.open) r.hostConn.send({ t: 'bye', id: r.myId }); } catch (e) {}
    r.members.forEach(function (m, id) { dropMember(r, id); });
    clearTimeout(r.hostTimer);
    clearTimeout(r.connectTimer);
    stopStats(r);
    destroyPeer(r);
    S.rooms.delete(code);
    saveRooms();
    if (S.active === code) {
      S.active = null;
      if (!S.rooms.size) { staticStop(); if (el.staticBtn) el.staticBtn.textContent = 'ستاتيك'; }
      var next = Array.from(S.rooms.keys())[0];
      if (next) { S.active = next; openRoomScreen(); }
      else { backHome(); }
    }
    renderHome();
  }

  function switchRoom(code) {
    if (!S.rooms.has(code)) return;
    S.active = code;
    var r = S.rooms.get(code);
    r.unread = 0;
    openRoomScreen();
  }

  function saveRooms() {
    try {
      var list = [];
      S.rooms.forEach(function (r) { list.push({ code: r.code, name: r.name }); });
      localStorage.setItem(ROOMS_KEY, JSON.stringify(list));
    } catch (e) {}
  }
  function loadRooms() {
    try {
      var list = JSON.parse(localStorage.getItem(ROOMS_KEY) || '[]');
      list.forEach(function (item) {
        if (!item || !item.code) return;
        var r = newRoom(cleanCode(item.code), item.name);
        if (r.code.length !== 4) return;
        S.rooms.set(r.code, r);
      });
    } catch (e) {}
  }

  // ---------- بيّر الغرفة ----------
  function startRoomPeer(r) {
    destroyPeer(r);
    r.peer = new Peer(r.myId, { config: { iceServers: ICE }, debug: 1 });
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
        var fresh = randCode(4);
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
      try { conn.send({ t: 'hi', name: S.myName }); } catch (e) {}
      render();
    });
    conn.on('data', function (d) { onData(r, d, conn, isHostSide); });
    conn.on('close', function () {
      if (isHostSide) {
        if (r.members.has(conn.peer)) { r.members.delete(conn.peer); broadcastRoster(r); render(); }
      } else if (conn === r.hostConn) {
        r.hostConn = null;
        if (S.rooms.has(r.code) && !S.leaving) scheduleHostRetry(r);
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
      attachAudio(r, id, stream);
      tuneSender(call);
      setTimeout(function () { tuneSender(call); }, 1500);
      muteOut(r, id);                       // مش بنبعت غير وقت الكلام
    });
    call.on('close', function () { onCallClosed(r, id); });
    call.on('error', function () { onCallClosed(r, id); });
    if (call.peerConnection) {
      call.peerConnection.addEventListener('connectionstatechange', function () {
        if (call.peerConnection.connectionState === 'failed') onCallClosed(r, id);
        render();
      });
    }
  }
  function onIncomingCall(r, call) {
    addMember(r, call.peer, (call.metadata && call.metadata.name) || 'تليفون');
    try { call.answer(S.localStream, { sdpTransform: tuneOpus }); } catch (e) {}
    wireCall(r, call, call.peer);
  }
  function onCallClosed(r, id) {
    var m = r.members.get(id); if (!m) return;
    m.call = null; m.calling = false; m.sender = null;
    if (m.el) { try { m.el.srcObject = null; } catch (e) {} }
    if (r.members.has(id) && !S.leaving) {
      clearTimeout(m.timer);
      m.timer = setTimeout(function () { if (r.members.has(id) && !r.members.get(id).call) { r.members.get(id).calling = true; makeCall(r, id); } }, 1500);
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
    var r = active(); if (!r) return;
    if (r.rec) return;
    if (r.talker && r.talker !== r.myId) { beepBusy(); return; }
    r.talker = r.myId; r.talkHintAt = nowMs();
    beep(1040, 0.05, 0.07);
    micOn(r, true);
    sendTalk(r, true);
    render();
  }
  function releaseTalk() {
    var r = active(); if (!r) return;
    if (r.talker !== r.myId) return;
    r.talker = null;
    micOn(r, false);
    sendTalk(r, false);
    flashOver();
    render();
  }
  function micOn(r, on) {
    var t = micTrack();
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
      r.talker = id; r.talkHintAt = nowMs();
      if (S.active === r.code) micOn(r, false);
      if (S.active !== r.code) { r.unread++; renderHome(); }
      beepIncoming();
      notify(memberName(r, id) + ' بيتكلم', 'في غرفة ' + r.code, 'hts-' + r.code);
      render();
    } else if (r.talker === id) {
      r.talker = null;
      render();
      if (S.active === r.code) beepFree();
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
          if (S.active === r.code && el.lineWrap) el.lineWrap.classList.toggle('is-weak', !!r.weak);
        }
      }
      if (!r.talker) {
        var loudest = null, best = TALK_LEVEL;
        Object.keys(levels).forEach(function (id) { if (levels[id] > best) { best = levels[id]; loudest = id; } });
        if (loudest) { onRemoteTalk(r, loudest, true); }
      } else if (r.talker !== r.myId && (nowMs() - r.talkHintAt > 2000)) {
        if ((levels[r.talker] || 0) < TALK_LEVEL * 0.5) { r.talker = null; render(); }
      }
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
    if (r.talker && r.talker !== r.myId) { beepBusy(); toast('لحظة — حد على الهوا دلوقتي'); return; }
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
    el.vmBtn.textContent = 'سيب';
    tickRec(r);
  }
  function stopRec(r) { if (!r.rec) return; try { r.rec.stop(); } catch (e) {} }
  function onRecStop(r) {
    var ms = nowMs() - r.recStart;
    var chunks = r.recChunks || [];
    r.rec = null; r.recChunks = [];
    micOn(r, false);
    el.vmBtn.classList.remove('is-rec');
    el.vmBtn.textContent = 'رسالة';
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
      beep(520, 0.08, 0.09);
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
      sub.textContent = (r.members.size ? n + ' متصلين' : 'مستنية حد') + (talking ? ' · ' + talking : '');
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
    var nodes = el.lineNodes;
    if (nodes) {
      nodes.innerHTML = '';
      var n = people.length;
      var PALETTE = ['#2bffb0', '#7bd6ff', '#ffd166', '#ff9ecd', '#b7a6ff', '#9dff8f'];
      people.forEach(function (p, i) {
        var pct = n === 1 ? 50 : 92 - (84 * i / (n - 1));   // أنا على اليمين
        var d = document.createElement('span');
        d.className = 'node' + (p.me ? ' me' : '') + (p.on ? ' on' : '') + (r.talker === p.id ? ' talking' : '');
        d.style.left = pct + '%';
        var initial = (p.name || '؟').trim().charAt(0) || '؟';
        if (p.me) initial = (S.myName || 'أ').trim().charAt(0) || 'أ';
        var col = PALETTE[i % PALETTE.length];
        d.style.color = col;
        if (p.me) d.style.background = 'rgba(43,255,176,.16)';
        d.textContent = initial;
        var nm = document.createElement('span');
        nm.className = 'node-name';
        nm.textContent = p.me ? 'انت' : p.name;
        d.appendChild(nm);
        nodes.appendChild(d);
      });
    }
    el.members.innerHTML = '';
    people.forEach(function (p) {
      var li = document.createElement('li');
      li.className = 'sr-only';
      li.textContent = p.name + (r.talker === p.id ? ' بيتكلم' : '');
      el.members.appendChild(li);
    });
    if (el.lineWrap) {
      // النبضة بتطلع من اللي بيتكلم
      var talkIdx = 0;
      people.forEach(function (p, i) { if (p.id === r.talker) talkIdx = i; });
      var nAll = people.length;
      var fromPct = nAll === 1 ? 50 : 92 - (84 * talkIdx / (nAll - 1));
      el.lineWrap.style.setProperty('--from', fromPct + '%');
      el.lineWrap.style.setProperty('--to', (100 - fromPct) + '%');
      el.lineWrap.classList.toggle('is-empty', r.members.size === 0);
      el.lineWrap.classList.toggle('is-live', r.members.size > 0 && !r.talker);
      el.lineWrap.classList.toggle('is-talking', !!r.talker);
      el.lineWrap.classList.toggle('is-weak', !!(r.weak));
      if (el.lineCaption) {
        el.lineCaption.textContent = r.members.size === 0
          ? (r.role === 'host' ? 'الخط فاضي. ابعت الكود.' : 'بنوصل…')
          : '';
      }
    }
    var other = r.talker && r.talker !== r.myId;
    el.ptt.classList.toggle('is-locked', !!other);
    el.ptt.classList.toggle('is-talking', r.talker === r.myId);
    el.pttLabel.textContent = other ? 'استنى' : (r.talker === r.myId ? 'على الهوا' : 'اتكلم');
    if (el.dialCh) el.dialCh.textContent = 'CH ' + r.code;
    if (el.dialState) {
      var st = 'ستاتيك';
      if (r.talker) st = 'على الهوا';
      else if (r.members.size === 0) st = 'فاضي';
      else if (nowMs() - OVER < 1100) st = 'أوفر';
      el.dialState.textContent = st;
    }
    if (STATIC.on) staticLevel(r.talker ? 0 : 0.011);
    if (el.waves && !el.waves.childElementCount) {
      for (var wi = 0; wi < 21; wi++) el.waves.appendChild(document.createElement('span'));
    }
    var stageEl = el.ptt && el.ptt.parentNode;
    if (stageEl) stageEl.classList.toggle('is-talking', !!r.talker);
    el.talkerLine.hidden = !other;
    if (other) el.talkerName.textContent = memberName(r, r.talker);
    var n = r.members.size + 1;
    status(r.members.size === 0 ? (r.isDir ? 'الخط فاضي — ابعت الكود' : 'بنوصل…') : n + ' على الخط');
    el.notifyBtn.textContent = S.notifyOn ? 'هنبّهك ✓' : 'نبّهني';
  }

  function openRoomScreen() {
    S.mode = 'room';
    el.screenHome.classList.remove('is-active');
    el.screenRoom.classList.add('is-active');
    var r = active();
    if (r) {
      setRoomAudio(r, true);
      S.rooms.forEach(function (x) { if (x !== r) setRoomAudio(x, false); });
      setupMediaSession(r);
      startKeepAlive();
      requestWakeLock();
      el.vmLine.hidden = true;
      el.vmLine.innerHTML = '';
      if (el.vmClearBtn) el.vmClearBtn.hidden = true;
      render();
    }
  }
  function backHome() {
    S.mode = 'home';
    el.screenRoom.classList.remove('is-active');
    el.screenHome.classList.add('is-active');
    renderHome();
  }

  // ---------- الدخول ----------
  function readName() {
    var v = (el.nameInput.value || '').trim().slice(0, 14);
    if (v) { S.myName = v; try { localStorage.setItem('hts_name', v); } catch (e) {} }
    return S.myName || 'تليفون ' + randCode(2);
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
  function createRoom() {
    readName();
    getMic().then(function () {
      var code = randCode(4);
      enterRoom(code, '', true);
      startKeepAlive();
      var r = active();
      if (r) { toast('الروم فتح. الكود ' + code, 4000); }
    }).catch(micError);
  }
  function joinRoom() {
    var code = cleanCode(el.codeInput.value);
    if (code.length !== 4) { el.homeMsg.textContent = 'الكود ٤ حروف — راجعه تاني.'; return; }
    readName();
    getMic().then(function () { enterRoom(code); }).catch(micError);
  }

  function shareUrl(code) {
    return location.origin + location.pathname + '?r=' + code;
  }

  function bind() {
    el.createBtn.addEventListener('click', createRoom);
    el.joinBtn.addEventListener('click', joinRoom);
    el.codeInput.addEventListener('input', function () {
      el.codeInput.value = cleanCode(el.codeInput.value);
      el.homeMsg.textContent = '';
    });
    el.codeInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') joinRoom(); });
    el.backBtn.addEventListener('click', backHome);
    var armed = false, armTimer = null;
    el.leaveBtn.addEventListener('click', function () {
      var r = active(); if (!r) return;
      if (!armed) {
        armed = true;
        el.leaveBtn.classList.add('is-armed');
        el.leaveBtn.textContent = 'متأكد؟';
        clearTimeout(armTimer);
        armTimer = setTimeout(function () {
          armed = false; el.leaveBtn.classList.remove('is-armed'); el.leaveBtn.textContent = 'امسح';
        }, 3500);
        return;
      }
      clearTimeout(armTimer); armed = false;
      el.leaveBtn.classList.remove('is-armed');
      el.leaveBtn.textContent = 'امسح';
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
      var url = shareUrl(r.code);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () { toast('اللينك اتنسخ'); }, function () { toast('الكود: ' + r.code); });
      } else toast('الكود: ' + r.code);
    });
    el.shareBtn.addEventListener('click', function () {
      var r = active(); if (!r) return;
      var url = shareUrl(r.code);
      if (navigator.share) navigator.share({ title: 'هل تسمعني', text: 'ادخل الغرفة بالكود ' + r.code, url: url }).catch(function () {});
      else toast('ابعت اللينك: ' + url, 5000);
    });
    el.notifyBtn.addEventListener('click', askNotify);
    if (el.staticBtn) el.staticBtn.addEventListener('click', toggleStatic);
    el.vmBtn.addEventListener('click', toggleRec);

    var ptt = el.ptt;
    ptt.addEventListener('pointerdown', function (e) { e.preventDefault(); requestTalk(); });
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
      if (q) { var c = cleanCode(q); if (c.length === 4) { el.codeInput.value = c; el.homeMsg.textContent = 'الكود متسجل — دوس «ادخل بالكود».'; } }
    } catch (e) {}
  }

  function init() {
    cacheEls();
    bind();
    try { S.myName = localStorage.getItem('hts_name') || ''; if (S.myName) el.nameInput.value = S.myName; } catch (e) {}
    loadRooms();
    renderHome();
    if ('Notification' in window && Notification.permission === 'granted') S.notifyOn = true;
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.__hts = {
    S: S, active: active, enterRoom: enterRoom, leaveRoom: leaveRoom, switchRoom: switchRoom,
    createRoom: createRoom, joinRoom: joinRoom, requestTalk: requestTalk, releaseTalk: releaseTalk,
    toggleRec: toggleRec, tuneOpus: tuneOpus, render: render, renderHome: renderHome
  };
})();
