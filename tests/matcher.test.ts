import { describe, expect, it } from 'vitest';
import { jobDescriptions, jobs, llmCalls } from '../src/db/schema';
import { FakeLlmClient, LlmError } from '../src/llm/client';
import { buildFacts } from '../src/match/facts';
import { buildFitMessages, makeLlmFit } from '../src/match/llm-fit';
import { NO_DESCRIPTION, NotScoredMatcher, RubricMatcher } from '../src/match/matcher';
import { verifyQuotes } from '../src/match/quote-check';
import { scoreJob } from '../src/match/service';
import { getJobDetail, listJobs } from '../src/jobs/queries';
import { saveSection, writeProfile } from '../src/profile/service';
import { FitChecklist, MatchResult } from '../src/shared/match';
import { matchProfileSubset } from '../src/shared/profile';
import type { MatchJob } from '../src/match/types';
import { fakeProfile, fixture, testDb } from './helpers';

const DESCRIPTION = fixture('match/description.txt');
// Recorded 2026-12-01: match-fit@3 via tamu:protected.Claude-Haiku-4.5 for the fake profile and fake posting.
const RECORDED = fixture('match/recorded-fit.json');
const FACTS = buildFacts(matchProfileSubset(fakeProfile()));
const JOB: MatchJob = { company: 'Example Logistics', title: 'Software Engineering Intern', locations: ['Chicago, IL'], terms: ['Summer 2027'], degrees: ["Bachelor's"], sponsorship: 'Other' };

function seed(description: string | null = DESCRIPTION) {
  const db = testDb();
  writeProfile(db, fakeProfile());
  const job = db
    .insert(jobs)
    .values({ source: 's', sourceListingId: '1', url: 'https://example.com/j', atsType: 'other', datePosted: 1, dateUpdated: 1, active: true, ...JOB })
    .returning()
    .get();
  if (description) db.insert(jobDescriptions).values({ jobId: job.id, text: description, method: 'manual' }).run();
  return { db, jobId: job.id };
}

describe('profile facts', () => {
  it('numbers every education, experience, project and skill item, using only profile values', () => {
    const byId = Object.fromEntries(FACTS.map((f) => [f.id, f.text]));
    expect(byId.E1).toBe('BS in Computer Science, at Example State University, graduation 2027-05, GPA 3.70/4.0');
    expect(byId['E1.c2']).toBe('Coursework: Operating Systems');
    expect(byId.X1).toBe('Software Engineering Intern at Acme Widgets, internship, 2025-06 – 2025-08');
    expect(byId['X1.b2']).toBe('Wrote Python scripts to clean sensor data');
    expect(byId['P1.s']).toBe('Skills used in Tiny Compiler: Rust');
    expect(byId.S8).toBe('Skill (tool): PostgreSQL');
    expect(FACTS.map((f) => f.text).join('\n')).not.toMatch(/testy@example\.com|555-0100|Testy/);
  });
});

