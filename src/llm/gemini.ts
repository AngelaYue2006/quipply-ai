import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { LlmError, type LlmClient, type LlmRequest, type LlmResponse } from './client';

/** JSON Schema for Gemini's structured output. Gemini supports a subset; our schemas only use the basics. */
export function geminiJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: 'output' }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

/**
 * The request body for interactions.create(). Kept separate so tests can check it without a network call.
 * Uses the Interactions API as documented on ai.google.dev (checked 2026-11-01).
 */
export function buildGeminiParams(req: LlmRequest) {
  const firstTurn = [
    ...(req.documents ?? []).map((d) => ({ type: 'document' as const, data: d.base64, mime_type: 'application/pdf' })),
    { type: 'text' as const, text: req.userText },
  ];
  const steps = [
    { type: 'user_input' as const, content: firstTurn },
    ...(req.history ?? []).map((h) => ({
      type: h.role === 'user' ? ('user_input' as const) : ('model_output' as const),
      content: [{ type: 'text' as const, text: h.text }],
    })),
  ];
  return {
    model: req.model,
    system_instruction: req.system,
    input: steps,
    response_format: { type: 'text' as const, mime_type: 'application/json', schema: geminiJsonSchema(req.schema) },
    generation_config: { max_output_tokens: req.maxTokens },
    // Don't keep the profile, resume or job text on Google's servers after the call.
    store: false,
  };
}

/**
 * The SDK's default for interactions.create() is up to 4 silent retries on 408/409/429/5xx and on dropped
 * connections. With a PDF attached, every retry is another full request against the free-tier quota, so a
 * few clicks during a 503 "high demand" spell ran the quota out (Dec 1, 2026). Retry once, on 503 only;
 * never on 429 (it only spends more quota) or on dropped connections (the SDK reported those as
 * "TypeError: unusable"). Option names from @google/genai 2.32.0's GoogleGenAIRequestOptions.
 */
export const GEMINI_REQUEST_OPTIONS = {
  retries: {
    strategy: 'attempt-count-backoff' as const,
    maxRetries: 1,
    backoff: { initialInterval: 3000, maxInterval: 10_000, exponent: 2 },
    retryConnectionErrors: false,
  },
  retry_codes: ['503'],
};

/** Real Gemini client. Thinking tokens are billed as output, so they're counted as output here. */
export class GeminiLlmClient implements LlmClient {
  private client: GoogleGenAI;
  constructor(apiKey: string) {
    if (!apiKey) throw new LlmError('GEMINI_API_KEY is not set. Add it to .env and restart.', 'no_api_key');
    this.client = new GoogleGenAI({ apiKey });
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    let interaction;
    try {
      interaction = await this.client.interactions.create(buildGeminiParams(req), GEMINI_REQUEST_OPTIONS);
    } catch (err) {
      throw toLlmError(err);
    }
    if (interaction.status === 'incomplete') throw new LlmError('The response hit the output token limit.', 'max_tokens');
    if (interaction.status !== 'completed') throw new LlmError(`Gemini returned status "${interaction.status}".`, 'api_error');
    const usage = interaction.usage ?? {};
    return {
      text: interaction.output_text ?? '',
      model: typeof interaction.model === 'string' ? interaction.model : req.model,
      inputTokens: usage.total_input_tokens ?? 0,
      outputTokens: (usage.total_output_tokens ?? 0) + (usage.total_thought_tokens ?? 0),
      stopReason: interaction.status,
    };
  }
}

export function toLlmError(err: unknown): Error {
  if (err instanceof LlmError) return err;
  const status = (err as { status?: number }).status;
  const message = err instanceof Error ? err.message : String(err);
  // A bad key comes back as 400 "API key not valid" as well as 401/403.
  if (status === 401 || status === 403 || /api key/i.test(message)) return new LlmError('The Gemini API key was rejected.', 'api_error');
  if (status === 429) {
    // Keep Google's own text: it names the quota that ran out (per minute or per day) and when to retry.
    const detail = message.replace(/\s+/g, ' ').trim().slice(0, 400);
    const daily = /per ?day|PerDay|daily/i.test(message);
    const hint = daily
      ? 'This is the daily quota for this model; it resets at midnight Pacific time. Pick another model in Settings to keep going today.'
      : 'Wait a minute and try again, or pick another model in Settings.';
    return new LlmError(`Gemini rate limit (HTTP 429). ${hint} Google said: ${detail}`, 'api_error');
  }
  if (typeof status === 'number') return new LlmError(`Gemini API error ${status}: ${message}`, 'api_error');
  return err instanceof Error ? err : new Error(message);
}
