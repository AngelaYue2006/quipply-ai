import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { jobs, resumes } from '../src/db/schema';
import { answerField, matchOption, normalizeLabel } from '../src/apply/answers';
import { parseGreenhouseForm, parseLeverForm } from '../src/apply/forms';
import { getApplication, openQuestions, prepareApplication, saveAnswer } from '../src/apply/service';
import { writeProfile } from '../src/profile/service';
import type { ApplicationView, FormField, PlannedField } from '../src/shared/apply';
import { buildApp } from '../src/server/app';
import { TOKEN_HEADER } from '../src/server/security';
import { TEST_TOKEN, fakeFetch, fakeProfile, json, testConfig, testDb } from './helpers';

const GH_JSON = JSON.parse(readFileSync('fixtures/apply/greenhouse-questions.json', 'utf8'));
const LEVER_HTML = readFileSync('fixtures/apply/lever-apply-form.html', 'utf8');
const GH_URL = 'https://job-boards.greenhouse.io/sharkninjaoperatingllc/jobs/4721682006';
const GH_API = 'https://boards-api.greenhouse.io/v1/boards/sharkninjaoperatingllc/jobs/4721682006';

const field = (over: Partial<FormField>): FormField => ({ key: 'k', label: 'L', type: 'text', required: true, options: [], section: 'main', ...over });
const yesNo = [{ label: 'Yes', value: '1' }, { label: 'No', value: '0' }];
const ctx = (over: Partial<Parameters<typeof answerField>[1]> = {}) => ({ profile: fakeProfile(), company: 'Acme', hasResume: true, memory: null, ...over });

function seedJob(db: ReturnType<typeof testDb>, url = GH_URL, company = 'SharkNinja') {
  return db
    .insert(jobs)
    .values({ source: 's', sourceListingId: url, company, title: 'Intern', locations: [], terms: [], degrees: [], url, atsType: 'greenhouse', datePosted: 1, dateUpdated: 1, active: true })
    .returning()
    .get().id;
}
const planned = (v: ApplicationView) => {
  if (v.state !== 'planned') throw new Error(`expected a plan, got ${v.state}`);
  return v;
};
const byKey = (fields: PlannedField[], key: string) => fields.find((f) => f.key === key)!;

describe('reading forms without a browser', () => {
  it('reads every Greenhouse question, with options, required flags and the demographic section', () => {
    const fields = parseGreenhouseForm(GH_JSON);
    expect(fields).toHaveLength(31);
    expect(byKey(fields as PlannedField[], 'question_8755494006')).toMatchObject({ type: 'select', required: true, options: [{ label: 'Yes' }, { label: 'No' }] });
    expect(byKey(fields as PlannedField[], 'resume_text')).toMatchObject({ type: 'textarea', alternativeTo: 'resume' });
    const demo = fields.filter((f) => f.section === 'demographic');
    expect(demo).toHaveLength(6);
    // "Self-describe" needs typed text, so it's never offered as an automatic choice.
    expect(demo.flatMap((f) => f.options.map((o) => o.label))).not.toContain('I prefer to self-describe');
  });

  it('reads the Lever form from its HTML, including custom and survey questions', () => {
    const fields = parseLeverForm(LEVER_HTML);
    expect(fields).toHaveLength(16);
    const sponsor = fields.find((f) => /sponsorship/.test(f.label))!;
    expect(sponsor).toMatchObject({ type: 'radio', required: true, section: 'main', options: [{ label: 'Yes' }, { label: 'No' }] });
    expect(fields.find((f) => f.key === 'urls[Other]')?.label).toBe('Other URL');
    expect(fields.filter((f) => f.section === 'demographic').map((f) => f.type)).toEqual(['radio', 'multiselect', 'radio']);
  });
});

