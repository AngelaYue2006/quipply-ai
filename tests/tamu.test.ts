import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { missingKeys, providerFor } from '../src/config';
import { LlmError } from '../src/llm/client';
import { createLlmClient } from '../src/llm/create';
import { structured } from '../src/llm/structured';
import { TamuLlmClient, buildTamuParams, parseTamuCompletion, tamuHttpError, tamuModelId } from '../src/llm/tamu';
import { fakeFetch, fixtureJson, json, testConfig, testDb } from './helpers';

const BASE = 'https://chat-api.example.test/openai';
const Schema = z.object({ answer: z.string() });
const req = { model: 'tamu:protected.gemini-3.5-flash', system: 'sys', userText: 'hi', schema: Schema, maxTokens: 16_000 };
// Recorded from TAMU AI on 2026-12-01 with a fake prompt (fixtures/llm/tamu-chat-completion.json).
const recorded = fixtureJson<Record<string, unknown>>('llm/tamu-chat-completion.json');

describe('TAMU AI provider', () => {
  it('routes tamu: model IDs to TAMU and strips the prefix for the API', () => {
    expect(providerFor('tamu:protected.Claude Sonnet 4.6')).toBe('tamu');
    expect(providerFor('tamu:')).toBeNull();
    expect(tamuModelId('tamu:protected.Claude Sonnet 4.6')).toBe('protected.Claude Sonnet 4.6');
  });

  it('builds a non-streaming chat completion with the PDF as a file part and a JSON schema', () => {
    const p = buildTamuParams({ ...req, documents: [{ kind: 'pdf', base64: 'JVBERi0=' }], history: [{ role: 'assistant', text: '{}' }] });
    expect(p.model).toBe('protected.gemini-3.5-flash');
    expect(p.stream).toBe(false);
    expect(p.max_tokens).toBe(16_000);
    expect(p.messages[0]).toEqual({ role: 'system', content: 'sys' });
    expect(p.messages[1]!.content).toEqual([
      { type: 'file', file: { filename: 'document-1.pdf', file_data: 'data:application/pdf;base64,JVBERi0=' } },
      { type: 'text', text: 'hi' },
    ]);
    expect(p.messages[2]).toEqual({ role: 'assistant', content: '{}' });
    expect(p.response_format?.json_schema.schema).toMatchObject({ type: 'object', required: ['answer'] });
  });

  it('parses a recorded response, keeping the requested model ID', () => {
    const r = parseTamuCompletion(recorded, req.model);
    expect(r).toMatchObject({ text: '{"answer":"Python"}', model: req.model, inputTokens: 66, outputTokens: 171, stopReason: 'stop' });
  });

  it('strips a ```json fence and reports a length cut-off', () => {
    const fenced = { choices: [{ finish_reason: 'stop', message: { content: '```json\n{"answer":"x"}\n```' } }] };
    expect(parseTamuCompletion(fenced, req.model).text).toBe('{"answer":"x"}');
    expect(() => parseTamuCompletion({ choices: [{ finish_reason: 'length', message: { content: '{' } }] }, req.model)).toThrow('output token limit');
  });

  it('runs through structured() end to end and logs the call', async () => {
    const db = testDb();
    const { impl, requested } = fakeFetch({ [`${BASE}/chat/completions`]: () => json(recorded) });
    const client = new TamuLlmClient('key', BASE, impl);
    const r = await structured({ db, client, action: 'test', model: req.model, promptVersion: 'test@1', system: 'sys', userText: 'hi', schema: Schema });
    expect(r.data).toEqual({ answer: 'Python' });
    expect(r.costUsd).toBe(0); // TAMU usage counts against the university allowance, not a price table
    expect(requested).toEqual([`${BASE}/chat/completions`]);
  });

  it('resends with the schema in the prompt when Bedrock says the schema is too large', async () => {
    const bodies: Record<string, unknown>[] = [];
    const replies = [
      () => json({ detail: 'litellm.BadRequestError: BedrockException - The compiled grammar is too large, which would cause performance issues.' }, 400),
      () => json(recorded),
    ];
    const impl = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return replies.shift()!();
    }) as typeof fetch;
    const r = await new TamuLlmClient('key', BASE, impl).complete({ ...req, model: 'tamu:protected.Claude Sonnet 4.6' });
    expect(r.text).toBe('{"answer":"Python"}');
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toHaveProperty('response_format');
    expect(bodies[1]).not.toHaveProperty('response_format');
    const system = (bodies[1]!.messages as { content: string }[])[0]!.content;
    expect(system).toContain('matches this JSON Schema');
    expect(system).toContain('"answer"');
  });

  it('turns HTTP errors into readable messages', () => {
    expect(tamuHttpError(401, '{"detail":"bad key"}').message).toContain('TAMU_API_KEY');
    expect(tamuHttpError(429, '{"detail":"Daily allowance exceeded"}').message).toContain('Daily allowance exceeded');
    const recordedError =
      '{"detail":"🚫 **Error**\\n\\nlitellm.BadRequestError: BedrockException - max_tokens must be greater than thinking.budget_tokens"}';
    const e = tamuHttpError(400, recordedError);
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toBe('TAMU AI error 400: Error litellm.BadRequestError: BedrockException - max_tokens must be greater than thinking.budget_tokens');
  });

  it('needs TAMU_API_KEY only when a tamu: model is used', async () => {
    const router = createLlmClient({ anthropicApiKey: '', geminiApiKey: '', tamuApiKey: '', tamuApiBase: BASE });
    await expect(router.complete({ ...req })).rejects.toThrow('TAMU_API_KEY is not set');
    const cfg = testConfig({ matchModel: 'tamu:protected.gemini-3.5-flash', importModel: 'tamu:protected.Claude Sonnet 4.6' });
    expect(missingKeys(cfg)).toHaveLength(2);
    expect(missingKeys({ ...cfg, tamuApiKey: 'k' })).toEqual([]);
  });
});
