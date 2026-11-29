// Backend translations. The merged files are generated from src/locales/{lang}/ by
// scripts/merge-locales.mjs (run by build, typecheck and test).
import da from './locales/da.json';
import en from './locales/en.json';

export type Locale = 'da' | 'en';
export const DEFAULT_LOCALE: Locale = 'da';

type Tree = { [key: string]: unknown };
const translations: Record<Locale, Tree> = { da, en };

/**
 * Picks the first supported language from an Accept-Language header.
 * Ret godt is Danish first, so anything unsupported gets Danish, not English.
 * Later the collection's own language will take over (collections.language).
 */
export function localeFromHeader(header: string | null): Locale {
  if (!header) return DEFAULT_LOCALE;
  const wanted = header
    .split(',')
    .map((part) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      return { lang: tag.toLowerCase().split('-')[0] ?? '', q: q ? Number(q.slice(2)) : 1 };
    })
    .filter((entry) => entry.lang && entry.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { lang } of wanted) {
    if (lang === 'da' || lang === 'en') return lang;
    // Norwegian and Swedish readers understand Danish better than English.
    if (lang === 'nb' || lang === 'nn' || lang === 'no' || lang === 'sv') return 'da';
  }
  return DEFAULT_LOCALE;
}

function lookup(tree: Tree, key: string): string | undefined {
  let node: unknown = tree;
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object' || !(part in node)) return undefined;
    node = (node as Tree)[part];
  }
  if (node && typeof node === 'object' && typeof (node as Tree).text === 'string') return (node as Tree).text as string;
  return typeof node === 'string' ? node : undefined;
}

/** Translates `key` ("api.errors.NOT_FOUND"), falling back to English, then to the key itself. */
export function t(locale: Locale, key: string, vars: Record<string, string | number> = {}): string {
  const text = lookup(translations[locale], key) ?? lookup(translations.en, key);
  if (text === undefined) {
    console.warn(`[i18n] Missing translation: ${key}`);
    return key;
  }
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}
