import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { applyRuns, jobDescriptions, jobPulls, jobs, workItems } from '../src/db/schema';
import { FakeLlmClient } from '../src/llm/client';
import { writeProfile } from '../src/profile/service';
import { WorkQueue } from '../src/queue';
import type { RunDeps } from '../src/apply/runs';
import type { AppConfig } from '../src/config';
import type { RunState } from '../src/shared/apply';
import { buildApp } from '../src/server/app';
import { TOKEN_HEADER } from '../src/server/security';
import { TEST_TOKEN, fakeFetch, fakeProfile, fixture, json, testConfig, testDb } from './helpers';

/** The server-owned work queue, offline: fake job sites, a fake model, and no browser. */

const FIT = fixture('match/recorded-fit.json');
const DESCRIPTION = fixture('match/description.txt');
const GH_JSON = JSON.parse(readFileSync('fixtures/apply/greenhouse-questions.json', 'utf8'));
const GH = (n: number) => `https://job-boards.greenhouse.io/sharkninjaoperatingllc/jobs/47216820${String(n).padStart(2, '0')}`;
const GH_API = 'https://boards-api.greenhouse.io/v1/boards/sharkninjaoperatingllc/jobs/';

type JobOver = Partial<typeof jobs.$inferInsert> & { description?: string | null };
let seq = 0;
function addJob(db: ReturnType<typeof testDb>, over: JobOver = {}) {
  const { description = DESCRIPTION, ...rest } = over;
  const n = ++seq;
  const job = db
    .insert(jobs)
    .values({ source: 's', sourceListingId: `j${n}`, company: `Company ${n}`, title: `Intern ${n}`, locations: ['Chicago, IL'], terms: ['Summer 2027'], degrees: ["Bachelor's"], url: `https://careers.example.com/jobs/${n}`, atsType: 'other', datePosted: 1000 + n, dateUpdated: 1, active: true, ...rest })
    .returning()
    .get();
  if (description) db.insert(jobDescriptions).values({ jobId: job.id, text: description, method: 'manual' }).run();
  return job.id;
}

function setup(over: Partial<AppConfig> = {}, llmResponses = 20) {
  const db = testDb();
  writeProfile(db, fakeProfile());
  const llm = new FakeLlmClient(Array.from({ length: llmResponses }, () => FIT));
  // 'immediate' keeps these tests about the queue itself; tests/queue-safety.test.ts covers the confirm tray.
  const cfg = testConfig({ autoScoreInterested: true, fillMode: 'immediate', scoreAfterPull: true, queueConcurrency: 1, ...over });
  const opened: string[] = [];
  const runDeps: RunDeps = {
    dataDir: cfg.dataDir,
    uploadSetupWaitMs: 0,
    // No browser in these tests: a fill that gets this far fails here, which proves it started.
    openPage: async () => {
      opened.push('open');
      throw new Error('no browser in tests');
    },
  };
  const { impl, requested } = fakeFetch({ [GH_API]: () => json(GH_JSON) });
  const q = new WorkQueue({ db, cfg, llm: () => llm, fetchImpl: impl, render: null, runDeps, sleep: async () => undefined });
  return { db, cfg, llm, q, opened, requested };
}

const items = (db: ReturnType<typeof testDb>) => db.select().from(workItems).all();
const itemFor = (db: ReturnType<typeof testDb>, jobId: number, kind = 'score') => items(db).find((i) => i.jobId === jobId && i.kind === kind);
const run = (db: ReturnType<typeof testDb>, jobId: number, state: RunState) =>
  db.insert(applyRuns).values({ jobId, state, planInputsKey: 'k', steps: [], fields: [], startedAt: Date.now() }).returning().get().id;

