import { describe, expect, it } from 'vitest';
import { localeFromHeader, t } from '../src/i18n.ts';

describe('localeFromHeader', () => {
  it('defaults to Danish', () => {
    expect(localeFromHeader(null)).toBe('da');
    expect(localeFromHeader('fr-FR,fr;q=0.9')).toBe('da');
  });
  it('honours quality values', () => {
    expect(localeFromHeader('da;q=0.5,en-GB;q=0.9')).toBe('en');
    expect(localeFromHeader('en;q=0,da')).toBe('da');
  });
  it('gives Norwegian and Swedish readers Danish', () => {
    expect(localeFromHeader('nb-NO,en;q=0.8')).toBe('da');
  });
});

describe('t', () => {
  it('translates and falls back to the key', () => {
    expect(t('da', 'api.errors.NOT_FOUND')).toBe('Siden findes ikke.');
    expect(t('en', 'api.errors.NOT_FOUND')).toBe('Not found.');
    expect(t('da', 'api.doesNotExist')).toBe('api.doesNotExist');
  });
});
