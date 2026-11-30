import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { jobDescriptions, jobMatches, jobs } from '../src/db/schema';
import { BrowserMissingError, type RenderPage } from '../src/browser/render';
import { retrieveDescription } from '../src/jobs/describe';
import { fetchBamboo, parseBambooUrl } from '../src/jobs/describe/fetchers';
import { FakeLlmClient } from '../src/llm/client';
import { autoScore } from '../src/match/auto';
import { writeProfile } from '../src/profile/service';
import { fakeFetch, fakeProfile, fixture, fixtureJson, json, testConfig, testDb } from './helpers';

const html = (body: string) => new Response(body, { headers: { 'content-type': 'text/html' } });

// What a JavaScript-built careers page sends before its scripts run: a title and an empty mount point.
const SHELL = '<html><head><title>Careers</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
// The same page after rendering, with the posting in it.
const RENDERED = `<html><body><main><h1>Software Engineering Intern</h1>${fixture('match/description.txt')
  .split('\n\n')
  .map((p) => `<p>${p}</p>`)
  .join('')}</main></body></html>`;

const URL_JS = 'https://careers.example.com/jobs/123';
const fakeRender = (out: string | Error): RenderPage & { calls: string[] } => {
  const calls: string[] = [];
  const fn = (async (url: string) => {
    calls.push(url);
    if (out instanceof Error) throw out;
    return { html: out, finalUrl: url };
  }) as RenderPage & { calls: string[] };
  fn.calls = calls;
  return fn;
};

describe('BambooHR', () => {
  it('maps careers links (new and legacy) to the company origin and job id', () => {
    expect(parseBambooUrl('https://example-co.bamboohr.com/careers/48/')).toEqual({ origin: 'https://example-co.bamboohr.com', jobId: '48' });
    expect(parseBambooUrl('https://example-co.bamboohr.com/jobs/view.php?id=7&source=x')).toEqual({ origin: 'https://example-co.bamboohr.com', jobId: '7' });
    expect(parseBambooUrl('https://example-co.bamboohr.com/careers')).toBeNull();
    expect(parseBambooUrl('https://bamboohr.example.com/careers/48')).toBeNull();
  });

  it('reads the description from the recorded detail JSON, and reports a closed posting', async () => {
    const ref = parseBambooUrl('https://example-co.bamboohr.com/careers/48')!;
    const { impl, requested } = fakeFetch({ 'https://example-co.bamboohr.com/careers/48/detail': () => json(fixtureJson('describe/bamboohr-detail.json')) });
    const got = await fetchBamboo(impl, ref);
    expect(requested).toEqual(['https://example-co.bamboohr.com/careers/48/detail']);
    expect(got.method).toBe('bamboohr_api');
    expect(got.text).toContain('Example Co is an award-winning');

    const closed = fixtureJson<{ result: { jobOpening: Record<string, unknown> } }>('describe/bamboohr-detail.json');
    closed.result.jobOpening.jobOpeningStatus = 'Filled';
    const c = fakeFetch({ 'https://example-co.bamboohr.com/': () => json(closed) });
    await expect(fetchBamboo(c.impl, ref)).rejects.toMatchObject({ code: 'expired' });
  });
});

describe('browser rendering fallback', () => {
  it('renders a JavaScript-built page when the plain HTML has no posting', async () => {
    const { impl } = fakeFetch({ [URL_JS]: () => html(SHELL) });
    const render = fakeRender(RENDERED);
    const got = await retrieveDescription(URL_JS, impl, render);
    expect(render.calls).toEqual([URL_JS]);
    expect(got.method).toBe('browser');
    expect(got.text).toContain('Software Engineering Intern');
  });

  it('never renders without a renderer, or for a page that loaded fine', async () => {
    const { impl } = fakeFetch({ [URL_JS]: () => html(SHELL) });
    await expect(retrieveDescription(URL_JS, impl, null)).rejects.toMatchObject({ code: 'needs_browser' });

    const ok = fakeFetch({ [URL_JS]: () => html(RENDERED) });
    const render = fakeRender(RENDERED);
    expect((await retrieveDescription(URL_JS, ok.impl, render)).method).toBe('readability');
    expect(render.calls).toHaveLength(0);
  });

  it('does not render past a block or a closed posting', async () => {
    const blocked = fakeFetch({ [URL_JS]: () => html(fixture('describe/blocked-page.html')) });
    const render = fakeRender(RENDERED);
    await expect(retrieveDescription(URL_JS, blocked.impl, render)).rejects.toMatchObject({ code: 'blocked' });
    const forbidden = fakeFetch({ [URL_JS]: () => new Response('no', { status: 403 }) });
    await expect(retrieveDescription(URL_JS, forbidden.impl, render)).rejects.toMatchObject({ code: 'blocked' });
    expect(render.calls).toHaveLength(0);
  });

  it('still reports a bot check that only shows up after rendering', async () => {
    const { impl } = fakeFetch({ [URL_JS]: () => html(SHELL) });
    await expect(retrieveDescription(URL_JS, impl, fakeRender(fixture('describe/blocked-page.html')))).rejects.toMatchObject({ code: 'blocked' });
  });

  it('says how to install the browser when it is missing, and keeps the original reason', async () => {
    const { impl } = fakeFetch({ [URL_JS]: () => html(SHELL) });
    const missing = fakeRender(new BrowserMissingError("Executable doesn't exist"));
    await expect(retrieveDescription(URL_JS, impl, missing)).rejects.toMatchObject({
      code: 'needs_browser',
      message: expect.stringContaining('playwright install chromium'),
    });
    await expect(retrieveDescription(URL_JS, impl, fakeRender(new Error('crashed')))).rejects.toMatchObject({ code: 'needs_browser' });
  });
});

