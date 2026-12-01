import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { eq } from 'drizzle-orm';
import { jobs, llmCalls, resumes } from '../src/db/schema';
import { prepareApplication } from '../src/apply/service';
import { executeRun, executeTakeover, startRun, startTakeover, type RunDeps } from '../src/apply/runs';
import { AgentMapping, buildAgentRequest, resolveMapping } from '../src/apply/agent';
import { sanitizeSnapshot } from '../src/apply/page-form';
import { guardWrites, submitAttempt } from '../src/browser/write-guard';
import { refuseReason, type ClickTarget } from '../src/browser/safe-click';
import type { LlmClient, LlmRequest, LlmResponse } from '../src/llm/client';
import type { FormField } from '../src/shared/apply';
import { writeProfile } from '../src/profile/service';
import { fakeFetch, fakeProfile, testDb } from './helpers';

// Offline: the recorded Lever form (no scripts), and a model answer recorded from a real call on that form.
const LEVER_HTML_RAW = readFileSync('fixtures/apply/lever-apply-form.html', 'utf8');
// Since brief 05 the catalog knows every question on the recorded form ("What is your location?" included), so the
// country dropdown is relabeled into one it doesn't know: the agent still gets a question to map.
const LEVER_HTML = LEVER_HTML_RAW.replace('What is your location?', 'Which country will you work from?');
const RECORDED = JSON.parse(readFileSync('fixtures/apply/agent-lever-mapping.json', 'utf8')) as { response: unknown };
const POSTING = 'https://jobs.lever.co/exowatt/86589116-72a5-44f1-893a-1c688d15f2cf';
const APPLY = `${POSTING}/apply`;
const PORTFOLIO = 'https://example.com/testy-portfolio';

/** Replays a recorded response and keeps every request, so tests can check what the model was sent. */
class ReplayClient implements LlmClient {
  requests: LlmRequest[] = [];
  constructor(private body: unknown) {}
  async complete(req: LlmRequest): Promise<LlmResponse> {
    this.requests.push(req);
    return { text: JSON.stringify(this.body), model: 'protected.Claude-Sonnet-5', inputTokens: 3977, outputTokens: 247, stopReason: 'stop' };
  }
}

let browser: Browser;
const pages: Page[] = [];
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 60_000);
afterAll(async () => browser?.close());

async function offlineContext(): Promise<BrowserContext> {
  const context = await browser.newContext();
  await context.route('**/*', (route) =>
    route.request().url().startsWith(POSTING) ? route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: LEVER_HTML }) : route.abort(),
  );
  return context;
}

const offlineOpener = (): RunDeps['openPage'] => async () => {
  const page = await (await offlineContext()).newPage();
  pages.push(page);
  return { page, close: async () => undefined };
};

async function leverJob(opts: { email?: string } = {}) {
  const db = testDb();
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'quipply-agent-'));
  const base = fakeProfile();
  writeProfile(
    db,
    fakeProfile({
      contact: { ...base.contact, email: opts.email ?? base.contact.email },
      links: { ...base.links, portfolio: PORTFOLIO },
    }),
  );
  const file = path.join(dataDir, 'stored-copy.pdf');
  writeFileSync(file, '%PDF-1.4 fake resume for tests');
  db.insert(resumes).values({ filePath: file, originalName: 'Testy McTestface Resume.pdf', isDefault: true }).run();
  const id = db
    .insert(jobs)
    .values({ source: 's', sourceListingId: '1', company: 'Exowatt', title: 'Software Engineering Intern', locations: [], terms: [], degrees: [], url: POSTING, atsType: 'lever', datePosted: 1, dateUpdated: 1, active: true })
    .returning()
    .get().id;
  const { impl } = fakeFetch({ [APPLY]: () => new Response(LEVER_HTML, { headers: { 'content-type': 'text/html' } }) });
  await prepareApplication(db, id, { fetchImpl: impl });
  return { db, id, dataDir };
}

