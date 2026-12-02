import { describe, expect, it } from 'vitest';
import type { FormPage, Mark } from '../src/apply/browser';
import { fillInBrowser, locationSearch } from '../src/apply/fill';
import { GreenhouseForm, matchOption, planAnswers } from '../src/apply/greenhouse-plan';
import { jobs, resumes } from '../src/db/schema';
import { writeProfile } from '../src/profile/service';
import { buildApp } from '../src/server/app';
import { TOKEN_HEADER } from '../src/server/security';
import type { FillResult } from '../src/shared/apply';
import { DECLINE, type Profile } from '../src/shared/profile';
import { TEST_TOKEN, fakeFetch, fakeProfile, fixtureJson, json, testConfig, testDb } from './helpers';

// Recorded 2026-12-01 from Greenhouse's public Job Board API (Snorkel AI, Research Intern); description removed.
const FORM_JSON = fixtureJson('apply/greenhouse-form.json');
const FORM = GreenhouseForm.parse(FORM_JSON);
const byLabel = <T extends { label: string }>(rows: T[], label: string) => rows.find((r) => r.label === label)!;

/**
 * A stand-in for the browser page, shaped like the real form (element ids from a live page, 2026-12-02). It records
 * every action, so tests can check what was typed, chosen and outlined, and that nothing else happened.
 */
class FakePage implements FormPage {
  actions: string[] = [];
  marks: [string, Mark][] = [];
  handedOver = 0;
  ids: Set<string>;
  constructor(private choices: Record<string, string[]>, extraIds: string[] = []) {
    const fields = [...FORM.questions, ...(FORM.location_questions ?? []), ...(FORM.compliance ?? []).flatMap((c) => c.questions)].flatMap((q) => q.fields.map((f) => f.name));
    // The hosted page shows "Are you Hispanic/Latino?" first and race only after it, and names the location field differently.
    this.ids = new Set([...fields.filter((n) => n !== 'race' && n !== 'location' && n !== 'latitude' && n !== 'longitude'), 'candidate-location', 'country', ...extraIds]);
  }
  async has(id: string) {
    return this.ids.has(id);
  }
  async fillText(id: string, value: string) {
    this.actions.push(`type ${id}=${value}`);
    return true;
  }
  async choose(id: string, accept: (o: string) => boolean, typeFirst?: string) {
    const pick = (this.choices[id] ?? []).find(accept) ?? null;
    this.actions.push(`choose ${id}${typeFirst ? ` (typed "${typeFirst}")` : ''}=${pick}`);
    return pick;
  }
  async mark(id: string, kind: Mark) {
    this.marks.push([id, kind]);
  }
  async scrollTo(id: string) {
    this.actions.push(`scroll ${id}`);
  }
  async handOver() {
    this.handedOver++;
  }
}

const optionsFromForm = () =>
  Object.fromEntries(
    [...FORM.questions, ...(FORM.compliance ?? []).flatMap((c) => c.questions)].flatMap((q) => q.fields.map((f) => [f.name, (f.values ?? []).map((v) => v.label)])),
  );

function seed(p: Profile = fakeProfile(), url = 'https://job-boards.greenhouse.io/snorkelai/jobs/6277005004', atsType: 'greenhouse' | 'lever' = 'greenhouse') {
  const db = testDb();
  writeProfile(db, p);
  db.insert(resumes).values({ filePath: 'x.pdf', originalName: 'Testy Resume.pdf', isDefault: true }).run();
  const job = db
    .insert(jobs)
    .values({
      source: 's', sourceListingId: '1', company: 'Snorkel AI', title: 'Research Intern', locations: ['Redwood City, CA'], terms: ['Summer 2027'],
      degrees: ["Bachelor's"], sponsorship: 'Other', url, atsType, datePosted: 1, dateUpdated: 1, active: true,
    })
    .returning()
    .get();
  return { db, jobId: job.id };
}
const formFetch = () => fakeFetch({ 'https://boards-api.greenhouse.io/': () => json(FORM_JSON) });

