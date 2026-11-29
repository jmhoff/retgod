import { describe, expect, it } from 'vitest';
import { GEMINI_MODEL, generateJson, GeminiError, parseJsonObject } from '../src/services/gemini.ts';
import { fakeAi, fakeEnv, type AiCall } from './helpers.ts';

const answer = (text: string, finishReason = 'STOP') => ({
  candidates: [{ content: { parts: [{ text: 'tænker…', thought: true }, { text }] }, finishReason }],
});

describe('generateJson', () => {
  it('calls Gemini through the AI binding and parses the JSON answer', async () => {
    const calls: AiCall[] = [];
    const env = fakeEnv({ AI: fakeAi(answer('{"title":"Brownies"}'), calls) });

    const result = await generateJson<{ title: string }>(env, { system: 'regler', prompt: 'tekst', tag: 'recipe-import', thinkingLevel: 'low' });

    expect(result).toEqual({ title: 'Brownies' });
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.model).toBe(GEMINI_MODEL);
    expect(call.options).toEqual({ tags: ['recipe-import'] });
    expect(call.input).toMatchObject({
      systemInstruction: { parts: [{ text: 'regler' }] },
      contents: [{ role: 'user', parts: [{ text: 'tekst' }] }],
      generationConfig: { responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: 'low' } },
    });
  });

  it('refuses when the AI binding is missing', async () => {
    await expect(generateJson(fakeEnv(), { prompt: 'x', tag: 't' })).rejects.toMatchObject({ reason: 'not_configured' });
  });

  it('never puts the provider error message in its own error', async () => {
    const env = fakeEnv({ AI: fakeAi(async () => { throw new Error('400: bad request: opskrift med hemmelig ingrediens'); }) });
    const error = (await generateJson(env, { prompt: 'opskrift med hemmelig ingrediens', tag: 't' }).catch((e: unknown) => e)) as GeminiError;
    expect(error).toBeInstanceOf(GeminiError);
    expect(error.reason).toBe('failed');
    expect(error.message).not.toContain('hemmelig');
  });

  it('times out', async () => {
    const env = fakeEnv({ AI: fakeAi(() => new Promise(() => {})) });
    await expect(generateJson(env, { prompt: 'x', tag: 't', timeoutMs: 10 })).rejects.toMatchObject({ reason: 'timeout' });
  });

  it('tells refusals, empty answers and invalid JSON apart', async () => {
    const run = (res: unknown) => generateJson(fakeEnv({ AI: fakeAi(res) }), { prompt: 'x', tag: 't' });
    await expect(run({ promptFeedback: { blockReason: 'SAFETY' } })).rejects.toMatchObject({ reason: 'blocked' });
    await expect(run(answer('', 'SAFETY'))).rejects.toMatchObject({ reason: 'blocked' });
    await expect(run(answer('', 'MAX_TOKENS'))).rejects.toMatchObject({ reason: 'empty' });
    await expect(run(null)).rejects.toMatchObject({ reason: 'empty' });
    await expect(run(answer('{"title": "afbrudt'))).rejects.toMatchObject({ reason: 'invalid_json' });
  });
});

describe('parseJsonObject', () => {
  it('tolerates code fences and text around the object', () => {
    expect(parseJsonObject('Her:\n```json\n{"a": 1}\n```')).toEqual({ a: 1 });
  });
});
