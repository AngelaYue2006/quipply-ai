import { describe, expect, it } from 'vitest';
import { jobs } from '../src/db/schema';
import { buildApp } from '../src/server/app';
import { TOKEN_HEADER } from '../src/server/security';
import { fetchAndStoreDescription, retrieveDescription, saveManualDescription } from '../src/jobs/describe';
import { networkError } from '../src/jobs/describe/errors';
import {
  DescribeError,
  fetchOracle,
  fetchReadable,
  fetchWorkday,
  parseOracleUrl,
  parseWorkdayUrl,
} from '../src/jobs/describe/fetchers';
import { getJobDetail } from '../src/jobs/queries';
import { request } from '../src/jobs/http';
import { TEST_TOKEN, fakeFetch, fixture, fixtureJson, json, testConfig, testDb } from './helpers';

const html = (body: string, url?: string) => {
  const res = new Response(body, { headers: { 'content-type': 'text/html' } });
  if (url) Object.defineProperty(res, 'url', { value: url });
  return res;
};

const WD = 'https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/US-WA-Redmond/Compiler-Software-Engineering-Intern---Summer-2027_JR2028607';
const ORACLE = 'https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/job/210000001';

describe('Workday', () => {
  it('maps a public posting URL to the cxs detail endpoint, with or without locale and apply suffix', () => {
    const want = {
      origin: 'https://nvidia.wd5.myworkdayjobs.com',
      tenant: 'nvidia',
      site: 'NVIDIAExternalCareerSite',
      jobPath: 'US-WA-Redmond/Compiler-Software-Engineering-Intern---Summer-2027_JR2028607',
    };
    expect(parseWorkdayUrl(WD)).toEqual(want);
    expect(parseWorkdayUrl(WD.replace('.com/', '.com/en-US/') + '/apply?source=x')).toEqual(want);
    expect(parseWorkdayUrl('https://wd5.myworkdaysite.com/en-US/recruiting/acme/ext/job/NY/Intern_R1')).toEqual({
      origin: 'https://wd5.myworkdaysite.com', tenant: 'acme', site: 'ext', jobPath: 'NY/Intern_R1',
    });
    expect(parseWorkdayUrl('https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite')).toBeNull();
    expect(parseWorkdayUrl('https://example.com/job/x/y')).toBeNull();
  });

  it('reads the description from the detail JSON', async () => {
    const { impl, requested } = fakeFetch({ 'https://nvidia.wd5.myworkdayjobs.com/wday/cxs/': () => json(fixtureJson('describe/workday-job.json')) });
    const got = await fetchWorkday(impl, parseWorkdayUrl(WD)!);
    expect(requested[0]).toBe(
      'https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/job/US-WA-Redmond/Compiler-Software-Engineering-Intern---Summer-2027_JR2028607',
    );
    expect(got.method).toBe('workday_api');
    expect(got.text).toContain('Basic Qualifications');
    expect(got.text).toMatch(/^- /m);
  });

  it('reports a missing posting instead of "fetch failed"', async () => {
    const gone = fakeFetch({}); // fake fetch answers 404
    await expect(fetchWorkday(gone.impl, parseWorkdayUrl(WD)!)).rejects.toMatchObject({ code: 'not_found', message: expect.stringContaining('closed or removed') });
    const empty = fakeFetch({ 'https://nvidia.wd5': () => json({}) });
    await expect(fetchWorkday(empty.impl, parseWorkdayUrl(WD)!)).rejects.toMatchObject({ code: 'expired' });
  });
});

describe('Oracle Recruiting Cloud (JPMorgan Chase)', () => {
  it('parses job and requisition-preview URLs', () => {
    expect(parseOracleUrl(ORACLE)).toEqual({ origin: 'https://jpmc.fa.oraclecloud.com', site: 'CX_1001', requisitionId: '210000001' });
    expect(parseOracleUrl('https://x.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/requisitions/preview/55?lang=en')).toMatchObject({ site: 'CX_1', requisitionId: '55' });
    expect(parseOracleUrl('https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/jobs')).toBeNull();
    expect(parseOracleUrl('https://example.com/hcmUI/CandidateExperience/en/sites/CX_1/job/5')).toBeNull();
  });

  it('joins description, responsibilities and qualifications', async () => {
    const { impl, requested } = fakeFetch({ 'https://jpmc.fa.oraclecloud.com/hcmRestApi/': () => json(fixtureJson('describe/oracle-requisition.json')) });
    const got = await fetchOracle(impl, parseOracleUrl(ORACLE)!);
    expect(requested[0]).toContain('recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22210000001%22,siteNumber=CX_1001');
    expect(got.method).toBe('oracle_api');
    expect(got.text).toContain('Responsibilities');
    expect(got.text).toContain('Knowledge of data structures');
    expect(got.text).not.toContain('Short blurb');
  });

  it('treats an empty result as a closed posting', async () => {
    const { impl } = fakeFetch({ 'https://jpmc': () => json(fixtureJson('describe/oracle-empty.json')) });
    await expect(fetchOracle(impl, parseOracleUrl(ORACLE)!)).rejects.toMatchObject({ code: 'expired' });
  });
});

