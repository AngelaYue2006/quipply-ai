import { describe, expect, it } from 'vitest';
import { BrowserMissingError, type RenderPage } from '../src/browser/render';
import { retrieveDescription } from '../src/jobs/describe';
import { fetchBamboo, parseBambooUrl } from '../src/jobs/describe/fetchers';
import { fakeFetch, fixture, fixtureJson, json } from './helpers';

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
