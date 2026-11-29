import { DescribeError, hostOf, networkError, statusError } from './describe/errors';

/** A clear user agent for every request to a job site or listings file. */
export const USER_AGENT = 'quipply-ai/0.1 (personal job-search tool; one request at a time)';

/** Minimum gap between description requests (SPEC hard rule 5). */
export const MIN_REQUEST_GAP_MS = 1000;

let lastRequestAt = 0;
let queue: Promise<unknown> = Promise.resolve();

/**
 * Run job-site requests one at a time with at least MIN_REQUEST_GAP_MS between their starts.
 * `sleep` is injectable so tests don't wait.
 */
export function politely<T>(fn: () => Promise<T>, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  const run = queue.then(async () => {
    const wait = lastRequestAt + MIN_REQUEST_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
    return fn();
  });
  queue = run.catch(() => undefined);
  return run;
}

/** Longest a single job-site request (headers and body) may take before it is abandoned. */
export const REQUEST_TIMEOUT_MS = 20_000;

/** Largest page or API body we will read. A posting is tens of KB; this only stops runaway responses. */
const MAX_BODY_CHARS = 5_000_000;

/**
 * fetch with a hard timeout and readable errors. Without the timeout one stalled site would hold the
 * one-at-a-time queue in `politely` forever and block every later request.
 */
export async function request(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new DescribeError('This is not a valid web address.', 'unsupported');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new DescribeError(`Cannot fetch a ${parsed.protocol.replace(':', '')} link.`, 'unsupported');
  }
  try {
    return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw networkError(err, parsed.host);
  }
}

/** GET a URL and require a 2xx; other statuses become specific DescribeErrors. */
export async function requestOk(fetchImpl: typeof fetch, url: string, init: RequestInit = {}, timeoutMs?: number): Promise<Response> {
  const res = await request(fetchImpl, url, init, timeoutMs);
  if (!res.ok) throw statusError(res.status, hostOf(url));
  return res;
}

/** Read a body, mapping mid-transfer failures and timeouts to DescribeErrors too. */
export async function readText(res: Response, url: string): Promise<string> {
  try {
    const text = await res.text();
    return text.length > MAX_BODY_CHARS ? text.slice(0, MAX_BODY_CHARS) : text;
  } catch (err) {
    throw networkError(err, hostOf(url));
  }
}

export async function readJson(res: Response, url: string): Promise<unknown> {
  const text = await readText(res, url);
  try {
    return JSON.parse(text);
  } catch {
    throw new DescribeError(
      `${hostOf(url)} returned something that is not JSON (it may be showing a block page or an error page).`,
      'http_error',
    );
  }
}
