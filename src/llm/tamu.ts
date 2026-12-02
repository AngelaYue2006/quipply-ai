import { z } from 'zod';
import { TAMU_PREFIX } from '../config';
import { LlmError, type LlmClient, type LlmRequest, type LlmResponse } from './client';

/**
 * Texas A&M's TAMU AI Chat API: OpenAI-compatible chat completions in front of LiteLLM, serving Claude,
 * Gemini and GPT models under IDs like "protected.Claude Sonnet 4.6". Verified live on 2026-12-01 with fake
 * data: GET <base>/models lists the models; POST <base>/chat/completions accepts a PDF as a "file" content
 * part and response_format json_schema, and returns the JSON as message.content. Two quirks found then:
 * - without "stream": false it answered as a server-sent event stream;
 * - Claude models run with thinking on, so a small max_tokens is rejected ("must be greater than
 *   thinking.budget_tokens"); the app's usual 16,000 works.
 * - Claude models reject large schemas (see SCHEMA_TOO_LARGE); Gemini models took the full resume schema.
 * No official endpoint docs were readable without a NetID login; these details come from the live checks.
 */

/** Longest a single TAMU request may take. Resume import with a large model can run well over a minute. */
export const TAMU_TIMEOUT_MS = 5 * 60_000;

type ContentPart = { type: 'text'; text: string } | { type: 'file'; file: { filename: string; file_data: string } };
type Message = { role: 'system' | 'user' | 'assistant'; content: string | ContentPart[] };

/** The model ID TAMU expects: the part after "tamu:". */
export function tamuModelId(model: string): string {
  return model.startsWith(TAMU_PREFIX) ? model.slice(TAMU_PREFIX.length) : model;
}

/**
 * Claude models behind TAMU (LiteLLM -> Bedrock) turn response_format into a strict grammar, and Bedrock
 * rejects big schemas such as the resume draft: "The compiled grammar is too large" (seen live 2026-12-01).
 * When that happens the request is sent again without response_format, with the schema in the system prompt;
 * structured() still validates the reply and asks for one repair if it doesn't match.
 */
export const SCHEMA_TOO_LARGE = /grammar is too large|schema is too (large|complex)|too many (strict )?tools/i;

/** The chat-completions request body. Kept separate so tests can check it without a network call. */
export function buildTamuParams(req: LlmRequest, opts: { schemaInPrompt?: boolean } = {}) {
  const firstTurn: ContentPart[] = [
    ...(req.documents ?? []).map(
      (d, i): ContentPart => ({ type: 'file', file: { filename: `document-${i + 1}.pdf`, file_data: `data:application/pdf;base64,${d.base64}` } }),
    ),
    { type: 'text', text: req.userText },
  ];
  const schema = z.toJSONSchema(req.schema, { io: 'output' }) as Record<string, unknown>;
  delete schema.$schema;
  const system = opts.schemaInPrompt
    ? `${req.system}\n\nReply with one JSON object only (no code fence, no other text) that matches this JSON Schema:\n${JSON.stringify(schema)}`
    : req.system;
  const messages: Message[] = [
    { role: 'system', content: system },
    { role: 'user', content: firstTurn },
    ...(req.history ?? []).map((h): Message => ({ role: h.role, content: h.text })),
  ];
  return {
    model: tamuModelId(req.model),
    messages,
    ...(opts.schemaInPrompt ? {} : { response_format: { type: 'json_schema' as const, json_schema: { name: 'output', schema } } }),
    max_tokens: req.maxTokens,
    stream: false,
  };
}

type Completion = {
  choices?: { finish_reason?: string | null; message?: { content?: string | { type?: string; text?: string }[] | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

/** Some models wrap JSON in a ```json fence even when asked for JSON only. */
function stripFence(s: string): string {
  const m = /^\s*```(?:json)?\s*\n([\s\S]*?)\n?```\s*$/.exec(s);
  return m ? m[1]! : s;
}

/** Turn a parsed chat completion into the app's response shape, or a clear error. */
export function parseTamuCompletion(body: Completion, requestedModel: string): LlmResponse {
  const choice = body.choices?.[0];
  if (!choice) throw new LlmError('TAMU AI returned no answer.', 'api_error');
  if (choice.finish_reason === 'length') throw new LlmError('The response hit the output token limit.', 'max_tokens');
  if (choice.finish_reason === 'content_filter') throw new LlmError('The model declined this request.', 'refusal');
  const content = choice.message?.content;
  const text = typeof content === 'string' ? content : (content ?? []).map((p) => p.text ?? '').join('');
  return {
    text: stripFence(text),
    // The response names the model without its "protected." prefix; log the ID that was asked for.
    model: requestedModel,
    // completion_tokens already includes reasoning tokens.
    inputTokens: body.usage?.prompt_tokens ?? 0,
    outputTokens: body.usage?.completion_tokens ?? 0,
    stopReason: choice.finish_reason ?? null,
  };
}

/** LiteLLM puts errors in {"detail": "..."} or {"error": {"message": "..."}}. */
function errorDetail(raw: string): string {
  try {
    const j = JSON.parse(raw) as { detail?: unknown; error?: { message?: unknown } | string };
    const d = j.detail ?? (typeof j.error === 'string' ? j.error : j.error?.message);
    if (typeof d === 'string') return d;
  } catch {
    // not JSON
  }
  return raw;
}

export function tamuHttpError(status: number, raw: string): LlmError {
  const detail = errorDetail(raw).replace(/[🚫*]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (status === 401 || status === 403) return new LlmError(`The TAMU AI key was rejected (HTTP ${status}). Check TAMU_API_KEY in .env.`, 'api_error');
  if (status === 429) {
    return new LlmError(`TAMU AI rate limit or daily allowance reached (HTTP 429). Try later or pick another model in Settings. TAMU said: ${detail}`, 'api_error');
  }
  return new LlmError(`TAMU AI error ${status}: ${detail}`, 'api_error');
}

export class TamuLlmClient implements LlmClient {
  constructor(
    private apiKey: string,
    private baseUrl: string,
    private fetchImpl: typeof fetch = fetch,
  ) {
    if (!apiKey) throw new LlmError('TAMU_API_KEY is not set. Add it to .env and restart.', 'no_api_key');
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    try {
      return await this.send(req, false);
    } catch (err) {
      if (err instanceof LlmError && SCHEMA_TOO_LARGE.test(err.message)) return this.send(req, true);
      throw err;
    }
  }

  private async send(req: LlmRequest, schemaInPrompt: boolean): Promise<LlmResponse> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(buildTamuParams(req, { schemaInPrompt })),
        signal: AbortSignal.timeout(TAMU_TIMEOUT_MS),
      });
    } catch (err) {
      const e = err as Error;
      if (e?.name === 'TimeoutError') throw new LlmError(`TAMU AI did not answer within ${TAMU_TIMEOUT_MS / 60_000} minutes.`, 'api_error');
      const cause = (e as { cause?: { message?: string } })?.cause?.message;
      throw new LlmError(`Could not reach TAMU AI: ${cause ?? e?.message ?? String(err)}`, 'api_error');
    }
    const raw = await res.text();
    if (!res.ok) throw tamuHttpError(res.status, raw);
    let body: Completion;
    try {
      body = JSON.parse(raw) as Completion;
    } catch {
      throw new LlmError(`TAMU AI returned something that is not JSON: ${raw.slice(0, 200)}`, 'api_error');
    }
    return parseTamuCompletion(body, req.model);
  }
}
