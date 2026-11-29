// Frontend translations: /locales/{lang}.json, merged from public/locales/{lang}/ at build.
type Vars = Record<string, string | number>;
type Tree = { [key: string]: unknown };

let translations: Tree = {};

export async function loadTranslations(lang: string): Promise<void> {
  const response = await fetch(`/locales/${encodeURIComponent(lang)}.json`);
  if (!response.ok) throw new Error(`Could not load locale ${lang}: ${response.status}`);
  translations = (await response.json()) as Tree;
  document.documentElement.lang = lang;
}

export function hasTranslation(key: string): boolean {
  return lookup(key) !== undefined;
}

function lookup(key: string): string | undefined {
  let node: unknown = translations;
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Tree)[part];
  }
  if (node && typeof node === 'object' && typeof (node as Tree).text === 'string') node = (node as Tree).text;
  return typeof node === 'string' ? node : undefined;
}

/** Translates "section.key", replacing {name} placeholders. Returns the key when missing. */
export function t(key: string, vars: Vars = {}): string {
  const text = lookup(key);
  if (text === undefined) {
    console.warn(`[i18n] Missing translation: ${key}`);
    return key;
  }
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}

/** Fills every data-i18n* attribute in the static markup. */
export function updateUI(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n ?? '');
  });
  root.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder ?? '');
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle ?? '');
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel ?? ''));
  });
}
