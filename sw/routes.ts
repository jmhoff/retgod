// Which requests the service worker answers, kept apart from sw.ts so it can be tested.

/** The app shell: enough to start the app without a network. Cached on install. */
export const SHELL = [
  '/',
  '/app.css',
  '/app.js',
  '/locales/da.json',
  '/fonts/bricolage-grotesque.woff2',
  '/fonts/hanken-grotesk.woff2',
  '/fonts/hanken-grotesk-italic.woff2',
  '/icons/icon-192.png',
];

export type Strategy = 'shell' | 'static' | 'none';

/**
 * - 'shell': an app page (navigation) — network first, the cached '/' when offline.
 * - 'static': one of the shell files — network first, the cached copy when offline.
 * - 'none': everything else goes straight to the network and is never stored. That covers
 *   the API (private data, photos with Cache-Control: private) and the public share pages.
 */
export function strategyFor(method: string, mode: string, url: URL, origin: string): Strategy {
  if (method !== 'GET' || url.origin !== origin) return 'none';
  const path = url.pathname;
  if (path === '/api' || path.startsWith('/api/') || path.startsWith('/d/') || path === '/sw.js') return 'none';
  if (mode === 'navigate') return 'shell';
  return SHELL.includes(path) && url.search === '' ? 'static' : 'none';
}
