import { pdfToText } from '../pdf';
import { LlmError, jsonSchemaOf, type LlmClient, type LlmRequest, type LlmResponse } from './client';

/** TAMU AI Chat's OpenAI-compatible API (endpoint and model list checked live with a TAMU key, 2026-11-18). */
export const TAMU_BASE_URL = 'https://chat-api.tamu.ai/openai';

/** The request body for POST /chat/completions. Kept separate so tests can check it without a network call. */
export async function buildTamuBody(req: LlmRequest) {
  let first = req.userText;
  for (const d of req.documents ?? []) {
    // PDFs aren't sent as documents (no verified PDF input on this API); the model gets the extracted text.
    const text = await pdfToText(Buffer.from(d.base64, 'base64'));
    if (!text) throw new LlmError('This PDF has no text layer, and TAMU chat cannot read PDFs directly. Use a text-based PDF.', 'api_error');
    first += `\n\n--- Document text ---\n${text}`;
  }
  return {
    model: req.model,
    // The proxy streams unless told not to.
    stream: false,
    max_tokens: req.maxTokens,
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content: first },
      ...(req.history ?? []).map((h) => ({ role: h.role, content: h.text })),
    ],
    response_format: { type: 'json_schema', json_schema: { name: 'output', strict: false, schema: jsonSchemaOf(req.schema) } },
  };
}

type TamuResponse = {
  choices?: { finish_reason?: string | null; message?: { content?: string | null; refusal?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string } | string;
};

export class TamuLlmClient implements LlmClient {
  constructor(
    private apiKey: string,
    private baseUrl = TAMU_BASE_URL,
  ) {
    if (!apiKey) throw new LlmError('TAMU_CHAT_API_KEY is not set. Add it to .env and restart.', 'no_api_key');
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const body = await buildTamuBody(req);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180_000),
      });
    } catch (err) {
      throw new LlmError(`Could not reach TAMU chat: ${err instanceof Error ? err.message : String(err)}`, 'api_error');
    }
    const raw = await res.text();
    if (res.status === 401 || res.status === 403) throw new LlmError('The TAMU chat API key was rejected.', 'api_error');
    if (res.status === 429) throw new LlmError('Rate limited or out of daily credits on TAMU chat. Try again later.', 'api_error');
    let json: TamuResponse;
    try {
      json = JSON.parse(raw) as TamuResponse;
    } catch {
      throw new LlmError(`TAMU chat returned an unreadable response (HTTP ${res.status}).`, 'api_error');
    }
    if (!res.ok) {
      const msg = typeof json.error === 'string' ? json.error : (json.error?.message ?? raw.slice(0, 200));
      throw new LlmError(`TAMU chat error ${res.status}: ${msg}`, 'api_error');
    }
    const choice = json.choices?.[0];
    if (choice?.finish_reason === 'length') throw new LlmError('The response hit max_tokens.', 'max_tokens');
    if (choice?.message?.refusal) throw new LlmError('The model declined this request.', 'refusal');
    return {
      text: choice?.message?.content ?? '',
      model: req.model,
      inputTokens: json.usage?.prompt_tokens ?? 0,
      outputTokens: json.usage?.completion_tokens ?? 0,
      stopReason: choice?.finish_reason ?? null,
    };
  }
}
