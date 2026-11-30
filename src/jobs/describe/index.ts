import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { jobDescriptions, jobs } from '../../db/schema';
import { politely } from '../http';
import { BrowserMissingError, type RenderPage } from '../../browser/render';
import {
  DescribeError,
  extractFromPage,
  fetchAshby,
  fetchBamboo,
  fetchGreenhouse,
  fetchLever,
  fetchOracle,
  fetchPage,
  fetchWorkday,
  parseAshbyUrl,
  parseBambooUrl,
  parseGreenhouseUrl,
  parseLeverUrl,
  parseOracleUrl,
  parseWorkdayUrl,
  type Fetched,
  type Fetcher,
} from './fetchers';
import { normalizeText } from './html';

/** A dedicated fetcher for URLs we recognise, or null for "read the page". */
function dedicatedFetcher(url: string, fetchImpl: Fetcher): (() => Promise<Fetched>) | null {
  const gh = parseGreenhouseUrl(url);
  if (gh) return () => fetchGreenhouse(fetchImpl, gh);
  const lever = parseLeverUrl(url);
  if (lever) return () => fetchLever(fetchImpl, lever);
  const ashby = parseAshbyUrl(url);
  if (ashby) return () => fetchAshby(fetchImpl, ashby);
  const wd = parseWorkdayUrl(url);
  if (wd) return () => fetchWorkday(fetchImpl, wd);
  const oracle = parseOracleUrl(url);
  if (oracle) return () => fetchOracle(fetchImpl, oracle);
  const bamboo = parseBambooUrl(url);
  if (bamboo) return () => fetchBamboo(fetchImpl, bamboo);
  return null;
}

/** Page results that a JavaScript-rendered copy of the same page might fix. Blocks and closed postings never retry. */
const RENDER_RETRY_CODES = new Set(['needs_browser', 'no_description']);

/**
 * Last automatic step: open the page in a headless browser so its JavaScript can build the posting, then
 * extract from that. A bot check, closed posting or empty page still fails with its own reason.
 */
async function renderAndExtract(render: RenderPage, url: string, pageError: DescribeError): Promise<Fetched> {
  let rendered;
  try {
    rendered = await render(url);
  } catch (err) {
    if (err instanceof BrowserMissingError) {
      throw new DescribeError(
        `${pageError.message} (The app can read pages like this in a browser, but it isn't installed: run "pnpm exec playwright install chromium".)`,
        pageError.code,
      );
    }
    throw pageError;
  }
  const got = extractFromPage(rendered, url);
  return { ...got, method: 'browser' };
}

/** Failures where the posting page itself may still work (an API was blocked, down or empty). */
const PAGE_FALLBACK_CODES = new Set(['http_error', 'blocked', 'no_description']);

/**
 * Retrieval order: (1) the company's ATS API, (2) JobPosting JSON-LD, (3) generic HTML extraction,
 * (4) the same extraction on a browser-rendered copy (only when `render` is given and the plain page had no text).
 * Steps 2 and 3 live in extractFromPage. Anything that still fails is reported with a specific reason
 * so the user can paste the description (the manual last resort).
 */
export async function retrieveDescription(url: string, fetchImpl: Fetcher, render: RenderPage | null = null): Promise<Fetched> {
  const dedicated = dedicatedFetcher(url, fetchImpl);
  let firstError: DescribeError | null = null;
  if (dedicated) {
    try {
      return await dedicated();
    } catch (err) {
      if (!(err instanceof DescribeError) || !PAGE_FALLBACK_CODES.has(err.code)) throw err;
      firstError = err;
    }
  }
  try {
    const page = await fetchPage(fetchImpl, url);
    // Redirects often land on a platform we have a dedicated fetcher for (a vanity careers domain that
    // forwards to Workday or Oracle), so re-check the final URL once.
    if (!dedicated && page.finalUrl !== url) {
      const afterRedirect = dedicatedFetcher(page.finalUrl, fetchImpl);
      if (afterRedirect) {
        try {
          return await afterRedirect();
        } catch (err) {
          if (!(err instanceof DescribeError) || !PAGE_FALLBACK_CODES.has(err.code)) throw err;
        }
      }
    }
    try {
      return extractFromPage(page, url);
    } catch (err) {
      if (!render || !(err instanceof DescribeError) || !RENDER_RETRY_CODES.has(err.code)) throw err;
      return await renderAndExtract(render, page.finalUrl, err);
    }
  } catch (err) {
    // Report the dedicated API's failure when the page fallback has nothing better to say.
    if (firstError && err instanceof DescribeError && ['needs_browser', 'no_description', 'http_error'].includes(err.code)) throw firstError;
    throw err;
  }
}

/** One request at a time with a gap between them; each is bounded by a timeout, so none can stall the queue. */
export async function fetchDescriptionForUrl(url: string, fetchImpl: Fetcher = fetch, render: RenderPage | null = null): Promise<Fetched> {
  return politely(() => retrieveDescription(url, fetchImpl, render));
}

function hasText(db: Db, jobId: number): boolean {
  const row = db.select({ text: jobDescriptions.text }).from(jobDescriptions).where(eq(jobDescriptions.jobId, jobId)).get();
  return Boolean(row?.text);
}

function upsert(db: Db, jobId: number, values: Partial<typeof jobDescriptions.$inferInsert>) {
  const existing = db.select({ id: jobDescriptions.id }).from(jobDescriptions).where(eq(jobDescriptions.jobId, jobId)).get();
  if (existing) db.update(jobDescriptions).set(values).where(eq(jobDescriptions.id, existing.id)).run();
  else db.insert(jobDescriptions).values({ jobId, ...values }).run();
}

/** Fetch and store one job's description. On failure the error is stored and any earlier text is kept. */
export async function fetchAndStoreDescription(db: Db, jobId: number, fetchImpl: Fetcher = fetch, render: RenderPage | null = null) {
  const job = db.select({ url: jobs.url }).from(jobs).where(eq(jobs.id, jobId)).get();
  if (!job) throw new DescribeError('Job not found.', 'not_found');
  try {
    const got = await fetchDescriptionForUrl(job.url, fetchImpl, render);
    upsert(db, jobId, { text: got.text, html: got.html, method: got.method, fetchedAt: Date.now(), error: null });
    return { ok: true as const, method: got.method, length: got.text.length };
  } catch (err) {
    const code = err instanceof DescribeError ? err.code : 'http_error';
    const message =
      err instanceof DescribeError ? err.message : `Unexpected problem while fetching the description (${err instanceof Error ? err.message : String(err)}).`;
    // Record the error only. Earlier text, its method and its fetch time stay as they were.
    upsert(db, jobId, { error: `${code}: ${message}` });
    return { ok: false as const, code, message, keptPrevious: hasText(db, jobId) };
  }
}

export function saveManualDescription(db: Db, jobId: number, text: string) {
  const clean = normalizeText(text);
  upsert(db, jobId, { text: clean || null, html: null, method: clean ? 'manual' : null, fetchedAt: Date.now(), error: null });
}
