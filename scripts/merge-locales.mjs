#!/usr/bin/env node
/**
 * Merges split locale files into one file per language:
 *   public/locales/{lang}/*.json → public/locales/{lang}.json  (frontend, fetched at runtime)
 *   src/locales/{lang}/*.json    → src/locales/{lang}.json     (backend, imported by src/i18n.ts)
 *
 * Each section file becomes a top-level key named after the file ("api.json" → "api");
 * "_meta.json" becomes "_meta". Languages are the sub-directories, so adding a language
 * needs no change here. Fails (exit 1) on invalid JSON or when a language lacks a key
 * that English has (or has it empty), so a missing translation never reaches a deploy.
 */
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REFERENCE_LANG = 'en';

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`${path}: ${error.message}`);
  }
}

/** Dotted paths of every filled-in translatable leaf (an object with "text", or a plain string). Empty text counts as missing. */
function leafKeys(value, prefix = '') {
  if (typeof value === 'string') return value.trim() ? [prefix] : [];
  if (!value || typeof value !== 'object') return [];
  if ('text' in value) return typeof value.text === 'string' && value.text.trim() ? [prefix] : [];
  return Object.entries(value).flatMap(([key, child]) => leafKeys(child, prefix ? `${prefix}.${key}` : key));
}

function mergeDir(localesDir) {
  const languages = readdirSync(localesDir).filter((name) => statSync(join(localesDir, name)).isDirectory()).sort();
  const merged = {};
  for (const lang of languages) {
    const langDir = join(localesDir, lang);
    const out = {};
    for (const file of readdirSync(langDir).filter((f) => f.endsWith('.json')).sort()) {
      out[file.slice(0, -'.json'.length)] = readJson(join(langDir, file));
    }
    merged[lang] = out;
  }

  const reference = merged[REFERENCE_LANG];
  if (!reference) throw new Error(`${localesDir}: missing reference language "${REFERENCE_LANG}"`);
  const { _meta: _ignored, ...referenceSections } = reference;
  const expected = leafKeys(referenceSections);
  const problems = [];
  for (const [lang, data] of Object.entries(merged)) {
    const { _meta: _m, ...sections } = data;
    const have = new Set(leafKeys(sections));
    for (const key of expected) if (!have.has(key)) problems.push(`${lang}: missing "${key}"`);
    for (const key of have) if (!expected.includes(key)) problems.push(`${lang}: "${key}" is not in ${REFERENCE_LANG}`);
  }
  if (problems.length) throw new Error(`${localesDir}:\n  ${problems.join('\n  ')}`);

  for (const [lang, data] of Object.entries(merged)) {
    writeFileSync(join(localesDir, `${lang}.json`), JSON.stringify(data, null, 2) + '\n');
  }
  console.log(`  ✓ ${localesDir.replace(ROOT + '/', '')}: ${languages.join(', ')}`);
}

try {
  mergeDir(join(ROOT, 'public/locales'));
  mergeDir(join(ROOT, 'src/locales'));
} catch (error) {
  console.error(`✗ Locale merge failed: ${error.message}`);
  process.exit(1);
}