describe('generic page extraction', () => {
  it('prefers JSON-LD JobPosting data, even from a page with no visible text', async () => {
    const { impl } = fakeFetch({ 'https://careers.example.com/': () => html(fixture('describe/jsonld-posting.html')) });
    const got = await fetchReadable(impl, 'https://careers.example.com/j/1');
    expect(got.method).toBe('json_ld');
    expect(got.text).toContain('Build dashboards');
    expect(got.text).not.toMatch(/&lt;|<p>/);
  });

  it('skips navigation and cookie banners and returns the description block', async () => {
    const { impl } = fakeFetch({ 'https://careers.example.com/': () => html(fixture('describe/nav-heavy-posting.html')) });
    const got = await fetchReadable(impl, 'https://careers.example.com/j/2');
    expect(got.text).toContain('Bring up prototype boards');
    expect(got.text).toContain('Requirements');
    for (const noise of ['Cookie preferences', 'Life at Example', 'Sign in', 'Privacy Terms']) expect(got.text).not.toContain(noise);
  });

  it('recognises closed postings, bot checks and home-page redirects', async () => {
    const closed = fakeFetch({ 'https://c.example.com/': () => html(fixture('describe/closed-posting.html')) });
    await expect(fetchReadable(closed.impl, 'https://c.example.com/j/1')).rejects.toMatchObject({ code: 'expired' });
    const bot = fakeFetch({ 'https://c.example.com/': () => html(fixture('describe/blocked-page.html')) });
    await expect(fetchReadable(bot.impl, 'https://c.example.com/j/1')).rejects.toMatchObject({ code: 'blocked' });
    const home = fakeFetch({ 'https://c.example.com/': () => html('<html><body><h1>Welcome</h1><p>Find your future.</p></body></html>', 'https://c.example.com/') });
    await expect(fetchReadable(home.impl, 'https://c.example.com/j/1')).rejects.toMatchObject({ code: 'expired' });
  });

  it('maps HTTP statuses to specific errors', async () => {
    for (const [status, code] of [[403, 'blocked'], [429, 'blocked'], [404, 'not_found'], [410, 'not_found'], [503, 'http_error']] as const) {
      const { impl } = fakeFetch({ 'https://c.example.com/': () => new Response('x', { status }) });
      await expect(fetchReadable(impl, 'https://c.example.com/j')).rejects.toMatchObject({ code });
    }
  });

  it('refuses non-web links and non-HTML responses', async () => {
    const { impl } = fakeFetch({ 'https://c.example.com/': () => new Response('%PDF', { headers: { 'content-type': 'application/pdf' } }) });
    await expect(fetchReadable(impl, 'https://c.example.com/a.pdf')).rejects.toMatchObject({ code: 'unsupported' });
    await expect(fetchReadable(impl, 'not a url')).rejects.toMatchObject({ code: 'unsupported' });
    await expect(fetchReadable(impl, 'mailto:jobs@example.com')).rejects.toMatchObject({ code: 'unsupported' });
  });
});

describe('redirects and fallbacks', () => {
  it('re-routes a vanity careers URL that redirects to an Oracle posting', async () => {
    const { impl, requested } = fakeFetch({
      'https://careers.example.com/': () => html('<html></html>', ORACLE),
      'https://jpmc.fa.oraclecloud.com/hcmRestApi/': () => json(fixtureJson('describe/oracle-requisition.json')),
    });
    const got = await retrieveDescription('https://careers.example.com/go/210000001', impl);
    expect(got.method).toBe('oracle_api');
    expect(requested).toHaveLength(2);
  });

  it('falls back to the page (and its JSON-LD) when the Workday API is blocked', async () => {
    const { impl } = fakeFetch({
      'https://nvidia.wd5.myworkdayjobs.com/wday/': () => new Response('no', { status: 403 }),
      'https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/': () => html(fixture('describe/jsonld-posting.html')),
    });
    expect((await retrieveDescription(WD, impl)).method).toBe('json_ld');
  });

  it('keeps the API error when the page fallback cannot help', async () => {
    const { impl } = fakeFetch({
      'https://nvidia.wd5.myworkdayjobs.com/wday/': () => new Response('no', { status: 403 }),
      'https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/': () => html('<html><body><div id="root"></div></body></html>'),
    });
    await expect(retrieveDescription(WD, impl)).rejects.toMatchObject({ code: 'blocked' });
  });

  it('does not retry the page when the posting is known to be gone', async () => {
    const { impl, requested } = fakeFetch({ 'https://jpmc.fa.oraclecloud.com/hcmRestApi/': () => json({ items: [] }) });
    await expect(retrieveDescription(ORACLE, impl)).rejects.toMatchObject({ code: 'expired' });
    expect(requested).toHaveLength(1);
  });
});

