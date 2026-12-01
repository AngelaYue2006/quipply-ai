import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { eq } from 'drizzle-orm';
import { applyRuns, jobs, resumes } from '../src/db/schema';
import { getApplication, prepareApplication, saveAnswer } from '../src/apply/service';
import { autoSubmitBlocker, emailFoundFor, executeRun, executeTakeover, latestRun, recoverInterruptedRuns, startRun, startTakeover, submitRun, type RunDeps, type RunSettings } from '../src/apply/runs';
import { writeProfile } from '../src/profile/service';
import { buildApp } from '../src/server/app';
import { TOKEN_HEADER } from '../src/server/security';
import type { FieldResult } from '../src/shared/apply';
import { TEST_TOKEN, fakeFetch, fakeProfile, json, testConfig, testDb } from './helpers';
import { FixtureMailSource } from '../src/email/source';
import { DEFAULT_SENDER_DOMAINS } from '../src/email/extract';
import type { LlmClient } from '../src/llm/client';

/**
 * Submitting (Settings › Applying: dashboard and automatic modes) against the recorded Greenhouse form, offline.
 * The page's Submit button is simulated: it sends a POST to the job's own address and then shows a confirmation page,
 * or a CAPTCHA challenge, field errors, or nothing more. No employer is ever contacted.
 */

const FORM_HTML = readFileSync('fixtures/apply/greenhouse-form.html', 'utf8');
const WIDGETS = readFileSync('fixtures/apply/greenhouse-widgets.js', 'utf8');
const GH_JSON = JSON.parse(readFileSync('fixtures/apply/greenhouse-questions.json', 'utf8'));
// The recorded form has a required marketing-consent question. The app never answers consents (attestations), so a
// real run of this form always ends with you; for these submit tests it's made optional.
for (const q of GH_JSON.questions as { label: string; required: boolean }[]) if (/recruitment marketing/i.test(q.label)) q.required = false;
const GH_URL = 'https://job-boards.greenhouse.io/sharkninjaoperatingllc/jobs/4721682006';
const GH_API = 'https://boards-api.greenhouse.io/v1/boards/sharkninjaoperatingllc/jobs/4721682006';

type Q = { fields: { name: string; values?: { label: string }[] }[] };
type Demo = { id: number; answer_options: { label: string }[] };
function widgetConfig() {
  const options: Record<string, string[]> = {};
  for (const q of GH_JSON.questions as Q[]) for (const f of q.fields) if (f.values?.length) options[f.name] = f.values.map((v) => v.label);
  for (const d of GH_JSON.demographic_questions.questions as Demo[]) options[String(d.id)] = d.answer_options.map((a) => a.label);
  options['candidate-location'] = ['Springfield, Illinois, United States', 'Springfield, XX, Testland'];
  options.country = ['Canada', 'United States'];
  const multi = (GH_JSON.demographic_questions.questions as (Demo & { type: string })[]).filter((d) => d.type === 'multi_value_multi_select').map((d) => String(d.id));
  return { options, multi, broken: [] };
}

