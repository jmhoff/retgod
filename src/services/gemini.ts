// Gemini calls, always through Cloudflare AI Gateway (logging, caching, rate limits and
// spend in one place). The gateway URL comes from the AI binding, so no account id is
// kept in config. The key is the Worker secret GEMINI_API_KEY.
import type { Env } from '../types.ts';

export type GeminiModel = 'gemini-2.5-flash' | 'gemini-2.5-flash-lite';

export interface GeminiJsonRequest {
  model: GeminiModel;
  /** System instruction (rules: keep the wording, invent nothing, …). */
  system?: string;
  prompt: string;
  /** OpenAPI-style schema Gemini must answer in (generationConfig.responseSchema). */
  responseSchema?: Record<string, unknown>;
  temperature?: number;
  timeoutMs?: number;
}

/** Why an AI call failed, so callers can answer the user without leaking details. */
export class GeminiError extends Error {
  constructor(
    message: string,
    readonly reason: 'not_configured' | 'network' | 'http' | 'timeout' | 'blocked' | 'empty' | 'invalid_json',
    readonly status?: number,
  ) {
    super(message);
    this.name = 'GeminiError';
  }
}

export function isGeminiConfigured(env: Env): boolean {
  return Boolean(env.AI && env.AI_GATEWAY_ID && env.GEMINI_API_KEY);
}

/** finishReasons where Gemini refused the content, as opposed to running out of room or failing. */
const REFUSAL_REASONS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY']);

const isTimeout = (error: unknown) =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

interface GenerateContentResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
}

/**
 * Asks Gemini for a JSON answer and parses it. Validating the shape against the
 * recipe schema is the caller's job (the plan: validate, retry once with the error).
 */
export async function generateJson<T>(env: Env, req: GeminiJsonRequest, fetchImpl: typeof fetch = fetch): Promise<T> {
  if (!env.AI || !env.AI_GATEWAY_ID || !env.GEMINI_API_KEY) {
    throw new GeminiError('AI is not configured (AI binding, AI_GATEWAY_ID or GEMINI_API_KEY missing)', 'not_configured');
  }
  const base = (await env.AI.gateway(env.AI_GATEWAY_ID).getUrl('google-ai-studio')).replace(/\/+$/, '');
  const url = `${base}/v1beta/models/${req.model}:generateContent`;

  const body = {
    ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
    contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      ...(req.responseSchema ? { responseSchema: req.responseSchema } : {}),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    },
  };

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(req.timeoutMs ?? 30_000),
    });
  } catch (error) {
    if (isTimeout(error)) throw new GeminiError('Gemini did not answer in time', 'timeout');
    throw new GeminiError(`Could not reach AI Gateway: ${error instanceof Error ? error.name : 'unknown error'}`, 'network');
  }

  // Error messages never include response bodies: they can echo the prompt (recipe text),
  // and errors end up in the Worker logs. Google's status code is enough to act on.
  let raw: string;
  try {
    raw = await response.text();
  } catch (error) {
    if (isTimeout(error)) throw new GeminiError('Gemini did not answer in time', 'timeout');
    throw new GeminiError('Could not read the answer from AI Gateway', 'network', response.status);
  }

  let data: (GenerateContentResponse & { error?: { status?: string } }) | undefined;
  try {
    data = JSON.parse(raw);
  } catch {
    data = undefined;
  }

  if (!response.ok) {
    const code = typeof data?.error?.status === 'string' ? ` (${data.error.status})` : '';
    throw new GeminiError(`Gemini answered ${response.status}${code}`, 'http', response.status);
  }
  if (!data) throw new GeminiError('AI Gateway answered with something other than JSON', 'invalid_json', response.status);

  if (data.promptFeedback?.blockReason) {
    throw new GeminiError(`Gemini blocked the prompt: ${data.promptFeedback.blockReason}`, 'blocked');
  }
  const candidate = data.candidates?.[0];
  const finishReason = candidate?.finishReason ?? 'none';
  const text = candidate?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
  if (REFUSAL_REASONS.has(finishReason)) {
    throw new GeminiError(`Gemini refused the content (finishReason: ${finishReason})`, 'blocked');
  }
  if (!text) throw new GeminiError(`Gemini returned no text (finishReason: ${finishReason})`, 'empty');
  try {
    return JSON.parse(text) as T;
  } catch {
    // MAX_TOKENS cuts the JSON off half-way; the caller may retry with less input.
    throw new GeminiError(`Gemini returned invalid JSON (finishReason: ${finishReason})`, 'invalid_json');
  }
}
