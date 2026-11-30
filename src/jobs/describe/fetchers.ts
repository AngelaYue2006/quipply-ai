import { Readability } from '@mozilla/readability';
import type { DescriptionMethod } from '../../shared/job';
import { USER_AGENT, readJson, readText, request, requestOk } from '../http';
import { DescribeError, hostOf, statusError } from './errors';
import {
  decodeEntities,
  extractJobPostingJsonLd,
  htmlToText,
  looksBlocked,
  looksClosed,
  looksLikeJobText,
  normalizeText,
  pickDescriptionBlock,
  quietDom,
  stripChrome,
} from './html';

export type Fetched = { text: string; html: string | null; method: DescriptionMethod };
export type Fetcher = typeof fetch;
export { DescribeError };

/** Below this many characters, a Readability result is probably a JavaScript shell, not the posting. */
export const MIN_READABLE_CHARS = 500;
/** Structured (JSON-LD) descriptions are deliberate, so a shorter one is still trustworthy. */
export const MIN_STRUCTURED_CHARS = 200;

async function getJson(fetchImpl: Fetcher, url: string): Promise<unknown> {
  const res = await requestOk(fetchImpl, url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
  return readJson(res, url);
}

// ---------- Greenhouse: boards-api.greenhouse.io/v1/boards/<board>/jobs/<id> (verified 2026-11-01) ----------

export function parseGreenhouseUrl(raw: string): { board: string; jobId: string } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  // EU boards (*.eu.greenhouse.io) have no public API host that resolves, so they fall back to Readability.
  if (!/^(job-boards|boards)\.greenhouse\.io$/.test(u.hostname)) return null;
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts[0] === 'embed') {
    const board = u.searchParams.get('for');
    const token = u.searchParams.get('token');
    return board && token && /^\d+$/.test(token) ? { board, jobId: token } : null;
  }
  if (parts.length >= 3 && parts[1] === 'jobs' && /^\d+$/.test(parts[2]!)) return { board: parts[0]!, jobId: parts[2]! };
  const ghJid = u.searchParams.get('gh_jid');
  if (parts.length >= 1 && ghJid && /^\d+$/.test(ghJid)) return { board: parts[0]!, jobId: ghJid };
  return null;
}

export async function fetchGreenhouse(fetchImpl: Fetcher, ref: { board: string; jobId: string }): Promise<Fetched> {
  const data = (await getJson(
    fetchImpl,
    `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(ref.board)}/jobs/${ref.jobId}`,
  )) as { content?: string };
  if (!data.content) throw new DescribeError('Greenhouse returned no description.', 'not_found');
  // The API returns entity-escaped HTML ("&lt;p&gt;").
  const html = data.content.includes('&lt;') ? decodeEntities(data.content) : data.content;
  return { text: htmlToText(html), html, method: 'greenhouse_api' };
}

// ---------- Lever: api.lever.co/v0/postings/<company>/<id> (verified 2026-11-01) ----------

export function parseLeverUrl(raw: string): { company: string; postingId: string; eu: boolean } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const m = /^jobs\.(eu\.)?lever\.co$/.exec(u.hostname);
  if (!m) return null;
  const [company, postingId] = u.pathname.split('/').filter(Boolean);
  if (!company || !postingId || !/^[0-9a-f-]{36}$/i.test(postingId)) return null;
  return { company, postingId, eu: Boolean(m[1]) };
}

type LeverPosting = { description?: string; lists?: { text: string; content: string }[]; additional?: string };

export async function fetchLever(fetchImpl: Fetcher, ref: { company: string; postingId: string; eu: boolean }): Promise<Fetched> {
  const host = ref.eu ? 'api.eu.lever.co' : 'api.lever.co';
  const p = (await getJson(fetchImpl, `https://${host}/v0/postings/${encodeURIComponent(ref.company)}/${ref.postingId}`)) as LeverPosting;
  const html = [
    p.description ?? '',
    ...(p.lists ?? []).map((l) => `<h3>${l.text}</h3><ul>${l.content}</ul>`),
    p.additional ?? '',
  ].join('\n');
  const text = htmlToText(html);
  if (!text) throw new DescribeError('Lever returned no description.', 'not_found');
  return { text, html, method: 'lever_api' };
}

