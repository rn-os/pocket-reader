// Pocket Reader service worker.
// 1. Offline: page files network first (so updates arrive), runtime files cache first.
// 2. Cross-origin isolation: adds COOP/COEP headers (GitHub Pages can't), so the CPU voice engine
//    can use several cores. The voice model itself is cached by the voice library, not here.
const SHELL = 'pr-shell-v1', BIG = 'pr-big-v1';
const SHELL_FILES = ['./', 'index.html', 'app.js', 'parse.js', 'text.js', 'tts-worker.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
const RUNTIME_FILES = ['vendor/kokoro.web.js', 'vendor/ort-wasm-simd-threaded.jsep.mjs', 'vendor/ort-wasm-simd-threaded.jsep.wasm', 'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs', 'vendor/jszip.min.js', 'vendor/lame.min.js'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    await (await caches.open(SHELL)).addAll(SHELL_FILES);
    await (await caches.open(BIG)).addAll(RUNTIME_FILES);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('pr-') && k !== SHELL && k !== BIG) await caches.delete(k);
    await self.clients.claim();
  })());
});

function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaque') return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (e.request.cache === 'only-if-cached' && e.request.mode !== 'same-origin') return;
  const big = url.pathname.includes('/vendor/');
  e.respondWith((big ? cacheFirst(e.request) : networkFirst(e.request)).then(isolate));
});

async function cacheFirst(req) {
  const cache = await caches.open(BIG);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) await cache.put(req, res.clone());
  return res;
}

async function networkFirst(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res.ok && !new URL(req.url).hash) await cache.put(req, res.clone());
    return res;
  } catch (err) {
    return (await cache.match(req, { ignoreSearch: true })) || (await cache.match('index.html')) || Response.error();
  }
}
