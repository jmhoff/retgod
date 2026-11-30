// Labels for the shared recipe renderer and text form, from the frontend translations.
import type { DurationWords, TextLabels } from '../shared/recipe.ts';
import type { RenderLabels } from '../shared/render.ts';
import { t } from './i18n.ts';

export function durationWords(): DurationWords {
  const lang = document.documentElement.lang;
  const n = (value: number) => String(value).replace('.', lang === 'da' ? ',' : '.');
  const word = (one: string, many: string) => (value: number) => t(`recipe.durations.${value === 1 ? one : many}`, { n: n(value) });
  return { minute: word('minute', 'minute'), hour: word('hour', 'hours'), day: word('day', 'days') };
}

const l = (key: string) => t(`recipe.labels.${key}`);

export function renderLabels(): RenderLabels {
  return {
    ingredients: l('ingredients'),
    steps: l('steps'),
    notes: l('notes'),
    note: l('note'),
    tips: l('tips'),
    makeAhead: l('makeAhead'),
    storage: l('storage'),
    serving: l('serving'),
    gaps: l('gaps'),
    equipment: l('equipment'),
    approx: l('approx'),
    doneWhen: l('doneWhen'),
    source: l('source'),
    words: durationWords(),
  };
}

export function textLabels(): TextLabels {
  return {
    ingredients: l('ingredients'),
    steps: l('steps'),
    notes: l('notes'),
    equipment: l('equipment'),
    yield: l('yield'),
    time: l('time'),
    makeAhead: l('makeAhead'),
    storage: l('storage'),
    serving: l('serving'),
    source: l('source'),
  };
}