describe('auto-score on Interested', () => {
  function seed(status: 'new' | 'interested' = 'interested', withDescription = true) {
    const db = testDb();
    writeProfile(db, fakeProfile());
    const job = db
      .insert(jobs)
      .values({
        source: 's', sourceListingId: '1', url: URL_JS, atsType: 'other', datePosted: 1, dateUpdated: 1, active: true, userStatus: status,
        company: 'Example Logistics', title: 'Software Engineering Intern', locations: ['Chicago, IL'], terms: ['Summer 2027'], degrees: ["Bachelor's"], sponsorship: 'Other',
      })
      .returning()
      .get();
    if (withDescription) db.insert(jobDescriptions).values({ jobId: job.id, text: fixture('match/description.txt'), method: 'manual' }).run();
    return { db, jobId: job.id };
  }
  const deps = (db: ReturnType<typeof testDb>, client: FakeLlmClient, over: { render?: RenderPage | null; fetchImpl?: typeof fetch; off?: boolean } = {}) => {
    const cfg = testConfig();
    if (over.off) cfg.autoScoreInterested = false;
    return { db, cfg, llm: () => client, fetchImpl: over.fetchImpl ?? fakeFetch({}).impl, render: over.render ?? null };
  };

  it('scores a job marked Interested, then skips it once it has a current score', async () => {
    const { db, jobId } = seed();
    const client = new FakeLlmClient([fixture('match/recorded-fit.json')]);
    const first = await autoScore(deps(db, client), jobId);
    expect(first).toMatchObject({ status: 'scored', descriptionError: null });
    expect(db.select().from(jobMatches).where(eq(jobMatches.jobId, jobId)).get()!.status).toBe('scored');
    expect(await autoScore(deps(db, client), jobId)).toEqual({ status: 'skipped', reason: 'Already scored.' });
    expect(client.requests).toHaveLength(1);
  });

  it('fetches a missing description first, rendering it if the page needs JavaScript', async () => {
    const { db, jobId } = seed('interested', false);
    const client = new FakeLlmClient([fixture('match/recorded-fit.json')]);
    const render = fakeRender(RENDERED);
    const out = await autoScore(deps(db, client, { fetchImpl: fakeFetch({ [URL_JS]: () => html(SHELL) }).impl, render }), jobId);
    expect(out).toMatchObject({ status: 'scored', descriptionError: null });
    expect(db.select().from(jobDescriptions).where(eq(jobDescriptions.jobId, jobId)).get()!.method).toBe('browser');
  });

  it('says why when the description could not be fetched, without a model call', async () => {
    const { db, jobId } = seed('interested', false);
    const client = new FakeLlmClient([]);
    const limited = fakeFetch({ [URL_JS]: () => new Response('slow down', { status: 429 }) }).impl;
    const out = await autoScore(deps(db, client, { fetchImpl: limited }), jobId);
    expect(out).toMatchObject({ status: 'error', reason: expect.stringContaining('HTTP 429') });
    expect(client.requests).toHaveLength(0);
  });

  it('makes no model call when turned off or when the job is no longer Interested', async () => {
    const client = new FakeLlmClient([]);
    const a = seed();
    expect(await autoScore(deps(a.db, client, { off: true }), a.jobId)).toMatchObject({ status: 'skipped' });
    const b = seed('new');
    expect(await autoScore(deps(b.db, client), b.jobId)).toEqual({ status: 'skipped', reason: 'No longer marked Interested.' });
    expect(client.requests).toHaveLength(0);
  });
});
