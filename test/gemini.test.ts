import { describe, expect, it } from 'vitest';
import { generateJson, GeminiError } from '../src/services/gemini.ts';
import { fakeAi, fakeEnv } from './helpers.ts';

const answer = (text: string) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] }));

describe('generateJson', () => {
  it('calls Gemini through the gateway and parses the JSON answer', async () => {
    const env = fakeEnv({ AI: fakeAi(), GEMINI_API_KEY: 'test-key' });
    let seen: { url: string; init: RequestInit } | undefined;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return answer('{"title":"Brownies"}');
    }) as unknown as typeof fetch;

    const result = await generateJson<{ title: string }>(env, { model: 'gemini-2.5-flash', system: 'rules', prompt: 'tekst' }, fetchImpl);

    expect(result).toEqual({ title: 'Brownies' });
    expect(seen?.url).toBe(
      'https://gateway.ai.cloudflare.com/v1/acct/retgod-preview/google-ai-studio/v1beta/models/gemini-2.5-flash:generateContent',
    );
    expect((seen?.init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-key');
    const body = JSON.parse(seen?.init.body as string);
    expect(body.systemInstruction.parts[0].text).toBe('rules');
    expect(body.generationConfig.responseMimeType).toBe('application/json');
  });

  it('refuses when AI is not configured, without calling out', async () => {
    const fetchImpl = (async () => {
      throw new Error('must not be called');
    }) as unknown as typeof fetch;
    await expect(generateJson(fakeEnv(), { model: 'gemini-2.5-flash', prompt: 'x' }, fetchImpl)).rejects.toMatchObject({
      reason: 'not_configured',
    });
  });

  it('reports HTTP errors, blocked prompts and invalid JSON', async () => {
    const env = fakeEnv({ AI: fakeAi(), GEMINI_API_KEY: 'k' });
    const req = { model: 'gemini-2.5-flash' as const, prompt: 'x' };
    const respond = (res: Response) => (async () => res) as unknown as typeof fetch;

    await expect(generateJson(env, req, respond(new Response('quota', { status: 429 })))).rejects.toMatchObject({ reason: 'http', status: 429 });
    await expect(
      generateJson(env, req, respond(new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } })))),
    ).rejects.toMatchObject({ reason: 'blocked' });
    await expect(generateJson(env, req, respond(answer('not json')))).rejects.toBeInstanceOf(GeminiError);
  });
});

describe('generateJson failure mapping', () => {
  const env = fakeEnv({ AI: fakeAi(), GEMINI_API_KEY: 'k' });
  const req = { model: 'gemini-2.5-flash' as const, prompt: 'opskrift med hemmelig ingrediens' };
  const respond = (res: Response) => (async () => res) as unknown as typeof fetch;

  it('never puts the response body in the error message', async () => {
    const echo = JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'bad: opskrift med hemmelig ingrediens' } });
    const error = (await generateJson(env, req, respond(new Response(echo, { status: 400 }))).catch((e: unknown) => e)) as GeminiError;
    expect(error).toBeInstanceOf(GeminiError);
    expect(error.message).toBe('Gemini answered 400 (INVALID_ARGUMENT)');
  });

  it('maps a non-JSON 200, network failures and timeouts to GeminiError', async () => {
    await expect(generateJson(env, req, respond(new Response('<html>oops</html>')))).rejects.toMatchObject({ reason: 'invalid_json' });
    const network = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    await expect(generateJson(env, req, network)).rejects.toMatchObject({ reason: 'network' });
    const timeout = (async () => { throw new DOMException('timed out', 'TimeoutError'); }) as unknown as typeof fetch;
    await expect(generateJson(env, req, timeout)).rejects.toMatchObject({ reason: 'timeout' });
  });

  it('tells a refusal apart from running out of tokens', async () => {
    const finished = (finishReason: string) =>
      respond(new Response(JSON.stringify({ candidates: [{ content: { parts: [] }, finishReason }] })));
    await expect(generateJson(env, req, finished('SAFETY'))).rejects.toMatchObject({ reason: 'blocked' });
    await expect(generateJson(env, req, finished('MAX_TOKENS'))).rejects.toMatchObject({ reason: 'empty' });
  });
});
