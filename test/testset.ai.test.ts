// The import test set (plan): the five example recipes through the real import pipeline and
// the real model. Skipped unless AI_TESTSET=1 (`npm run testset`), since it needs a Cloudflare
// login and costs AI calls. Results go to test/testset/results/ for comparison over time.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import { validateRecipe, type Recipe } from '../shared/recipe.ts';
import { cleanEmailText, textFromHtml } from '../src/import/clean.ts';
import { fetchPage, normaliseRecipeUrl } from '../src/import/fetch.ts';
import { linkStepIngredients } from '../src/import/steps.ts';
import { structureRecipe } from '../src/import/structure.ts';
import type { Env } from '../src/types.ts';

const DIR = 'test/testset';
const inputs = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith('.txt') || f.endsWith('.url')) : [];

describe.skipIf(process.env.AI_TESTSET !== '1')('import test set (real AI)', () => {
  it.each(inputs.length ? inputs : ['(no inputs)'])('%s', async (file) => {
    if (!inputs.length) throw new Error(`Put the example recipes in ${DIR}/ (see README.md there)`);
    const proxy = await getPlatformProxy<Env>({ environment: 'preview', remoteBindings: true });
    try {
      const env = { ...proxy.env, APP_ENV: 'preview' } as Env;
      const raw = readFileSync(`${DIR}/${file}`, 'utf8').trim();
      let text: string;
      let sourceUrl: string | null = null;
      if (file.endsWith('.url')) {
        const url = normaliseRecipeUrl(raw);
        sourceUrl = url.toString();
        text = textFromHtml(await fetchPage(env, url));
      } else {
        text = cleanEmailText(raw);
      }
      const result = await structureRecipe(env, { text, locale: 'da', existingTags: [], sourceUrl });
      const check = validateRecipe(result.recipe);
      mkdirSync(`${DIR}/results`, { recursive: true });
      writeFileSync(`${DIR}/results/${file.replace(/\.(txt|url)$/, '')}.json`, JSON.stringify({ ...result, schemaOk: check.ok }, null, 2) + '\n');
      expect(check.ok).toBe(true);
    } finally {
      await proxy.dispose();
    }
  }, 180_000);
});

// Cook mode: which ingredients each step uses. Each case is a recipe with the answer a cook
// would give (`expected`, 1-based). The run fails only if the AI gives no usable answer; how
// many steps match is written to results/steps-<name>.json for comparison over time.
const STEPS_DIR = `${DIR}/steps`;
const stepCases = existsSync(STEPS_DIR) ? readdirSync(STEPS_DIR).filter((f) => f.endsWith('.json')) : [];

describe.skipIf(process.env.AI_TESTSET !== '1')('step ingredients test set (real AI)', () => {
  it.each(stepCases)('%s', async (file) => {
    const proxy = await getPlatformProxy<Env>({ environment: 'preview', remoteBindings: true });
    try {
      const env = { ...proxy.env, APP_ENV: 'preview' } as Env;
      const { recipe, expected } = JSON.parse(readFileSync(`${STEPS_DIR}/${file}`, 'utf8')) as { recipe: Recipe; expected: number[][] };
      const links = await linkStepIngredients(env, recipe, 'da');
      const got = links?.map((list) => list.map((i) => i + 1)) ?? null;
      const steps = recipe.stepGroups.flatMap((g) => g.steps).map((step, i) => ({
        text: step.text,
        expected: expected[i],
        got: got?.[i] ?? null,
        match: JSON.stringify(expected[i]) === JSON.stringify(got?.[i]),
      }));
      mkdirSync(`${DIR}/results`, { recursive: true });
      writeFileSync(
        `${DIR}/results/steps-${file.replace(/\.json$/, '')}.json`,
        JSON.stringify({ matched: `${steps.filter((s) => s.match).length}/${steps.length}`, steps }, null, 2) + '\n',
      );
      expect(links).not.toBeNull();
    } finally {
      await proxy.dispose();
    }
  }, 180_000);
});
