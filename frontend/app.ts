// Ret god — frontend entry. Compiled to public/app.js by build.mjs (never edit that file).
import { api, ApiClientError, errorMessage } from './api.ts';
import { bindAuth, PENDING_INVITE_KEY, setLoginError, showLogin, showScreen } from './auth.ts';
import { bindCollections, renderCollectionName } from './collections.ts';
import { loadTranslations, t, updateUI } from './i18n.ts';
import { currentRoute, navigate, startRouter, type Route } from './router.ts';
import { events, loadMe, state, storage } from './state.ts';
import { $, initDialogs, renderIcons, showToast } from './ui.ts';
import { bindAdd, showAdd } from './views/add.ts';
import { bindEditor } from './views/editor.ts';
import { bindList, refreshList, resetListFilters } from './views/list.ts';
import { bindRecipe, showRecipe } from './views/recipe.ts';

declare const __BUILD_TIMESTAMP__: string;

function showView(name: 'list' | 'add' | 'recipe'): void {
  for (const view of ['list', 'add', 'recipe'] as const) $(`view-${view}`).hidden = view !== name;
}

async function onRoute(route: Route): Promise<void> {
  if (!state.me) return;
  document.title = t('app.name');
  if (route.name === 'recipe') {
    showView('recipe');
    await showRecipe(route.id);
  } else if (route.name === 'add') {
    showView('add');
    showAdd();
  } else {
    showView('list');
    await refreshList();
  }
}

/** After login or on start: accept a pending invitation, then show the right screen. */
async function enterApp(): Promise<void> {
  const invite = storage.get(PENDING_INVITE_KEY);
  if (invite && state.me) {
    storage.set(PENDING_INVITE_KEY, null);
    try {
      const joined = await api<{ collection_id: string; collection_name: string }>('POST', '/api/invites/accept', { token: invite });
      await loadMe();
      showToast(t('collections.joined', { name: joined.collection_name }));
    } catch (error) {
      showToast(errorMessage(error), 'error');
    }
  }
  if (!state.me) return showLogin();
  if (!state.me.user.name) {
    showScreen('name');
    $<HTMLInputElement>('input-name').focus();
    return;
  }
  renderCollectionName();
  showScreen('app');
  await onRoute(currentRoute());
}

/** /join?token=… — keep the token through login, and take it out of the address bar. */
function captureInvite(): void {
  const url = new URL(location.href);
  const token = url.searchParams.get('token');
  if (url.pathname === '/join' && token) storage.set(PENDING_INVITE_KEY, token);
  if (url.pathname === '/join') history.replaceState(null, '', '/');
}

/** On preview and local builds, show when the build's last commit was made. */
function showBuildInfo(): void {
  const host = location.hostname;
  const isPreview = host.startsWith('preview.') || host === 'localhost' || host === '127.0.0.1';
  const el = document.getElementById('preview-build-info');
  if (!isPreview || !el || !__BUILD_TIMESTAMP__) return;
  const time = new Date(__BUILD_TIMESTAMP__).toLocaleString(document.documentElement.lang, { dateStyle: 'short', timeStyle: 'short' });
  el.textContent = t('app.previewBuild', { time });
  el.hidden = false;
}

/** The service worker (sw/sw.ts) makes the app installable and lets it start offline. */
function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch((error: unknown) => console.error('[sw]', error));
}

async function init(): Promise<void> {
  registerServiceWorker();
  captureInvite();
  try {
    // Danish for now; later the language of the chosen collection.
    await loadTranslations('da');
  } catch (error) {
    // Without texts, filling the markup would show raw keys ("app.name"); keep the page as it is.
    console.error(error);
    return;
  }
  updateUI();
  renderIcons();
  initDialogs();
  showBuildInfo();
  bindAuth(enterApp);
  bindCollections();
  bindEditor();
  bindList();
  bindAdd();
  bindRecipe();
  startRouter((route) => void onRoute(route));

  events.addEventListener('collection-changed', () => {
    resetListFilters();
    if (currentRoute().name === 'list') void refreshList();
    else navigate('/');
  });
  events.addEventListener('logged-out', () => resetListFilters());

  try {
    await loadMe();
  } catch (error) {
    showScreen('login');
    setLoginError(errorMessage(error));
    // Started offline (from the home screen, say): try again once the network is back.
    if (error instanceof ApiClientError && error.code === 'NETWORK') {
      window.addEventListener('online', () => location.reload(), { once: true });
    }
    return;
  }
  await enterApp();
}

void init();