describe('the apply agent on a Lever form', () => {
  it('fills from the profile, asks the model only about unknown questions, and never sends it your answers', async () => {
    const { db, id, dataDir } = await leverJob();
    const client = new ReplayClient(RECORDED.response);
    const { run, started } = startRun(db, id);
    expect(started).toBe(true); // no "answer these first" gate: the agent may answer them
    const done = await executeRun(db, run.id, { openPage: offlineOpener(), dataDir, agentWaitMs: 200, agent: { client: () => client, model: () => 'protected.Claude-Sonnet-5' } });

    expect(done.state).toBe('ready_for_review');
    const f = (key: string) => done.fields.find((x) => x.key === key)!;
    expect(f('name')).toMatchObject({ status: 'filled', source: 'profile', readBack: 'Testy McTestface' });
    expect(f('resume')).toMatchObject({ status: 'filled', readBack: 'Testy McTestface Resume.pdf' });
    // "Other URL" is in the catalog since brief 05 (your other link, else your portfolio): no model needed.
    expect(f('urls[Other]')).toMatchObject({ status: 'filled', source: 'profile', readBack: PORTFOLIO });
    // It named "location" for the country dropdown; code resolved it and found no option for the fake person's city.
    expect(f('field-12')).toMatchObject({ status: 'skipped', note: expect.stringContaining('no option matches') });
    // Sponsorship comes from the profile (the fake person will need it), never from the model.
    expect(done.fields.find((x) => /sponsorship/.test(x.label))).toMatchObject({ status: 'filled', source: 'profile', readBack: 'Yes' });
    expect(done.steps.at(-1)!.message).toMatch(/agent: 1 model call\(s\)/);

    expect(client.requests).toHaveLength(1);
    const sent = client.requests[0]!.userText;
    for (const value of ['testy@example.com', '555-0100', 'Testy', 'Springfield', PORTFOLIO, 'example-testy']) expect(sent).not.toContain(value);
    expect(sent).not.toMatch(/"question":"[^"]*sponsorship/); // sensitive: not asked about
    expect(sent).not.toMatch(/"question":"What gender/);
    // Twitter and Other URL are catalog questions now; only the country dropdown went to the model.
    expect(JSON.parse(sent.slice(sent.indexOf('['), sent.indexOf(']\n') + 1)).map((x: { ref: string }) => x.ref)).toEqual(['field-12']);
    expect(db.select().from(llmCalls).where(eq(llmCalls.action, 'apply_agent')).all()).toHaveLength(1);
  }, 90_000);

  it('ignores "next" from the model when the page has a submit button (seen live on single-page Lever forms)', async () => {
    const { db, id, dataDir } = await leverJob();
    const client = new ReplayClient({ ...(RECORDED.response as object), page: 'next' });
    const { run } = startRun(db, id);
    const done = await executeRun(db, run.id, { openPage: offlineOpener(), dataDir, agentWaitMs: 200, agent: { client: () => client, model: () => 'protected.Claude-Sonnet-5' } });
    expect(done.state).toBe('ready_for_review');
    expect(done.steps.some((s) => /stopped/.test(s.message))).toBe(false);
  }, 90_000);

  it('leaves unknown questions for you when no agent model is set', async () => {
    const { db, id, dataDir } = await leverJob();
    const { run } = startRun(db, id);
    const done = await executeRun(db, run.id, { openPage: offlineOpener(), dataDir, agentWaitMs: 200 });
    expect(done.state).toBe('ready_for_review');
    expect(done.fields.find((x) => x.key === 'field-12')).toMatchObject({ status: 'skipped', note: expect.stringContaining('no agent model set') });
  }, 90_000);

  it('caches the agent mapping per question (AG4): the next form with it makes no model call, and an AI-picked option is flagged', async () => {
    const { db, id, dataDir } = await leverJob();
    const pick = { fields: [{ ref: 'field-12', source: 'option', profileKey: null, savedId: null, option: 'Canada', why: 'the only country named in the posting' }], page: 'done' };
    const first = await executeRun(db, startRun(db, id).run.id, { openPage: offlineOpener(), dataDir, agentWaitMs: 200, agent: { client: () => new ReplayClient(pick), model: () => 'protected.Claude-Sonnet-5' } });
    expect(first.fields.find((x) => x.key === 'field-12')).toMatchObject({ status: 'filled', source: 'agent', aiChosen: true, readBack: 'Canada' });
    expect(db.select().from(llmCalls).all()).toHaveLength(1);

    // A second job with the same form: the cached mapping answers it; a client that throws proves no call is made.
    const second = db.insert(jobs).values({ source: 's', sourceListingId: '2', company: 'Exowatt', title: 'Another Intern', locations: [], terms: [], degrees: [], url: POSTING, atsType: 'lever', datePosted: 1, dateUpdated: 1, active: true }).returning().get().id;
    const { impl } = fakeFetch({ [APPLY]: () => new Response(LEVER_HTML, { headers: { 'content-type': 'text/html' } }) });
    await prepareApplication(db, second, { fetchImpl: impl });
    const failing: LlmClient = { complete: async () => { throw new Error('the model must not be called'); } };
    const done = await executeRun(db, startRun(db, second).run.id, { openPage: offlineOpener(), dataDir, agentWaitMs: 200, agent: { client: () => failing, model: () => 'protected.Claude-Sonnet-5' } });
    expect(done.fields.find((x) => x.key === 'field-12')).toMatchObject({ status: 'filled', source: 'agent', aiChosen: true });
    expect(db.select().from(llmCalls).all()).toHaveLength(1);
    expect(done.steps.some((s) => /from the agent's cache/.test(s.message))).toBe(true);
  }, 90_000);

  it('hands a Lever form over in a window, outlines what is left, and records the submit on /thanks', async () => {
    const { db, id, dataDir } = await leverJob({ email: '' });
    const client = new ReplayClient(RECORDED.response);
    const { run } = startTakeover(db, id);
    const { run: handed, finished } = await executeTakeover(db, run.id, { openPage: offlineOpener(), dataDir, agentWaitMs: 200, agent: { client: () => client, model: () => 'protected.Claude-Sonnet-5' } });
    expect(handed).toMatchObject({ state: 'taking_over' });
    expect(handed.steps.at(-1)!.message).toMatch(/Email/);
    const page = pages.at(-1)!;
    expect(await page.locator('[data-quipply-needs-you]').count()).toBeGreaterThan(0);
    await page.goto(`${POSTING}/thanks`);
    expect((await finished).state).toBe('submitted');
  }, 90_000);
});

describe('the write guard', () => {
  it('blocks writes after the form loads, lets an upload through right after a file is attached, and spots a submit', async () => {
    const context = await offlineContext();
    const page = await context.newPage();
    const guard = await guardWrites(page);
    await page.goto(APPLY);
    guard.markLoaded();
    const post = (url: string) => page.evaluate((u) => fetch(u, { method: 'POST', body: 'x' }).then(() => 'ok', () => 'blocked'), url);
    expect(await post(APPLY)).toBe('blocked');
    expect(submitAttempt(guard.blocked, APPLY, null)).toBe(`POST ${APPLY}`);
    guard.openUploadWindow(5_000);
    expect(await post(`${POSTING}/parseResume`)).toBe('ok');
    expect(guard.allowed.some((a) => a.endsWith('/parseResume'))).toBe(true);
    await context.close();

    const strictContext = await offlineContext();
    const strictPage = await strictContext.newPage();
    const strict = await guardWrites(strictPage, { strict: true });
    await strictPage.goto(APPLY);
    strict.openUploadWindow(5_000);
    expect(await strictPage.evaluate((u) => fetch(u, { method: 'POST' }).then(() => 'ok', () => 'blocked'), `${POSTING}/parseResume`)).toBe('blocked');
    await strictContext.close();
  }, 60_000);
});

// ---------- pure checks: what code accepts from the model ----------

const field = (over: Partial<FormField>): FormField => ({ key: 'k', label: 'Q', type: 'text', required: true, options: [], section: 'main', ...over });
const ctx = {
  profile: fakeProfile({ links: { github: 'https://github.com/example-testy', linkedin: '', portfolio: PORTFOLIO, twitter: '', other: [] } }),
  job: { company: 'Example Co', title: 'Intern' },
  resume: null,
  saved: { forLabel: () => null, byId: (n: number) => (n === 7 ? 'Spring 2027' : null), catalog: [{ id: 7, question: 'Which term are you applying for?' }] },
};
const map = (over: Partial<AgentMapping['fields'][number]>) => ({ ref: 'k', source: 'needs_you' as const, profileKey: null, savedId: null, option: null, why: 'because', ...over });

describe('resolving what the model said', () => {
  it('fills from a profile field or a saved answer, by code', () => {
    expect(resolveMapping(field({ label: 'Personal site' }), map({ source: 'profile', profileKey: 'portfolio' }), ctx)).toMatchObject({ status: 'answered', value: PORTFOLIO, source: 'agent' });
    const term = field({ label: 'Term', type: 'select', options: ['Fall 2026', 'Spring 2027'].map((l) => ({ label: l, value: l })) });
    expect(resolveMapping(term, map({ source: 'saved', savedId: 7 }), ctx)).toMatchObject({ status: 'answered', value: 'Spring 2027' });
  });

  it('refuses sources that do not exist, options not on the form, and anything sensitive', () => {
    expect(resolveMapping(field({}), map({ source: 'profile', profileKey: 'salary' }), ctx).status).toBe('needs_input');
    expect(resolveMapping(field({}), map({ source: 'profile', profileKey: 'sponsorship' }), ctx).status).toBe('needs_input'); // sensitive rules aren't offered
    expect(resolveMapping(field({}), map({ source: 'saved', savedId: 99 }), ctx).status).toBe('needs_input');
    const yesNo = field({ type: 'radio', options: [{ label: 'Yes', value: '1' }, { label: 'No', value: '0' }] });
    expect(resolveMapping(yesNo, map({ source: 'option', option: 'Maybe' }), ctx).status).toBe('needs_input');
    expect(resolveMapping(field({}), map({ source: 'option', option: 'Yes' }), ctx).status).toBe('needs_input'); // a text box has no options
    expect(resolveMapping({ ...yesNo, label: 'Will you require visa sponsorship?' }, map({ source: 'option', option: 'No' }), ctx)).toMatchObject({ status: 'needs_input', note: expect.stringContaining('never from the model') });
    expect(resolveMapping({ ...yesNo, label: 'Pick one', section: 'demographic' }, map({ source: 'option', option: 'No' }), ctx).status).toBe('needs_input');
    expect(resolveMapping(yesNo, undefined, ctx).note).toMatch(/no answer/);
    expect(resolveMapping({ ...yesNo, required: false }, map({ source: 'option', option: 'Yes' }), ctx)).toMatchObject({ status: 'answered', value: 'Yes' });
  });

  it('never lets the model acknowledge for you or answer work eligibility (both seen live)', () => {
    // Veeva: "Stay Connected" with one checkbox, "I understand that next steps will be sent via email…".
    const ack = field({ label: 'Stay Connected', type: 'checkbox', options: [{ label: 'I understand that next steps will be sent via email', value: '1' }] });
    expect(resolveMapping(ack, map({ source: 'option', option: 'I understand that next steps will be sent via email' }), ctx)).toMatchObject({ status: 'needs_input', note: expect.stringContaining('never from the model') });
    // Veeva: the model mapped this to the over-18 rule; it's sensitive now, and over18 isn't offered at all.
    const rights = field({ label: 'Do you have the unrestricted right to work in the United States?', type: 'radio', options: [{ label: 'Yes', value: '1' }, { label: 'No', value: '0' }] });
    expect(resolveMapping(rights, map({ source: 'profile', profileKey: 'over18' }), ctx).status).toBe('needs_input');
    expect(resolveMapping(field({ label: 'Are you 18?' }), map({ source: 'profile', profileKey: 'over18' }), ctx).status).toBe('needs_input');
    expect(buildAgentRequest([field({})], ctx, null)).not.toContain('over18');
  });

  it('sends the model questions and source names only', () => {
    const text = buildAgentRequest([field({ key: 'q1', label: 'Other website' })], ctx, null);
    expect(text).toContain('"ref":"q1"');
    expect(text).toContain('- portfolio: personal website or portfolio URL');
    expect(text).toContain('- 7: Which term are you applying for?');
    expect(text).not.toContain(PORTFOLIO);
    expect(text).not.toContain('Spring 2027');
    expect(text).not.toMatch(/sponsorship|veteran|gender/);
  });

  it('removes typed values and choices from the page outline', () => {
    const snap = ['- textbox "Full name ✱": Testy McTestface', '- combobox "Gender":', '  - option "Male" [selected]', '- radio "Yes" [checked]', '- link "x":', '  - /url: https://e.x'].join('\n');
    expect(sanitizeSnapshot(snap)).toBe(['- textbox "Full name ✱"', '- combobox "Gender":', '- radio "Yes"', '- link "x":'].join('\n'));
  });

  it("lets safeClick pick a typed box's suggestion, but never a button or submit-like text", () => {
    const t = (over: Partial<ClickTarget>): ClickTarget => ({ tag: 'div', type: '', role: '', text: 'Austin, TX, USA', inListbox: false, inButtonOrLink: false, labelForToggle: false, href: false, ...over });
    expect(refuseReason(t({}))).not.toBeNull(); // a plain div isn't a field option
    expect(refuseReason(t({}), { suggestion: true })).toBeNull();
    expect(refuseReason(t({ text: 'Submit application' }), { suggestion: true })).not.toBeNull();
    expect(refuseReason(t({ tag: 'button' }), { suggestion: true })).not.toBeNull();
    expect(refuseReason(t({ tag: 'input', type: 'text' }), { suggestion: true })).not.toBeNull();
    expect(AgentMapping.safeParse(RECORDED.response).success).toBe(true);
  });
});