describe('answer plan (Greenhouse)', () => {
  it('answers the recorded form from the fake profile, and leaves gaps and consents to you', () => {
    const rows = planAnswers(FORM, fakeProfile(), 'Testy Resume.pdf');
    expect(byLabel(rows, 'First Name')).toMatchObject({ status: 'filled', answer: 'Testy', field: 'first_name' });
    expect(byLabel(rows, 'LinkedIn Profile')).toMatchObject({ status: 'needs_you', required: true, field: 'question_20884299004' });
    expect(byLabel(rows, 'Website')).toMatchObject({ status: 'filled', answer: 'https://github.com/example-testy' });
    expect(byLabel(rows, 'GDPR Disclosure')).toMatchObject({ status: 'your_call', answer: null });
    expect(byLabel(rows, 'Current Company')).toMatchObject({ status: 'needs_you' });
    expect(rows.some((r) => r.label === 'Latitude')).toBe(false);
  });

  it('picks the one work-authorization option that fits, and never guesses when work authorization is blank', () => {
    const rows = planAnswers(FORM, fakeProfile(), null);
    expect(rows.find((r) => /require sponsorship/.test(r.label))!.answer).toBe('Yes');
    expect(rows.find((r) => /authorization to work/.test(r.label))!.answer).toBe(
      'I am authorized to work in the US based on a valid work permit and require a company to sponsor my visa.',
    );
    const blank = planAnswers(FORM, fakeProfile({ workAuth: { authorizedUS: '', sponsorshipNow: '', sponsorshipFuture: '', citizenship: '', clearance: '', clearanceLevel: '' } }), null);
    expect(blank.find((r) => /authorization to work/.test(r.label))).toMatchObject({ status: 'needs_you', answer: null });
  });

  it('answers EEO questions only from Standard answers, declining when blank', () => {
    const eeo = planAnswers(FORM, fakeProfile({ standardAnswers: { ...fakeProfile().standardAnswers, gender: 'Female', race: DECLINE } }), null).filter((r) => r.section === 'eeo');
    expect(eeo.map((r) => [r.label, r.answer])).toEqual([
      ['VeteranStatus', "I don't wish to answer"],
      ['Race', 'Decline To Self Identify'],
      ['Gender', 'Female'],
    ]);
  });

  it('matches options exactly, by yes/no prefix or by containment', () => {
    expect(matchOption(['Yes', 'No'], 'yes')).toBe('Yes');
    expect(matchOption(['Yes, I am', 'No, I am not'], 'no')).toBe('No, I am not');
    expect(matchOption(['Yes', 'No'], 'maybe')).toBeNull();
  });
});