// ---------- Ashby: api.ashbyhq.com/posting-api/job-board/<board> (verified 2026-11-01) ----------

export function parseAshbyUrl(raw: string): { board: string; jobId: string } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.hostname !== 'jobs.ashbyhq.com') return null;
  const [board, jobId] = u.pathname.split('/').filter(Boolean);
  if (!board || !jobId || !/^[0-9a-f-]{36}$/i.test(jobId)) return null;
  return { board, jobId };
}

type AshbyBoard = { jobs?: { id: string; descriptionHtml?: string; descriptionPlain?: string }[] };

export async function fetchAshby(fetchImpl: Fetcher, ref: { board: string; jobId: string }): Promise<Fetched> {
  const data = (await getJson(
    fetchImpl,
    `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(ref.board)}`,
  )) as AshbyBoard;
  const job = data.jobs?.find((j) => j.id.toLowerCase() === ref.jobId.toLowerCase());
  if (!job) throw new DescribeError('The posting is no longer on the Ashby board (it may be closed).', 'not_found');
  const html = job.descriptionHtml ?? null;
  const text = html ? htmlToText(html) : normalizeText(job.descriptionPlain ?? '');
  if (!text) throw new DescribeError('Ashby returned no description.', 'not_found');
  return { text, html, method: 'ashby_api' };
}

// ---------- BambooHR: <company>.bamboohr.com/careers/<id>/detail (verified live 2026-11-29) ----------
// The careers page builds itself with JavaScript from this public JSON endpoint.

export function parseBambooUrl(raw: string): { origin: string; jobId: string } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!/^[a-z0-9-]+\.bamboohr\.com$/i.test(u.hostname)) return null;
  const careers = /^\/careers\/(\d+)(?:\/|$)/.exec(u.pathname);
  const legacy = u.pathname === '/jobs/view.php' ? u.searchParams.get('id') : null;
  const jobId = careers?.[1] ?? (legacy && /^\d+$/.test(legacy) ? legacy : null);
  return jobId ? { origin: u.origin, jobId } : null;
}

type BambooDetail = { result?: { jobOpening?: { description?: string; jobOpeningStatus?: string } } };

export async function fetchBamboo(fetchImpl: Fetcher, ref: { origin: string; jobId: string }): Promise<Fetched> {
  const data = (await getJson(fetchImpl, `${ref.origin}/careers/${ref.jobId}/detail`)) as BambooDetail;
  const opening = data.result?.jobOpening;
  if (!opening) throw new DescribeError('BambooHR returned no posting for this link (it may be closed).', 'no_description');
  if (opening.jobOpeningStatus && opening.jobOpeningStatus !== 'Open') {
    throw new DescribeError(`BambooHR says this posting is ${opening.jobOpeningStatus.toLowerCase()}.`, 'expired');
  }
  const html = opening.description ?? '';
  const text = htmlToText(html);
  if (!text) throw new DescribeError('BambooHR returned this posting without a description.', 'no_description');
  return { text, html, method: 'bamboohr_api' };
}

// ---------- Workday: <tenant>.wd<N>.myworkdayjobs.com/wday/cxs/<tenant>/<site>/job/<path> ----------
// The posting page is a JavaScript app, but it loads its content from this public JSON endpoint.
// Shape per Workday career-site scrapers' docs (jobPostingInfo.jobDescription is HTML); not yet checked live.

export type WorkdayRef = { origin: string; tenant: string; site: string; jobPath: string };

const LOCALE = /^[a-z]{2}([-_][A-Za-z]{2,4})?$/;