type Reaction = 'confirm' | 'captcha' | 'invalid' | 'unconfirmed' | 'code';
/** The fake code the simulated site emails (code mode). */
const SITE_CODE = 'K4P9Z2QX';
/** What the simulated site does when its Submit button is pressed. Registered on window, ahead of the fixture's own. */
const reactTo = (mode: Reaction) => `window.addEventListener('click', (e) => {
  const t = e.target;
  // Code mode: the security-code step's own button sends the application when the code is right.
  if (t.closest && t.closest('#code-submit')) {
    e.preventDefault(); e.stopImmediatePropagation();
    window.__codeTyped = document.getElementById('security_code').value;
    if (window.__codeTyped === ${JSON.stringify(SITE_CODE)}) fetch(location.href, { method: 'POST', body: 'application+code' }).then(() => { location.href = location.origin + location.pathname.replace(/\\/$/, '') + '/confirmation'; });
    return;
  }
  if (!t.closest || !t.closest('#application-form button[type=submit]')) return;
  e.preventDefault(); e.stopImmediatePropagation();
  window.__pressed = (window.__pressed || 0) + 1;
  const mode = ${JSON.stringify(mode)};
  if (mode === 'captcha') { const f = document.createElement('iframe'); f.src = 'https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=challenge'; f.style.cssText = 'width:400px;height:500px;position:fixed;top:10px;left:10px'; document.body.appendChild(f); return; }
  if (mode === 'code') { const w = document.createElement('div'); w.innerHTML = '<label for="security_code">Security code</label><input id="security_code" type="text" style="width:200px;height:30px"><button type="button" id="code-submit">Submit</button>'; document.getElementById('application-form').appendChild(w); return; }
  if (mode === 'invalid') { const d = document.createElement('div'); d.id = 'first_name-error'; d.textContent = 'This field is required'; document.getElementById('application-form').prepend(d); return; }
  fetch(location.href, { method: 'POST', body: 'application' }).then(() => { if (mode === 'confirm') location.href = location.origin + location.pathname.replace(/\\/$/, '') + '/confirmation'; });
}, true);`;

let browser: Browser;
const pages: Page[] = [];
const posts: string[] = [];

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 60_000);
afterAll(async () => browser?.close());

/** The recorded form for the Greenhouse URL (and its /confirmation), every other request aborted. Shows like an off-screen window. */
function opener(mode: Reaction): RunDeps['openPage'] {
  return async () => {
    const context = await browser.newContext();
    await context.route('**/*', (route) => {
      const req = route.request();
      if (!req.url().startsWith(GH_URL)) return route.abort();
      if (req.method() === 'POST') posts.push(req.url());
      return route.fulfill({ status: 200, contentType: 'text/html', body: FORM_HTML });
    });
    await context.addInitScript(`window.__gh = ${JSON.stringify(widgetConfig())};\n${WIDGETS}\n${reactTo(mode)}`);
    const page = await context.newPage();
    pages.push(page);
    return { page, close: async () => undefined, show: async () => undefined };
  };
}

const settings = (over: Partial<RunSettings> = {}): (() => RunSettings) => () => ({ submitMode: 'dashboard', autoSubmitDailyCap: 15, humanInput: false, ...over });
const deps = (mode: Reaction, over: Partial<RunDeps> = {}): RunDeps => ({
  openPage: opener(mode),
  dataDir: mkdtempSync(path.join(os.tmpdir(), 'quipply-submit-')),
  uploadSetupWaitMs: 0,
  settings: settings(),
  confirmMs: 1500,
  ...over,
});

/** A prepared job whose every required question has an answer you saved, so a fill ends ready for review. */
async function readyJob(company = 'SharkNinja') {
  const db = testDb();
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'quipply-submit-'));
  writeProfile(db, fakeProfile({ contact: { email: 'testy@example.com', phone: '555-0100', street: '', city: 'Springfield', state: 'XX', postalCode: '', country: 'United States' } }));
  const file = path.join(dataDir, 'resume.pdf');
  writeFileSync(file, '%PDF-1.4 fake resume for tests');
  db.insert(resumes).values({ filePath: file, originalName: 'Testy McTestface Resume.pdf', isDefault: true }).run();
  const id = db
    .insert(jobs)
    .values({ source: 's', sourceListingId: '1', company, title: 'Intern', locations: [], terms: [], degrees: [], url: GH_URL, atsType: 'greenhouse', datePosted: 1, dateUpdated: 1, active: true })
    .returning()
    .get().id;
  const { impl } = fakeFetch({ [GH_API]: () => json(GH_JSON) });
  await prepareApplication(db, id, { fetchImpl: impl });
  const app = getApplication(db, id);
  if (app.state !== 'planned') throw new Error('not planned');
  for (const f of app.fields.filter((x) => x.status === 'needs_input')) saveAnswer(db, f.questionId, f.options[0]?.label ?? 'Test answer');
  return { db, id };
}