describe('work queue', () => {
  it('keeps going with no dashboard attached: mark Interested, leave, and the score lands', async () => {
    const db = testDb();
    writeProfile(db, fakeProfile());
    const id = addJob(db);
    const llm = new FakeLlmClient([FIT]);
    const app = await buildApp({ db, cfg: testConfig({ autoScoreInterested: true }), llm, fetchImpl: fakeFetch({}).impl });
    const headers = { host: '127.0.0.1:4317', [TOKEN_HEADER]: TEST_TOKEN };
    const res = await app.inject({ method: 'PATCH', url: `/api/jobs/${id}`, headers, payload: { userStatus: 'interested' } });
    expect(res.statusCode).toBe(200); // the response doesn't wait for scoring; nothing else talks to the server now
    const until = Date.now() + 10_000;
    while (Date.now() < until && itemFor(db, id)?.state !== 'done') await new Promise((r) => setTimeout(r, 50));
    expect(itemFor(db, id)).toMatchObject({ state: 'done' });
    expect(llm.requests).toHaveLength(1);
    await app.close();
  });

  it('runs Interested first, then your preferences, then newest', async () => {
    const { db, q, llm } = setup();
    const older = addJob(db, { title: 'older', datePosted: 1 });
    const newer = addJob(db, { title: 'newer', datePosted: 50 });
    const preferred = addJob(db, { title: 'preferred', locations: ['Remote'], datePosted: 2 });
    const liked = addJob(db, { title: 'liked', userStatus: 'interested', datePosted: 3 });
    q.pauseAll();
    q.enqueue('score', [older, newer, preferred, liked]);
    q.pauseAll(); // hold everything, then release at once so the order is the queue's choice
    expect(q.status().items.map((i) => i.title)).toEqual(['liked', 'preferred', 'newer', 'older']);
    q.resumeAll();
    await q.idle();
    // Each model request names the job's title.
    const order = llm.requests.map((r) => ['liked', 'preferred', 'newer', 'older'].find((t) => r.userText.includes(t)));
    expect(order).toEqual(['liked', 'preferred', 'newer', 'older']);
  });

  it('stops before the model when the description makes a job ineligible', async () => {
    const { db, q, llm } = setup();
    const id = addJob(db, { description: `${DESCRIPTION}\n\nWe are unable to sponsor visas now or in the future.` });
    q.enqueue('score', [id]);
    await q.idle();
    expect(itemFor(db, id)).toMatchObject({ state: 'skipped', detail: expect.stringMatching(/^Ineligible/) });
    expect(llm.requests).toHaveLength(0);
  });

  it('retries a rate-limited description once, at the end of the pass', async () => {
    const db = testDb();
    writeProfile(db, fakeProfile());
    const limited = addJob(db, { url: 'https://slow.example.com/jobs/1', description: null, datePosted: 99 });
    const fine = addJob(db, { datePosted: 1 });
    const llm = new FakeLlmClient([FIT, FIT]);
    const { impl, requested } = fakeFetch({ 'https://slow.example.com/': () => new Response('slow down', { status: 429 }) });
    const q = new WorkQueue({ db, cfg: testConfig({ queueConcurrency: 1 }), llm: () => llm, fetchImpl: impl, render: null, runDeps: { dataDir: '.', openPage: async () => Promise.reject(new Error('x')) } });
    q.enqueue('score', [limited, fine]);
    await q.idle();
    expect(requested.filter((u) => u.startsWith('https://slow.example.com/'))).toHaveLength(2);
    expect(itemFor(db, limited)).toMatchObject({ state: 'failed', attempts: 1, detail: expect.stringMatching(/HTTP 429/) });
    expect(itemFor(db, fine)).toMatchObject({ state: 'done' });
    // The retry ran after the other job, not straight away.
    expect(itemFor(db, limited)!.finishedAt!).toBeGreaterThanOrEqual(itemFor(db, fine)!.finishedAt!);
  });

  it('after a pull, queues only new jobs that pass the eligibility rules', () => {
    const { db, q } = setup();
    const pull = db.insert(jobPulls).values({ source: 's', startedAt: 1 }).returning().get().id;
    const ok = addJob(db, { firstSeenPullId: pull });
    const wrongTerm = addJob(db, { firstSeenPullId: pull, terms: ['Fall 2031'] });
    const old = addJob(db);
    q.pauseAll();
    expect(q.onPulled(pull)).toBe(1);
    expect(itemFor(db, ok)).toBeTruthy();
    expect(itemFor(db, wrongTerm)).toBeUndefined();
    expect(itemFor(db, old)).toBeUndefined();
  });

  it('undo or skip takes a job’s pending items out', () => {
    const { db, q } = setup();
    const id = addJob(db, { url: GH(1), atsType: 'greenhouse', userStatus: 'interested' });
    q.onInterested([id]);
    q.pauseAll();
    expect(items(db).filter((i) => i.jobId === id).map((i) => i.kind).sort()).toEqual(['fill', 'score']);
    expect(q.onNotInterested([id])).toBe(2);
    expect(items(db).every((i) => i.state === 'cancelled')).toBe(true);
  });

  it('pauses everything pending after a restart; only Resume continues', () => {
    const { db, q } = setup();
    const a = addJob(db);
    const b = addJob(db);
    db.insert(workItems).values([
      { jobId: a, kind: 'score', state: 'queued', priority: 2, sortKey: 1 },
      { jobId: b, kind: 'score', state: 'running', priority: 2, sortKey: 1 },
    ]).run();
    expect(q.pauseAfterRestart()).toBe(2);
    expect(items(db).map((i) => i.state)).toEqual(['paused', 'paused']);
    expect(q.status().counts.paused).toBe(2);
  });

  it('stops filling at 5 forms waiting for you, and continues when one is done', async () => {
    const { db, q, opened } = setup();
    const waiting = Array.from({ length: 5 }, () => addJob(db));
    const runs = waiting.map((j) => run(db, j, 'needs_input'));
    const id = addJob(db, { url: GH(2), atsType: 'greenhouse', userStatus: 'interested' });
    q.enqueue('fill', [id]);
    await q.idle();
    expect(itemFor(db, id, 'fill')).toMatchObject({ state: 'queued' });
    expect(q.status().fillBlocked).toMatch(/5 filled forms are waiting for you/);
    expect(opened).toHaveLength(0);
    db.update(applyRuns).set({ state: 'submitted' }).where(eq(applyRuns.id, runs[0]!)).run();
    q.kick();
    await q.idle();
    expect(itemFor(db, id, 'fill')!.state).not.toBe('queued');
    expect(opened).toHaveLength(1); // it started filling
  });

  it('never fills two jobs at the same company at once', async () => {
    const { db, q, opened } = setup();
    const first = addJob(db, { company: 'Acme' });
    run(db, first, 'ready_for_review'); // Acme's first form is waiting for you
    const second = addJob(db, { company: 'Acme', url: GH(3), atsType: 'greenhouse', userStatus: 'interested' });
    const other = addJob(db, { company: 'Globex', url: GH(4), atsType: 'greenhouse', userStatus: 'interested' });
    q.enqueue('fill', [second, other]);
    await q.idle();
    expect(itemFor(db, second, 'fill')!.state).toBe('queued');
    expect(itemFor(db, other, 'fill')!.state).not.toBe('queued');
    expect(opened).toHaveLength(1);
  });

  it('never touches a job that was already applied to', async () => {
    const { db, q, opened, requested } = setup();
    const id = addJob(db, { url: GH(5), atsType: 'greenhouse', userStatus: 'interested' });
    run(db, id, 'submitted');
    q.enqueue('fill', [id]);
    await q.idle();
    expect(itemFor(db, id, 'fill')).toMatchObject({ state: 'skipped', detail: 'Already applied' });
    expect(opened).toHaveLength(0);
    expect(requested).toHaveLength(0);
  });

  it('cancels, clears finished, and reports counts', async () => {
    const { db, q } = setup();
    const a = addJob(db);
    const b = addJob(db);
    q.enqueue('score', [a, b]);
    q.pauseAll();
    const st = q.status();
    expect(st.counts.paused).toBe(2);
    expect(q.cancel(st.items[0]!.id)).toBe(true);
    q.resumeAll();
    await q.idle();
    expect(q.clearFinished()).toBe(2);
    expect(items(db)).toHaveLength(0);
  });
});