describe('option matching', () => {
  it('matches exactly, ignoring case, by synonym and by whole words, and never guesses', () => {
    const opts = ['No Degree', "Associate's", "Bachelor's", "Master's"].map((l) => ({ label: l, value: l }));
    expect(matchOption("bachelor's", opts)?.label).toBe("Bachelor's");
    expect(matchOption('Y', yesNo)?.label).toBe('Yes');
    const decline = [...yesNo, { label: "I don't wish to answer", value: '2' }];
    expect(matchOption('Decline to answer', decline)?.label).toBe("I don't wish to answer");
    expect(matchOption('No', [{ label: 'No', value: '0' }, { label: 'No Degree', value: '1' }])?.label).toBe('No');
    const asian = ['East Asian', 'South Asian', 'Southeast Asian'].map((l) => ({ label: l, value: l }));
    expect(matchOption('Asian', asian)).toBeNull(); // three candidates: ambiguous, so no match
    expect(matchOption('Male', ['Man', 'Woman'].map((l) => ({ label: l, value: l })))?.label).toBe('Man');
  });

  it('normalizes labels so the same question shares one answer across companies', () => {
    expect(normalizeLabel('Have you worked at SharkNinja before?*', 'SharkNinja')).toBe('have you worked at {company} before');
  });
});

describe('the answer ladder', () => {
  it('keeps sponsorship polarity straight', () => {
    // The fake person is authorized but will need sponsorship in the future.
    const sponsor = answerField(field({ label: 'Will you now or in the future require sponsorship?', type: 'select', options: yesNo }), ctx());
    expect(sponsor).toMatchObject({ value: 'Yes', source: 'profile', sensitive: true });
    const without = answerField(field({ label: 'Are you authorized to work in the US without sponsorship?', type: 'select', options: yesNo }), ctx());
    expect(without).toMatchObject({ value: 'No', source: 'profile' });
    const authorized = answerField(field({ label: 'Are you legally authorized to work in the United States?', type: 'select', options: yesNo }), ctx());
    expect(authorized.value).toBe('Yes');
  });

  it('answers a plain citizenship question from the profile, but not a compound one', () => {
    const plain = answerField(field({ label: 'Are you a U.S. citizen?', type: 'select', options: yesNo }), ctx());
    expect(plain).toMatchObject({ value: 'No', source: 'profile' }); // the fake person is on a visa
    const compound = answerField(field({ label: 'Are you a U.S. Citizen currently residing in the U.S.?', type: 'select', options: yesNo }), ctx());
    expect(compound).toMatchObject({ status: 'needs_input', sensitive: true });
  });

  it('never fills work authorization from anything but the profile or you', () => {
    const blank = fakeProfile({ workAuth: { authorizedUS: '', sponsorshipNow: '', sponsorshipFuture: '', citizenship: '', clearance: '', clearanceLevel: '' } });
    const a = answerField(field({ label: 'Are you legally authorized to work in the United States?', type: 'select', options: yesNo }), ctx({ profile: blank }));
    expect(a).toMatchObject({ value: null, status: 'needs_input', source: 'none' });
  });

  it('never answers an attestation, not even from a saved answer (ladder@3)', () => {
    const f = field({ label: 'I certify that the information above is true', type: 'checkbox', options: [{ label: 'I agree', value: '1' }] });
    expect(answerField(f, ctx())).toMatchObject({ status: 'needs_input', attestation: true });
    expect(answerField(f, ctx({ memory: 'I agree' }))).toMatchObject({ status: 'needs_input', source: 'none', attestation: true });
  });

  it('judges a field by its options too: sponsorship options make it sensitive, "I consent" makes it an attestation', () => {
    const vague = field({ label: 'Please select one', type: 'select', options: [{ label: 'I will require visa sponsorship', value: '1' }, { label: 'I will not require sponsorship', value: '2' }] });
    expect(answerField(vague, ctx())).toMatchObject({ sensitive: true });
    const consent = field({ label: 'Stay connected', type: 'checkbox', options: [{ label: 'I consent to receive text messages', value: '1' }] });
    expect(answerField(consent, ctx({ memory: 'I consent to receive text messages' }))).toMatchObject({ status: 'needs_input', attestation: true });
    const sms = field({ label: 'By checking this box you agree to receive SMS updates', type: 'checkbox', options: [{ label: 'Yes', value: '1' }] });
    expect(answerField(sms, ctx())).toMatchObject({ attestation: true });
    // A referral source isn't a consent.
    const heard = field({ label: 'How did you hear about us?', type: 'select', options: [{ label: 'Text message', value: '1' }, { label: 'LinkedIn', value: '2' }] });
    expect(answerField(heard, ctx())).toMatchObject({ attestation: false });
  });

  it('leaves written answers and unmatched options for you, and optional ones blank', () => {
    expect(answerField(field({ label: 'Why do you want to work here?', type: 'textarea' }), ctx()).status).toBe('needs_input');
    expect(answerField(field({ label: 'Why do you want to work here?', type: 'textarea', required: false }), ctx()).status).toBe('blank');
    const school = answerField(field({ label: 'Which college did you attend?', type: 'select', options: [{ label: 'Other State (XX)', value: '1' }] }), ctx());
    expect(school).toMatchObject({ status: 'needs_input', note: 'no option matches "Example State University"' });
  });
});

