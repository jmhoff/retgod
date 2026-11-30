// Path routing with the History API: / (list), /ny (new recipe), /opskrift/<id> (one recipe).
// The Worker answers every such path with the app shell (isAppNavigation in src/index.ts).

export type Route = { name: 'list' } | { name: 'add' } | { name: 'recipe'; id: string };

export function parseRoute(path: string): Route {
  const recipe = path.match(/^\/opskrift\/([0-9a-f-]{36})\/?$/);
  if (recipe?.[1]) return { name: 'recipe', id: recipe[1] };
  if (/^\/ny\/?$/.test(path)) return { name: 'add' };
  return { name: 'list' };
}

let onChange: (route: Route) => void = () => {};

export function startRouter(handler: (route: Route) => void): void {
  onChange = handler;
  window.addEventListener('popstate', () => onChange(parseRoute(location.pathname)));
  // In-app links: <a href="/…" data-link>. data-back goes back when we came from inside the app.
  document.addEventListener('click', (event) => {
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[data-link]');
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    if (link.hasAttribute('data-back')) goBack(link.getAttribute('href') ?? '/');
    else navigate(link.getAttribute('href') ?? '/');
  });
}

export function navigate(path: string, replace = false): void {
  const st = { inApp: true };
  if (replace) history.replaceState(st, '', path);
  else history.pushState(st, '', path);
  window.scrollTo(0, 0);
  onChange(parseRoute(path));
}

/** Back to where the user came from if that was in the app, else to `fallback`. */
export function goBack(fallback = '/'): void {
  if ((history.state as { inApp?: boolean } | null)?.inApp && history.length > 1) history.back();
  else navigate(fallback, true);
}

export const currentRoute = (): Route => parseRoute(location.pathname);