describe('fill in browser', () => {
  it('types and chooses every planned answer, outlines the rest, and hands the window over once', async () => {
    const { db, jobId } = seed(fakeProfile({ contact: { ...fakeProfile().contact, state: 'IL', country: 'USA' } }));
    const page = new FakePage({
      ...optionsFromForm(),
      'candidate-location': ['Springfield, Missouri, United States', 'Springfield, Illinois, United States'],
      country: ['United States', 'United Kingdom'],
    });
    const { impl } = formFetch();
    const r = await fillInBrowser(db, jobId, async () => page, impl);

    expect(page.actions).toContain('type first_name=Testy');
    expect(page.actions).toContain('type email=testy@example.com');
    expect(page.actions).toContain('choose question_20884303004=Yes'); // sponsorship
    expect(page.actions).toContain('choose country (typed "United States")=United States');
    expect(page.actions).toContain('choose candidate-location (typed "Springfield")=Springfield, Illinois, United States');
    expect(page.actions).toContain("choose veteran_status=I don't wish to answer");
    expect(page.marks).toEqual(
      expect.arrayContaining([
        ['resume', 'needs_you'],
        ['question_20884299004', 'needs_you'], // LinkedIn
        ['question_20884301004', 'your_call'], // GDPR
        ['question_20884302004', 'needs_you'], // current company
      ]),
    );
    expect(page.handedOver).toBe(1);
    expect(page.actions.at(-1)).toBe('scroll resume'); // first thing left for you
    expect(byLabel(r.questions, 'Resume/CV')).toMatchObject({ outcome: 'left_for_you', answer: null });
    expect(byLabel(r.questions, 'Race')).toMatchObject({ outcome: 'optional' }); // not on the page until Hispanic/Latino is answered
    expect(r.counts).toEqual({ filled: 14, needsYou: 2, yourCall: 1, failed: 0, leftForYou: 1 });
    expect(r.url).toBe('https://job-boards.greenhouse.io/snorkelai/jobs/6277005004');
  });

  it('location: types the city only and accepts that exact city in your state', () => {
    const s = locationSearch('Austin, TX');
    expect(s.type).toBe('Austin');
    expect(['Austintown, Ohio, United States', 'Austin, Minnesota, United States', 'Austin, Texas, United States'].find(s.accept)).toBe('Austin, Texas, United States');
    expect(['Austin, Minnesota, United States'].find(s.accept)).toBeUndefined(); // wrong state: leave it to you
  });

  it('never uploads a file and never does anything but type, choose, outline and scroll', async () => {
    const { db, jobId } = seed();
    const page = new FakePage(optionsFromForm());
    await fillInBrowser(db, jobId, async () => page, formFetch().impl);
    expect(page.actions.every((a) => /^(type|choose|scroll) /.test(a))).toBe(true);
    expect(page.actions.some((a) => /resume|cover_letter/.test(a) && !a.startsWith('scroll'))).toBe(false);
  });

  it('reports a field it could not fill as failed and outlines it in red', async () => {
    const { db, jobId } = seed();
    const page = new FakePage({ ...optionsFromForm(), question_20884303004: ['Ja', 'Nein'] }); // options that don't match
    const r = await fillInBrowser(db, jobId, async () => page, formFetch().impl);
    expect(r.questions.find((q) => /require sponsorship/.test(q.label))).toMatchObject({ outcome: 'failed' });
    expect(page.marks).toContainEqual(['question_20884303004', 'failed']);
  });

  it('the route fills through the injected window, refuses non-Greenhouse jobs, and allows one fill at a time', async () => {
    const { db, jobId } = seed();
    const lever = db
      .insert(jobs)
      .values({ source: 's', sourceListingId: '2', company: 'Acme', title: 'Intern', locations: [], terms: [], degrees: [], sponsorship: '', url: 'https://jobs.lever.co/acme/123', atsType: 'lever', datePosted: 1, dateUpdated: 1, active: true })
      .returning()
      .get();
    const { impl, requested } = formFetch();
    const opened: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const a = await buildApp({
      db,
      cfg: testConfig(),
      fetchImpl: impl,
      openForm: async (url) => {
        opened.push(url);
        await gate;
        return new FakePage(optionsFromForm());
      },
    });
    const headers = { host: '127.0.0.1:4317', [TOKEN_HEADER]: TEST_TOKEN };
    const first = a.inject({ method: 'POST', url: `/api/jobs/${jobId}/fill-in-browser`, headers });
    await new Promise((r) => setTimeout(r, 20));
    const second = await a.inject({ method: 'POST', url: `/api/jobs/${jobId}/fill-in-browser`, headers });
    expect(second.statusCode).toBe(409);
    release();
    const res = await first;
    expect(res.statusCode).toBe(200);
    expect((res.json() as FillResult).counts.filled).toBeGreaterThan(5);
    expect(opened).toEqual(['https://job-boards.greenhouse.io/snorkelai/jobs/6277005004']);
    expect(requested).toEqual(['https://boards-api.greenhouse.io/v1/boards/snorkelai/jobs/6277005004?questions=true']);

    const refused = await a.inject({ method: 'POST', url: `/api/jobs/${lever.id}/fill-in-browser`, headers });
    expect(refused.statusCode).toBe(400);
    expect(opened).toHaveLength(1);
  });
});
