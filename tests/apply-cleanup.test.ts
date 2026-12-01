import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { applyRuns, jobs } from '../src/db/schema';
import { clearFinishedRuns, recentRuns, removeRun } from '../src/apply/runs';
import { canRemoveRun, groupRunsByJob, type RunState } from '../src/shared/apply';
import { buildApp } from '../src/server/app';
import { TOKEN_HEADER } from '../src/server/security';
import { TEST_TOKEN, testConfig, testDb } from './helpers';

/** Removing old runs from the Applying page: never a sent one, never an active one. */

function seed() {
  const db = testDb();
  const job = (company: string) =>
    db.insert(jobs).values({ source: 's', sourceListingId: company, company, title: 'Intern', locations: [], terms: [], degrees: [], url: `https://jobs.lever.co/${company}/x`, atsType: 'lever', datePosted: 1, dateUpdated: 1, active: true }).returning().get().id;
  let t = 1000;
  const run = (jobId: number, state: RunState, extra: Partial<typeof applyRuns.$inferInsert> = {}) =>
    db.insert(applyRuns).values({ jobId, state, planInputsKey: 'k', steps: [], fields: [], startedAt: t++, ...extra }).returning().get().id;
  return { db, job, run };
}

describe('old runs', () => {
  it('shows one row per job, newest first, with the older runs folded under it', () => {
    const { db, job, run } = seed();
    const atoms = job('Atoms');
    const dept = job('Dept');
    run(atoms, 'failed');
    run(dept, 'abandoned');
    run(atoms, 'needs_input');
    const newest = run(atoms, 'cancelled');
    const groups = groupRunsByJob(recentRuns(db, 100));
    expect(groups.map((g) => g.latest.jobId)).toEqual([atoms, dept]);
    expect(groups[0]!.latest.id).toBe(newest);
    expect(groups[0]!.earlier).toHaveLength(2);
    expect(groups[1]!.earlier).toHaveLength(0);
  });

  it('removes a finished run and its screenshot, but never a sent or active one', async () => {
    const { db, job, run } = seed();
    const j = job('Atoms');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'quipply-clean-'));
    const shot = path.join(dir, 'run.png');
    writeFileSync(shot, 'png');
    const failed = run(j, 'failed', { screenshotPath: shot });
    const sent = run(j, 'submitted');
    const unconfirmed = run(j, 'submit_unconfirmed');
    const active = run(j, 'filling', { active: 1 });

    await removeRun(db, j, failed);
    expect(db.select().from(applyRuns).where(eq(applyRuns.id, failed)).get()).toBeUndefined();
    expect(existsSync(shot)).toBe(false);
    await expect(removeRun(db, j, sent)).rejects.toThrow(/applying to this job twice/);
    await expect(removeRun(db, j, unconfirmed)).rejects.toThrow(/applying to this job twice/);
    await expect(removeRun(db, j, active)).rejects.toThrow(/in progress/);
    expect(canRemoveRun({ state: 'submitted' })).toBe(false);
    expect(canRemoveRun({ state: 'abandoned' })).toBe(true);
  });

  it('"Clear finished" leaves sent and active runs alone', async () => {
    const { db, job, run } = seed();
    const a = job('Atoms');
    const b = job('Dept');
    for (const s of ['failed', 'cancelled', 'abandoned', 'needs_input', 'ready_for_review'] as RunState[]) run(a, s);
    const sent = run(b, 'submitted');
    const unconfirmed = run(b, 'submit_unconfirmed');
    const active = run(a, 'taking_over', { active: 1 });
    expect(await clearFinishedRuns(db)).toBe(5);
    expect(db.select({ id: applyRuns.id }).from(applyRuns).all().map((r) => r.id).sort()).toEqual([sent, unconfirmed, active].sort());
  });

  it('the routes remove one run and clear the rest', async () => {
    const { db, job, run } = seed();
    const j = job('Atoms');
    const one = run(j, 'failed');
    run(j, 'abandoned');
    const sent = run(j, 'submitted');
    const app = await buildApp({ db, cfg: testConfig() });
    const headers = { host: '127.0.0.1:4317', [TOKEN_HEADER]: TEST_TOKEN };
    expect((await app.inject({ method: 'DELETE', url: `/api/jobs/${j}/application/runs/${one}`, headers })).statusCode).toBe(200);
    const refused = await app.inject({ method: 'DELETE', url: `/api/jobs/${j}/application/runs/${sent}`, headers });
    expect(refused.statusCode).toBe(409);
    const cleared = await app.inject({ method: 'POST', url: '/api/apply/runs/clear-finished', headers, payload: {} });
    expect(cleared.json()).toEqual({ removed: 1 });
    expect(db.select({ id: applyRuns.id }).from(applyRuns).all().map((r) => r.id)).toEqual([sent]);
  });
});
