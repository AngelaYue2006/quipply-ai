/**
 * Why a description could not be retrieved. Each code maps to a different next step for the user:
 * - not_found: HTTP 404 (closed, removed or a broken link)
 * - expired: the site positively says the posting is closed
 * - blocked: the site refused an automated request (401/403/429, bot wall); we never try to get around it
 * - unsupported: not a usable web address, or not a page we can read (PDF, mailto, ...)
 * - network / timeout: could not reach the site at all, or it did not answer in time
 * - needs_browser: the page loads its text with JavaScript and exposes no API we can use
 * - no_description: the page loaded but holds no job description
 * - http_error: any other HTTP failure (5xx etc.)
 */
export type DescribeErrorCode =
  | 'needs_browser'
  | 'not_found'
  | 'expired'
  | 'blocked'
  | 'unsupported'
  | 'network'
  | 'timeout'
  | 'no_description'
  | 'http_error';

export class DescribeError extends Error {
  constructor(
    message: string,
    readonly code: DescribeErrorCode,
  ) {
    super(message);
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Turn a non-OK HTTP status into a specific, readable error. */
export function statusError(status: number, host: string): DescribeError {
  if (status === 404 || status === 410) {
    return new DescribeError(
      `${host} says this posting does not exist (HTTP ${status}). It has probably been closed or removed, or the saved link is broken.`,
      'not_found',
    );
  }
  if (status === 429) {
    return new DescribeError(`${host} is limiting how often it can be asked (HTTP 429). Wait a minute, then fetch again.`, 'blocked');
  }
  if (status === 401 || status === 403 || status === 999) {
    return new DescribeError(
      `${host} refused the automated request (HTTP ${status}). The site blocks tools like this one, so open the posting yourself and paste the description.`,
      'blocked',
    );
  }
  return new DescribeError(`${host} returned HTTP ${status}. Try again later or paste the description.`, 'http_error');
}

type NodeErr = Error & { code?: string; cause?: unknown };

/** Node's fetch throws a bare "fetch failed"; the real reason is on `cause`. Say what it was. */
export function networkError(err: unknown, host: string): DescribeError {
  if (err instanceof DescribeError) return err;
  const e = err as NodeErr;
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
    return new DescribeError(`${host} did not respond in time. Try again, or paste the description.`, 'timeout');
  }
  const cause = (e?.cause ?? e) as NodeErr;
  const code = cause?.code ?? '';
  const detail = cause?.message ?? e?.message ?? 'unknown error';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new DescribeError(`Could not find ${host} (DNS lookup failed). The saved link may be broken or the site may have moved.`, 'network');
  }
  if (code === 'ECONNREFUSED') return new DescribeError(`${host} refused the connection.`, 'network');
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || code === 'EPIPE') {
    return new DescribeError(`The connection to ${host} was dropped. Try again.`, 'network');
  }
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') {
    return new DescribeError(`${host} did not respond in time. Try again, or paste the description.`, 'timeout');
  }
  if (/CERT|SSL|TLS/i.test(code) || /certificate|tls|ssl/i.test(detail)) {
    return new DescribeError(`Could not make a secure connection to ${host} (${detail}).`, 'network');
  }
  if (/redirect/i.test(detail)) return new DescribeError(`${host} redirected too many times (redirect loop).`, 'network');
  return new DescribeError(`Could not reach ${host}: ${detail}`, 'network');
}
