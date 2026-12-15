/* © 2026 أحمد قمر — كل الحقوق محفوظة.
   عالم WebGL خام: شيدرز، هندسة منخفضة الأضلاع، دمج جمعي. مفيش أي مكتبة خارجية. */
(function () {
  var cv = document.getElementById('world3d');
  if (!cv) return;
  var gl = cv.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'high-performance' }) ||
           cv.getContext('experimental-webgl');
  if (!gl) return;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var S = window.WORLD = { state: 'idle', cx: 0.5, cy: 0.42, orbY: 0.410, weak: 0, band: 0 };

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
    'vec3 palA(){ return mix(vec3(0.231,0.941,0.690), vec3(0.545,0.42,1.0), uGroup*0.85); }',
    'vec3 palB(){ return mix(vec3(0.545,0.42,1.0), vec3(0.70,0.58,1.0), uGroup); }'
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

  var HEAD = 'precision mediump float;\nuniform mediump float uTime, uHot, uGroup, uVoid, uWeak;\n';
  var HEADV = 'precision highp float;\nuniform mediump float uTime, uHot, uGroup, uVoid, uWeak;\n';

  var bgP = prog(
    HEADV + 'attribute vec2 aP; void main(){ gl_Position = vec4(aP, 0.999, 1.0); }',
    HEAD + 'uniform vec2 uRes;\n' + NOISE + '\n' + PAL + '\n' +
    'void main(){ vec2 p = (gl_FragCoord.xy/uRes - 0.5) * vec2(uRes.x/uRes.y, 1.0);' +
    ' float t = uTime * (0.06 + uHot*0.12); float n=0.0, amp=0.55; vec3 q=vec3(p*1.9, t);' +
    ' for(int i=0;i<3;i++){ n += amp*snoise(q); q*=2.07; amp*=0.52; }' +
    ' float d = length(p); float glow = smoothstep(1.25, 0.05, d);' +
    ' vec3 col = mix(vec3(0.006,0.008,0.024), palA()*0.20, smoothstep(0.05,0.95,n)*glow*0.75);' +
    ' col += palB()*pow(max(n,0.0),3.0)*0.30*glow;' +
    ' col += palA()*0.16*glow*(0.55+0.45*sin(uTime*0.6+d*4.0));' +
    ' col *= mix(1.0, 0.42, uVoid); col *= 0.92;' +
    ' gl_FragColor = vec4(col, 1.0); }'
  );

  var orbP = prog(
    HEADV + 'attribute vec2 aP; void main(){ gl_Position = vec4(aP, 0.0, 1.0); }',
    HEAD + 'uniform vec2 uRes; uniform float uOrbY; uniform float uBand;\n' + NOISE + '\n' + PAL + '\n' +
    'void main(){' +
    ' vec2 uv = (gl_FragCoord.xy - vec2(0.5*uRes.x, uOrbY*uRes.y)) / uRes.y;' +
    ' float R = 0.104;' +
    ' float d = length(uv) / R;' +
    ' float z = sqrt(max(1.0 - d*d, 0.0));' +
    ' vec3 N = vec3(uv/R, z);' +
    ' vec3 L1 = normalize(vec3(0.34, 0.46, 0.82));' +
    ' vec3 L2 = normalize(vec3(-0.58, -0.34, 0.44));' +
    ' float diff = max(dot(N,L1), 0.0), fill = max(dot(N,L2), 0.0);' +
    ' float mott = snoise(vec3(uv/R*1.6, uTime*(0.26 + uHot*0.55))) * 0.5 + 0.5;' +
    ' float mott2 = snoise(vec3(uv/R*4.3, uTime*0.5)) * 0.5 + 0.5;' +
    ' vec3 deep = vec3(0.005, 0.030, 0.034);' +
    ' vec3 tint = mix(palA(), palB(), uWeak);' +
    ' vec3 lit = tint * (0.30 + 0.42*mott) + palB() * 0.05;' +
    ' float spec = pow(max(dot(N, normalize(vec3(0.22, 0.50, 0.84))), 0.0), 42.0);' +
    ' float flow = snoise(vec3(uv/R*3.1, uTime*0.55));' +
    ' float edge = pow(1.0 - z, 2.2);' +
    ' float shadowSide = clamp(0.5 - 0.5*dot(N, L1), 0.0, 1.0);' +
    ' float key = clamp(diff*1.05 + fill*0.14, 0.0, 1.0);' +
    ' vec3 col = mix(deep, lit, smoothstep(0.02, 1.0, key));' +
    ' col += mix(palA(), palB(), uWeak) * pow(1.0 - z, 3.2) * (0.48 - 0.14*uWeak);' +
    ' col += palA() * 0.10 * mott2 * z;' +
    ' col += mix(palA(), vec3(1.0), 0.40) * spec * 0.70;' +
    ' col += palA() * flow * 0.05;' +
    ' col += palA() * pow(1.0 - z, 10.0) * uHot * 0.90;' +
    ' col *= 1.0 - 0.18*uWeak;' +
    ' col += palB() * edge * shadowSide * 0.55;' +
    ' col += palB() * uBand * 0.40 * pow(1.0 - z, 1.5);' +
    ' col *= 0.52 + 0.48*pow(z, 0.55);' +
    ' col *= 1.0 + uHot*0.22;' +
    ' float aBody = 1.0 - smoothstep(0.965, 1.0, d);' +
    ' float aHalo = pow(max(1.0 - (d - 1.0)/0.42, 0.0), 3.0) * (0.24 + 0.26*uHot);' +
    ' vec3 haloCol = mix(palA(), palB(), uWeak) * 0.75;' +
    ' vec3 outc = mix(haloCol, col, aBody);' +
    ' float a = max(aBody, aHalo);' +
    ' outc *= mix(1.0, 0.30, uVoid);' +
    ' gl_FragColor = vec4(outc, a * mix(1.0, 0.55, uVoid)); }'
  );

  var coreP = prog(
    HEADV + 'attribute vec3 aP; attribute vec3 aN; uniform mat4 uMVP; uniform mat4 uM;' +
    NOISE +
    'varying vec3 vN; varying vec3 vV; varying float vD;' +
    'void main(){ float n = snoise(aP*1.7 + vec3(0.0,0.0,uTime*0.5)); float d = n*(0.10+0.20*uHot);' +
    ' vec3 p = aP + aN*d; vD = d;' +
    ' vec4 mv = uM * vec4(p,1.0); vV = -mv.xyz; vN = mat3(uM) * normalize(aP);' +
    ' gl_Position = uMVP * vec4(p,1.0); }',
    HEAD + NOISE + PAL + '\nuniform float uPass; uniform float uDbg;\nvarying vec3 vN; varying vec3 vV; varying float vD;' +
    'void main(){' +
    ' vec3 N = normalize(vN); vec3 V = normalize(vV);' +
    ' if (uDbg > 0.5) { gl_FragColor = vec4(N*0.5+0.5, 1.0); return; }' +
    ' if (uPass > 0.5) { float r = pow(1.0 - max(dot(N,V),0.0), 3.0);' +
    '   gl_FragColor = vec4(palA()*r*(1.1+uHot*0.9), r*(0.75+uHot*0.5)); return; }' +
    ' vec3 L1 = normalize(vec3(0.45, 0.75, 0.55)); vec3 L2 = normalize(vec3(-0.65, -0.25, 0.45));' +
    ' float d1 = max(dot(N, L1), 0.0), d2 = max(dot(N, L2), 0.0);' +
    ' float fres = pow(1.0 - max(dot(N, V), 0.0), 2.6);' +
    ' float spec = pow(max(dot(reflect(-L1, N), V), 0.0), 28.0);' +
    ' vec3 base = mix(palA()*0.16, palB()*0.30, clamp(0.5 + vD*3.0, 0.0, 1.0));' +
    ' float n2 = snoise(N*2.6 + vec3(0.0,0.0,uTime*0.55));' +
    ' float limb = pow(max(dot(N, V), 0.0), 0.55);' +
    ' vec3 col = base * (0.10 + 0.55*d1 + 0.22*d2) * (0.55 + 0.45*n2) * (0.35 + 0.65*limb);' +
    ' col += palB() * spec * (0.30 + uHot*0.8);' +
    ' col += palA() * fres * (0.65 + uHot*0.9);' +
    ' float a = 0.94 * mix(1.0, 0.55, uVoid);' +
    ' gl_FragColor = vec4(col, a); }'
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
    ' vec4 mv = uMVP * vec4(p,1.0); gl_PointSize = (1.6 + aS*2.2)*(1.0+uHot*0.8)*(3.4/max(0.5,-mv.w));' +
    ' vS = aS; gl_Position = mv; }',
    HEAD + PAL + '\nvarying float vS;' +
    'void main(){ vec2 c = gl_PointCoord - 0.5; float d = length(c); if(d>0.5) discard;' +
    ' float a = pow(1.0 - d*2.0, 3.0) * (0.10 + 0.20*vS) * mix(1.0,0.40,uVoid);' +
    ' gl_FragColor = vec4(mix(palA(), palB(), vS), a); }'
  );

  if (!bgP || !coreP || !lineP || !ptsP) return;
  var postV = HEADV + 'attribute vec2 aP; varying vec2 vUv; void main(){ vUv = aP*0.5+0.5; gl_Position = vec4(aP,0.0,1.0); }';
  var brightP = prog(postV, HEAD + 'uniform sampler2D uTex; uniform vec2 uTexel; uniform float uThr; varying vec2 vUv;' +
    'void main(){ vec3 c = vec3(0.0);' +
    ' c += texture2D(uTex, vUv).rgb * 0.4;' +
    ' c += texture2D(uTex, vUv + vec2(uTexel.x,0.0)).rgb * 0.15;' +
    ' c += texture2D(uTex, vUv - vec2(uTexel.x,0.0)).rgb * 0.15;' +
    ' c += texture2D(uTex, vUv + vec2(0.0,uTexel.y)).rgb * 0.15;' +
    ' c += texture2D(uTex, vUv - vec2(0.0,uTexel.y)).rgb * 0.15;' +
    ' float l = max(max(c.r,c.g),c.b);' +
    ' vec3 o = c * smoothstep(uThr, uThr + 0.35, l);' +
    ' gl_FragColor = vec4(o, 1.0); }');
  var blurP = prog(postV, HEAD + 'uniform sampler2D uTex; uniform vec2 uDir; varying vec2 vUv;' +
    'void main(){ vec3 c = texture2D(uTex, vUv).rgb * 0.227027;' +
    ' c += texture2D(uTex, vUv + uDir*1.3846).rgb * 0.316216;' +
    ' c += texture2D(uTex, vUv - uDir*1.3846).rgb * 0.316216;' +
    ' c += texture2D(uTex, vUv + uDir*3.2308).rgb * 0.070270;' +
    ' c += texture2D(uTex, vUv - uDir*3.2308).rgb * 0.070270;' +
    ' gl_FragColor = vec4(c, 1.0); }');
  var compP = prog(postV, HEAD + 'uniform sampler2D uBase; uniform sampler2D uBloom; uniform float uAmt; varying vec2 vUv;' +
    'void main(){ vec3 c = texture2D(uBase, vUv).rgb; vec3 b = texture2D(uBloom, vUv).rgb;' +
    ' gl_FragColor = vec4(c + b * uAmt, 1.0); }');
  if (!brightP || !blurP || !compP) return;

  function mkRT(w, h) {
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    var fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb: fb, tex: tex, w: w, h: h };
  }
  var RT = { half: null, q: null, q2: null };
  function postPass(progObj, target, texA, texB, w, h, setup) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(progObj);
    common(progObj);
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texA);
    var l1 = gl.getUniformLocation(progObj, 'uBase') || gl.getUniformLocation(progObj, 'uTex');
    if (l1) gl.uniform1i(l1, 0);
    if (texB) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, texB);
      var l2 = gl.getUniformLocation(progObj, 'uBloom');
      if (l2) gl.uniform1i(l2, 1);
    }
    if (setup) setup(progObj);
    attr(progObj, 'aP', quadB, 2);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }


  /* ---------- هندسة ---------- */
  // كورة منخفضة الأضلاع: عرض/طول، ناعمة على الحواف
  var ico = (function () {
    var SEG = 26, RING = 16, pos = [], nor = [];
    function P(u, v) {
      var th = u * Math.PI * 2, ph = v * Math.PI;
      return [Math.sin(ph) * Math.cos(th), Math.cos(ph), Math.sin(ph) * Math.sin(th)];
    }
    for (var j = 0; j < RING; j++) {
      var v0 = j / RING, v1 = (j + 1) / RING;
      for (var i = 0; i < SEG; i++) {
        var u0 = i / SEG, u1 = (i + 1) / SEG;
        var a = P(u0, v0), b = P(u1, v0), c = P(u1, v1), d = P(u0, v1);
        [a, b, c, a, c, d].forEach(function (q) { pos.push(q[0], q[1], q[2]); nor.push(q[0], q[1], q[2]); });
      }
    }
    return { pos: new Float32Array(pos), nor: new Float32Array(nor), count: pos.length / 3 };
  })();

  // سلك الشبكة: خطوط الطول والعرض
  var wireVerts = [];
  (function () {
    var SEG = 26, RING = 16, R = 1.20;
    function P(u, v) {
      var th = u * Math.PI * 2, ph = v * Math.PI;
      return [Math.sin(ph) * Math.cos(th) * R, Math.cos(ph) * R, Math.sin(ph) * Math.sin(th) * R];
    }
    for (var j = 1; j < 8; j++) {
      for (var i = 0; i < SEG; i++) {
        var a = P(i / SEG, j / 9), b = P((i + 1) / SEG, j / 9);
        wireVerts.push(a[0], a[1], a[2], b[0], b[1], b[2]);
      }
    }
    for (var k = 0; k < 10; k++) {
      for (var m = 0; m < RING * 2; m++) {
        var a2 = P(k / 10, m / (RING * 2)), b2 = P(k / 10, (m + 1) / (RING * 2));
        wireVerts.push(a2[0], a2[1], a2[2], b2[0], b2[1], b2[2]);
      }
    }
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
  var N = 56, pts = new Float32Array(N * 3), seeds = new Float32Array(N);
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
    uTime: 0, uHot: 0, uGroup: 0, uVoid: 0, uWeak: 0, uBand: 0, uOrbY: 0.410,
    res: [1, 1], mvp: null, model: null
  };

  function setF(p, name, v) { var l = gl.getUniformLocation(p, name); if (l) gl.uniform1f(l, v); }
  function setM(p, name, m) { var l = gl.getUniformLocation(p, name); if (l) gl.uniformMatrix4fv(l, false, m); }
  function set2(p, name, x, y) { var l = gl.getUniformLocation(p, name); if (l) gl.uniform2f(l, x, y); }
  function common(p) {
    setF(p, 'uTime', U.uTime); setF(p, 'uHot', U.uHot);
    setF(p, 'uGroup', U.uGroup); setF(p, 'uVoid', U.uVoid); setF(p, 'uWeak', U.uWeak);
  }
  function attr(p, name, b, size) {
    var l = gl.getAttribLocation(p, name);
    if (l < 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.enableVertexAttribArray(l);
    gl.vertexAttribPointer(l, size, gl.FLOAT, false, 0, 0);
  }

  var dprScale = 1;
  function resize() {
    var dpr = Math.min(window.devicePixelRatio || 1, 1.5) * dprScale;
    var w = window.innerWidth, h = window.innerHeight;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    cv.style.width = w + 'px'; cv.style.height = h + 'px';
    gl.viewport(0, 0, cv.width, cv.height);
    U.res = [cv.width, cv.height];
    U.proj = persp(52 * Math.PI / 180, w / h, 0.1, 100);
    var hw = Math.max(2, Math.round(cv.width * 0.50)), hh = Math.max(2, Math.round(cv.height * 0.50));
    var qw = Math.max(2, Math.round(cv.width * 0.25)), qh = Math.max(2, Math.round(cv.height * 0.25));
    if (RT.half) { gl.deleteTexture(RT.half.tex); gl.deleteFramebuffer(RT.half.fb); }
    if (RT.q) { gl.deleteTexture(RT.q.tex); gl.deleteFramebuffer(RT.q.fb); }
    if (RT.q2) { gl.deleteTexture(RT.q2.tex); gl.deleteFramebuffer(RT.q2.fb); }
    RT.half = mkRT(hw, hh); RT.q = mkRT(qw, qh); RT.q2 = mkRT(qw, qh);
    if (reduce) frame(0);
  }

  var lockQ = /[?&]q=high/.test(location.search);
  var DBG = (location.search.match(/dbg=(\w+)/) || [])[1] || '';
  var t = 0, last = 0, raf = null, running = false, frames = 0, fpsT = 0, quality = DBG === 'bloom0' ? 1 : 2;
  function frame(now) {
    if (S.throttle) { last = now; if (!reduce) raf = requestAnimationFrame(frame); return; }   // الكلام شغال: منرسمش
    var dt = last ? Math.min((now - last) / 1000, 0.05) : 0.016;
    last = now; t += dt; U.uTime = t;
    U.uHot += ((S.state === 'talk' ? 1 : 0) - U.uHot) * 0.12;
    U.uGroup += ((S.state === 'group' ? 1 : 0) - U.uGroup) * 0.08;
    U.uVoid += ((S.state === 'void' ? 1 : 0) - U.uVoid) * 0.08;
    U.uOrbY += ((S.orbY || 0.410) - U.uOrbY) * 0.10;
    U.uWeak += ((S.weak || 0) - U.uWeak) * 0.09;
    U.uBand += ((S.band || 0) - U.uBand) * 0.12;

    var direct = !RT.half;
    var RW = direct ? cv.width : RT.half.w, RH = direct ? cv.height : RT.half.h;
    gl.bindFramebuffer(gl.FRAMEBUFFER, direct ? null : RT.half.fb);
    gl.viewport(0, 0, direct ? cv.width : RT.half.w, direct ? cv.height : RT.half.h);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0.008, 0.012, 0.03, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // خلفية
    gl.useProgram(bgP); common(bgP); set2(bgP, 'uRes', RW, RH);
    attr(bgP, 'aP', quadB, 2);
    gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    var view = trans(0, 1.05, -6.2);
    var base = mul(U.proj, view);
    var model = mul(mul(trans(0, 0, 0), rotY(t * (0.30 + U.uHot * 0.6))), rotX(0.55 + t * 0.21));
    var mvp = mul(base, mul(scale(0.50), model));

    // النواة (screen-space plasma orb)
    gl.useProgram(orbP); common(orbP); set2(orbP, 'uRes', RW, RH); setF(orbP, 'uOrbY', U.uOrbY); setF(orbP, 'uBand', U.uBand);
    attr(orbP, 'aP', quadB, 2);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    // جزيئات
    gl.useProgram(ptsP); common(ptsP);
    setM(ptsP, 'uMVP', mul(U.proj, trans(0, 0, -6.2)));
    attr(ptsP, 'aP', ptsB, 3); attr(ptsP, 'aS', seedB, 1);
    gl.drawArrays(gl.POINTS, 0, N);

    if (!direct && RT.half && RT.q && RT.q2 && quality >= 2) {
      postPass(brightP, RT.q, RT.half.tex, null, RT.q.w, RT.q.h, function (p) {
        var l = gl.getUniformLocation(p, 'uTexel'); if (l) gl.uniform2f(l, 1 / RT.half.w, 1 / RT.half.h);
        var t = gl.getUniformLocation(p, 'uThr'); if (t) gl.uniform1f(t, 0.74);
      });
      postPass(blurP, RT.q2, RT.q.tex, null, RT.q2.w, RT.q2.h, function (p) {
        var l = gl.getUniformLocation(p, 'uDir'); if (l) gl.uniform2f(l, 1.3 / RT.q.w, 0);
      });
      postPass(blurP, RT.q, RT.q2.tex, null, RT.q.w, RT.q.h, function (p) {
        var l = gl.getUniformLocation(p, 'uDir'); if (l) gl.uniform2f(l, 0, 1.3 / RT.q.h);
      });
      postPass(compP, null, RT.half.tex, RT.q.tex, cv.width, cv.height, function (p) {
        var a = gl.getUniformLocation(p, 'uAmt'); if (a) gl.uniform1f(a, 0.55 + U.uHot * 0.35);
      });
    } else if (!direct && RT.half) {
      postPass(compP, null, RT.half.tex, RT.half.tex, cv.width, cv.height, function (p) {
        var a = gl.getUniformLocation(p, 'uAmt'); if (a) gl.uniform1f(a, 0.0);
      });
    }

    frames++;
    if (now - fpsT > 600) {
      window.WORLD.fps = Math.round(frames * 1000 / (now - fpsT));
      frames = 0; fpsT = now;
      window.WORLD.quality = quality;
      if (!lockQ && window.WORLD.fps && window.WORLD.fps < 26 && quality === 2) quality = 1;
      // تليفون تعبان: نقلل البكسلات كمان عشان الصوت يفضل سليم والواجهة متتعبش
      if (!lockQ && window.WORLD.fps) {
        if (window.WORLD.fps < 14 && dprScale > 0.6) { dprScale = 0.6; resize(); }
        else if (window.WORLD.fps > 30 && dprScale < 1) { dprScale = 1; resize(); }
      }
    }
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