async function filled(mode: Reaction, d: Partial<RunDeps> = {}, company?: string) {
  const { db, id } = await readyJob(company);
  const all = deps(mode, d);
  const { run } = startRun(db, id);
  const done = await executeRun(db, run.id, all);
  return { db, id, deps: all, done, page: pages.at(-1)! };
}

async function eventually(fn: () => boolean, ms = 8000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('condition not met in time');
}

describe('submitting from the dashboard', () => {
  it('is refused while Settings › Applying says you submit yourself (manual)', async () => {
    const { db, id, done } = await filled('confirm', { settings: settings({ submitMode: 'manual' }) });
    expect(done).toMatchObject({ state: 'ready_for_review', submitReady: true });
    await expect(submitRun(db, id, deps('confirm', { settings: settings({ submitMode: 'manual' }) }))).rejects.toThrow(/off/);
  }, 90_000);

  it('checks every answer again, presses Submit once, and records the confirmation', async () => {
    const { db, id, deps: d, page } = await filled('confirm');
    const before = posts.length;
    const sent = await submitRun(db, id, d);
    expect(sent.state).toBe('submitted');
    expect(sent.steps.some((s) => s.state === 'submitting' && /Approved in the dashboard/.test(s.message))).toBe(true);
    expect(sent.steps.at(-1)!.message).toMatch(/Submitted after your approval/);
    expect(posts.length - before).toBe(1); // pressed once: one application request
    expect(page.url()).toMatch(/\/confirmation$/);
    expect(db.select({ s: jobs.userStatus }).from(jobs).where(eq(jobs.id, id)).get()!.s).toBe('applied');
    // Never twice.
    await expect(submitRun(db, id, d)).rejects.toThrow(/already submitted/);
    expect(() => startRun(db, id)).toThrow(/already submitted/);
  }, 90_000);

  it('hands the window to you when a CAPTCHA challenge appears, and never touches it', async () => {
    const { db, id, deps: d, page } = await filled('captcha');
    const after = await submitRun(db, id, d);
    expect(after.state).toBe('taking_over');
    expect(after.steps.at(-1)!.message).toMatch(/hCaptcha challenge appeared.*never solves/);
    expect(await page.evaluate(() => (window as unknown as { __pressed: number }).__pressed)).toBe(1);
    await page.close();
    await eventually(() => latestRun(db, id)?.state === 'abandoned');
  }, 90_000);

  it('hands the window to you when the page shows field errors', async () => {
    const { db, id, deps: d, page } = await filled('invalid');
    const after = await submitRun(db, id, d);
    expect(after.state).toBe('taking_over');
    expect(after.steps.at(-1)!.message).toMatch(/form shows errors: This field is required/);
    await page.close();
  }, 90_000);

  it('records a send without confirmation as unconfirmed and never retries it', async () => {
    const { db, id, deps: d, page } = await filled('unconfirmed');
    const after = await submitRun(db, id, d);
    expect(after.state).toBe('submit_unconfirmed');
    expect(await page.evaluate(() => (window as unknown as { __pressed: number }).__pressed)).toBe(1);
    await expect(submitRun(db, id, d)).rejects.toThrow(/not confirmed/);
  }, 90_000);

  it('does not press Submit when an answer changed on the page after filling', async () => {
    const { db, id, deps: d, page } = await filled('confirm');
    await page.locator('#first_name').fill('Someone Else');
    const after = await submitRun(db, id, d);
    expect(after.state).toBe('taking_over');
    expect(after.steps.at(-1)!.message).toMatch(/an answer changed on the page.*First Name/i);
    expect(await page.evaluate(() => (window as unknown as { __pressed?: number }).__pressed ?? 0)).toBe(0);
    await page.close();
  }, 90_000);

  it('the route refuses without the confirm flag and in manual mode', async () => {
    const { db, id } = await readyJob();
    const app = await buildApp({ db, cfg: testConfig() });
    const headers = { host: '127.0.0.1:4317', [TOKEN_HEADER]: TEST_TOKEN };
    expect((await app.inject({ method: 'POST', url: `/api/jobs/${id}/application/submit`, headers, payload: {} })).statusCode).toBe(400);
    const res = await app.inject({ method: 'POST', url: `/api/jobs/${id}/application/submit`, headers, payload: { confirm: true } });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/off/);
  }, 30_000);

  it('records an app restart during a submit as unconfirmed (never sent twice)', async () => {
    const { db, id } = await readyJob();
    const { run } = startRun(db, id);
    db.update(applyRuns).set({ state: 'submitting' }).where(eq(applyRuns.id, run.id)).run();
    expect(recoverInterruptedRuns(db)).toBe(1);
    expect(latestRun(db, id)?.state).toBe('submit_unconfirmed');
  }, 30_000);
});

