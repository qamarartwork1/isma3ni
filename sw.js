/* © 2026 أحمد قمر — كل الحقوق محفوظة. ممنوع النسخ أو التعديل أو إعادة التوزيع من غير إذن مكتوب. الترخيص التجاري: qamarartwork@gmail.com */
/* كاش بسيط: الملفات بتتحمل مرة واحدة وبعدها بتفتح من الجهاز */
var CACHE = 'hts-v54';
var FILES = ['./', 'index.html', 'style.css', 'app.js', 'peerjs.min.js', 'world3d.js', 'relay.js', 'manifest.webmanifest', 'icon.svg', 'icon-maskable.svg', 'LICENSE'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request).then(function (hit) {
    return hit || fetch(e.request).then(function (res) {
      var copy = res.clone();
      caches.open(CACHE).then(function (c) { c.put(e.request, copy); }).catch(function () {});
      return res;
    }).catch(function () { return caches.match('index.html'); });
  }));
});