export function parseWorkdayUrl(raw: string): WorkdayRef | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  let parts = u.pathname.split('/').filter(Boolean);
  if (parts[0] && LOCALE.test(parts[0])) parts = parts.slice(1);
  // Everything from "apply" on is the application form, not part of the posting path.
  const applyAt = parts.indexOf('apply');
  if (applyAt >= 0) parts = parts.slice(0, applyAt);

  let tenant: string;
  let site: string | undefined;
  let rest: string[];
  if (/\.myworkdayjobs\.com$/.test(host)) {
    tenant = host.split('.')[0]!;
    [site] = parts;
    rest = parts.slice(1);
  } else if (/(^|\.)myworkdaysite\.com$/.test(host)) {
    // wd5.myworkdaysite.com/recruiting/<tenant>/<site>/job/...
    if (parts[0] !== 'recruiting' || parts.length < 3) return null;
    tenant = parts[1]!;
    site = parts[2]!;
    rest = parts.slice(3);
  } else {
    return null;
  }
  if (!site || rest[0] !== 'job' || rest.length < 2) return null;
  return { origin: u.origin, tenant, site, jobPath: rest.slice(1).join('/') };
}

type WorkdayDetail = { jobPostingInfo?: { title?: string; jobDescription?: string } };

export async function fetchWorkday(fetchImpl: Fetcher, ref: WorkdayRef): Promise<Fetched> {
  const url = `${ref.origin}/wday/cxs/${ref.tenant}/${ref.site}/job/${ref.jobPath}`;
  const data = (await getJson(fetchImpl, url).catch((e) => {
    // The detail endpoint answers 404 or 422 for a requisition that no longer exists.
    if (e instanceof DescribeError && e.code === 'http_error' && /HTTP 422/.test(e.message)) {
      throw new DescribeError('Workday no longer has this posting. It has probably been closed or removed.', 'expired');
    }
    throw e;
  })) as WorkdayDetail;
  const info = data?.jobPostingInfo;
  if (!info) throw new DescribeError('Workday no longer has this posting. It has probably been closed or removed.', 'expired');
  if (!info.jobDescription) throw new DescribeError('Workday returned the posting without a description.', 'no_description');
  const html = info.jobDescription;
  const text = htmlToText(html);
  if (!text) throw new DescribeError('Workday returned the posting without a description.', 'no_description');
  return { text, html, method: 'workday_api' };
}

// ---------- Oracle Recruiting Cloud (JPMorgan Chase, Nokia, Molina, ...): <host>/hcmUI/CandidateExperience ----------
// Public candidate-experience pages call hcmRestApi/.../recruitingCEJobRequisitionDetails. Field names
// (ExternalDescriptionStr etc.) are from Oracle's REST docs; the finder syntax is not yet checked live.

export type OracleRef = { origin: string; site: string; requisitionId: string };

export function parseOracleUrl(raw: string): OracleRef | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!/\.oraclecloud\.com$/i.test(u.hostname)) return null;
  const m = /\/hcmUI\/CandidateExperience\/[^/]+\/sites\/([^/]+)\/(?:job|requisitions\/preview)\/(\d+)/i.exec(u.pathname);
  if (!m) return null;
  return { origin: u.origin, site: m[1]!, requisitionId: m[2]! };
}

type OracleDetail = {
  items?: {
    Title?: string;
    ExternalDescriptionStr?: string | null;
    ExternalResponsibilitiesStr?: string | null;
    ExternalQualificationsStr?: string | null;
    ShortDescriptionStr?: string | null;
  }[];
};

export async function fetchOracle(fetchImpl: Fetcher, ref: OracleRef): Promise<Fetched> {
  const finder = `ById;Id=%22${ref.requisitionId}%22,siteNumber=${encodeURIComponent(ref.site)}`;
  const url = `${ref.origin}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=${finder}`;
  const data = (await getJson(fetchImpl, url)) as OracleDetail;
  const item = data?.items?.[0];
  if (!item) throw new DescribeError('This posting is no longer on the careers site. It has probably been closed.', 'expired');

  const sections: [string | null, string | null | undefined][] = [
    [null, item.ExternalDescriptionStr ?? item.ShortDescriptionStr],
    ['Responsibilities', item.ExternalResponsibilitiesStr],
    ['Qualifications', item.ExternalQualificationsStr],
  ];
  const htmlParts: string[] = [];
  let seen = '';
  for (const [heading, body] of sections) {
    if (!body || !body.trim()) continue;
    const t = htmlToText(body);
    // Many tenants repeat the responsibilities and qualifications inside the main description.
    if (seen && t.length > 40 && seen.includes(t.slice(0, 60))) continue;
    seen += `\n${t}`;
    htmlParts.push(heading ? `<h3>${heading}</h3>${body}` : body);
  }
  const html = htmlParts.join('\n');
  const text = htmlToText(html);
  if (!text) throw new DescribeError('The careers site returned this posting without a description.', 'no_description');
  return { text, html, method: 'oracle_api' };
}

