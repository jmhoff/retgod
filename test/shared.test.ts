import { describe, expect, it } from 'vitest';
import {
  diffLines,
  emptyRecipe,
  flatIngredients,
  guessStepIngredients,
  normaliseStepLinks,
  parseIngredientLine,
  parseRecipeText,
  recipeToText,
  validateRecipe,
  type Ingredient,
  type Recipe,
  type Step,
  type TextLabels,
} from '../shared/recipe.ts';
import { readStepAnswer, stepPrompt } from '../src/import/steps.ts';
import { esc, renderRecipeBody, type RenderLabels } from '../shared/render.ts';
import { cleanEmailText, mainText, recipeFromJsonLd } from '../src/import/clean.ts';
import { normaliseRecipeUrl } from '../src/import/fetch.ts';
import { sniffImageType } from '../src/routes/photos.ts';
import { brownies } from './fixtures.ts';

const words = { minute: (n: number) => `${n} min`, hour: (n: number) => `${n} t`, day: (n: number) => `${n} døgn` };
const textLabels: TextLabels = {
  ingredients: 'Ingredienser', steps: 'Sådan gør du', notes: 'Noter', equipment: 'Udstyr', yield: 'Giver',
  time: 'Tid', tips: 'Tips', about: 'Om opskriften', gaps: 'Det står der ikke', source: 'Kilde',
};
const renderLabels: RenderLabels = {
  ingredients: 'Ingredienser', steps: 'Sådan gør du', notes: 'Noter', note: 'Note', tip: 'Tip', about: 'Om opskriften', gaps: 'Det står der ikke', equipment: 'Udstyr', approx: 'ca.', doneWhen: 'Færdig når',
  source: 'Kilde', words,
};

describe('recipe text form', () => {
  it('round-trips a recipe through the editor text, keeping structure on untouched lines', () => {
    const recipe = brownies();
    const text = recipeToText(recipe, textLabels, words);
    const back = parseRecipeText(text, recipe, textLabels, words);
    expect(back).toEqual(recipe);
  });

  it('parses edited lines', () => {
    const recipe = brownies();
    const text = recipeToText(recipe, textLabels, words).replace('Smelt chokolade og smør over vandbad.', 'Smelt det hele langsomt.') + '\n- Ny note';
    const back = parseRecipeText(text, recipe, textLabels, words);
    expect(back.stepGroups[0]!.steps[0]!.text).toBe('Smelt det hele langsomt.');
    expect(back.stepGroups[0]!.steps[1]!.temperature).toEqual({ value: 170, approx: true }); // untouched step keeps its data
    expect(back.notes.at(-1)).toBe('Ny note');
  });

  it('reads amounts, ranges, fractions, units and notes', () => {
    expect(parseIngredientLine('2–3 spsk. sort peber (groft stødt)')).toEqual({ amount: 2, amountMax: 3, unit: 'spsk.', name: 'sort peber', text: null, note: 'groft stødt' });
    expect(parseIngredientLine('1½ dl mælk')).toMatchObject({ amount: 1.5, unit: 'dl', name: 'mælk' });
    expect(parseIngredientLine('1/2 citron')).toMatchObject({ amount: 0.5, unit: null, name: 'citron' });
    expect(parseIngredientLine('salt, efter behov')).toMatchObject({ amount: null, name: 'salt', text: 'efter behov' });
    expect(parseIngredientLine('8 laurbærblade')).toMatchObject({ amount: 8, unit: null, name: 'laurbærblade' });
  });

  it('diffs line by line', () => {
    expect(diffLines(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'x' },
      { kind: 'same', text: 'c' },
    ]);
  });
});

describe('validation', () => {
  it('fills defaults and rejects bad types', () => {
    const ok = validateRecipe({ title: ' Boller ' });
    expect(ok.ok && ok.recipe).toMatchObject({ title: 'Boller', ingredientGroups: [], times: { active: null, waiting: [] } });
    const bad = validateRecipe({ title: 'x', yield: 'mange', source: { url: 'javascript:alert(1)' } });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.errors).toEqual(expect.arrayContaining(['yield must be an array', 'source.url must be an http(s) URL']));
  });
});