describe('automatic mode', () => {
  it('submits a fully verified form by itself and says so', async () => {
    const { db, id, done } = await filled('confirm', { settings: settings({ submitMode: 'auto' }) });
    expect(done.state).toBe('submitted');
    expect(done.autoSubmitted).toBe(true);
    expect(done.steps.some((s) => /^Auto-submit: every check passed/.test(s.message))).toBe(true);
    expect(db.select({ s: jobs.userStatus }).from(jobs).where(eq(jobs.id, id)).get()!.s).toBe('applied');
  }, 90_000);

  it('stops for you on a CAPTCHA instead of submitting', async () => {
    const { done, page } = await filled('captcha', { settings: settings({ submitMode: 'auto' }) });
    expect(done.state).toBe('taking_over');
    await page.close();
  }, 90_000);

  it('checks: verified answers, required fields, sensitive sources, the daily cap, one per company', async () => {
    const { db, id } = await readyJob('Acme');
    const s = settings({ submitMode: 'auto', autoSubmitDailyCap: 1 })();
    const ok: FieldResult = { key: 'first_name', label: 'First Name', required: true, value: 'Testy', source: 'profile', planned: 'answered', status: 'filled', readBack: 'Testy', note: '' };
    expect(autoSubmitBlocker(db, id, [ok], s)).toBeNull();
    expect(autoSubmitBlocker(db, id, [{ ...ok, status: 'unverified' }], s)).toMatch(/verified/);
    expect(autoSubmitBlocker(db, id, [{ ...ok, status: 'skipped', planned: 'needs_input' }], s)).toMatch(/required fields are empty/);
    expect(autoSubmitBlocker(db, id, [{ ...ok, sensitive: true, source: 'agent' }], s)).toMatch(/sensitive/);
    expect(autoSubmitBlocker(db, id, [{ ...ok, sensitive: true, source: 'memory' }], s)).toBeNull(); // your own saved answer

    // Another Acme job already submitted automatically today: both the cap (1) and the company rule apply.
    const other = db.insert(jobs).values({ source: 's', sourceListingId: '2', company: 'Acme', title: 'Other', locations: [], terms: [], degrees: [], url: GH_URL + '?x', atsType: 'greenhouse', datePosted: 1, dateUpdated: 1, active: true }).returning().get().id;
    const now = Date.now();
    db.insert(applyRuns).values({ jobId: other, state: 'submitted', planInputsKey: 'k', steps: [{ at: now, state: 'submitting', message: 'Auto-submit: every check passed' }], fields: [], startedAt: now }).run();
    expect(autoSubmitBlocker(db, id, [ok], s)).toMatch(/daily cap of 1/);
    expect(autoSubmitBlocker(db, id, [ok], { ...s, autoSubmitDailyCap: 15 })).toMatch(/applied to Acme in the last 30 days/);
  }, 30_000);
});

describe('human-like input in a real fill', () => {
  it('fills the recorded form the same way with person-like typing and clicks (no waits in tests)', async () => {
    const { done } = await filled('confirm', { settings: settings({ submitMode: 'manual', humanInput: true }), humanSpeed: 0 });
    const f = (k: string) => done.fields.find((x) => x.key === k)!;
    expect(done.state).toBe('ready_for_review');
    expect(f('first_name')).toMatchObject({ status: 'filled', readBack: 'Testy' });
    expect(f('email')).toMatchObject({ status: 'filled', readBack: 'testy@example.com' });
    expect(f('question_8755494006')).toMatchObject({ status: 'filled', readBack: 'Yes' });
    expect(f('location')).toMatchObject({ status: 'filled' });
    expect(done.steps.some((s) => /typing like a person/.test(s.message))).toBe(true);
  }, 120_000);
});

