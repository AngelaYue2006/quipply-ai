import type { AppConfig } from '../config';
import { AnthropicLlmClient, RoutingLlmClient, type LlmClient } from './client';
import { GeminiLlmClient } from './gemini';
import { TamuLlmClient } from './tamu';

/** The app's model client: picks Anthropic, Gemini or TAMU AI from each request's model ID. */
export function createLlmClient(
  cfg: Pick<AppConfig, 'anthropicApiKey' | 'geminiApiKey'> & Partial<Pick<AppConfig, 'tamuApiKey' | 'tamuApiBase'>>,
): LlmClient {
  return new RoutingLlmClient({
    anthropic: () => new AnthropicLlmClient(cfg.anthropicApiKey),
    gemini: () => new GeminiLlmClient(cfg.geminiApiKey),
    tamu: () => new TamuLlmClient(cfg.tamuApiKey ?? '', cfg.tamuApiBase ?? ''),
  });
}
