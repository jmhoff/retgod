import { emptyRecipe, type Recipe } from '../shared/recipe.ts';

export function brownies(): Recipe {
  return {
    ...emptyRecipe('Brownies med valnødder'),
    yield: [{ amount: 40, unit: 'stk.' }],
    ingredientGroups: [
      {
        name: null,
        items: [
          { amount: 750, amountMax: null, unit: 'g', name: 'mørk chokolade', text: null, note: 'fx Guanaja 70 %' },
          { amount: 0.5, amountMax: null, unit: 'tsk.', name: 'havsalt', text: null, note: null },
          { amount: null, amountMax: null, unit: null, name: 'flormelis', text: 'efter behov', note: null },
        ],
      },
    ],
    stepGroups: [
      {
        name: null,
        steps: [
          { text: 'Smelt chokolade og smør over vandbad.', method: null, temperature: null, duration: null, doneWhen: null },
          { text: 'Bag kagen.', method: 'bake', temperature: { value: 170, approx: true }, duration: { min: 'PT40M', max: null }, doneWhen: 'den er fast i kanten' },
        ],
      },
    ],
    notes: ['1/3 portion giver 16 muffins. <b>Ikke HTML</b>'],
    source: { kind: 'person', label: 'Meyer', url: null },
  };
}
