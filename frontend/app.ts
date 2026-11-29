// Ret godt — frontend entry. Compiled to public/app.js by build.mjs (never edit that file).

declare const __BUILD_TIMESTAMP__: string;

type Vars = Record<string, string | number>;
type Tree = { [key: string]: unknown };

const DEFAULT_LANGUAGE = 'da';
let translations: Tree = {};

/** Danish for now; later the language of the chosen collection (collections.language). */
function currentLanguage(): string {
  return DEFAULT_LANGUAGE;
}

async function loadTranslations(lang: string): Promise<void> {
  const response = await fetch(`/locales/${encodeURIComponent(lang)}.json`);
  if (!response.ok) throw new Error(`Could not load locale ${lang}: ${response.status}`);
  translations = (await response.json()) as Tree;
  document.documentElement.lang = lang;
}

/** Translates "section.key", replacing {name} placeholders. Returns the key when missing. */
function t(key: string, vars: Vars = {}): string {
  let node: unknown = translations;
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object' || !(part in node)) {
      console.warn(`[i18n] Missing translation: ${key}`);
      return key;
    }
    node = (node as Tree)[part];
  }
  if (node && typeof node === 'object' && typeof (node as Tree).text === 'string') node = (node as Tree).text;
  if (typeof node !== 'string') {
    console.warn(`[i18n] Missing translation: ${key}`);
    return key;
  }
  return node.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

/** Fills every data-i18n* attribute in the static markup. */
function updateUI(): void {
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n ?? '');
  });
  document.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder ?? '');
  });
  document.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle ?? '');
  });
  document.querySelectorAll<HTMLElement>('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel ?? ''));
  });
}

/** On preview and local builds, show when the build's last commit was made. */
function showBuildInfo(): void {
  const host = location.hostname;
  const isPreview = host.startsWith('preview.') || host === 'localhost' || host === '127.0.0.1';
  const el = document.getElementById('preview-build-info');
  if (!isPreview || !el || !__BUILD_TIMESTAMP__) return;
  const time = new Date(__BUILD_TIMESTAMP__).toLocaleString(document.documentElement.lang, {
    dateStyle: 'short',
    timeStyle: 'short',
  });
  el.textContent = t('app.previewBuild', { time });
  el.hidden = false;
}

async function init(): Promise<void> {
  try {
    await loadTranslations(currentLanguage());
  } catch (error) {
    // Without texts, filling the markup would show raw keys ("app.name"); keep the page as it is.
    console.error(error);
    return;
  }
  updateUI();
  document.title = t('app.name');
  showBuildInfo();
  document.querySelector('main')?.removeAttribute('aria-busy');
}

void init();