describe('network failures', () => {
  it('turns undici "fetch failed" into the real reason', () => {
    const dns = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND x'), { code: 'ENOTFOUND' }) });
    const e = networkError(dns, 'nvidia.wd5.myworkdayjobs.com');
    expect(e.code).toBe('network');
    expect(e.message).not.toBe('fetch failed');
    expect(e.message).toContain('nvidia.wd5.myworkdayjobs.com');
    const reset = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) });
    expect(networkError(reset, 'h').message).toContain('dropped');
    const cert = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('unable to verify the first certificate'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }) });
    expect(networkError(cert, 'h').message).toContain('secure connection');
  });

  it('abandons a request that never answers', async () => {
    const hang = ((_u: string, init?: RequestInit) =>
      new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(init.signal!.reason)))) as unknown as typeof fetch;
    const started = Date.now();
    const err = await request(hang, 'https://slow.example.com/j', {}, 50).catch((e) => e);
    expect(err).toBeInstanceOf(DescribeError);
    expect(err.code).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('storing results', () => {
  function seedJob(url: string) {
    const db = testDb();
    const row = db
      .insert(jobs)
      .values({ source: 's', sourceListingId: '1', company: 'Acme', title: 'Intern', locations: [], terms: [], degrees: [], url, atsType: 'other', datePosted: 1, dateUpdated: 1, active: true })
      .returning()
      .get();
    return { db, id: row.id };
  }

  it('a timeout on one job does not stop the next, and the stored text survives a failed refresh', async () => {
    const a = seedJob('https://slow.example.com/j/1');
    const b = seedJob('https://careers.example.com/j/2');
    const impl = (async (url: string) => {
      if (url.includes('slow.')) throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      return html(fixture('describe/jsonld-posting.html'));
    }) as unknown as typeof fetch;

    saveManualDescription(a.db, a.id, 'Pasted description text');
    const before = getJobDetail(a.db, a.id)!.description!.fetchedAt;
    const failed = await fetchAndStoreDescription(a.db, a.id, impl);
    expect(failed).toMatchObject({ ok: false, code: 'timeout', keptPrevious: true });
    const d = getJobDetail(a.db, a.id)!.description!;
    expect(d).toMatchObject({ text: 'Pasted description text', method: 'manual', fetchedAt: before });
    expect(d.error).toMatch(/^timeout: /);

    const ok = await fetchAndStoreDescription(b.db, b.id, impl);
    expect(ok).toMatchObject({ ok: true, method: 'json_ld' });
    const detail = getJobDetail(b.db, b.id)!;
    expect(detail.hasDescription).toBe(true);
    expect(detail.description!.error).toBeNull();
  });

  it('the fetch endpoint returns the updated job so match scoring is enabled immediately', async () => {
    const db = testDb();
    const row = db
      .insert(jobs)
      .values({ source: 's', sourceListingId: '1', company: 'Acme', title: 'Intern', locations: [], terms: [], degrees: [], url: 'https://careers.example.com/j/1', atsType: 'other', datePosted: 1, dateUpdated: 1, active: true })
      .returning()
      .get();
    const fetchImpl = (async () => html(fixture('describe/jsonld-posting.html'))) as unknown as typeof fetch;
    const app = await buildApp({ db, cfg: testConfig(), fetchImpl });
    const headers = { host: '127.0.0.1:4317', [TOKEN_HEADER]: TEST_TOKEN };
    const before = await app.inject({ method: 'GET', url: `/api/jobs/${row.id}`, headers });
    expect(before.json().hasDescription).toBe(false);
    const res = await app.inject({ method: 'POST', url: `/api/jobs/${row.id}/description/fetch`, headers });
    expect(res.json().result).toMatchObject({ ok: true, method: 'json_ld' });
    expect(res.json().job.hasDescription).toBe(true);
  });
});
