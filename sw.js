// Сервис-воркер: приложение работает без интернета после первого открытия
const CACHE = 'kabinety-v3';
const SHELL = ['./', './index.html', './import.js', './manifest.webmanifest', './icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== 'kabinety-share').map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // «Поделиться» -> файлы из другого приложения (Telegram, галерея, почта…)
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      const fd = await e.request.formData();
      const c = await caches.open('kabinety-share');
      let i = 0;
      for (const f of fd.getAll('files')) {
        if (!(f instanceof File)) continue;
        await c.put(`./shared/${Date.now()}-${i++}`, new Response(f, { headers: { 'x-name': encodeURIComponent(f.name), 'content-type': f.type || 'application/octet-stream' } }));
      }
      const txt = [fd.get('title'), fd.get('text'), fd.get('url')].filter(Boolean).join('\n');
      if (!i && txt) await c.put(`./shared/${Date.now()}-t`, new Response(txt, { headers: { 'x-name': encodeURIComponent('текст.txt'), 'content-type': 'text/plain' } }));
      return Response.redirect('./?shared=1', 303);
    })());
    return;
  }
  if (e.request.method !== 'GET') return;
  // сначала сеть (чтобы обновления приходили), без сети — кэш; библиотеки тоже кэшируются
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok && (url.origin === location.origin || /cdn\.(jsdelivr\.net|sheetjs\.com)/.test(url.host))) {
        const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy));
      }
      return r;
    }).catch(() => caches.match(e.request).then(r => r || (e.request.mode === 'navigate' ? caches.match('./index.html') : Response.error())))
  );
});
