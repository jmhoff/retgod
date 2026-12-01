// Import step 3–4 — structure with AI, validate, retry once with the errors (plan).
// Also the prompt field: an edit proposal or an answer. Nothing here saves anything.
import { validateRecipe, type Recipe } from '../../shared/recipe.ts';
import { t, type Locale } from '../i18n.ts';
import { ApiError } from '../lib/http.ts';
import { generateJson, GeminiError, type GeminiJsonRequest } from '../services/gemini.ts';
import type { Env } from '../types.ts';

const MAX_INPUT_CHARS = 30_000;

/** AI failures become API errors without any detail from the model (it may echo recipe text). */
async function ask<T>(env: Env, req: GeminiJsonRequest): Promise<T> {
  try {
    return await generateJson<T>(env, req);
  } catch (error) {
    if (error instanceof GeminiError) {
      console.error(`[ai] ${req.tag}: ${error.reason}`);
      throw new ApiError(error.reason === 'not_configured' ? 503 : 502, error.reason === 'not_configured' ? 'AI_UNAVAILABLE' : 'AI_FAILED');
    }
    throw error;
  }
}

const strings = (value: unknown, max: number, maxLength: number): string[] =>
  Array.isArray(value)
    ? value
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= maxLength)
        .map((v) => v.trim())
        .slice(0, max)
    : [];

export interface Structured {
  recipe: Recipe;
  tags: string[];
  suggestions: string[];
  /** Word-for-word transcription, when the recipe came from photos. */
  transcript: string | null;
}

export type ImportImage = { mimeType: 'image/jpeg' | 'image/webp'; data: string };

export async function structureRecipe(
  env: Env,
  args: { text: string; locale: Locale; existingTags: string[]; sourceUrl: string | null; images?: ImportImage[] },
): Promise<Structured> {
  const fromPhotos = Boolean(args.images?.length);
  const system = [
    t(args.locale, 'ai.import.system'),
    fromPhotos ? t(args.locale, 'ai.import.fromPhoto') : null,
    args.existingTags.length ? t(args.locale, 'ai.import.existingTags', { tags: args.existingTags.join(', ') }) : t(args.locale, 'ai.import.noTags'),
  ]
    .filter(Boolean)
    .join('\n\n');
  const prompt = fromPhotos ? t(args.locale, 'ai.import.photoPrompt') : args.text.slice(0, MAX_INPUT_CHARS);
  const base = {
    system,
    images: args.images,
    tag: fromPhotos ? 'recipe-import-photo' : 'recipe-import',
    temperature: 0.1,
    thinkingLevel: 'low' as const,
    timeoutMs: fromPhotos ? 120_000 : 90_000,
  };

  let answer = await ask<{ recipe?: unknown; tags?: unknown; suggestions?: unknown; transcript?: unknown }>(env, { ...base, prompt });
  let result = validateRecipe(answer.recipe);
  if (!result.ok) {
    const retry = `${prompt}\n\n${t(args.locale, 'ai.import.retry', { errors: result.errors.slice(0, 15).join('\n') })}`;
    answer = await ask(env, { ...base, prompt: retry });
    result = validateRecipe(answer.recipe);
    if (!result.ok) throw new ApiError(502, 'AI_FAILED');
  }
  const recipe = result.recipe;
  if (args.sourceUrl) recipe.source = { kind: 'web', label: recipe.source.label ?? new URL(args.sourceUrl).hostname.replace(/^www\./, ''), url: args.sourceUrl };
  const transcript = typeof answer.transcript === 'string' ? answer.transcript.trim().slice(0, 30_000) || null : null;
  return { recipe, tags: strings(answer.tags, 4, 40), suggestions: strings(answer.suggestions, 10, 500), transcript };
}

export type PromptResult = { kind: 'edit'; recipe: Recipe; summary: string } | { kind: 'answer'; answer: string };

export async function promptRecipe(env: Env, args: { recipe: Recipe; version: number; message: string; locale: Locale }): Promise<PromptResult> {
  const base = { system: t(args.locale, 'ai.prompt.system'), tag: 'recipe-prompt', temperature: 0.2, thinkingLevel: 'low' as const, timeoutMs: 60_000 };
  const prompt = t(args.locale, 'ai.prompt.user', { version: args.version, recipe: JSON.stringify(args.recipe), message: args.message });
  let lastErrors: string[] = [];

  for (let attempt = 0; attempt < 2; attempt++) {
    const answer = await ask<{ kind?: unknown; recipe?: unknown; summary?: unknown; answer?: unknown }>(env, {
      ...base,
      prompt: attempt === 0 ? prompt : `${prompt}\n\n${t(args.locale, 'ai.import.retry', { errors: lastErrors.join('\n') })}`,
    });
    if (answer.kind === 'answer' && typeof answer.answer === 'string' && answer.answer.trim()) {
      return { kind: 'answer', answer: answer.answer.trim().slice(0, 2000) };
    }
    if (answer.kind === 'edit') {
      // A long "about" text the model left out of its answer is kept, not proposed for deletion.
      const edited = answer.recipe;
      if (edited && typeof edited === 'object' && !Array.isArray(edited) && !('about' in edited)) {
        (edited as Record<string, unknown>).about = args.recipe.about;
      }
      const result = validateRecipe(edited);
      if (result.ok) {
        return { kind: 'edit', recipe: result.recipe, summary: typeof answer.summary === 'string' ? answer.summary.trim().slice(0, 500) : '' };
      }
      lastErrors = result.errors.slice(0, 15);
    } else {
      lastErrors = ['"kind" must be "edit" or "answer"'];
    }
  }
  throw new ApiError(502, 'AI_FAILED');
}
