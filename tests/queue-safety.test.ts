import { describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { applyRuns, jobDescriptions, jobs, workItems } from '../src/db/schema';
import { FakeLlmClient } from '../src/llm/client';
import { writeProfile } from '../src/profile/service';
import { WorkQueue, type QueueDeps } from '../src/queue';
import { autoSubmitBlocker, type RunDeps, type RunSettings } from '../src/apply/runs';
import { prepareApplication } from '../src/apply/service';
import { loadConfig, type AppConfig } from '../src/config';
import type { FieldResult, RunState, RunView } from '../src/shared/apply';
import type { ReadyToFill } from '../src/shared/queue';
import { buildApp } from '../src/server/app';
import { TOKEN_HEADER } from '../src/server/security';
import { TEST_TOKEN, fakeFetch, fakeProfile, fixture, json, testConfig, testDb } from './helpers';

/**
 * Brief 01, spam and mass-change safety: a key-repeat, double click, Select-all or race can't queue dozens of fills.
 * Offline: fake job sites, a fake model, no browser, an injected clock and sleep (never real time).
 */

const FIT = fixture('match/recorded-fit.json');
const DESCRIPTION = fixture('match/description.txt');
const GH_JSON = JSON.parse(readFileSync('fixtures/apply/greenhouse-questions.json', 'utf8'));
const GH = (n: number) => `https://job-boards.greenhouse.io/sharkninjaoperatingllc/jobs/4721682${String(n).padStart(3, '0')}`;
const GH_API = 'https://boards-api.greenhouse.io/v1/boards/sharkninjaoperatingllc/jobs/';
const HEADERS = { host: '127.0.0.1:4317', [TOKEN_HEADER]: TEST_TOKEN };
const DAY = 86_400_000;
const T0 = new Date(2026, 11, 1, 12, 0, 0).getTime(); // noon, local time

type Db = ReturnType<typeof testDb>;
let seq = 0;
/** A Greenhouse job for a clearly fake company, with a description, eligible for the fake person. */
function addJob(db: Db, over: Partial<typeof jobs.$inferInsert> = {}) {
  const n = ++seq;
  const job = db
    .insert(jobs)
    .values({ source: 's', sourceListingId: `safe${n}`, company: `Fakeco ${n}`, title: `Intern ${n}`, locations: ['Chicago, IL'], terms: ['Summer 2027'], degrees: ["Bachelor's"], url: GH(n % 1000), atsType: 'greenhouse', datePosted: 1000 + n, dateUpdated: 1, active: true, ...over })
    .returning()
    .get();
  db.insert(jobDescriptions).values({ jobId: job.id, text: DESCRIPTION, method: 'manual' }).run();
  return job.id;
}

const items = (db: Db) => db.select().from(workItems).all();
const fills = (db: Db) => items(db).filter((i) => i.kind === 'fill');
const pendingFills = (db: Db) => fills(db).filter((i) => ['queued', 'paused', 'running'].includes(i.state));
const run = (db: Db, jobId: number, state: RunState) =>
  db.insert(applyRuns).values({ jobId, state, planInputsKey: 'k', steps: [], fields: [], startedAt: Date.now() }).returning().get().id;
/** Five forms waiting for you elsewhere: the queue holds every fill as queued (the WAITING_CAP), so nothing runs. */
const holdFills = (db: Db) => Array.from({ length: 5 }, () => run(db, addJob(db), 'needs_input'));

type Over = Partial<AppConfig>;

function offlineRunDeps(dataDir: string, opened: string[]): RunDeps {
  return {
    dataDir,
    uploadSetupWaitMs: 0,
    openPage: async () => {
      opened.push('open');
      throw new Error('no browser in tests');
    },
  };
}

function setupQueue(over: Over = {}, deps: Partial<Pick<QueueDeps, 'now' | 'sleep' | 'executeRun'>> = {}) {
  const db = testDb();
  writeProfile(db, fakeProfile());
  const cfg = testConfig({ autoScoreInterested: true, fillMode: 'confirm', queueConcurrency: 1, ...over });
  const opened: string[] = [];
  const llm = new FakeLlmClient(Array.from({ length: 60 }, () => FIT));
  const { impl } = fakeFetch({ [GH_API]: () => json(GH_JSON) });
  const q = new WorkQueue({ db, cfg, llm: () => llm, fetchImpl: impl, render: null, runDeps: offlineRunDeps(cfg.dataDir, opened), ...deps });
  return { db, cfg, q, opened, llm };
}

async function setupApp(over: Over = {}) {
  const db = testDb();
  writeProfile(db, fakeProfile());
  const cfg = testConfig({ autoScoreInterested: true, fillMode: 'confirm', queueConcurrency: 1, ...over });
  const opened: string[] = [];
  const llm = new FakeLlmClient(Array.from({ length: 80 }, () => FIT));
  const { impl } = fakeFetch({ [GH_API]: () => json(GH_JSON) });
  const app = await buildApp({ db, cfg, llm, fetchImpl: impl, runDeps: offlineRunDeps(cfg.dataDir, opened), queueDeps: { sleep: async () => undefined } });
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, headers: HEADERS, ...(payload === undefined ? {} : { payload: payload as object }) });
  /** Wait for the queue's background work (scores) to finish, so the app can close cleanly. */
  const settle = async () => {
    const until = Date.now() + 15_000;
    while (Date.now() < until && items(db).some((i) => i.state === 'running' || (i.kind === 'score' && i.state === 'queued'))) await new Promise((r) => setTimeout(r, 20));
  };
  return { db, cfg, app, call, settle, opened };
}

