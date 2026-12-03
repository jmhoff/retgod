// Cook mode: which ingredients each step uses. The AI reads the recipe the way a cook would
// ("resten af ingredienserne", "tomatpure" for "Tomatpuré", "det tørre") and answers with
// numbers only, so it can never change the recipe. Saved beside the version, once.
import { countSteps, flatIngredients, normaliseStepLinks, type Recipe, type StepLinks } from '../../shared/recipe.ts';
import { t, type Locale } from '../i18n.ts';
import { generateJson, GeminiError } from '../services/gemini.ts';
import type { Env } from '../types.ts';

/** The numbered lists the AI sees: ingredients 1…n with their group, steps 1…m with theirs. */
export function stepPrompt(recipe: Recipe, locale: Locale): string {
  let n = 0;
  const ingredients = recipe.ingredientGroups
    .flatMap((group) =>
      group.items.map((item) => {
        n++;
        const words = [item.amount === null ? item.text : null, item.name, item.note ? `(${item.note})` : null].filter(Boolean).join(' ');
        return `${n}. ${words}${group.name ? ` [${group.name}]` : ''}`;
      }),
    )
    .join('\n');
  let m = 0;
  const steps = recipe.stepGroups
    .flatMap((group) => group.steps.map((step) => `${++m}. ${step.text.replace(/\s*\n\s*/g, ' ')}${group.name ? ` [${group.name}]` : ''}`))
    .join('\n');
  return t(locale, 'ai.steps.user', { title: recipe.title, ingredients, steps });
}

/** The answer as StepLinks (0-based), or null if it does not fit the recipe. */
export function readStepAnswer(answer: unknown, recipe: Recipe): StepLinks | null {
  const steps = (answer as { steps?: unknown } | null)?.steps;
  if (!Array.isArray(steps)) return null;
  // 1-based in the prompt, 0-based in storage.
  const lists = steps.map((step) => {
    const list = (step as { ingredients?: unknown } | null)?.ingredients;
    return Array.isArray(list) ? list.map((n) => (typeof n === 'number' ? n - 1 : -1)) : null;
  });
  return normaliseStepLinks(lists, countSteps(recipe), flatIngredients(recipe).length);
}

const SCHEMA = {
  type: 'object',
  properties: {
    steps: {
      type: 'array',
      items: {
        type: 'object',
        properties: { step: { type: 'integer' }, ingredients: { type: 'array', items: { type: 'integer' } } },
        required: ['step', 'ingredients'],
      },
    },
  },
  required: ['steps'],
};

/**
 * Asks the AI which ingredients each step uses, retrying once with a bad answer. Null when the
 * AI is not set up or fails: cook mode then uses guessStepIngredients(), and nothing is saved.
 */
export async function linkStepIngredients(env: Env, recipe: Recipe, locale: Locale): Promise<StepLinks | null> {
  const prompt = stepPrompt(recipe, locale);
  const base = { system: t(locale, 'ai.steps.system'), responseSchema: SCHEMA, tag: 'recipe-steps', temperature: 0, thinkingLevel: 'low' as const, timeoutMs: 45_000 };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const answer = await generateJson<unknown>(env, {
        ...base,
        prompt: attempt === 0 ? prompt : `${prompt}\n\n${t(locale, 'ai.steps.retry', { steps: countSteps(recipe), ingredients: flatIngredients(recipe).length })}`,
      });
      const links = readStepAnswer(answer, recipe);
      if (links) return links;
    } catch (error) {
      if (!(error instanceof GeminiError)) throw error;
      // The reason only: the model's own words may echo recipe text.
      console.error(`[ai] recipe-steps: ${error.reason}`);
      if (error.reason === 'not_configured') return null;
    }
  }
  return null;
}
