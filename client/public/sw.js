// Service worker — התראות דחיפה (server/services/webPush.js) + מסך "אין חיבור".
// בכוונה בלי מטמון לתוכן: האתר נטען תמיד מהשרת כרגיל. המטמון היחיד הוא offline.html
// שמוצג רק כשטעינת עמוד נכשלת בגלל חוסר חיבור.
const OFFLINE_CACHE = 'pli-offline-v1';
const OFFLINE_FILES = ['/offline.html', '/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(OFFLINE_CACHE).then((c) => c.addAll(OFFLINE_FILES)).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('pli-offline-') && k !== OFFLINE_CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim())
));

// רק ניווט בין עמודים. כל בקשה אחרת (API, תמונות, סקריפטים) עוברת ישר לרשת.
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(async () => (await caches.match('/offline.html')) || Response.error()));
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'פוקר ישראל', {
    body: d.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: d.tag || 'pokerisrael',
    lang: 'he',
    dir: 'rtl',
    data: { url: d.url || '/' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if ('focus' in w) {
        try { await w.navigate(url); } catch { /* חלון אחר */ }
        return w.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});
