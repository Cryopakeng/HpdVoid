// Void Games service worker: installable + offline. Bump VERSION to force a refresh of the shell.
const VERSION = 'v320';
const CACHE = 'void-games-' + VERSION;
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'sync.js', 'achievements.js', 'achievements.html', 'icon-192.png', 'icon-512.png', 'favicon.png'];
const EXT = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('void-games-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

async function rangeFrom(resp, req) {
  const r = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') || ''); if (!r) return resp;
  const buf = await resp.arrayBuffer(), size = buf.byteLength;
  let s = r[1] === '' ? size - +r[2] : +r[1], e = r[1] !== '' && r[2] !== '' ? +r[2] : size - 1;
  e = Math.min(e, size - 1);
  return new Response(buf.slice(s, e + 1), { status: 206, headers: { 'Content-Type': resp.headers.get('Content-Type') || 'application/octet-stream', 'Content-Range': `bytes ${s}-${e}/${size}`, 'Content-Length': String(e - s + 1) } });
}

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET') return;
  const same = url.origin === self.location.origin;
  if (!same && !EXT.includes(url.hostname)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = same ? new Request(url.origin + url.pathname) : req;       // ignore ?query on our own files
    const hit = await cache.match(key, { ignoreSearch: same });
    const net = fetch(req.headers.has('range') ? new Request(req.url) : req, (req.mode === 'navigate' || /\.(js|json|html)$/.test(url.pathname)) ? { cache: 'no-cache' } : undefined).then(r => { if (r && (r.ok || r.type === 'opaque') && r.status !== 206) cache.put(key, r.clone()); return r; }).catch(() => null);
    if (req.mode === 'navigate') {            // pages: network first, cached copy when offline
      const r = await net; if (r) return r;
      return hit || (await cache.match('index.html')) || Response.error();
    }
    if (same && /\.(js|json)$/.test(url.pathname) && !req.headers.has('range')) {   // scripts: network first too, so a page never runs an older script than itself
      const r = await net; if (r) return r;
      return hit || Response.error();
    }
    if (hit) { e.waitUntil(net); return req.headers.has('range') ? rangeFrom(hit, req) : hit; }   // assets: cached first
    const r = await net; if (!r) return Response.error();
    return req.headers.has('range') && r.status === 200 ? rangeFrom(r, req) : r;
  })());
});

// "Save for offline": download every game file into the cache
self.addEventListener('message', e => {
  if (!e.data || e.data.type !== 'cache-all') return;
  e.waitUntil((async () => {
    const say = m => self.clients.matchAll().then(cs => cs.forEach(c => c.postMessage(m)));
    try {
      const list = await (await fetch('offline-files.json', { cache: 'no-store' })).json();
      const cache = await caches.open(CACHE);
      const all = [...list.shell, ...list.games, ...list.external];
      let done = 0, failed = 0;
      const one = async f => {
        try {
          const isExt = f.startsWith('http'); const u = isExt ? f : new URL(f, self.registration.scope).href;
          const r = await fetch(u); if (!r.ok) throw 0;
          const key = isExt ? u : new URL(u).origin + new URL(u).pathname;
          await cache.put(key, r.clone());
          if (isExt && u.includes('fonts.googleapis.com')) {            // also grab the font files the CSS points to
            const css = await r.text();
            for (const m of css.matchAll(/url\((https:[^)]+)\)/g)) { try { const fr = await fetch(m[1]); if (fr.ok) await cache.put(m[1], fr); } catch (e) {} }
          }
        } catch (err) { failed++; }
        done++; if (done % 10 === 0 || done === all.length) say({ type: 'cache-progress', done, total: all.length, failed });
      };
      const q = all.slice(); await Promise.all(Array.from({ length: 6 }, async () => { while (q.length) await one(q.shift()); }));
      say({ type: 'cache-done', total: all.length, failed });
    } catch (err) { say({ type: 'cache-error' }); }
  })());
});
