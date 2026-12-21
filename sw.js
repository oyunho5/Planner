// 서비스 워커: 앱 파일을 휴대폰에 저장해 두고, 인터넷이 없어도 열리게 합니다.
// 항상 인터넷에서 최신 파일을 먼저 받고(network-first), 인터넷이 없을 때만 저장해 둔 파일을 써요.
// 앱을 고친 뒤에는 아래 CACHE 이름의 숫자를 올리면 폰이 새 버전으로 바꿉니다.
const CACHE = 'planner-v53';
const FILES = ['./', 'index.html', 'style.css', 'style-bento.css', 'app.js', 'config.js', 'manifest.json', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => {
  self.skipWaiting();   // 새 버전이 오면 기다리지 않고 바로 교체
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
});
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())
));
self.addEventListener('fetch', e => {
  // 앱 파일만 다룹니다. Supabase 서버와 주고받는 데이터는 건드리지 않아요.
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    // cache: 'no-cache' = 브라우저가 기억해 둔 옛 파일 말고 서버에 새로 물어보기
    fetch(e.request, { cache: 'no-cache' })
      .then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
      .catch(() => caches.match(e.request))
  );
});

// 서버(send-reminders 함수)가 보낸 일정 알림을 화면에 띄우기
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || '플래너', {
    body: d.body || '', tag: d.tag, icon: 'icon-192.png', badge: 'icon-192.png'
  }));
});
// 알림을 누르면 앱 열기
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then(ws => ws.length ? ws[0].focus() : self.clients.openWindow('./')));
});
