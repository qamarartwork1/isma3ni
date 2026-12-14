/* © 2026 أحمد قمر — كل الحقوق محفوظة.
   عالم WebGL خام: شيدرز، هندسة منخفضة الأضلاع، دمج جمعي. مفيش أي مكتبة خارجية. */
(function () {
  var cv = document.getElementById('world3d');
  if (!cv) return;
  var gl = cv.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'high-performance' }) ||
           cv.getContext('experimental-webgl');
  if (!gl) return;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var S = window.WORLD = { state: 'idle', cx: 0.5, cy: 0.42 };

  /* ---------- رياضيات ---------- */
  function persp(fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
  }
  function mul(a, b) {
    var o = new Array(16);
    for (var i = 0; i < 4; i++) for (var j = 0; j < 4; j++) {
      var s = 0; for (var k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k];
      o[i * 4 + j] = s;
    }
    return o;
  }
  function trans(x, y, z) { return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]; }
  function scale(s) { return [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1]; }
  function rotY(a) { var c = Math.cos(a), s = Math.sin(a); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; }
  function rotX(a) { var c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; }
  function rotZ(a) { var c = Math.cos(a), s = Math.sin(a); return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; }

  /* ---------- شيدرز ---------- */
  var NOISE = [
    'vec3 hash3(vec3 p){ p = vec3(dot(p,vec3(127.1,311.7,74.7)), dot(p,vec3(269.5,183.3,246.1)), dot(p,vec3(113.5,271.9,124.6))); return -1.0+2.0*fract(sin(p)*43758.5453123); }',
    'float snoise(vec3 p){ vec3 i=floor(p); vec3 f=fract(p); vec3 u=f*f*(3.0-2.0*f);',
    ' return mix(mix(mix(dot(hash3(i+vec3(0.,0.,0.)),f-vec3(0.,0.,0.)), dot(hash3(i+vec3(1.,0.,0.)),f-vec3(1.,0.,0.)),u.x),',
    '            mix(dot(hash3(i+vec3(0.,1.,0.)),f-vec3(0.,1.,0.)), dot(hash3(i+vec3(1.,1.,0.)),f-vec3(1.,1.,0.)),u.x),u.y),',
    '        mix(mix(dot(hash3(i+vec3(0.,0.,1.)),f-vec3(0.,0.,1.)), dot(hash3(i+vec3(1.,0.,1.)),f-vec3(1.,0.,1.)),u.x),',
    '            mix(dot(hash3(i+vec3(0.,1.,1.)),f-vec3(0.,1.,1.)), dot(hash3(i+vec3(1.,1.,1.)),f-vec3(1.,1.,1.)),u.x),u.y),u.z); }'
  ].join('\n');
  var PAL = [
    'vec3 palA(){ return mix(mix(vec3(0.10,0.72,0.85), vec3(0.55,0.85,1.0), uHot), vec3(0.55,0.42,1.0), uGroup); }',
    'vec3 palB(){ return mix(mix(vec3(0.62,0.25,0.95), vec3(0.75,1.0,0.92), uHot), vec3(0.85,0.70,1.0), uGroup); }'
  ].join('\n');

  function sh(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn(gl.getShaderInfoLog(s)); return null; }
    return s;
  }
  function prog(vs, fs) {
    var v = sh(gl.VERTEX_SHADER, vs), f = sh(gl.FRAGMENT_SHADER, fs);
    if (!v || !f) return null;
    var p = gl.createProgram();
    gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.warn(gl.getProgramInfoLog(p)); return null; }
    return p;
  }

  var HEAD = 'precision mediump float;\nuniform mediump float uTime, uHot, uGroup, uVoid;\n';
  var HEADV = 'precision highp float;\nuniform mediump float uTime, uHot, uGroup, uVoid;\n';

  var bgP = prog(
    HEADV + 'attribute vec2 aP; void main(){ gl_Position = vec4(aP, 0.999, 1.0); }',
    HEAD + 'uniform vec2 uRes;\n' + NOISE + '\n' + PAL + '\n' +
    'void main(){ vec2 p = (gl_FragCoord.xy/uRes - 0.5) * vec2(uRes.x/uRes.y, 1.0);' +
    ' float t = uTime * (0.06 + uHot*0.12); float n=0.0, amp=0.55; vec3 q=vec3(p*1.9, t);' +
    ' for(int i=0;i<4;i++){ n += amp*snoise(q); q*=2.03; amp*=0.5; }' +
    ' float d = length(p); float glow = smoothstep(1.25, 0.05, d);' +
    ' vec3 col = mix(vec3(0.006,0.008,0.026), palA()*0.34, smoothstep(-0.05,0.85,n)*glow*0.95);' +
    ' col += palB()*pow(max(n,0.0),3.0)*0.45*glow;' +
    ' col += palA()*0.16*glow*(0.55+0.45*sin(uTime*0.6+d*4.0));' +
    ' col *= mix(1.0, 0.42, uVoid); col *= 0.9 + 0.9*uHot*glow;' +
    ' gl_FragColor = vec4(col, 1.0); }'
  );

  var coreP = prog(
    HEADV + 'attribute vec3 aP; attribute vec3 aN; uniform mat4 uMVP; uniform mat4 uM;' +
    NOISE +
    'varying vec3 vN; varying vec3 vV; varying float vD;' +
    'void main(){ float n = snoise(aP*1.7 + vec3(0.0,0.0,uTime*0.5)); float d = n*(0.10+0.20*uHot);' +
    ' vec3 p = aP + aN*d; vD = d;' +
    ' vec4 mv = uM * vec4(p,1.0); vV = -mv.xyz; vN = mat3(uM) * aN;' +
    ' gl_Position = uMVP * vec4(p,1.0); }',
    HEAD + PAL + '\nvarying vec3 vN; varying vec3 vV; varying float vD;' +
    'void main(){ vec3 v = normalize(vV); float fres = pow(1.0 - abs(dot(normalize(vN), v)), 2.0);' +
    ' vec3 col = mix(palA(), palB(), clamp(0.5 + vD*3.0, 0.0, 1.0));' +
    ' float a = (0.16 + 0.60*fres) * (1.0 + uHot*1.5) * mix(1.0, 0.40, uVoid);' +
    ' gl_FragColor = vec4(col*(0.8+1.3*fres), a); }'
  );

  var lineP = prog(
    HEADV + 'attribute vec3 aP; uniform mat4 uMVP;' +
    'varying float vK; void main(){ vK = fract((aP.x + aP.y + aP.z)*0.15 + uTime*0.08); gl_Position = uMVP * vec4(aP,1.0); }',
    HEAD + PAL + '\nvarying float vK;' +
    'void main(){ float s = 0.30 + 0.70*pow(sin(vK*6.2831),2.0);' +
    ' float a = (0.18 + 0.40*uHot) * s * mix(1.0,0.40,uVoid); gl_FragColor = vec4(mix(palA(),palB(),vK), a); }'
  );

  var ptsP = prog(
    HEADV + 'attribute vec3 aP; attribute float aS; uniform mat4 uMVP;' +
    'varying float vS;' +
    'void main(){ vec3 p = aP; p.y += sin(uTime*0.4 + aS*6.28)*0.18; p.x += cos(uTime*0.3 + aS*6.28)*0.18;' +
    ' vec4 mv = uMVP * vec4(p,1.0); gl_PointSize = (2.0 + aS*3.0)*(1.0+uHot*0.8)*(3.4/max(0.5,-mv.w));' +
    ' vS = aS; gl_Position = mv; }',
    HEAD + PAL + '\nvarying float vS;' +
    'void main(){ vec2 c = gl_PointCoord - 0.5; float d = length(c); if(d>0.5) discard;' +
    ' float a = pow(1.0 - d*2.0, 3.0) * (0.18 + 0.30*vS) * mix(1.0,0.45,uVoid);' +
    ' gl_FragColor = vec4(mix(palA(), palB(), vS), a); }'
  );

  if (!bgP || !coreP || !lineP || !ptsP) return;

  /* ---------- هندسة ---------- */
  var ico = (function () {
    var t = (1 + Math.sqrt(5)) / 2;
    var v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
    v = v.map(function (p) { var l = Math.hypot(p[0], p[1], p[2]); return [p[0] / l, p[1] / l, p[2] / l]; });
    var f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    var pos = [], nor = [];
    f.forEach(function (tri) {
      tri.forEach(function (i) {
        var p = v[i];
        pos.push(p[0], p[1], p[2]); nor.push(p[0], p[1], p[2]);
      });
    });
    return { pos: new Float32Array(pos), nor: new Float32Array(nor), count: pos.length / 3, edges: f };
  })();

  // سلك الشبكة الخارجية
  var wireVerts = [];
  (function () {
    var seen = {};
    ico.edges.forEach(function (f) {
      for (var i = 0; i < 3; i++) {
        var a = f[i], b = f[(i + 1) % 3], k = Math.min(a, b) + '-' + Math.max(a, b);
        if (seen[k]) continue; seen[k] = 1;
        var l = Math.hypot(ico.pos[a * 3], ico.pos[a * 3 + 1], ico.pos[a * 3 + 2]);
        var l2 = Math.hypot(ico.pos[b * 3], ico.pos[b * 3 + 1], ico.pos[b * 3 + 2]);
        wireVerts.push(ico.pos[a * 3] / l * 1.22, ico.pos[a * 3 + 1] / l * 1.22, ico.pos[a * 3 + 2] / l * 1.22);
        wireVerts.push(ico.pos[b * 3] / l2 * 1.22, ico.pos[b * 3 + 1] / l2 * 1.22, ico.pos[b * 3 + 2] / l2 * 1.22);
      }
    });
  })();

  // مدارات
  var ringVerts = [];
  for (var r = 0; r < 5; r++) {
    var rad = 1.55 + r * 0.42, seg = 72;
    for (var i = 0; i < seg; i++) {
      var a1 = i / seg * 6.2831, a2 = (i + 1) / seg * 6.2831;
      ringVerts.push(Math.cos(a1) * rad, Math.sin(a1) * rad * 0.42, 0);
      ringVerts.push(Math.cos(a2) * rad, Math.sin(a2) * rad * 0.42, 0);
    }
  }

  // جزيئات
  var N = 420, pts = new Float32Array(N * 3), seeds = new Float32Array(N);
  for (var k = 0; k < N; k++) {
    var rr = 2.2 + Math.random() * 7.5, th = Math.random() * 6.283, ph = Math.acos(2 * Math.random() - 1);
    pts[k * 3] = rr * Math.sin(ph) * Math.cos(th);
    pts[k * 3 + 1] = rr * Math.cos(ph) * 0.7 + 0.3;
    pts[k * 3 + 2] = rr * Math.sin(ph) * Math.sin(th) - 2.0;
    seeds[k] = Math.random();
  }

  function buf(data, target) {
    var b = gl.createBuffer();
    gl.bindBuffer(target || gl.ARRAY_BUFFER, b);
    gl.bufferData(target || gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return b;
  }
  var quadB = buf(new Float32Array([-1, -1, 3, -1, -1, 3]));
  var coreB = buf(ico.pos), coreNB = buf(ico.nor);
  var wireB = buf(new Float32Array(wireVerts));
  var ringB = buf(new Float32Array(ringVerts));
  var ptsB = buf(pts), seedB = buf(seeds);

  var U = {
    uTime: 0, uHot: 0, uGroup: 0, uVoid: 0,
    res: [1, 1], mvp: null, model: null
  };

  function setF(p, name, v) { var l = gl.getUniformLocation(p, name); if (l) gl.uniform1f(l, v); }
  function setM(p, name, m) { var l = gl.getUniformLocation(p, name); if (l) gl.uniformMatrix4fv(l, false, m); }
  function set2(p, name, x, y) { var l = gl.getUniformLocation(p, name); if (l) gl.uniform2f(l, x, y); }
  function common(p) {
    setF(p, 'uTime', U.uTime); setF(p, 'uHot', U.uHot);
    setF(p, 'uGroup', U.uGroup); setF(p, 'uVoid', U.uVoid);
  }
  function attr(p, name, b, size) {
    var l = gl.getAttribLocation(p, name);
    if (l < 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.enableVertexAttribArray(l);
    gl.vertexAttribPointer(l, size, gl.FLOAT, false, 0, 0);
  }

  function resize() {
    var dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    var w = window.innerWidth, h = window.innerHeight;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    cv.style.width = w + 'px'; cv.style.height = h + 'px';
    gl.viewport(0, 0, cv.width, cv.height);
    U.res = [cv.width, cv.height];
    U.proj = persp(52 * Math.PI / 180, w / h, 0.1, 100);
    if (reduce) frame(0);
  }

  var t = 0, last = 0, raf = null, running = false;
  function frame(now) {
    var dt = last ? Math.min((now - last) / 1000, 0.05) : 0.016;
    last = now; t += dt; U.uTime = t;
    U.uHot += ((S.state === 'talk' ? 1 : 0) - U.uHot) * 0.12;
    U.uGroup += ((S.state === 'group' ? 1 : 0) - U.uGroup) * 0.08;
    U.uVoid += ((S.state === 'void' ? 1 : 0) - U.uVoid) * 0.08;

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0.008, 0.012, 0.03, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // خلفية
    gl.useProgram(bgP); common(bgP); set2(bgP, 'uRes', U.res[0], U.res[1]);
    attr(bgP, 'aP', quadB, 2);
    gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    var base = mul(U.proj, trans(0, 1.05, -6.2));
    var model = mul(mul(trans(0, 0, 0), rotY(t * (0.12 + U.uHot * 0.5))), rotX(t * 0.05));
    var mvp = mul(base, mul(scale(0.62), model));

    // النواة
    gl.useProgram(coreP); common(coreP);
    setM(coreP, 'uMVP', mvp); setM(coreP, 'uM', mul(scale(0.62), model));
    attr(coreP, 'aP', coreB, 3); attr(coreP, 'aN', coreNB, 3);
    gl.drawArrays(gl.TRIANGLES, 0, ico.count);

    // سلك
    gl.useProgram(lineP); common(lineP);
    var wm = mul(base, mul(scale(0.64), mul(model, rotY(-t * (0.18 + U.uHot * 0.4)))));
    setM(lineP, 'uMVP', wm);
    attr(lineP, 'aP', wireB, 3);
    gl.drawArrays(gl.LINES, 0, wireVerts.length / 3);

    // مدارات
    for (var i = 0; i < 5; i++) {
      var rm = mul(base, mul(scale(0.62), mul(rotZ(t * (0.05 + i * 0.02) * (1 + U.uHot * 2.2)), mul(rotX(Math.PI / 2 + (i - 2) * 0.22), rotY(i * 0.4)))));
      setM(lineP, 'uMVP', rm);
      attr(lineP, 'aP', ringB, 3);
      gl.drawArrays(gl.LINES, i * 144, 144);
    }

    // جزيئات
    gl.useProgram(ptsP); common(ptsP);
    setM(ptsP, 'uMVP', mul(U.proj, trans(0, 0, -6.2)));
    attr(ptsP, 'aP', ptsB, 3); attr(ptsP, 'aS', seedB, 1);
    gl.drawArrays(gl.POINTS, 0, N);

    if (!reduce) raf = requestAnimationFrame(frame);
  }
  function start() { if (running || reduce) return; running = true; last = 0; raf = requestAnimationFrame(frame); }
  function stop() { running = false; if (raf) cancelAnimationFrame(raf); raf = null; }

  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); else start(); });
  resize();
  if (reduce) frame(0); else start();

  window.WORLD.set = function (state) {
    S.state = state || 'idle';
    if (reduce) frame(0);
  };
})();
