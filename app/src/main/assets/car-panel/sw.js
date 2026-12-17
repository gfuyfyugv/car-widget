var CACHE = 'car-panel-v18';
var ASSETS = ['./', './index.html', './styles.css', './app.js', './car-viewer.js', './three.min.js', './GLTFLoader.js', './RoomEnvironment.js', './car.glb', './gunslinger.glb', './manifest.webmanifest', './icon-192.png', './icon-512.png', './car-3d.png', './car-top.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(ASSETS); }));
  self.skipWaiting();
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }));
  self.clients.claim();
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // 关键：API 请求绝不缓存，否则车况会一直是旧数据
  if (url.pathname.indexOf('/api/') >= 0) return;

  // 静态资源：网络优先，失败再用缓存，保证更新能生效且离线可用
  e.respondWith(
    fetch(req).then(function (res) {
      if (res && res.status === 200) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
      }
      return res;
    }).catch(function () {
      return caches.match(req).then(function (cached) {
        return cached || caches.match('./index.html');
      });
    })
  );
});
