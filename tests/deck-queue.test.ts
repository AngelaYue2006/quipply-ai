import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { jobDescriptions, jobMatches, jobPulls, jobs, resumes, workItems } from '../src/db/schema';
import { FakeLlmClient } from '../src/llm/client';
import { writeProfile } from '../src/profile/service';
import { WorkQueue, LOOKAHEAD } from '../src/queue';
import { getJobDetail, listJobs, liveEligibility, setEligibilityOverride } from '../src/jobs/queries';
import { activeMatcher, scoreJob } from '../src/match/service';
import { MATCHER_VERSION } from '../src/shared/match';
import { SCORE_CONFIG, type AppConfig } from '../src/config';
import { getProfile } from '../src/profile/service';
import { buildApp } from '../src/server/app';
import { TOKEN_HEADER } from '../src/server/security';
import { TEST_TOKEN, fakeFetch, fakeProfile, fixture, json, testConfig, testDb } from './helpers';

/** Score-first deck: describe items, the Swipe look-ahead, the override, and an AI score that doesn't change. Offline. */

const FIT = fixture('match/recorded-fit.json');
const DESCRIPTION = fixture('match/description.txt');

type Db = ReturnType<typeof testDb>;
let seq = 0;
function addJob(db: Db, over: Partial<typeof jobs.$inferInsert> & { description?: string | null } = {}) {
  const { description = DESCRIPTION, ...rest } = over;
  const n = ++seq;
  const job = db
    .insert(jobs)
    .values({ source: 's', sourceListingId: `d${n}`, company: `Company ${n}`, title: `Intern ${n}`, locations: ['Chicago, IL'], terms: ['Summer 2027'], degrees: ["Bachelor's"], url: `https://careers${n}.example.com/jobs/${n}`, atsType: 'other', datePosted: 1000 + n, dateUpdated: 1, active: true, ...rest })
    .returning()
    .get();
  if (description) db.insert(jobDescriptions).values({ jobId: job.id, text: description, method: 'manual', fetchedAt: 1 }).run();
  return job.id;
}

function setup(over: Partial<AppConfig> = {}) {
  const db = testDb();
  writeProfile(db, fakeProfile());
  const llm = new FakeLlmClient(Array.from({ length: 20 }, () => FIT));
  const cfg = testConfig({ queueConcurrency: 1, ...over });
  const { impl, requested } = fakeFetch({ 'https://careers': () => json({}, 404) });
  const q = new WorkQueue({ db, cfg, llm: () => llm, fetchImpl: impl, render: null, runDeps: { dataDir: cfg.dataDir, openPage: async () => Promise.reject(new Error('no browser')) }, sleep: async () => undefined });
  return { db, cfg, llm, q, requested };
}

const items = (db: Db) => db.select().from(workItems).all();

describe('a pull reads descriptions, it does not AI-score', () => {
  it('queues describe items for new eligible jobs, and no score items (the default settings)', () => {
    const { db, q } = setup({ describeAfterPull: true, scoreAfterPull: false });
    const pull = db.insert(jobPulls).values({ source: 's', startedAt: 1 }).returning().get().id;
    const ok = addJob(db, { firstSeenPullId: pull, description: null });
    const blocked = addJob(db, { firstSeenPullId: pull, terms: ['Fall 2031'], description: null });
    q.pauseAll();
    expect(q.onPulled(pull)).toBe(1);
    expect(items(db).map((i) => [i.jobId, i.kind])).toEqual([[ok, 'describe']]);
    expect(items(db).some((i) => i.jobId === blocked)).toBe(false);
  });

  it('"AI-score all new jobs after a pull" (off by default) queues score items instead', () => {
    expect(testConfig({}).scoreAfterPull).toBe(false);
    const { db, q } = setup({ scoreAfterPull: true });
    const pull = db.insert(jobPulls).values({ source: 's', startedAt: 1 }).returning().get().id;
    addJob(db, { firstSeenPullId: pull });
    q.pauseAll();
    q.onPulled(pull);
    expect(items(db).map((i) => i.kind)).toEqual(['score']);
  });

  it('a describe item fetches the description with no model call, and Read descriptions picks up the backlog', async () => {
    const db = testDb();
    writeProfile(db, fakeProfile());
    const llm = new FakeLlmClient([]);
    const url = 'https://job-boards.greenhouse.io/fakeco/jobs/1000000999';
    const { impl, requested } = fakeFetch({
      'https://boards-api.greenhouse.io/v1/boards/fakeco/jobs/1000000999': () => json({ content: '&lt;p&gt;Requirements&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Python and Kubernetes&lt;/li&gt;&lt;/ul&gt;', title: 'Intern' }),
    });
    const id = addJob(db, { url, atsType: 'greenhouse', description: null });
    const failed = addJob(db, { description: null });
    db.insert(jobDescriptions).values({ jobId: failed, text: null, error: 'http: HTTP 404', method: null }).run();
    const q = new WorkQueue({ db, cfg: testConfig({ queueConcurrency: 2 }), llm: () => llm, fetchImpl: impl, render: null, runDeps: { dataDir: '.', openPage: async () => Promise.reject(new Error('x')) } });
    expect(q.undescribedEligible()).toEqual([id]); // the one whose fetch failed is left out
    expect(q.describeEligible()).toBe(1);
    await q.idle();
    expect(items(db)).toMatchObject([{ jobId: id, kind: 'describe', state: 'done' }]);
    expect(requested.some((u) => u.includes('boards-api.greenhouse.io'))).toBe(true);
    expect(llm.requests).toHaveLength(0);
    const row = listJobs(db).find((j) => j.id === id)!;
    expect(row.hasDescription).toBe(true);
    expect(row.keyword?.matched).toContain('Python');
    expect(q.status().counts.describedDone).toBe(1);
  });
});

