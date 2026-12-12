// 서비스 워커: 앱 파일을 휴대폰에 저장해 두고, 인터넷이 없어도 열리게 합니다.
const CACHE = 'planner-v2';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'config.js', 'manifest.json', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
));
// 먼저 인터넷에서 최신 파일을 받고, 실패하면 저장해 둔 파일을 씁니다.
self.addEventListener('fetch', e => {
  // 앱 파일만 다룹니다. Supabase 서버와 주고받는 데이터는 건드리지 않아요.
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
      .catch(() => caches.match(e.request))
  );
});
