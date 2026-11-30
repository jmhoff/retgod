// Ret god — service worker, compiled to public/sw.js by build.mjs (never edit that file).
// It makes the app installable and lets it start offline. It stores only the app shell
// (markup, script, styles, texts, fonts) — never API answers or photos, so nothing private
// is kept on the device and logging out leaves nothing behind.
import { SHELL, strategyFor } from './routes.ts';

declare const self: ServiceWorkerGlobalScope;
declare const __BUILD_TIMESTAMP__: string;

const CACHE = `retgod-shell-${__BUILD_TIMESTAMP__}`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(SHELL.map((path) => new Request(path, { cache: 'reload' })));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const strategy = strategyFor(request.method, request.mode, new URL(request.url), self.location.origin);
  if (strategy === 'none') return;
  // Network first, so an online user always gets the newest version; the cache is only the
  // offline fallback. App pages fall back to the shell ('/'), which routes on the client.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const response = await fetch(request);
        if (strategy === 'static' && response.ok && response.type === 'basic' && !response.redirected) {
          event.waitUntil(cache.put(request, response.clone()));
        }
        return response;
      } catch (error) {
        const cached = await cache.match(strategy === 'shell' ? '/' : request);
        if (cached) return cached;
        throw error;
      }
    })(),
  );
});