describe('evidence check', () => {
  const recorded = () => FitChecklist.parse(JSON.parse(RECORDED));
  const one = (r: Partial<FitChecklist['requirements'][number]>) =>
    FitChecklist.parse({
      requirements: [{ text: 'x', kind: 'required', category: 'skill', met: 'yes', jobQuote: 'Proficiency in Python or Java', evidence: ['S1'], ...r }],
      hardRequirements: [],
      summary: '',
    });

  it('accepts the recorded response as is and shows the profile’s own text as evidence', () => {
    const { fit, failed } = verifyQuotes(recorded(), DESCRIPTION, FACTS);
    expect(failed).toBe(0);
    const python = fit.requirements.find((r) => r.text === 'Proficiency in Python or Java')!;
    expect(python).toMatchObject({ met: 'yes', evidenceIds: ['S1', 'S3'], profileEvidence: 'Skill (language): Python · Skill (language): Java' });
  });

  it('downgrades an item that cites no real fact, and one whose posting quote is invented', () => {
    const fit = recorded();
    fit.requirements.push(
      { ...fit.requirements[1]!, text: 'Kubernetes', jobQuote: 'Experience with Kubernetes in production', evidence: ['X9.b1', 'S99'] },
      { ...fit.requirements[1]!, text: 'Fortran', jobQuote: 'Ten years of Fortran', evidence: ['S1'] },
    );
    const { fit: checked, failed, ignored } = verifyQuotes(fit, DESCRIPTION, FACTS);
    expect(failed).toBe(2);
    expect(checked.requirements.find((r) => r.text === 'Kubernetes')).toMatchObject({ met: 'unclear', profileEvidence: null, evidenceIds: [] });
    expect(ignored).toEqual([
      { point: 'Kubernetes', kind: 'required', claimed: 'yes', jobQuote: 'Experience with Kubernetes in production', profileEvidence: 'cited X9.b1, S99', reasons: ['evidence_not_found'] },
      { point: 'Fortran', kind: 'required', claimed: 'yes', jobQuote: 'Ten years of Fortran', profileEvidence: 'cited S1', reasons: ['job_quote_not_found'] },
    ]);
  });

  it('rejects prose in place of IDs: the failure that scored a real profile 0 (Dec 1, 2026)', () => {
    const r = verifyQuotes(one({ evidence: ['Python listed in skills; Machine Learning coursework'] }), DESCRIPTION, FACTS);
    expect(r.failed).toBe(1);
  });

  it('keeps valid IDs next to unknown ones, and tolerates brackets and case', () => {
    const r = verifyQuotes(one({ evidence: ['[s1]', 'S99', 'x1.B1'] }), DESCRIPTION, FACTS);
    expect(r.failed).toBe(0);
    expect(r.fit.requirements[0]!.evidenceIds).toEqual(['S1', 'X1.b1']);
  });

  it('needs no evidence for "no", and drops any given for "unclear"', () => {
    const r = verifyQuotes(
      FitChecklist.parse({
        requirements: [
          { text: 'a', kind: 'required', category: 'skill', met: 'no', jobQuote: 'Experience with Go', evidence: [] },
          { text: 'b', kind: 'preferred', category: 'other', met: 'unclear', jobQuote: 'nonsense', evidence: ['S1'] },
        ],
        hardRequirements: [],
        summary: '',
      }),
      DESCRIPTION,
      FACTS,
    );
    expect(r.failed).toBe(0);
    expect(r.fit.requirements.map((x) => x.profileEvidence)).toEqual([null, null]);
  });

  it('matches posting quotes ignoring case, whitespace and curly quotes, with ellipses', () => {
    expect(verifyQuotes(one({ jobQuote: 'proficiency   in PYTHON … java' }), DESCRIPTION, FACTS).failed).toBe(0);
  });
});