describe('preparing an application', () => {
  it('plans the real Greenhouse form from the fake profile', async () => {
    const db = testDb();
    writeProfile(db, fakeProfile());
    const id = seedJob(db);
    const { impl } = fakeFetch({ [GH_API]: () => json(GH_JSON) });
    const v = planned(await prepareApplication(db, id, { fetchImpl: impl }));
    const f = (k: string) => byKey(v.fields, k);
    expect(f('first_name')).toMatchObject({ value: 'Testy', source: 'profile', status: 'answered' });
    expect(f('email').value).toBe('testy@example.com');
    expect(f('question_8755494006').value).toBe('Yes'); // authorized
    expect(f('question_8755495006').value).toBe('Yes'); // sponsorship now or future
    expect(f('question_8755496006').status).toBe('needs_input'); // CPT: no profile field, sensitive
    expect(f('question_8755499006').value).toBe("Bachelor's");
    expect(f('question_8755500006').value).toBe('2027');
    expect(f('question_8755497006').status).toBe('needs_input'); // fake school isn't in the list
    expect(f('question_8755498006').status).toBe('blank'); // "if you selected other" follow-up
    expect(f('latitude').status).toBe('auto');
    expect(f('resume').status).toBe('needs_input'); // no resume uploaded in this database
    expect(f('resume_text').status).toBe('needs_input');
    expect(v.status).toBe('needs_input');
  });

  it('is idempotent: a second prepare makes no request and keeps the same plan', async () => {
    const db = testDb();
    const id = seedJob(db);
    const { impl, requested } = fakeFetch({ [GH_API]: () => json(GH_JSON) });
    const first = planned(await prepareApplication(db, id, { fetchImpl: impl }));
    const second = planned(await prepareApplication(db, id, { fetchImpl: impl }));
    expect(requested).toHaveLength(1);
    expect(second.computedAt).toBe(first.computedAt);
    expect(planned(getApplication(db, id)).computedAt).toBe(first.computedAt);
    // Re-reading an unchanged form doesn't re-plan either.
    const refreshed = planned(await prepareApplication(db, id, { refresh: true, fetchImpl: impl }));
    expect(requested).toHaveLength(2);
    expect(refreshed.computedAt).toBe(first.computedAt);
  });

  it('re-plans locally when the profile changes, with no request', async () => {
    const db = testDb();
    const id = seedJob(db);
    const { impl, requested } = fakeFetch({ [GH_API]: () => json(GH_JSON) });
    await prepareApplication(db, id, { fetchImpl: impl });
    writeProfile(db, fakeProfile({ identity: { firstName: 'Renamed', middleName: '', lastName: 'McTestface', preferredName: '', pronouns: '' } }));
    db.insert(resumes).values({ filePath: 'x.pdf', originalName: 'x.pdf', isDefault: true }).run();
    const v = planned(getApplication(db, id));
    expect(byKey(v.fields, 'first_name').value).toBe('Renamed');
    expect(byKey(v.fields, 'resume')).toMatchObject({ status: 'answered', value: 'default resume' });
    expect(byKey(v.fields, 'resume_text').status).toBe('blank'); // the upload covers it
    expect(requested).toHaveLength(1);
  });

  it('answers a question once for every job that asks it', async () => {
    const db = testDb();
    const a = seedJob(db, GH_URL, 'SharkNinja');
    const otherUrl = 'https://job-boards.greenhouse.io/othercorp/jobs/1';
    const b = seedJob(db, otherUrl, 'OtherCorp');
    const { impl } = fakeFetch({ [GH_API]: () => json(GH_JSON), 'https://boards-api.greenhouse.io/v1/boards/othercorp/jobs/1': () => json(JSON.parse(JSON.stringify(GH_JSON).split('SharkNinja').join('OtherCorp'))) });
    await prepareApplication(db, a, { fetchImpl: impl });
    await prepareApplication(db, b, { fetchImpl: impl });
    // Only jobs in play (Interested, or with a run waiting) list their questions.
    expect(openQuestions(db)).toEqual([]);
    db.update(jobs).set({ userStatus: 'interested' }).run();

    const cpt = openQuestions(db).find((q) => /CPT/.test(q.label))!;
    expect(cpt.jobs.map((j) => j.jobId).sort()).toEqual([a, b]);
    expect(cpt.sensitive).toBe(true);
    saveAnswer(db, cpt.questionId, 'No');
    for (const id of [a, b]) expect(byKey(planned(getApplication(db, id)).fields, 'question_8755496006')).toMatchObject({ value: 'No', source: 'memory' });
    expect(openQuestions(db).some((q) => q.questionId === cpt.questionId)).toBe(false);

    // "Have you worked at {company}?" is one catalog question for both companies (empty Experience: it waits).
    const worked = openQuestions(db).find((q) => q.key === 'previously_employed')!;
    expect(worked.jobs).toHaveLength(2);
    expect(worked.canonical).toBe('Have you worked at this company before?');
  });

  it('reports why a form could not be read, without a request for Ashby', async () => {
    const db = testDb();
    const ashby = seedJob(db, 'https://jobs.ashbyhq.com/acme/0b5c7c1e-1111-4222-8333-444455556666/application', 'Acme');
    const { impl, requested } = fakeFetch({});
    const v = await prepareApplication(db, ashby, { fetchImpl: impl });
    expect(v).toMatchObject({ state: 'error', code: 'needs_browser' });
    expect(requested).toHaveLength(0);

    const gone = seedJob(db, 'https://job-boards.greenhouse.io/acme/jobs/999', 'Acme');
    expect(await prepareApplication(db, gone, { fetchImpl: impl })).toMatchObject({ state: 'error', code: 'not_found' });
  });

  it('keeps the earlier form when a refresh fails', async () => {
    const db = testDb();
    const id = seedJob(db);
    let up = true;
    const { impl } = fakeFetch({ [GH_API]: () => (up ? json(GH_JSON) : new Response('down', { status: 503 })) });
    await prepareApplication(db, id, { fetchImpl: impl });
    up = false;
    const v = planned(await prepareApplication(db, id, { refresh: true, fetchImpl: impl }));
    expect(v.fields).toHaveLength(31);
    expect(v.lastRefreshError).toMatch(/503/);
  });
});