describe('render', () => {
  it('escapes everything from the recipe', () => {
    const evil = { ...brownies(), notes: ['<img src=x onerror=alert(1)>'], source: { kind: 'web' as const, label: '"><script>', url: 'https://ok.example/"onmouseover="x' } };
    const html = renderRecipeBody(evil, renderLabels);
    expect(html).not.toMatch(/<img|<script|"onmouseover/);
    expect(html).toContain(esc('<img src=x onerror=alert(1)>'));
    expect(html).toContain('ca. 170°');
  });
});

describe('import clean-up', () => {
  it('removes mail headers, quotes, addresses and signatures', () => {
    const text = 'Fra: Bror <bror@example.test>\nSendt: 3. maj\nEmne: tærte\n\n> Hej!\n> 500 g rabarber\nSkjul citeret tekst\nDen 3. maj skrev Mor <mor@x.dk>:\n-- \nBror, tlf 12345678';
    expect(cleanEmailText(text)).toBe('Hej!\n500 g rabarber');
  });

  it('reads schema.org Recipe from JSON-LD (also inside @graph), else the main text', () => {
    const html = `<html><head><script type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":"Recipe","name":"Kransekage","recipeYield":"1 top","recipeIngredient":["500 g marcipan","250 g sukker"],"recipeInstructions":[{"@type":"HowToStep","text":"Rør det sammen."}]}]}</script></head><body>x</body></html>`;
    expect(recipeFromJsonLd(html)).toContain('500 g marcipan\n250 g sukker');
    expect(recipeFromJsonLd(html)).toContain('Rør det sammen.');
    const page = '<nav>Menu</nav><article><h1>Boller</h1><p>2 dl&nbsp;mælk</p><script>x()</script></article><footer>©</footer>';
    expect(mainText(page)).toBe('Boller\n2 dl mælk');
  });

  it('drops portion parameters and refuses odd URLs', () => {
    expect(normaliseRecipeUrl('https://www.dk-kogebogen.dk/opskrifter/1/?personer=8&id=3#top').toString()).toBe('https://www.dk-kogebogen.dk/opskrifter/1/?id=3');
    for (const bad of ['ftp://x.dk/a', 'http://localhost/x', 'http://127.0.0.1/x', 'https://user:pw@x.dk/', 'nonsense']) {
      expect(() => normaliseRecipeUrl(bad)).toThrow();
    }
  });
});

describe('photos', () => {
  it('sniffs JPEG and WebP only', () => {
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe('image/jpeg');
    expect(sniffImageType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeNull();
  });
});

describe('editor round trip with multi-line text', () => {
  it('keeps paragraphs in notes, steps, tips and the description', () => {
    const recipe = {
      ...brownies(),
      description: 'Første afsnit.\n\nAndet afsnit.',
      notes: ['Ja – ristede hasselnødder.\n\nRist dem først.', 'Kort note'],
      tips: ['På køl.\nEller i fryseren.', 'Server med is.'],
      gaps: ['Ovntemperaturen er ikke angivet'],
    };
    recipe.stepGroups[0]!.steps[1] = { ...recipe.stepGroups[0]!.steps[1]!, text: 'Bag kagen.\nTjek efter 30 min.' };
    const back = parseRecipeText(recipeToText(recipe, textLabels, words), recipe, textLabels, words);
    expect(back).toEqual(recipe);
  });

  it('keeps lines under an unknown heading as notes', () => {
    const recipe = brownies();
    const back = parseRecipeText(`${recipeToText(recipe, textLabels, words)}\n\n## Variant\nMed hasselnødder`, recipe, textLabels, words);
    expect(back.notes.at(-1)).toBe('Variant: Med hasselnødder');
  });
});

describe('host check', () => {
  it('refuses names that point at private addresses', async () => {
    const { isPublicHost } = await import('../src/import/fetch.ts');
    for (const host of ['localhost.', 'a.localhost', '127.0.0.1.nip.io', 'x.sslip.io', 'printer.local', '10.0.0.1', '[::1]']) {
      expect(isPublicHost(host)).toBe(false);
    }
    expect(isPublicHost('www.dk-kogebogen.dk')).toBe(true);
  });
});

describe('scaling', () => {
  it('scales numeric amounts and the yield, rounds to measurable amounts, leaves words alone', async () => {
    const { scaleRecipe, scaleSteps, roundAmount, formatIngredientAmount } = await import('../shared/recipe.ts');
    const doubled = scaleRecipe(brownies(), 1.5);
    const items = doubled.ingredientGroups[0]!.items;
    expect(doubled.yield[0]!.amount).toBe(60);
    expect(items[0]!.amount).toBe(1125); // 750 × 1.5
    expect(formatIngredientAmount(items[1]!)).toBe('¾ tsk.'); // ½ × 1.5
    expect(items[2]).toEqual(brownies().ingredientGroups[0]!.items[2]); // "efter behov"
    expect(doubled.stepGroups).toEqual(brownies().stepGroups);
    expect(scaleRecipe(brownies(), 1)).toEqual(brownies());
    expect([roundAmount(437.5), roundAmount(2.6), roundAmount(0.3), roundAmount(0.01)]).toEqual([440, 2.5, 0.25, 0.125]);
    // 4 portions step one portion at a time; 40 pieces by factors.
    const four = { ...brownies(), yield: [{ amount: 4, unit: 'personer' }] };
    expect(scaleSteps(four).slice(0, 5)).toEqual([0.25, 0.5, 0.75, 1, 1.25]);
    expect(scaleSteps(brownies())).toContain(0.5);
  });
});

describe('scaled small amounts', () => {
  it('shows measurable fractions, never 0,38', async () => {
    const { scaleRecipe, formatIngredientAmount } = await import('../shared/recipe.ts');
    const tsp = (amount: number, factor: number) =>
      formatIngredientAmount(
        scaleRecipe({ ...brownies(), ingredientGroups: [{ name: null, items: [{ amount, amountMax: null, unit: 'tsk.', name: 'salt', text: null, note: null }] }] }, factor)
          .ingredientGroups[0]!.items[0]!,
      );
    expect([tsp(0.5, 0.75), tsp(0.5, 1.25), tsp(0.5, 0.25), tsp(0.25, 0.25), tsp(1, 1.5)]).toEqual(['½ tsk.', '¾ tsk.', '¼ tsk.', '⅛ tsk.', '1½ tsk.']);
  });
});

describe('tips and gaps', () => {
  it('reads old versions with tips as an object as a list', () => {
    const old = { ...brownies(), tips: { makeAhead: 'Dagen før', storage: null, serving: 'Med is' } };
    const result = validateRecipe(old);
    expect(result.ok && result.recipe.tips).toEqual(['Dagen før', 'Med is']);
  });

  it('edits gaps and tips in the text form', () => {
    const recipe = { ...brownies(), gaps: ['Mængden af smør er ikke angivet', 'Bagetiden mangler'], tips: ['Kan fryses.'] };
    const text = recipeToText(recipe, textLabels, words);
    expect(text).toContain('## Det står der ikke\n- Mængden af smør er ikke angivet');
    const back = parseRecipeText(text.replace('- Bagetiden mangler\n', '').replace(/- Bagetiden mangler$/, ''), recipe, textLabels, words);
    expect(back.gaps).toEqual(['Mængden af smør er ikke angivet']);
    expect(back.tips).toEqual(['Kan fryses.']);
  });

  it('renders tips as cards at the bottom, and gap remove buttons only when asked', () => {
    const recipe = { ...brownies(), gaps: ['<x>'], tips: ['Server lun.'] };
    const html = renderRecipeBody(recipe, renderLabels);
    expect(html).not.toContain('gap-remove');
    expect(html.indexOf('tip-card')).toBeGreaterThan(html.indexOf('steps'));
    const withButtons = renderRecipeBody(recipe, { ...renderLabels, removeGap: 'Fjern' });
    expect(withButtons).toContain('<button class="gap-remove" type="button" data-gap-index="0">Fjern</button>');
    expect(withButtons).toContain('&lt;x&gt;');
  });
});

describe('about (the longer text at the bottom)', () => {
  const about = 'Opskriften er baseret på opvarmning.\nDerudover hjælper det.\n\nLang modning giver stabilisatoren tid.';

  it('round-trips paragraphs through the text form', () => {
    const recipe = { ...brownies(), tips: ['Kan fryses.'], about };
    const text = recipeToText(recipe, textLabels, words);
    expect(text).toContain(`## Om opskriften\n${about}`);
    expect(parseRecipeText(text, recipe, textLabels, words)).toEqual(recipe);
  });

  it('reads plain typed paragraphs, collapsing extra blank lines', () => {
    const text = `# Is\n\n## Om opskriften\nFørste afsnit.\n\n\n\nAndet afsnit\nmed to linjer.\n### Ikke en gruppe\n\nKilde: Mormor`;
    const back = parseRecipeText(text, brownies(), textLabels, words);
    expect(back.about).toBe('Første afsnit.\n\nAndet afsnit\nmed to linjer.\n### Ikke en gruppe');
    expect(back.source.label).toBe('Mormor');
  });

  it('is optional, so old versions read as null', () => {
    const old: Record<string, unknown> = { ...brownies() };
    delete old.about;
    const result = validateRecipe(old);
    expect(result.ok && result.recipe.about).toBeNull();
  });

  it('renders last, before the source, escaped and in paragraphs', () => {
    const recipe = { ...brownies(), tips: ['Server lun.'], about: '<b>Teori</b>\n\nAndet afsnit' };
    const html = renderRecipeBody(recipe, renderLabels);
    expect(html).toContain('<section class="recipe-about"><h2>Om opskriften</h2><p>&lt;b&gt;Teori&lt;/b&gt;</p><p>Andet afsnit</p></section>');
    expect(html.indexOf('recipe-about')).toBeGreaterThan(html.indexOf('tip-card'));
  });
});

describe('ingredients without amounts', () => {
  it('lets a name without amount take the whole line, and shows an amount-less group as a short list', () => {
    const recipe = {
      ...brownies(),
      ingredientGroups: [
        { name: 'Tomatsauce', items: [parseIngredientLine('1 dåse tomater'), parseIngredientLine('peber')] },
        { name: 'Forslag til fyld', items: [parseIngredientLine('røget ost'), parseIngredientLine('nduja')] },
      ],
    };
    const html = renderRecipeBody(recipe, renderLabels);
    expect(html).toContain('<li class="no-amount"><span class="ingredient">peber</span></li>');
    expect(html).toContain('<ul class="ingredients-plain"><li>røget ost</li><li>nduja</li></ul>');
    expect(html).toContain('<span class="amount">1 dåse</span>');
  });

  it('knows small measures as units', () => {
    expect(parseIngredientLine('1 drys peber')).toMatchObject({ amount: 1, unit: 'drys', name: 'peber' });
    expect(parseIngredientLine('2 kviste rosmarin')).toMatchObject({ amount: 2, unit: 'kviste', name: 'rosmarin' });
  });
});

describe('ingredients per step (cook mode)', () => {
  const item = (name: string, amount: number | null = null): Ingredient => ({ amount, amountMax: null, unit: amount === null ? null : 'g', name, text: null, note: null });
  const recipeWith = (ingredientGroups: Recipe['ingredientGroups'], stepGroups: Recipe['stepGroups']): Recipe => ({
    ...emptyRecipe('Test'),
    ingredientGroups,
    stepGroups,
  });
  const step = (text: string): Step => ({ text, method: null, temperature: null, duration: null, doneWhen: null });
  const names = (r: Recipe) => guessStepIngredients(r).map((list) => list.map((i) => flatIngredients(r)[i]!.name));

  it('guesses by the last word and Danish inflected forms', () => {
    expect(names(brownies())).toEqual([['mørk chokolade'], []]);
    const r = recipeWith(
      [{ name: null, items: [item('hvedemel'), item('mel'), item('koldt smør'), item('æg'), item('løg'), item('tomater')] }],
      [{ name: null, steps: [step('Pisk æggene med smørret. Vend melet i.'), step('Steg løgene, og kom tomaterne i mellem tiden.')] }],
    );
    expect(names(r)).toEqual([['mel', 'koldt smør', 'æg'], ['løg', 'tomater']]);
  });

  it('does not match inside other words', () => {
    const r = recipeWith([{ name: null, items: [item('mel'), item('is')] }], [{ name: null, steps: [step('Lad det stå imellem to plader, og server.')] }]);
    expect(names(r)).toEqual([[]]);
  });

  it('ignores accents and reads "resten af ingredienserne" (the whisky sauce)', () => {
    const r = recipeWith(
      [{ name: null, items: ['Smør', 'Tomatpuré', 'Piskefløde', 'Sukker', 'Peber', 'Salt', 'Rosmarin', 'Whisky'].map((n) => item(n)) }],
      [
        {
          name: null,
          steps: [
            step('Smør og tomatpure koges sammen.'),
            step('Resten af ingredienser tilsættes herefter.'),
            step('Saucen småkoger i 2-3 minutter.'),
            step('Saucen sigtes og er klar til servering.'),
          ],
        },
      ],
    );
    expect(guessStepIngredients(r)).toEqual([[0, 1], [2, 3, 4, 5, 6, 7], [], []]);
  });

  it('prefers the ingredient group named like the step group', () => {
    const r = recipeWith(
      [
        { name: 'Dej', items: [item('smør', 200), item('mel', 300)] },
        { name: 'Fyld', items: [item('smør', 50), item('kanel', 10)] },
      ],
      [
        { name: 'Dej', steps: [step('Smuldr smørret i melet.')] },
        { name: 'Fyld', steps: [step('Rør smør og kanel sammen.')] },
        { name: null, steps: [step('Smør formen.')] },
      ],
    );
    expect(guessStepIngredients(r)).toEqual([[0, 1], [2, 3], [0, 2]]);
  });

  it('only accepts links that fit the recipe', () => {
    expect(normaliseStepLinks([[2, 0, 2], []], 2, 3)).toEqual([[0, 2], []]);
    expect(normaliseStepLinks([[0]], 2, 3)).toBeNull(); // a step missing
    expect(normaliseStepLinks([[3], []], 2, 3)).toBeNull(); // no such ingredient
    expect(normaliseStepLinks([[0.5], []], 2, 3)).toBeNull();
    expect(normaliseStepLinks('[[0]]', 1, 3)).toBeNull();
  });

  it('reads the AI answer (1-based) and numbers the prompt the same way', () => {
    const r = brownies();
    expect(readStepAnswer({ steps: [{ step: 1, ingredients: [1, 2] }, { step: 2, ingredients: [] }] }, r)).toEqual([[0, 1], []]);
    expect(readStepAnswer({ steps: [{ step: 1, ingredients: [4] }, { step: 2, ingredients: [] }] }, r)).toBeNull();
    expect(readStepAnswer({ steps: [{ step: 1, ingredients: [1] }] }, r)).toBeNull();
    const prompt = stepPrompt(r, 'da');
    expect(prompt).toContain('1. mørk chokolade (fx Guanaja 70 %)');
    expect(prompt).toContain('3. efter behov flormelis');
    expect(prompt).toContain('2. Bag kagen.');
  });
});