describe('RubricMatcher', () => {
  it('scores end to end from a recorded model response; the model never picks the number', async () => {
    const { db } = seed();
    const client = new FakeLlmClient([RECORDED]);
    const matcher = new RubricMatcher(makeLlmFit({ db, client, model: 'claude-haiku-5-5' }));
    const result = MatchResult.parse(
      await matcher.score({ profile: fakeProfile(), profileVersion: 1, job: JOB, description: DESCRIPTION }),
    );
    // req yes ×3 (9) + req no (0 of 3) + pref no (0 of 1) + pref yes (1); unclear left out → 10 / 14
    expect(result.score).toBe(Math.round((100 * 10) / 14));
    expect(result.verdict).toBe('good');
    expect(result.basis).toEqual({ judged: 6, total: 7 });
    expect(result.ignored).toEqual([]);
    expect(result.strengths.find((s) => s.point === 'Experience building REST APIs')!.evidence.profile).toBe(
      'Built REST APIs in TypeScript and Node.js serving 2k requests per minute',
    );
    expect(result.gaps.map((g) => g.point)).toContain('Experience with Kubernetes in production');
    expect(result.eligibility).toMatchObject({ eligible: true, blockers: [] });
    expect(result.eligibility.checks!.length).toBeGreaterThan(0);
    expect(result.cap).toBeNull();
    expect(db.select().from(llmCalls).get()).toMatchObject({ action: 'match_fit', promptVersion: 'match-fit@3', ok: true });
  });

  it('sends only education, experience, projects and skills to the model', () => {
    const msg = buildFitMessages({ profile: fakeProfile(), profileVersion: 1, job: JOB, description: DESCRIPTION });
    expect(msg.user).toContain('<job title="Software Engineering Intern" company="Example Logistics">');
    expect(msg.user).toContain('[X1.b1] Built REST APIs in TypeScript and Node.js serving 2k requests per minute');
    expect(msg.user).not.toContain('testy@example.com');
    expect(msg.user).not.toContain('555-0100');
    expect(msg.user).not.toMatch(/citizenship|sponsorship(Now|Future)|workAuth|standardAnswers|writingSamples/);
  });

  it('returns not_scored without a model call when there is no description', async () => {
    const client = new FakeLlmClient([]);
    const matcher = new RubricMatcher(makeLlmFit({ db: testDb(), client, model: 'm' }));
    const r = await matcher.score({ profile: fakeProfile(), profileVersion: 1, job: JOB, description: null });
    expect(r).toMatchObject({ status: 'not_scored', score: null, warnings: [NO_DESCRIPTION] });
    expect(client.requests).toHaveLength(0);
  });

  it('stops at eligibility without a model call when a rule blocks', async () => {
    const client = new FakeLlmClient([]);
    const matcher = new RubricMatcher(makeLlmFit({ db: testDb(), client, model: 'm' }));
    const r = await matcher.score({ profile: fakeProfile(), profileVersion: 1, job: { ...JOB, degrees: ['PhD'] }, description: DESCRIPTION });
    expect(r.verdict).toBe('ineligible');
    expect(r.score).toBeNull();
    expect(r.eligibility.blockers[0]!.rule).toBe('degree');
    expect(client.requests).toHaveLength(0);
  });

  it('NotScoredMatcher always says not scored', async () => {
    expect((await new NotScoredMatcher().score()).status).toBe('not_scored');
  });
});

describe('stored matches', () => {
  it('saves the result and marks it stale when the profile changes', async () => {
    const { db, jobId } = seed();
    const matcher = new RubricMatcher(makeLlmFit({ db, client: new FakeLlmClient([RECORDED]), model: 'claude-haiku-5-5' }));
    await scoreJob(db, matcher, jobId);
    expect(getJobDetail(db, jobId)!.matchResult).toMatchObject({ status: 'scored', stale: false });
    expect(listJobs(db)[0]!.match).toMatchObject({ verdict: 'good', stale: false });

    saveSection(db, 'skills', { languages: [{ name: 'Go' }] });
    expect(getJobDetail(db, jobId)!.matchResult!.stale).toBe(true);
    expect(listJobs(db)[0]!.match!.stale).toBe(true);
  });

  it('runs the eligibility rules live on the board, with no model call, and follows profile changes', () => {
    const { db, jobId } = seed(null);
    db.update(jobs).set({ sponsorship: 'U.S. Citizenship is Required' }).run();
    const row = () => listJobs(db)[0]!;
    expect(row().match).toBeNull(); // never scored
    expect(row().eligibility).toMatchObject({ blockers: [{ rule: 'citizenship' }], usedDescription: false });
    expect(getJobDetail(db, jobId)!.eligibilityChecks.find((c) => c.rule === 'citizenship')!.status).toBe('fail');

    saveSection(db, 'workAuth', { ...fakeProfile().workAuth, citizenship: 'us_citizen' });
    expect(row().eligibility.blockers).toEqual([]);
    expect(getJobDetail(db, jobId)!.eligibilityChecks.find((c) => c.rule === 'citizenship')!.status).toBe('pass');
  });

  it('marks a result stale when the matcher version changes', async () => {
    const { db, jobId } = seed();
    const old = { version: 'rubric@0', score: async () => new NotScoredMatcher().score() };
    await scoreJob(db, old, jobId);
    expect(getJobDetail(db, jobId)!.matchResult!.stale).toBe(true);
  });

  it('stores model failures as an error result instead of crashing', async () => {
    const { db, jobId } = seed();
    const matcher = new RubricMatcher(makeLlmFit({ db, client: new FakeLlmClient([new LlmError('Rate limited', 'api_error')]), model: 'm' }));
    const r = await scoreJob(db, matcher, jobId);
    expect(r).toMatchObject({ status: 'error', warnings: ['Rate limited'] });
  });
});