describe('apply routes', () => {
  it('prepares, lists open questions and saves an answer through the API', async () => {
    const db = testDb();
    const id = seedJob(db);
    const { impl } = fakeFetch({ [GH_API]: () => json(GH_JSON) });
    db.update(jobs).set({ userStatus: 'interested' }).where(eq(jobs.id, id)).run();
    const app = await buildApp({ db, cfg: testConfig(), fetchImpl: impl });
    const headers = { host: '127.0.0.1:4317', [TOKEN_HEADER]: TEST_TOKEN };
    const prep = await app.inject({ method: 'POST', url: `/api/jobs/${id}/application/prepare`, headers, payload: {} });
    expect(prep.statusCode).toBe(200);
    expect(prep.json()).toMatchObject({ state: 'planned', ats: 'greenhouse' });
    const open = (await app.inject({ method: 'GET', url: '/api/apply/questions/open', headers })).json() as { questionId: number; label: string }[];
    const q = open.find((o) => /hear about/.test(o.label))!;
    const put = await app.inject({ method: 'PUT', url: `/api/apply/questions/${q.questionId}/answer`, headers, payload: { value: 'LinkedIn' } });
    expect(put.statusCode).toBe(200);
    // "How did you hear about us?" is a standard answer: it's saved to the profile, not to this form.
    expect(put.json()).toMatchObject({ removed: false, savedTo: 'Standard answers › how you heard' });
    const after = (await app.inject({ method: 'GET', url: `/api/jobs/${id}/application`, headers })).json();
    expect(byKey(after.fields, 'question_8755503006')).toMatchObject({ value: 'LinkedIn', source: 'profile' });
    expect(db.select().from(jobs).where(eq(jobs.id, id)).get()?.userStatus).toBe('interested'); // nothing was submitted
  });
});
