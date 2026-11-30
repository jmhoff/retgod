// Gemini through Cloudflare's AI binding (as in the-lads): `env.AI.run("google/…")` goes
// through AI Gateway and is billed by Cloudflare, so there is no API key and no gateway
// URL in this code. Tags show up in the gateway's logs and let us tell callers apart.
import type { Env } from '../types.ts';

/** Same model as the-lads. The import test set decides whether it is good enough. */
export const GEMINI_MODEL = 'google/gemini-3.8-flash';

export interface GeminiJsonRequest {
  /** Defaults to GEMINI_MODEL. */
  model?: string;
  /** System instruction (rules: keep the wording, invent nothing, …). */
  system?: string;
  prompt: string;
  /** Images sent before the prompt (e.g. photos of a recipe), base64 without a data: prefix. */
  images?: { mimeType: 'image/jpeg' | 'image/webp'; data: string }[];
  /** OpenAPI-style schema Gemini must answer in (generationConfig.responseSchema). */
  responseSchema?: Record<string, unknown>;
  temperature?: number;
  thinkingLevel?: 'low' | 'medium' | 'high';
  /** Gateway log tag, e.g. "recipe-import" or "recipe-prompt". */
  tag: string;
  timeoutMs?: number;
}

/** Why an AI call failed, so callers can answer the user without leaking details. */
export class GeminiError extends Error {
  constructor(
    message: string,
    readonly reason: 'not_configured' | 'failed' | 'timeout' | 'blocked' | 'empty' | 'invalid_json',
  ) {
    super(message);
    this.name = 'GeminiError';
  }
}

export function isGeminiConfigured(env: Env): boolean {
  return Boolean(env.AI);
}

/** finishReasons where Gemini refused the content, as opposed to running out of room or failing. */
const REFUSAL_REASONS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY']);

/** The binding's types only list Workers AI's own models; Gemini goes through the same run(). */
type AiRunner = { run(model: string, input: unknown, options?: { tags?: string[] }): Promise<unknown> };

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
}

/** The answer's text without "thought" parts. */
export function extractText(res: GeminiResponse): string {
  const parts = res.candidates?.[0]?.content?.parts ?? [];
  return parts.filter((part) => !part.thought).map((part) => part.text ?? '').join('');
}

/** Parses the JSON object in the answer, tolerating ```json fences and text around it. */
export function parseJsonObject<T>(text: string): T {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text) as T;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new GeminiError('Gemini did not answer in time', 'timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * Asks Gemini for a JSON object and parses it. Validating the shape against the recipe
 * schema is the caller's job (the plan: validate, retry once with the error).
 */
export async function generateJson<T>(env: Env, req: GeminiJsonRequest): Promise<T> {
  if (!env.AI) throw new GeminiError('AI is not configured (AI binding missing)', 'not_configured');
  const model = req.model ?? GEMINI_MODEL;

  const input = {
    ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
    contents: [
      {
        role: 'user',
        parts: [...(req.images ?? []).map((image) => ({ inlineData: { mimeType: image.mimeType, data: image.data } })), { text: req.prompt }],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      ...(req.responseSchema ? { responseSchema: req.responseSchema } : {}),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.thinkingLevel ? { thinkingConfig: { thinkingLevel: req.thinkingLevel } } : {}),
    },
  };

  let res: GeminiResponse;
  try {
    const ai = env.AI as unknown as AiRunner;
    res = ((await withTimeout(ai.run(model, input, { tags: [req.tag] }), req.timeoutMs ?? 60_000)) ?? {}) as GeminiResponse;
  } catch (error) {
    if (error instanceof GeminiError) throw error;
    // Only the error's name: provider messages can echo the prompt (recipe text), and
    // errors end up in the Worker logs.
    throw new GeminiError(`Gemini via the AI binding failed (${model}): ${error instanceof Error ? error.name : 'unknown error'}`, 'failed');
  }

  if (res.promptFeedback?.blockReason) {
    throw new GeminiError(`Gemini blocked the prompt: ${res.promptFeedback.blockReason}`, 'blocked');
  }
  const finishReason = res.candidates?.[0]?.finishReason ?? 'none';
  if (REFUSAL_REASONS.has(finishReason)) {
    throw new GeminiError(`Gemini refused the content (finishReason: ${finishReason})`, 'blocked');
  }
  const text = extractText(res);
  if (!text) throw new GeminiError(`Gemini returned no text (finishReason: ${finishReason})`, 'empty');
  try {
    return parseJsonObject<T>(text);
  } catch {
    // MAX_TOKENS cuts the JSON off half-way; the caller may retry with less input.
    throw new GeminiError(`Gemini returned invalid JSON (finishReason: ${finishReason})`, 'invalid_json');
  }
}