describe('the Swipe look-ahead', () => {
  it('queues exactly the next 5 cards that need an AI score, first in line, and nothing else', () => {
    const { db, q } = setup();
    const scored = addJob(db);
    db.insert(jobMatches).values({ jobId: scored, profileVersion: getProfile(db).version, matcherVersion: MATCHER_VERSION, status: 'scored', result: { status: 'scored', score: 70, verdict: 'good', eligibility: { eligible: true, blockers: [] }, strengths: [], gaps: [], skills: { required: [], preferred: [] }, summary: null, warnings: [] }, computedAt: 1 }).run();
    const blocked = addJob(db, { terms: ['Fall 2031'] });
    const skipped = addJob(db, { userStatus: 'skipped' });
    const fetchFailed = addJob(db, { description: null });
    db.insert(jobDescriptions).values({ jobId: fetchFailed, text: null, error: 'http: HTTP 404' }).run();
    const wanted = Array.from({ length: 7 }, () => addJob(db));
    const other = addJob(db); // further down the deck, not sent
    q.pauseAll();
    // Something already queued at normal priority (e.g. from Score eligible) gets moved up when it's ahead of you.
    q.enqueue('score', [wanted[1]!]);
    q.pauseAll();
    const deck = [scored, blocked, wanted[0]!, skipped, wanted[1]!, fetchFailed, ...wanted.slice(2)];
    const picked = q.lookahead(deck);
    expect(LOOKAHEAD).toBe(5);
    expect(picked).toEqual(wanted.slice(0, 5));
    const queued = items(db).filter((i) => i.kind === 'score');
    expect(queued.map((i) => i.jobId).sort((a, b) => a - b)).toEqual(wanted.slice(0, 5).sort((a, b) => a - b));
    expect(queued.every((i) => i.priority === 0)).toBe(true);
    expect(queued.some((i) => i.jobId === other || i.jobId === wanted[5] || i.jobId === wanted[6])).toBe(false);
    // Paused (after a restart or Pause): reaching the cards runs them again.
    expect(queued.every((i) => i.state === 'queued')).toBe(true);
    // Sending the same deck again adds nothing.
    q.pauseAll();
    q.lookahead(deck);
    expect(items(db).filter((i) => i.kind === 'score')).toHaveLength(5);
  });

  it('the route answers only when Settings › scoreAhead is on', async () => {
    const db = testDb();
    writeProfile(db, fakeProfile());
    const id = addJob(db);
    const headers = { host: '127.0.0.1:4317', [TOKEN_HEADER]: TEST_TOKEN };
    const off = await buildApp({ db, cfg: testConfig({ scoreAhead: false }), llm: new FakeLlmClient([]), fetchImpl: fakeFetch({}).impl });
    expect((await off.inject({ method: 'POST', url: '/api/queue/lookahead', headers, payload: { jobIds: [id] } })).json()).toEqual({ queued: [], off: true });
    await off.close();
    expect(items(db)).toHaveLength(0);
  });
});

describe('progress of a run', () => {
  it('counts the items of the current run ("Scoring 2 of 3")', async () => {
    const { db, q } = setup();
    const ids = [addJob(db), addJob(db), addJob(db)];
    q.enqueue('score', ids);
    expect(q.status().scoreBatch).toMatchObject({ total: 3, done: 0 });
    await q.idle();
    expect(q.status().scoreBatch).toBeNull(); // finished
    q.enqueue('score', [addJob(db), addJob(db)]);
    q.pauseAll();
    expect(q.status().scoreBatch).toBeNull(); // paused items aren't a running batch
    q.resumeAll();
    const running = q.status().scoreBatch!;
    expect(running.total).toBe(2);
    await q.idle();
  });
});