describe('marking Interested, with fills confirmed first (the default)', () => {
  it('20 rapid Interested swipes: 20 scores, no fills, 20 jobs ready to fill', async () => {
    const { db, call, settle, app } = await setupApp();
    const ids = Array.from({ length: 20 }, () => addJob(db));
    const res = await Promise.all(ids.map((id) => call('PATCH', `/api/jobs/${id}`, { userStatus: 'interested' })));
    expect(res.every((r) => r.statusCode === 200)).toBe(true);
    expect(items(db).filter((i) => i.kind === 'score')).toHaveLength(20);
    expect(fills(db)).toHaveLength(0);
    const ready = (await call('GET', '/api/queue/ready')).json() as ReadyToFill;
    expect(ready.jobs).toHaveLength(20);
    expect((await call('GET', '/api/queue')).json().counts.readyToFill).toBe(20);
    await settle();
    expect(fills(db)).toHaveLength(0); // scoring finished; still nothing filled without a confirmation
    await app.close();
  });

  it('re-sending the same status is a no-op: nothing new is queued', async () => {
    const { db, call, settle, app } = await setupApp();
    const id = addJob(db);
    const first = (await call('PATCH', `/api/jobs/${id}`, { userStatus: 'interested' })).json();
    expect(first.statusChanged).toBe(true);
    const second = (await call('PATCH', `/api/jobs/${id}`, { userStatus: 'interested' })).json();
    expect(second.statusChanged).toBe(false);
    expect(items(db)).toHaveLength(1);
    const bulk = (await call('POST', '/api/jobs/bulk-status', { ids: [id], userStatus: 'interested' })).json();
    expect(bulk).toEqual({ changed: 0, changedIds: [] });
    expect(items(db)).toHaveLength(1);
    await settle();
    await app.close();
  });

  it('confirm-fill queues at most 25 per click, marked confirmed', async () => {
    const { db, call, settle, app } = await setupApp();
    holdFills(db);
    const ids = Array.from({ length: 35 }, () => addJob(db, { userStatus: 'interested' }));
    const five = (await call('POST', '/api/queue/confirm-fill', { jobIds: ids.slice(0, 5) })).json();
    expect(five.added).toBe(5);
    expect(five.capped).toBe(false);
    expect(fills(db)).toHaveLength(5);
    expect(fills(db).every((f) => f.confirmedAt !== null && f.state === 'queued')).toBe(true);
    const thirty = (await call('POST', '/api/queue/confirm-fill', { jobIds: ids.slice(5) })).json();
    expect(thirty.added).toBe(25);
    expect(thirty.capped).toBe(true);
    expect(fills(db)).toHaveLength(30);
    expect(thirty.ready.jobs).toHaveLength(5); // the rest wait in the tray
    // The same ids again add nothing (they're pending now).
    expect((await call('POST', '/api/queue/confirm-fill', { jobIds: ids.slice(0, 5) })).json().added).toBe(0);
    // A fill button for more than 25 is refused.
    expect((await call('POST', '/api/queue/enqueue', { kind: 'fill', jobIds: ids.slice(0, 26) })).statusCode).toBe(400);
    await settle();
    await app.close();
  });

  it('"Fill all Interested" needs the count you saw; a changed list is refused', async () => {
    const { db, call, settle, app } = await setupApp();
    holdFills(db);
    Array.from({ length: 3 }, () => addJob(db, { userStatus: 'interested' }));
    expect((await call('POST', '/api/queue/fill-interested', {})).statusCode).toBe(400);
    const stale = await call('POST', '/api/queue/fill-interested', { confirm: true, expected: 2 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toMatch(/3 job\(s\) are ready/);
    expect(fills(db)).toHaveLength(0);
    const ok = (await call('POST', '/api/queue/fill-interested', { confirm: true, expected: 3 })).json();
    expect(ok.added).toBe(3);
    await settle();
    await app.close();
  });

  it('bulk Interested over 25 needs confirm: true; 3 needs none; at most 2,000 ids', async () => {
    const { db, call, settle, app } = await setupApp({ autoScoreInterested: false });
    const ids = Array.from({ length: 40 }, () => addJob(db));
    const refused = await call('POST', '/api/jobs/bulk-status', { ids, userStatus: 'interested' });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toBe('Confirm marking 40 jobs Interested.');
    expect(db.select().from(jobs).where(eq(jobs.userStatus, 'interested')).all()).toHaveLength(0);
    const small = await call('POST', '/api/jobs/bulk-status', { ids: ids.slice(0, 3), userStatus: 'interested' });
    expect(small.json()).toMatchObject({ changed: 3 });
    const ok = await call('POST', '/api/jobs/bulk-status', { ids, userStatus: 'interested', confirm: true });
    expect(ok.json()).toMatchObject({ changed: 37 }); // 3 already were
    expect(fills(db)).toHaveLength(0);
    // Skipping many needs no confirmation.
    expect((await call('POST', '/api/jobs/bulk-status', { ids, userStatus: 'skipped' })).statusCode).toBe(200);
    expect((await call('POST', '/api/jobs/bulk-status', { ids: Array.from({ length: 2001 }, (_, i) => i + 1), userStatus: 'skipped' })).statusCode).toBe(400);
    await settle();
    await app.close();
  });
});

describe('the queue never builds up fills by accident', () => {
  it('toggling Interested on and off leaves at most one pending fill; a fill finished today blocks another', () => {
    const { db, q } = setupQueue({ fillMode: 'immediate', autoScoreInterested: false });
    const id = addJob(db, { userStatus: 'interested' });
    q.pauseAll();
    for (let i = 0; i < 3; i++) {
      q.onInterested([id]);
      q.pauseAll();
      expect(pendingFills(db).length).toBeLessThanOrEqual(1);
      if (i < 2) q.onNotInterested([id]);
    }
    expect(pendingFills(db)).toHaveLength(1);

    const other = addJob(db, { userStatus: 'interested' });
    db.insert(workItems).values({ jobId: other, kind: 'fill', state: 'done', priority: 0, sortKey: 1, runId: 1, startedAt: Date.now() - 60_000, finishedAt: Date.now() - 30_000 }).run();
    expect(q.enqueue('fill', [other])).toBe(0);
    expect(fills(db).filter((f) => f.jobId === other).map((f) => [f.state, f.detail])).toContainEqual(['skipped', 'Filled in the last 24 hours']);
    expect(q.readyToFill().jobs.map((j) => j.jobId)).not.toContain(other);
  });

  it('never queues a fill for a job whose form is waiting for you or was sent', () => {
    const { db, q } = setupQueue();
    const waiting = addJob(db, { userStatus: 'interested' });
    const sent = addJob(db, { userStatus: 'interested' });
    run(db, waiting, 'ready_for_review');
    run(db, sent, 'submitted');
    expect(q.readyToFill().jobs).toHaveLength(0);
    expect(q.enqueue('fill', [waiting, sent])).toBe(0);
    expect(pendingFills(db)).toHaveLength(0);
  });

  it("fillMode 'off' queues no fill at all", () => {
    const { db, q } = setupQueue({ fillMode: 'off' });
    const id = addJob(db, { userStatus: 'interested' });
    q.pauseAll();
    q.onInterested([id]);
    q.pauseAll();
    expect(fills(db)).toHaveLength(0);
    expect(q.readyToFill().jobs).toHaveLength(0);
    expect(q.confirmFill([id])).toBe(0);
    expect(q.status().counts.readyToFill).toBe(0);
  });

  it('undo during a running fill cancels its run', async () => {
    let started!: () => void;
    const startedP = new Promise<void>((r) => (started = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // A fake executor that honours cancelRequested, like the real fillers do between fields.
    const fakeExecute: QueueDeps['executeRun'] = async (db, runId) => {
      started();
      await gate;
      const row = db.select().from(applyRuns).where(eq(applyRuns.id, runId)).get()!;
      const state: RunState = row.cancelRequested ? 'cancelled' : 'ready_for_review';
      db.update(applyRuns).set({ state, active: null }).where(eq(applyRuns.id, runId)).run();
      return { ...row, state, error: null } as unknown as RunView;
    };
    const { db, q } = setupQueue({ autoScoreInterested: false }, { executeRun: fakeExecute });
    const id = addJob(db, { userStatus: 'interested' });
    expect(q.confirmFill([id])).toBe(1);
    await startedP;
    const runRow = db.select().from(applyRuns).where(eq(applyRuns.jobId, id)).get()!;
    expect(runRow.cancelRequested).toBeFalsy();
    // Undo: the job goes back to new, and the queue is told.
    db.update(jobs).set({ userStatus: 'new' }).where(eq(jobs.id, id)).run();
    expect(q.onNotInterested([id])).toBe(1);
    expect(db.select().from(applyRuns).where(eq(applyRuns.id, runRow.id)).get()!.cancelRequested).toBe(true);
    release();
    await q.idle();
    expect(fills(db)[0]).toMatchObject({ state: 'cancelled', runId: runRow.id });
    expect(db.select().from(applyRuns).where(eq(applyRuns.id, runRow.id)).get()!.state).toBe('cancelled');
  });

  it('stops at the daily fill cap and continues the next local day', async () => {
    let now = T0;
    const { db, q, opened } = setupQueue({ dailyFillCap: 2, autoScoreInterested: false }, { now: () => now, sleep: async () => undefined });
    for (let i = 0; i < 2; i++) db.insert(workItems).values({ jobId: addJob(db), kind: 'fill', state: 'done', priority: 0, sortKey: 1, startedAt: T0 - 3_600_000, finishedAt: T0 - 3_000_000 }).run();
    expect(q.fillsToday()).toBe(2);
    const id = addJob(db, { userStatus: 'interested' });
    expect(q.confirmFill([id])).toBe(1);
    await q.idle();
    expect(fills(db).find((f) => f.jobId === id)!.state).toBe('queued');
    expect(q.status().fillBlocked).toBe('Daily fill cap reached (2). Raise it in Settings, or continue tomorrow.');
    expect(opened).toHaveLength(0);
    now = T0 + DAY; // tomorrow, and you press something that kicks the queue
    q.kick();
    await q.idle();
    expect(fills(db).find((f) => f.jobId === id)!.state).not.toBe('queued');
    expect(opened).toHaveLength(1);
  });

  it('waits the remaining spacing after the previous fill, and Cancel ends the wait', async () => {
    const now = T0;
    const waits: { ms: number; detail: string | null }[] = [];
    let mode: 'pass' | 'hold' = 'pass';
    const sleep: QueueDeps['sleep'] = (ms, signal) => {
      waits.push({ ms, detail: items(db).find((i) => i.state === 'running')?.detail ?? null });
      if (mode === 'pass') return Promise.resolve();
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    };
    const { db, q, opened } = setupQueue({ fillSpacingSeconds: 45, autoScoreInterested: false }, { now: () => now, sleep });
    const prev = addJob(db);
    db.insert(workItems).values({ jobId: prev, kind: 'fill', state: 'failed', priority: 0, sortKey: 1, runId: 99, startedAt: T0 - 60_000, finishedAt: T0 - 10_000 }).run();
    const a = addJob(db, { userStatus: 'interested' });
    q.confirmFill([a]);
    await q.idle();
    expect(waits).toEqual([{ ms: 35_000, detail: 'pacing: waiting 35s' }]);
    expect(opened).toHaveLength(1); // then it went on to fill

    mode = 'hold';
    const b = addJob(db, { userStatus: 'interested' });
    q.confirmFill([b]);
    while (waits.length < 2) await Promise.resolve().then(() => new Promise((r) => setImmediate(r)));
    const item = fills(db).find((f) => f.jobId === b)!;
    expect(item).toMatchObject({ state: 'running', detail: 'pacing: waiting 45s' });
    expect(q.cancel(item.id)).toBe(true);
    await q.idle();
    expect(fills(db).find((f) => f.jobId === b)).toMatchObject({ state: 'cancelled', detail: 'Cancelled by you' });
    expect(opened).toHaveLength(1); // the cancelled one never opened a browser
  });
});

describe('automatic submit never follows an unconfirmed fill', () => {
  const settings: RunSettings = { submitMode: 'auto', autoSubmitDailyCap: 15, humanInput: false };
  const ok: FieldResult = { key: 'first_name', label: 'First Name', required: true, value: 'Testy', source: 'profile', planned: 'answered', status: 'filled', readBack: 'Testy', note: '' };

  it('refuses a queue fill without confirmedAt, and keeps 60 s between automatic submits', async () => {
    const db = testDb();
    writeProfile(db, fakeProfile());
    const id = addJob(db, { userStatus: 'interested', url: 'https://job-boards.greenhouse.io/sharkninjaoperatingllc/jobs/4721682006' });
    await prepareApplication(db, id, { fetchImpl: fakeFetch({ [GH_API]: () => json(GH_JSON) }).impl });
    const runId = run(db, id, 'filling');
    const item = db.insert(workItems).values({ jobId: id, kind: 'fill', state: 'running', priority: 0, sortKey: 1, runId }).returning().get();
    const now = Date.now();
    expect(autoSubmitBlocker(db, id, [ok], settings, now, runId)).toMatch(/without your confirmation/);
    db.update(workItems).set({ confirmedAt: now }).where(eq(workItems.id, item.id)).run();
    expect(autoSubmitBlocker(db, id, [ok], settings, now, runId)).toBeNull();
    // A run started from a button (no queue item) counts as confirmed.
    expect(autoSubmitBlocker(db, id, [ok], settings, now, 12345)).toBeNull();

    const other = addJob(db);
    db.insert(applyRuns).values({ jobId: other, state: 'submitted', planInputsKey: 'k', steps: [{ at: now - 30_000, state: 'submitting', message: 'Auto-submit: every check passed' }], fields: [], startedAt: now - 40_000 }).run();
    expect(autoSubmitBlocker(db, id, [ok], settings, now, runId)).toMatch(/less than 60 seconds ago/);
    expect(autoSubmitBlocker(db, id, [ok], settings, now + 31_000, runId)).toBeNull();
  });
});

describe('settings', () => {
  it('an old fillInterested setting becomes fillMode; immediate fills with automatic submit are refused', async () => {
    const on = testConfig();
    writeFileSync(path.join(on.dataDir, 'settings.json'), JSON.stringify({ fillInterested: true, queueConcurrency: 2 }));
    expect(loadConfig({ dataDir: on.dataDir })).toMatchObject({ fillMode: 'confirm', queueConcurrency: 2, dailyFillCap: 25, fillSpacingSeconds: 45 });
    writeFileSync(path.join(on.dataDir, 'settings.json'), JSON.stringify({ fillInterested: false }));
    expect(loadConfig({ dataDir: on.dataDir }).fillMode).toBe('off');

    const { call, app } = await setupApp();
    const current = (await call('GET', '/api/settings')).json().settings;
    expect(current).toMatchObject({ fillMode: 'confirm', dailyFillCap: 25, fillSpacingSeconds: 45 });
    const bad = await call('PUT', '/api/settings', { ...current, fillMode: 'immediate', submitMode: 'auto' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/Automatic submit needs every fill confirmed/);
    expect((await call('PUT', '/api/settings', { ...current, dailyFillCap: 101 })).statusCode).toBe(400);
    expect((await call('PUT', '/api/settings', { ...current, fillSpacingSeconds: 601 })).statusCode).toBe(400);
    const good = await call('PUT', '/api/settings', { ...current, fillMode: 'immediate', dailyFillCap: 10, fillSpacingSeconds: 0 });
    expect(good.json().settings).toMatchObject({ fillMode: 'immediate', dailyFillCap: 10, fillSpacingSeconds: 0 });
    await app.close();
  });
});