// ---------- Anything else: fetch the page, then JSON-LD, Readability and description-block heuristics ----------

export type Page = { html: string; finalUrl: string };

/** GET a posting page, following redirects, and report where it ended up. */
export async function fetchPage(fetchImpl: Fetcher, url: string): Promise<Page> {
  const res = await request(fetchImpl, url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
    redirect: 'follow',
  });
  const finalUrl = res.url || url;
  if (!res.ok) throw statusError(res.status, hostOf(finalUrl));
  const type = res.headers.get('content-type') ?? '';
  if (type && !/html|xml|text\/plain/i.test(type)) {
    throw new DescribeError(`This link opens a ${type.split(';')[0]} file, not a web page, so there is no description to read.`, 'unsupported');
  }
  return { html: await readText(res, url), finalUrl };
}

/** Pull the posting text out of a page: JSON-LD JobPosting first, then Readability, then description blocks. */
export function extractFromPage(page: Page, requestedUrl: string): Fetched {
  const host = hostOf(page.finalUrl);
  const structured = extractJobPostingJsonLd(quietDom(page.html, page.finalUrl).window.document);
  if (structured && structured.text.length >= MIN_STRUCTURED_CHARS) {
    return { text: structured.text, html: structured.html, method: 'json_ld' };
  }

  const readDoc = quietDom(page.html, page.finalUrl).window.document;
  const blockDoc = quietDom(page.html, page.finalUrl).window.document;
  stripChrome(readDoc);
  stripChrome(blockDoc);
  const article = new Readability(readDoc).parse();
  const text = article?.content ? htmlToText(article.content) : '';
  if (text.length >= MIN_READABLE_CHARS && looksLikeJobText(text)) {
    return { text, html: article?.content ?? null, method: 'readability' };
  }
  const block = pickDescriptionBlock(blockDoc, 300);
  if (block) return { text: block.text, html: block.html, method: 'readability' };

  // Nothing usable. Work out why, so the message is specific.
  const visible = htmlToText(quietDom(page.html, page.finalUrl).window.document.body.innerHTML);
  if (looksBlocked(visible)) {
    throw new DescribeError(`${host} showed a bot check instead of the posting. Open it yourself and paste the description.`, 'blocked');
  }
  const expiredByDate = structured?.validThrough != null && structured.validThrough < Date.now();
  if (expiredByDate || looksClosed(visible)) {
    throw new DescribeError(`${host} says this posting is closed or no longer available.`, 'expired');
  }
  let sentHome = false;
  try {
    const wanted = new URL(requestedUrl);
    const landed = new URL(page.finalUrl);
    sentHome = landed.pathname.replace(/\/+$/, '') === '' && wanted.pathname.replace(/\/+$/, '') !== '';
  } catch {
    // unparseable URLs never reach here, but stay safe
  }
  if (sentHome) {
    throw new DescribeError(`${host} redirected this link to its home page, which usually means the posting was closed or removed.`, 'expired');
  }
  if (visible.length < 1500) {
    throw new DescribeError(
      'This page builds its description with JavaScript and offers no public data feed. Open the posting and paste the description instead.',
      'needs_browser',
    );
  }
  throw new DescribeError(`Loaded the page on ${host}, but could not find a job description in it. Open the posting and paste the description instead.`, 'no_description');
}

export async function fetchReadable(fetchImpl: Fetcher, url: string): Promise<Fetched> {
  return extractFromPage(await fetchPage(fetchImpl, url), url);
}
