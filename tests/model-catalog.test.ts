import { describe, expect, it } from 'vitest';
import { isChatModel, modelCatalog, refreshTamuModels, savedTamuModels } from '../src/llm/model-catalog';
import { fakeFetch, json, testConfig } from './helpers';

const BASE = 'https://chat-api.example.test/openai';
// Shape of TAMU AI's GET /models response (OpenAI-compatible), as seen live on 2026-12-01; IDs trimmed.
const modelsResponse = {
  data: [
    { id: 'protected.gemini-3.5-flash', object: 'model', owned_by: 'openai' },
    { id: 'protected.Claude Sonnet 4.6', object: 'model', owned_by: 'openai' },
    { id: 'protected.gpt-image-2', object: 'model', owned_by: 'openai' },
    { id: 'protected.text-embedding-3-small', object: 'model', owned_by: 'openai' },
    { id: 'protected.gemini-3.1-flash-lite-image', object: 'model', owned_by: 'openai' },
  ],
};

describe('model catalog', () => {
  it('lists Gemini and Claude models from the price table, with no TAMU models before a refresh', () => {
    const cfg = testConfig({ geminiApiKey: 'g' });
    const c = modelCatalog(cfg);
    const byProvider = Object.fromEntries(c.groups.map((g) => [g.provider, g]));
    expect(byProvider.gemini!.models.map((m) => m.id)).toContain('gemini-3.5-flash-lite');
    expect(byProvider.gemini!.keySet).toBe(true);
    expect(byProvider.anthropic!.models.map((m) => m.id)).toContain('claude-haiku-5-5');
    expect(byProvider.anthropic!.keySet).toBe(false);
    expect(byProvider.tamu!.models).toEqual([]);
    expect(c.tamuFetchedAt).toBeNull();
  });

  it('drops image and embedding models', () => {
    expect(isChatModel('protected.Claude Sonnet 4.6')).toBe(true);
    expect(isChatModel('protected.gpt-image-2')).toBe(false);
    expect(isChatModel('protected.text-embedding-3-small')).toBe(false);
  });

  it('loads TAMU models on request, saves them, and offers them as tamu: IDs', async () => {
    const cfg = testConfig({ tamuApiKey: 'k', tamuApiBase: BASE });
    const { impl, requested } = fakeFetch({ [`${BASE}/models`]: () => json(modelsResponse) });
    await refreshTamuModels(cfg, impl);
    expect(requested).toEqual([`${BASE}/models`]);
    expect(savedTamuModels(cfg)?.ids).toEqual(['protected.Claude Sonnet 4.6', 'protected.gemini-3.5-flash']);
    const tamu = modelCatalog(cfg).groups.find((g) => g.provider === 'tamu')!;
    expect(tamu.models).toEqual([
      { id: 'tamu:protected.Claude Sonnet 4.6', label: 'Claude Sonnet 4.6' },
      { id: 'tamu:protected.gemini-3.5-flash', label: 'gemini-3.5-flash' },
    ]);
  });

  it('refuses to refresh without a key and reports a rejected key', async () => {
    await expect(refreshTamuModels(testConfig({ tamuApiKey: '' }))).rejects.toThrow('TAMU_API_KEY is not set');
    const { impl } = fakeFetch({ [`${BASE}/models`]: () => json({ detail: 'no' }, 401) });
    await expect(refreshTamuModels(testConfig({ tamuApiKey: 'bad', tamuApiBase: BASE }), impl)).rejects.toThrow('rejected');
  });
});
