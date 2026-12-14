/* © 2026 أحمد قمر — كل الحقوق محفوظة. عالم البلازما: canvas حي ورا كل حاجة. */
(function () {
  var cv = document.getElementById('world-canvas');
  if (!cv) return;
  var ctx = cv.getContext('2d', { alpha: true });
  var W = 0, H = 0, DPR = 1, parts = [], t = 0, raf = null, running = false;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var S = window.WORLD = { state: 'idle', core: 0.5, cx: 0.5, cy: 0.42 };

  var PAL = {
    idle:      { a: '#27dbe7', b: '#8b5cf6', ring: '#27dce5', glow: 'rgba(20,120,150,.30)' },
    talk:      { a: '#7bffe0', b: '#e9fff8', ring: '#5affd0', glow: 'rgba(43,255,176,.45)' },
    group:     { a: '#b7a6ff', b: '#e9d8ff', ring: '#b7a6ff', glow: 'rgba(140,110,255,.40)' },
    void:      { a: '#5b7280', b: '#8fa6b3', ring: '#5b7280', glow: 'rgba(70,90,105,.22)' }
  };
  var cur = PAL.idle, want = PAL.idle;

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    var n = Math.max(34, Math.min(96, Math.round(W / 5)));
    parts = [];
    for (var i = 0; i < n; i++) {
      parts.push({
        x: Math.random() * W, y: Math.random() * H,
        r: Math.random() * 1.9 + 0.4, a: Math.random() * 6.283,
        s: Math.random() * 0.45 + 0.08, ph: Math.random() * 6.283
      });
    }
    if (reduce) draw(true);
  }

  function mix(c1, c2, k) { return c2; }

  function draw(staticFrame) {
    t += 0.0075;
    var st = S.state || 'idle';
    want = PAL[st] || PAL.idle;
    cur = want;

    var cx = S.cx * W, cy = S.cy * H;
    var big = Math.max(W, H);

    ctx.clearRect(0, 0, W, H);
    var g = ctx.createRadialGradient(cx, cy, 6, cx, cy, big * 0.72);
    g.addColorStop(0, cur.glow);
    g.addColorStop(0.5, 'rgba(8,9,26,.55)');
    g.addColorStop(1, 'rgba(2,3,9,.92)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // جزيئات + خيوط بينها
    var n = parts.length;
    for (var i = 0; i < n; i++) {
      var p = parts[i];
      p.a += 0.0028;
      p.x += Math.cos(p.a) * p.s;
      p.y += Math.sin(p.a) * p.s;
      if (p.x < -20) p.x = W + 20; if (p.x > W + 20) p.x = -20;
      if (p.y < -20) p.y = H + 20; if (p.y > H + 20) p.y = -20;

      var pulse = 0.55 + 0.45 * Math.sin(t * 2 + p.ph);
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * (0.85 + pulse * 0.35), 0, 6.283);
      ctx.fillStyle = (i % 3 ? cur.a : cur.b) + 'cc';
      ctx.globalAlpha = 0.5 + pulse * 0.5;
      ctx.fill();
      ctx.globalAlpha = 1;

      if (i % 2 === 0) {
        var q = parts[(i + 7) % n];
        var d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d < W * 0.42) {
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(q.x, q.y);
          ctx.strokeStyle = cur.a;
          ctx.globalAlpha = 0.10 * (1 - d / (W * 0.42));
          ctx.lineWidth = 0.7;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
    }

    // مدارات حوالين النواة
    var energy = st === 'talk' ? 1.5 : (st === 'group' ? 1.2 : 1);
    for (var k = 0; k < 5; k++) {
      ctx.beginPath();
      var rx = (58 + k * 34) * (W / 390) * (0.9 + 0.1 * energy);
      var ry = (22 + k * 24) * (W / 390) * (0.9 + 0.1 * energy);
      ctx.ellipse(cx, cy, rx, ry, t * (0.5 + k * 0.12) * energy + k * 0.7, 0, 6.283);
      ctx.strokeStyle = cur.ring;
      ctx.globalAlpha = (st === 'talk' ? 0.34 : 0.18) - k * 0.02;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // نواة بتلف
    var cr = 26 * (W / 390) * (1 + 0.06 * Math.sin(t * 3));
    for (var r = 0; r < 3; r++) {
      ctx.beginPath();
      ctx.arc(cx, cy, cr + r * 7, t * (1.2 + r * 0.5), t * (1.2 + r * 0.5) + 4.2);
      ctx.strokeStyle = cur.b;
      ctx.globalAlpha = 0.5 - r * 0.12;
      ctx.lineWidth = 1.6 - r * 0.3;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    var core = ctx.createRadialGradient(cx, cy, 1, cx, cy, cr * 2.6);
    core.addColorStop(0, cur.b);
    core.addColorStop(0.35, cur.a + '66');
    core.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = st === 'talk' ? 0.85 : 0.5;
    ctx.fillStyle = core;
    ctx.beginPath(); ctx.arc(cx, cy, cr * 2.6, 0, 6.283); ctx.fill();
    ctx.globalAlpha = 1;

    if (!staticFrame) raf = requestAnimationFrame(function () { draw(false); });
  }

  function start() { if (running || reduce) return; running = true; draw(false); }
  function stop() { running = false; if (raf) cancelAnimationFrame(raf); raf = null; }

  window.addEventListener('resize', function () { resize(); if (reduce) draw(true); });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stop(); else start();
  });

  resize();
  if (reduce) draw(true); else start();

  // الحالة بتيجي من التطبيق
  window.WORLD.set = function (state, cx, cy) {
    S.state = state || 'idle';
    if (typeof cx === 'number') S.cx = cx;
    if (typeof cy === 'number') S.cy = cy;
    if (reduce) draw(true);
    else start();
  };
})();