describe('emailed security codes', () => {
  const codeEmail = (company: string, code: string) => ({
    uid: `${company}-${code}`,
    date: new Date(Date.now() + 50),
    from: 'Greenhouse <no-reply@us.greenhouse-mail.io>',
    subject: `Security code for your application to ${company}`,
    text: `Copy and paste this code into the security code field on your application to ${company}:\n\n${code}\n`,
    html: null,
    arrivesAfterMs: 300,
  });

  it('reads the code from email, types it, presses the step button once, and never shows email content to a model', async () => {
    const calls: unknown[] = [];
    const spy: LlmClient = { complete: async (req) => (calls.push(req), Promise.reject(new Error('no model in this test'))) };
    const source = new FixtureMailSource([codeEmail('Initech', 'QW3RT7Y2'), codeEmail('SharkNinja', SITE_CODE)]);
    const email = { source: () => source, senderDomains: () => [...DEFAULT_SENDER_DOMAINS], waitMs: 5000 };
    const { db, id, deps: d, page } = await filled('code', { email, agent: { client: () => spy, model: () => 'protected.test' } });
    const before = posts.length;
    const sent = await submitRun(db, id, d);
    expect(sent.state).toBe('submitted');
    expect(posts.length - before).toBe(1);
    expect(page.url()).toMatch(/\/confirmation$/);
    const log = JSON.stringify(sent.steps);
    expect(log).toMatch(/K4••QX/);
    expect(log).not.toContain(SITE_CODE); // only the masked code is logged
    expect(log).toMatch(/ignored: not about SharkNinja/); // the other company's code was refused
    expect(calls).toHaveLength(0); // nothing went to the model
  }, 90_000);

  it("hands the window over with a clear message when email isn't connected", async () => {
    const { db, id, deps: d } = await filled('code');
    const after = await submitRun(db, id, d);
    expect(after.state).toBe('taking_over');
    expect(after.steps.at(-1)!.message).toMatch(/emailed you.*Email isn't connected/);
  }, 90_000);

  it('hands over after the wait when no code arrives', async () => {
    const source = new FixtureMailSource([codeEmail('Initech', 'QW3RT7Y2')]);
    const { db, id, deps: d } = await filled('code', { email: { source: () => source, senderDomains: () => [...DEFAULT_SENDER_DOMAINS], waitMs: 800 } });
    const after = await submitRun(db, id, d);
    expect(after.state).toBe('taking_over');
    expect(after.steps.at(-1)!.message).toMatch(/No code arrived/);
  }, 90_000);

  it('manual mode: finds the code while you finish in the window, for the copy button', async () => {
    const source = new FixtureMailSource([codeEmail('SharkNinja', SITE_CODE)]);
    const { db, id } = await readyJob();
    const d = deps('code', { settings: settings({ submitMode: 'manual' }), email: { source: () => source, senderDomains: () => [...DEFAULT_SENDER_DOMAINS], waitMs: 5000 } });
    const { run } = startTakeover(db, id);
    const { run: handed, finished } = await executeTakeover(db, run.id, d);
    expect(handed.state).toBe('taking_over');
    const page = pages.at(-1)!;
    await page.locator('#application-form button[type=submit]').click(); // you press Submit; the site asks for a code
    await eventually(() => emailFoundFor(db, id) !== null, 15_000);
    expect(emailFoundFor(db, id)).toMatchObject({ kind: 'code', code: SITE_CODE, masked: 'K4••QX' });
    expect(JSON.stringify(latestRun(db, id)!.steps)).toMatch(/Code received: K4••QX/);
    await page.close();
    expect((await finished).state).toBe('abandoned');
    expect(emailFoundFor(db, id)).toBeNull();
  }, 90_000);
});
