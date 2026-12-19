// Office Chat service worker: makes the app installable and shows a friendly page when the server cannot be reached.
// It never caches chat data, uploads, downloads or the live connection - only the small app shell.
const V = 'office-chat-shell-v8';
const SHELL = ['/', '/app.js', '/styles.css', '/ethcal.js', '/files.js', '/helpdesk.js', '/offline.html', '/icon-192.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || /^\/(socket\.io|uploads|library|upload|health)/.test(u.pathname)) return;
  e.respondWith(
    fetch(r).then(res => {
      if (res.ok && SHELL.includes(u.pathname)) { const copy = res.clone(); caches.open(V).then(c => c.put(r, copy)); }
      return res;
    }).catch(() => (r.mode === 'navigate' ? caches.match('/offline.html') : caches.match(r).then(m => m || Response.error())))
  );
});
// Tapping a notification brings the app to the front (or opens it).
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => cs.length ? cs[0].focus() : self.clients.openWindow('/')));
});
