'use strict';
/* «هل تسمعني» — خط صوت push-to-talk بين تليفونات، WebRTC mesh مباشر.
   السيجنالنج: سيرفر PeerJS العام المجاني. الصوت: بين التليفونات نفسها. */
(function () {

  // ---------- إعدادات ----------
  var ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // من غير 0/O/1/I
  var ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  // Opus مضبوط للصوت البشري: FEC للمقاومة، DTX عشان السكوت مجاني، مونو، سقف بيتة منخفض
  var OPUS = 'maxaveragebitrate=24000;usedtx=1;useinbandfec=1;stereo=0;sprop-stereo=0;ptime=20;minptime=10';
  var MAX_BITRATE = 24000;
  var TALK_LEVEL = 0.012;      // عتبة الصوت اللي تعتبر الشخص بيتكلم
  var STATS_EVERY = 1000;      // قراءة إحصائيات محلية (مش نت)

  // ---------- حالة ----------
  var S = {
    mode: 'home', role: null, code: '', myId: '', myName: '',
    peer: null, hostConn: null, hostRetry: 0, hostTimer: null,
    localStream: null, micOn: false, talker: null, talkHintAt: 0,
    members: new Map(), statsTimer: null, lastBytes: null, budgetMBh: 0,
    leaving: false, wakeLock: null, deferredInstall: null
  };

  var $ = function (id) { return document.getElementById(id); };
  var el = {};

  function cacheEls() {
    ['screen-home', 'screen-room', 'name-input', 'create-btn', 'join-btn', 'code-input',
     'home-msg', 'install-btn', 'code-value', 'code-chip', 'share-btn', 'leave-btn',
     'room-status', 'members', 'ptt', 'ptt-label', 'talker-line', 'talker-name',
     'quality', 'budget', 'toast'].forEach(function (k) { el[k.replace(/-(\w)/g, function (m, c) { return c.toUpperCase(); })] = $(k); });
  }

  // ---------- أدوات ----------
  function randCode(n) {
    var out = '';
    var buf = new Uint8Array(n);
    (window.crypto || window.msCrypto).getRandomValues(buf);
    for (var i = 0; i < n; i++) out += ALPHABET[buf[i] % ALPHABET.length];
    return out;
  }
  function cleanCode(v) {
    return String(v || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[01OI]/g, '').slice(0, 4);
  }
  function toast(msg, ms) {
    el.toast.textContent = msg;
    el.toast.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.toast.hidden = true; }, ms || 2600);
  }
  function status(msg) { el.roomStatus.textContent = msg; }
  function fmtMB(b) { return (b / 1048576).toFixed(2); }
  function nowMs() { return Date.now(); }

  // ---------- المايك ----------
  function getMic() {
    if (S.localStream) return Promise.resolve(S.localStream);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(new Error('browser'));
    }
    return navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true, noiseSuppression: true, autoGainControl: true,
        channelCount: 1, sampleRate: 48000, latency: 0.01
      },
      video: false
    }).then(function (stream) {
      S.localStream = stream;
      stream.getAudioTracks().forEach(function (t) { t.enabled = false; });
      return stream;
    });
  }
  function setMic(on) {
    S.micOn = !!on;
    if (S.localStream) S.localStream.getAudioTracks().forEach(function (t) { t.enabled = !!on; });
    el.ptt.classList.toggle('is-talking', !!on);
    el.pttLabel.textContent = on ? 'بتتكلم…' : 'دوس واتكلم';
  }

  // ---------- Opus tuning ----------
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

  // ---------- PeerJS ----------
  function startPeer(id) {
    destroyPeer();
    S.peer = new Peer(id, { config: { iceServers: ICE }, debug: 1 });
    S.peer.on('open', onPeerOpen);
    S.peer.on('error', onPeerError);
    S.peer.on('disconnected', onPeerDisconnected);
    S.peer.on('call', onIncomingCall);
    if (S.role === 'host') {
      S.peer.on('connection', function (c) { setupConn(c, true); });
    }
  }
  function destroyPeer() {
    if (S.peer) { try { S.peer.destroy(); } catch (e) {} S.peer = null; }
  }
  function onPeerOpen() {
    if (S.role === 'host') {
      status('الغرفة جاهزة — ابعت الكود لأصحابك');
      broadcastRoster();
    } else {
      status('بندخل الغرفة…');
      connectToHost();
    }
  }
  function onPeerDisconnected() {
    if (S.leaving || !S.peer) return;
    setTimeout(function () {
      if (S.leaving || !S.peer) return;
      try { if (S.peer.disconnected && !S.peer.destroyed) S.peer.reconnect(); } catch (e) {}
    }, 1200);
  }
  function onPeerError(err) {
    var t = err && err.type;
    if (t === 'peer-unavailable') {
      if (S.role === 'guest') { status('مفيش غرفة بالكود ده. اتأكد من الكود تاني.'); scheduleHostRetry(); }
    } else if (t === 'unavailable-id') {
      if (S.role === 'host') { S.code = randCode(4); S.myId = 'hts' + S.code + 'h'; el.codeValue.textContent = S.code; startPeer(S.myId); }
      else { S.myId = 'hts' + S.code + randCode(5); startPeer(S.myId); }
    } else if (t === 'network' || t === 'server-error') {
      status('الشبكة وحشة… بنحاول تاني');
      onPeerDisconnected();
    } else if (t === 'browser-incompatible') {
      status('المتصفح ده مش بيدعم المكالمات.');
    }
  }

  // ---------- الاتصال بالسيرفر الداخلي (الدليل) ----------
  function connectToHost() {
    if (S.leaving || !S.peer || S.peer.destroyed) return;
    if (S.hostConn && S.hostConn.open) return;
    var c = S.peer.connect('hts' + S.code + 'h', { reliable: true, metadata: { name: S.myName } });
    setupConn(c, false);
  }
  function scheduleHostRetry() {
    if (S.role !== 'guest' || S.leaving) return;
    clearTimeout(S.hostTimer);
    var d = Math.min(15000, 800 * Math.pow(2, Math.min(S.hostRetry++, 4)));
    S.hostTimer = setTimeout(function () { if (!S.hostConn || !S.hostConn.open) connectToHost(); }, d);
  }

  function setupConn(conn, isHostSide) {
    conn.on('open', function () {
      if (isHostSide) return;            // الضيف هو اللي يعرّف نفسه
      S.hostConn = conn; S.hostRetry = 0;
      try { conn.send({ t: 'hi', name: S.myName }); } catch (e) {}
    });
    conn.on('data', function (d) { onData(d, conn, isHostSide); });
    conn.on('close', function () {
      if (isHostSide) {
        if (S.members.has(conn.peer)) { S.members.delete(conn.peer); broadcastRoster(); renderMembers(); }
      } else if (conn === S.hostConn) {
        S.hostConn = null;
        if (S.mode === 'room') { status('الاتصال بالسيرفر اتقطع… بندوّر عليه'); scheduleHostRetry(); }
      }
    });
    conn.on('error', function () {});
  }

  function onData(d, conn, isHostSide) {
    if (!d || !d.t) return;
    if (d.t === 'hi' && isHostSide) {
      var nm = addMember(conn.peer, d.name || 'تليفون');
      nm.conn = conn;
      broadcastRoster();
    } else if (d.t === 'roster' && !isHostSide) {
      reconcile(d.members || []);
    } else if (d.t === 'talk') {
      onRemoteTalk(d.id || conn.peer, !!d.on);
      if (isHostSide) relayTalk(d.id || conn.peer, !!d.on, conn);
    } else if (d.t === 'bye' && isHostSide) {
      S.members.delete(d.id || conn.peer); broadcastRoster(); renderMembers();
    }
  }

  function addMember(id, name) {
    var m = S.members.get(id);
    if (!m) { m = { id: id, name: name, call: null, calling: false, el: null, level: 0, timer: null }; S.members.set(id, m); }
    if (name) m.name = name;
    renderMembers();
    return m;
  }

  function roster() {
    var list = [{ id: S.myId, name: S.myName }];
    S.members.forEach(function (m) { list.push({ id: m.id, name: m.name }); });
    return list;
  }
  function broadcastRoster() {
    if (S.role !== 'host') return;
    var list = roster();
    S.members.forEach(function (m) {
      if (m.conn && m.conn.open) { try { m.conn.send({ t: 'roster', members: list }); } catch (e) {} }
    });
    reconcile(list);
  }
  function relayTalk(id, on, fromConn) {
    if (S.role !== 'host') return;
    S.members.forEach(function (m) {
      if (m.conn && m.conn.open && m.conn !== fromConn) { try { m.conn.send({ t: 'talk', id: id, on: on }); } catch (e) {} }
    });
  }

  // ---------- شبكة الصوت (mesh) ----------
  function reconcile(list) {
    var seen = {};
    list.forEach(function (item) {
      if (item.id === S.myId) return;
      seen[item.id] = 1;
      var m = addMember(item.id, item.name);
      var pc = m.call && m.call.peerConnection;
      var broken = !m.call || (pc && (pc.connectionState === 'failed' || pc.connectionState === 'closed'));
      if (broken && !m.calling) {
        if (S.myId < item.id) { m.calling = true; makeCall(item.id); }
        else {
          clearTimeout(m.timer);
          m.timer = setTimeout(function () { if (S.members.has(item.id) && !S.members.get(item.id).call) makeCall(item.id); }, 7000);
        }
      }
    });
    Array.from(S.members.keys()).forEach(function (id) { if (!seen[id]) dropMember(id); });
    renderMembers();
  }

  function makeCall(id) {
    var m = S.members.get(id); if (!m || !S.peer || S.peer.destroyed) return;
    var call;
    try { call = S.peer.call(id, S.localStream, { metadata: { name: S.myName }, sdpTransform: tuneOpus }); }
    catch (e) { m.calling = false; return; }
    if (!call) { m.calling = false; return; }
    wireCall(call, id);
  }

  function wireCall(call, id) {
    var m = addMember(id);
    m.call = call; m.calling = false;
    call.on('stream', function (stream) {
      attachAudio(id, stream);
      tuneSender(call);
      setTimeout(function () { tuneSender(call); }, 1500);
    });
    call.on('close', function () { onCallClosed(id); });
    call.on('error', function () { onCallClosed(id); });
    if (call.peerConnection) {
      call.peerConnection.addEventListener('connectionstatechange', function () {
        if (call.peerConnection.connectionState === 'failed') onCallClosed(id);
      });
    }
  }

  function onIncomingCall(call) {
    var m = addMember(call.peer, (call.metadata && call.metadata.name) || 'تليفون');
    try { call.answer(S.localStream, { sdpTransform: tuneOpus }); } catch (e) {}
    wireCall(call, call.peer);
    m = S.members.get(call.peer);
    if (m) m.call = call;
  }

  function onCallClosed(id) {
    var m = S.members.get(id); if (!m) return;
    m.call = null; m.calling = false;
    if (m.el) { try { m.el.srcObject = null; } catch (e) {} }
    if (S.members.has(id) && !S.leaving) {
      clearTimeout(m.timer);
      m.timer = setTimeout(function () { if (S.members.has(id) && !S.members.get(id).call) { S.members.get(id).calling = true; makeCall(id); } }, 1500);
    }
    renderMembers();
  }

  function dropMember(id) {
    var m = S.members.get(id); if (!m) return;
    clearTimeout(m.timer);
    if (m.call) { try { m.call.close(); } catch (e) {} }
    if (m.el) { try { m.el.srcObject = null; m.el.remove(); } catch (e) {} }
    S.members.delete(id);
    if (S.talker === id) S.talker = null;
  }

  function attachAudio(id, stream) {
    var m = S.members.get(id); if (!m) return;
    if (!m.el) {
      var a = document.createElement('audio');
      a.autoplay = true; a.playsInline = true; a.setAttribute('playsinline', '');
      a.style.display = 'none';
      document.body.appendChild(a);
      m.el = a;
    }
    m.el.srcObject = stream;
    var p = m.el.play();
    if (p && p.catch) p.catch(function () {});
  }

  // ---------- الكلام (push-to-talk) ----------
  function requestTalk() {
    if (S.mode !== 'room' || !S.localStream) return;
    if (S.talker && S.talker !== S.myId) return;   // حد تاني بيتكلم، مايكك مقفول
    S.talker = S.myId; S.talkHintAt = nowMs();
    setMic(true);
    sendTalk(true);
    render();
  }
  function releaseTalk() {
    if (S.talker !== S.myId) return;
    S.talker = null; setMic(false); sendTalk(false); render();
  }
  function sendTalk(on) {
    var msg = { t: 'talk', id: S.myId, on: on };
    if (S.role === 'host') relayTalk(S.myId, on, null);
    else if (S.hostConn && S.hostConn.open) { try { S.hostConn.send(msg); } catch (e) {} }
  }
  function onRemoteTalk(id, on) {
    if (on) {
      if (S.talker === S.myId) {           // أنا بتكلم: اللي الـ id بتاعه أصغر يكسب
        if (id < S.myId) { S.talker = id; setMic(false); render(); }
        return;
      }
      S.talker = id; S.talkHintAt = nowMs();
      setMic(false);
      render();
    } else if (S.talker === id) {
      S.talker = null; render();
    }
  }

  // ---------- الإحصائيات والجودة ----------
  function pollStats() {
    var sent = 0, recv = 0, rtts = [], lost = 0, got = 0, levels = {};
    var jobs = [];
    S.members.forEach(function (m) {
      var pc = m.call && m.call.peerConnection;
      if (!pc) { m.level = 0; return; }
      jobs.push(pc.getStats().then(function (report) {
        var level = 0;
        report.forEach(function (r) {
          if (r.type === 'outbound-rtp' && r.kind === 'audio') sent += (r.bytesSent || 0);
          if (r.type === 'inbound-rtp' && r.kind === 'audio') {
            recv += (r.bytesReceived || 0);
            lost += (r.packetsLost || 0); got += (r.packetsReceived || 0);
            if (typeof r.audioLevel === 'number') level = Math.max(level, r.audioLevel);
            if (typeof r.jitter === 'number') rtts.push(r.jitter * 1000);
          }
          if (r.type === 'candidate-pair' && r.state === 'succeeded' && typeof r.currentRoundTripTime === 'number') {
            rtts.push(r.currentRoundTripTime * 1000);
          }
        });
        m.level = level;
        levels[m.id] = level;
      }).catch(function () {}));
    });
    Promise.all(jobs).then(function () {
      // ميزانية النت
      var total = sent + recv;
      if (S.lastBytes) {
        var dt = STATS_EVERY / 3600000;
        var rate = (total - S.lastBytes.total) / dt;       // بايت في الساعة
        S.budgetMBh = rate / 1048576;
        el.budget.textContent = '≈ ' + S.budgetMBh.toFixed(1) + ' ميجا/ساعة';
      }
      S.lastBytes = { total: total };
      // التأخير
      if (rtts.length) {
        var avg = rtts.reduce(function (a, b) { return a + b; }, 0) / rtts.length;
        var lossPct = (lost + got) > 0 ? (lost / (lost + got)) * 100 : 0;
        var ms = Math.round(avg);
        el.quality.textContent = 'تأخير ' + (ms < 10 ? '<10' : ms) + ' ملى' + (lossPct > 1 ? ' • فقد ' + lossPct.toFixed(0) + '%' : ' • تمام');
      }
      // شبكة أمان: نكتشف المتكلم من الصوت نفسه لو الرسالة ضاعت
      if (!S.talker) {
        var loudest = null, best = TALK_LEVEL;
        Object.keys(levels).forEach(function (id) { if (levels[id] > best) { best = levels[id]; loudest = id; } });
        if (loudest) { S.talker = loudest; S.talkHintAt = nowMs(); setMic(false); render(); }
      } else if (S.talker !== S.myId && (nowMs() - S.talkHintAt > 2000)) {
        if ((levels[S.talker] || 0) < TALK_LEVEL * 0.5) { S.talker = null; render(); }
      }
    });
  }
  function startStats() {
    stopStats();
    S.statsTimer = setInterval(pollStats, STATS_EVERY);
    pollStats();
  }
  function stopStats() { if (S.statsTimer) { clearInterval(S.statsTimer); S.statsTimer = null; } }

  // ---------- الواجهة ----------
  function render() {
    renderMembers();
    var otherTalking = S.talker && S.talker !== S.myId;
    el.ptt.classList.toggle('is-locked', !!otherTalking);
    el.pttLabel.textContent = otherTalking ? 'استنى دورك' : (S.micOn ? 'بتتكلم…' : 'دوس واتكلم');
    if (otherTalking) {
      el.talkerLine.hidden = false;
      el.talkerName.textContent = memberName(S.talker);
    } else {
      el.talkerLine.hidden = true;
    }
    var n = S.members.size + 1;
    if (S.mode === 'room') status(S.members.size === 0 ? (S.role === 'host' ? 'مستني حد يدخل بالكود' : 'لوحدك في الغرفة لحد دلوقتي') : 'متصلين ' + n + ' في الغرفة');
  }

  function memberName(id) {
    if (id === S.myId) return S.myName;
    var m = S.members.get(id);
    return m ? m.name : 'حد';
  }

  function renderMembers() {
    if (!el.members) return;
    var frag = document.createDocumentFragment();
    var all = [{ id: S.myId, name: S.myName, me: true }];
    S.members.forEach(function (m) { all.push({ id: m.id, name: m.name, me: false, conn: m.call && m.call.open, level: m.level }); });
    all.forEach(function (p) {
      var li = document.createElement('li');
      li.className = (p.me ? 'me ' : '') + (S.talker === p.id ? 'talking ' : '') + (p.me || p.conn ? 'on' : 'dead');
      var d = document.createElement('span'); d.className = 'dot';
      var s = document.createElement('span'); s.textContent = p.name + (p.me ? ' (انت)' : '');
      li.appendChild(d); li.appendChild(s);
      frag.appendChild(li);
    });
    el.members.innerHTML = '';
    el.members.appendChild(frag);
  }

  function openRoomScreen() {
    S.mode = 'room';
    el.screenHome.classList.remove('is-active');
    el.screenRoom.classList.add('is-active');
    el.codeValue.textContent = S.code;
    el.ptt.disabled = false;
    render();
    requestWakeLock();
  }
  function backHome() {
    S.mode = 'home';
    el.screenRoom.classList.remove('is-active');
    el.screenHome.classList.add('is-active');
  }

  // ---------- الشاشة تفضل صاحية ----------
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
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      requestWakeLock();
      if (S.mode === 'room') {
        S.members.forEach(function (m) { if (m.el && m.el.paused) m.el.play().catch(function () {}); });
        if (S.role === 'guest' && (!S.hostConn || !S.hostConn.open)) connectToHost();
      }
    }
  });

  // ---------- الدخول والخروج ----------
  function readName() {
    var v = (el.nameInput.value || '').trim().slice(0, 14);
    if (!v) v = 'تليفون ' + randCode(2);
    return v;
  }

  function createRoom() {
    S.myName = readName();
    el.createBtn.disabled = true;
    getMic().then(function () {
      S.role = 'host';
      S.code = randCode(4);
      S.myId = 'hts' + S.code + 'h';
      openRoomScreen();
      status('بنجهز الغرفة…');
      startPeer(S.myId);
      startStats();
      el.createBtn.disabled = false;
    }).catch(micError);
  }

  function joinRoom() {
    var code = cleanCode(el.codeInput.value);
    if (code.length !== 4) { el.homeMsg.textContent = 'الكود ٤ حروف. اتأكد منه واكتبه تاني.'; return; }
    S.myName = readName();
    el.joinBtn.disabled = true;
    getMic().then(function () {
      S.role = 'guest';
      S.code = code;
      S.myId = 'hts' + code + randCode(5);
      openRoomScreen();
      status('بندخل الغرفة…');
      startPeer(S.myId);
      startStats();
      el.joinBtn.disabled = false;
    }).catch(micError);
  }

  function micError(err) {
    el.createBtn.disabled = false; el.joinBtn.disabled = false;
    var t = err && err.name;
    try { console.log('mic error', err && err.name, err && err.message); } catch (e) {}
    var msg = t === 'NotAllowedError' ? 'لازم تسمح للمتصفح بالمايك عشان تقدر تتكلم.'
      : t === 'NotFoundError' ? 'مش لاقي مايك في الجهاز.'
      : (err && err.message === 'browser') ? 'المتصفح ده مش بيدعم المايك. جرّب Chrome أو Safari.'
      : 'المايك مش شغال. اقفل أي تطبيق تاني بيستخدمه وجرب تاني.';
    el.homeMsg.textContent = msg;
    toast(msg, 4000);
    backHome();
  }

  function leaveRoom() {
    S.leaving = true;
    try { if (S.hostConn && S.hostConn.open) S.hostConn.send({ t: 'bye', id: S.myId }); } catch (e) {}
    S.members.forEach(function (m, id) { dropMember(id); });
    clearTimeout(S.hostTimer);
    stopStats();
    setMic(false);
    if (S.localStream) { S.localStream.getTracks().forEach(function (t) { t.stop(); }); S.localStream = null; }
    destroyPeer();
    S.hostConn = null; S.talker = null; S.lastBytes = null; S.budgetMBh = 0; S.role = null; S.code = '';
    el.quality.textContent = '—'; el.budget.textContent = '—';
    backHome();
    setTimeout(function () { S.leaving = false; }, 300);
  }

  // ---------- ربط الأزرار ----------
  function bind() {
    el.createBtn.addEventListener('click', createRoom);
    el.joinBtn.addEventListener('click', joinRoom);
    el.codeInput.addEventListener('input', function () {
      el.codeInput.value = cleanCode(el.codeInput.value);
      el.homeMsg.textContent = '';
    });
    el.codeInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') joinRoom(); });
    el.leaveBtn.addEventListener('click', leaveRoom);
    el.codeChip.addEventListener('click', function () {
      var url = shareUrl();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () { toast('اتنسخ اللينك'); }, function () { toast('الكود: ' + S.code); });
      } else toast('الكود: ' + S.code);
    });
    el.shareBtn.addEventListener('click', function () {
      var url = shareUrl();
      if (navigator.share) navigator.share({ title: 'هل تسمعني', text: 'ادخل الغرفة بالكود ' + S.code, url: url }).catch(function () {});
      else toast('ابعت اللينك: ' + url, 5000);
    });

    var ptt = el.ptt;
    var down = function (e) { e.preventDefault(); requestTalk(); };
    var up = function (e) { if (e) e.preventDefault(); releaseTalk(); };
    ptt.addEventListener('pointerdown', down);
    ptt.addEventListener('pointerup', up);
    ptt.addEventListener('pointercancel', up);
    ptt.addEventListener('pointerleave', up);
    ptt.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    window.addEventListener('blur', releaseTalk);

    window.addEventListener('beforeunload', function () {
      try { if (S.hostConn && S.hostConn.open) S.hostConn.send({ t: 'bye', id: S.myId }); } catch (e) {}
    });

    // إضافة للشاشة الرئيسية
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault(); S.deferredInstall = e; el.installBtn.hidden = false;
    });
    el.installBtn.addEventListener('click', function () {
      if (S.deferredInstall) { S.deferredInstall.prompt(); S.deferredInstall = null; el.installBtn.hidden = true; }
    });

    // لينك فيه كود جاهز: ?r=ABCD
    try {
      var q = new URLSearchParams(location.search).get('r');
      if (q) { var c = cleanCode(q); if (c.length === 4) { el.codeInput.value = c; el.homeMsg.textContent = 'الكود متسجل — دوس «ادخل بالكود».'; } }
    } catch (e) {}
  }

  function shareUrl() {
    var base = location.origin + location.pathname;
    return base + '?r=' + S.code;
  }

  // ---------- تشغيل ----------
  function init() {
    cacheEls();
    bind();
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('sw.js').catch(function () {});
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // للاختبار الآلي
  window.__hts = { S: S, createRoom: createRoom, joinRoom: joinRoom, requestTalk: requestTalk, releaseTalk: releaseTalk, tuneOpus: tuneOpus };
})();