describe('Mark eligible anyway', () => {
  it('is per job, covers the rules blocking now, and a new blocker isn’t covered', () => {
    const { db } = setup();
    const id = addJob(db, { terms: ['Fall 2031'], description: 'Requirements\n- Python' });
    const profile = getProfile(db).data;
    const job = () => db.select().from(jobs).where(eq(jobs.id, id)).get()!;
    expect(liveEligibility(job(), profile, null).blockers.map((b) => b.rule)).toEqual(['term']);
    setEligibilityOverride(db, id, true);
    expect(job()).toMatchObject({ eligibilityOverride: true, eligibilityOverrideRules: ['term'] });
    const now = liveEligibility(job(), profile, 'Requirements\n- Python');
    expect(now.blockers).toEqual([]);
    expect(now.overridden.map((b) => b.rule)).toEqual(['term']);
    // The description later says no sponsorship (the fake person needs it): that blocker isn't covered.
    const newer = liveEligibility(job(), profile, 'We are unable to sponsor visas now or in the future.');
    expect(newer.blockers.map((b) => b.rule)).toEqual(['sponsorship']);
    const row = listJobs(db).find((j) => j.id === id)!;
    expect(row).toMatchObject({ eligibilityOverride: true, rank: 'overridden' });
    setEligibilityOverride(db, id, false);
    expect(listJobs(db).find((j) => j.id === id)!.rank).toBe('ineligible');
  });

  it('lets an overridden job be scored (one model call), while a blocked one never reaches the model', async () => {
    const { db, llm } = setup();
    const blocked = addJob(db, { terms: ['Fall 2031'] });
    const overridden = addJob(db, { terms: ['Fall 2031'] });
    setEligibilityOverride(db, overridden, true);
    const matcher = activeMatcher(db, testConfig({}), llm);
    expect((await scoreJob(db, matcher, blocked)).verdict).toBe('ineligible');
    expect(llm.requests).toHaveLength(0);
    const r = await scoreJob(db, matcher, overridden);
    expect(r.status).toBe('scored');
    expect(r.eligibility.overridden?.map((b) => b.rule)).toEqual(['term']);
    expect(llm.requests).toHaveLength(1);
  });

  it('the route sets and clears it, and queues nothing by itself', async () => {
    const db = testDb();
    writeProfile(db, fakeProfile());
    const id = addJob(db, { terms: ['Fall 2031'] });
    const app = await buildApp({ db, cfg: testConfig({}), llm: new FakeLlmClient([]), fetchImpl: fakeFetch({}).impl });
    const headers = { host: '127.0.0.1:4317', [TOKEN_HEADER]: TEST_TOKEN };
    const on = await app.inject({ method: 'POST', url: `/api/jobs/${id}/eligibility-override`, headers, payload: { on: true } });
    expect(on.json()).toMatchObject({ eligibilityOverride: true, rank: 'overridden', eligibility: { blockers: [] } });
    const off = await app.inject({ method: 'POST', url: `/api/jobs/${id}/eligibility-override`, headers, payload: { on: false } });
    expect(off.json()).toMatchObject({ eligibilityOverride: false, rank: 'ineligible' });
    expect((await app.inject({ method: 'POST', url: '/api/jobs/99999/eligibility-override', headers, payload: { on: true } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/jobs/${id}/eligibility-override`, payload: { on: true } })).statusCode).toBe(403);
    expect(items(db)).toHaveLength(0);
    await app.close();
  });
});

describe('the AI fit score keeps the same logic', () => {
  it('matcher version and SCORE_CONFIG are unchanged', () => {
    expect(MATCHER_VERSION).toBe('rubric@4');
    expect(SCORE_CONFIG).toEqual({
      weights: { required: 3, preferred: 1 },
      values: { yes: 1, partial: 0.5, no: 0 },
      requiredNoCapCount: 2,
      requiredNoCap: 59,
      lowConfidenceBelow: 3,
      verdicts: { strong: 80, good: 65, stretch: 50 },
      descriptionCharLimit: 15_000,
    });
  });

  it('an AI-scored job has the same score and verdict with and without keyword data', async () => {
    const run = async (resumeText: string | null) => {
      const db = testDb();
      writeProfile(db, fakeProfile());
      if (resumeText !== null) db.insert(resumes).values({ filePath: 'x.pdf', originalName: 'x.pdf', isDefault: true, extractedText: resumeText }).run();
      const id = addJob(db);
      const result = await scoreJob(db, activeMatcher(db, testConfig({}), new FakeLlmClient([FIT])), id);
      const row = listJobs(db).find((j) => j.id === id)!;
      return { result, row, detail: getJobDetail(db, id)! };
    };
    const without = await run(null);
    const withKw = await run('Kubernetes, Go, PostgreSQL, Python, REST APIs');
    expect(withKw.result.score).toBe(without.result.score);
    expect(withKw.result.verdict).toBe(without.result.verdict);
    expect(withKw.result).toEqual(without.result);
    expect(withKw.row.match).toEqual(without.row.match);
    expect(withKw.row.rank).toBe(without.row.rank);
    expect(withKw.detail.eligibility).toEqual(without.detail.eligibility);
    // ...while the keyword match itself did change.
    expect(withKw.row.keyword!.pct).toBeGreaterThan(without.row.keyword!.pct);
  });
});
