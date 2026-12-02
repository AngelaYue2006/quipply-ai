import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { MODEL_PRICES, TAMU_PREFIX, providerFor, type AppConfig, type LlmProvider } from '../config';
import { LlmError } from './client';

export type ModelOption = { id: string; label: string };
export type ModelGroup = { provider: LlmProvider; label: string; keyName: string; keySet: boolean; models: ModelOption[] };
export type ModelCatalog = { groups: ModelGroup[]; tamuFetchedAt: number | null };

const TamuModelsFile = z.object({ fetchedAt: z.number(), ids: z.array(z.string()) });

function tamuModelsPath(cfg: Pick<AppConfig, 'dataDir'>) {
  return path.join(cfg.dataDir, 'tamu-models.json');
}

/** Image, embedding and other non-chat models can't return the JSON the app needs. */
export function isChatModel(id: string): boolean {
  return !/image|embedding|tts|whisper|dall-e|moderation/i.test(id);
}

const price = (id: string) => {
  const p = MODEL_PRICES[id];
  return p ? ` ($${p.input} / $${p.output} per M tokens)` : '';
};

/** The model list saved by the last "Load TAMU models" click, or null if never loaded. */
export function savedTamuModels(cfg: Pick<AppConfig, 'dataDir'>): z.infer<typeof TamuModelsFile> | null {
  const file = tamuModelsPath(cfg);
  if (!existsSync(file)) return null;
  const parsed = TamuModelsFile.safeParse(JSON.parse(readFileSync(file, 'utf8')));
  return parsed.success ? parsed.data : null;
}

/**
 * Ask TAMU AI which models this key can use (GET <base>/models, OpenAI-compatible; verified live 2026-12-01)
 * and save the chat models to <dataDir>/tamu-models.json. Only runs when you click "Load TAMU models".
 */
export async function refreshTamuModels(cfg: Pick<AppConfig, 'dataDir' | 'tamuApiKey' | 'tamuApiBase'>, fetchImpl: typeof fetch = fetch) {
  if (!cfg.tamuApiKey) throw new LlmError('TAMU_API_KEY is not set. Add it to .env and restart.', 'no_api_key');
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.tamuApiBase.replace(/\/+$/, '')}/models`, {
      headers: { Authorization: `Bearer ${cfg.tamuApiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new LlmError(`Could not reach TAMU AI: ${(err as Error).message}`, 'api_error');
  }
  if (res.status === 401 || res.status === 403) throw new LlmError(`The TAMU AI key was rejected (HTTP ${res.status}).`, 'api_error');
  if (!res.ok) throw new LlmError(`TAMU AI returned HTTP ${res.status} for the model list.`, 'api_error');
  const body = (await res.json()) as { data?: { id?: unknown }[] };
  const ids = (body.data ?? [])
    .map((m) => m.id)
    .filter((id): id is string => typeof id === 'string' && isChatModel(id))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  const saved = { fetchedAt: Date.now(), ids };
  mkdirSync(cfg.dataDir, { recursive: true });
  writeFileSync(tamuModelsPath(cfg), JSON.stringify(saved, null, 2));
  return saved;
}

/**
 * Every model the Settings dropdowns offer: Gemini and Claude models with known prices, plus the TAMU list
 * saved by the last refresh. No network call happens here.
 */
export function modelCatalog(cfg: AppConfig): ModelCatalog {
  const direct = (provider: 'gemini' | 'anthropic') =>
    Object.keys(MODEL_PRICES)
      .filter((id) => providerFor(id) === provider)
      .map((id) => ({ id, label: `${id}${price(id)}` }));
  const tamu = savedTamuModels(cfg);
  return {
    groups: [
      { provider: 'gemini', label: 'Google Gemini', keyName: 'GEMINI_API_KEY', keySet: Boolean(cfg.geminiApiKey), models: direct('gemini') },
      { provider: 'anthropic', label: 'Anthropic Claude', keyName: 'ANTHROPIC_API_KEY', keySet: Boolean(cfg.anthropicApiKey), models: direct('anthropic') },
      {
        provider: 'tamu',
        label: 'TAMU AI',
        keyName: 'TAMU_API_KEY',
        keySet: Boolean(cfg.tamuApiKey),
        models: (tamu?.ids ?? []).map((id) => ({ id: `${TAMU_PREFIX}${id}`, label: id.replace(/^protected\./, '') })),
      },
    ],
    tamuFetchedAt: tamu?.fetchedAt ?? null,
  };
}
