/* Clay.ref service worker — funciona offline e recebe imagens compartilhadas no Android */
const VERSION = 'clayref-v1';
const ASSETS = [
  './',
  'index.html',
  'app.css',
  'app.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== 'clayref-share').map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;

  // Android: "Compartilhar → Clay.ref"
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      const scope = self.registration.scope;
      try {
        const fd = await e.request.formData();
        const cache = await caches.open('clayref-share');
        let i = 0;
        for (const f of fd.getAll('images')) {
          if (f && f.size) await cache.put(`${scope}__shared/img-${Date.now()}-${i++}`, new Response(f, { headers: { 'content-type': f.type || 'image/*' } }));
        }
        const text = [fd.get('url'), fd.get('text')].filter(Boolean).join(' ');
        if (text) await cache.put(`${scope}__shared/text-${Date.now()}`, new Response(text));
      } catch (err) { /* ignora e abre o app mesmo assim */ }
      return Response.redirect(`${scope}?share=1`, 303);
    })());
    return;
  }

  if (e.request.method !== 'GET') return;

  // rede primeiro (atualizações chegam na hora); sem internet, usa o cache
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const res = await fetch(e.request, { cache: 'no-cache' });
      if (res.ok && !url.search) cache.put(e.request, res.clone());
      return res;
    } catch (err) {
      const cached = await cache.match(e.request, { ignoreSearch: true });
      if (cached) return cached;
      throw err;
    }
  })());
});
