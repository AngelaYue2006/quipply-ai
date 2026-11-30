import { eq } from 'drizzle-orm';
import type { AppConfig } from '../config';
import type { Db } from '../db/client';
import { jobDescriptions, jobMatches, jobs } from '../db/schema';
import type { RenderPage } from '../browser/render';
import { fetchAndStoreDescription } from '../jobs/describe';
import type { Fetcher } from '../jobs/describe/fetchers';
import type { LlmClient } from '../llm/client';
import { getProfile } from '../profile/service';
import type { AutoScoreOutcome } from '../shared/match';
import { activeMatcher, isStale, scoreJob } from './service';

export type AutoScoreDeps = { db: Db; cfg: AppConfig; llm: () => LlmClient; fetchImpl: Fetcher; render: RenderPage | null };

// One job at a time, in the order they were marked, so a fast run of swipes queues up instead of
// sending many model calls at once. Each run starts from the user's click; nothing re-runs on its own.
let queue: Promise<unknown> = Promise.resolve();

/** Marked Interested: fetch the description if there isn't one, then score, unless a current score exists. */
export function autoScore(deps: AutoScoreDeps, jobId: number): Promise<AutoScoreOutcome> {
  const run = queue.then(() => autoScoreNow(deps, jobId));
  queue = run.catch(() => undefined);
  return run;
}

async function autoScoreNow({ db, cfg, llm, fetchImpl, render }: AutoScoreDeps, jobId: number): Promise<AutoScoreOutcome> {
  if (!cfg.autoScoreInterested) return { status: 'skipped', reason: 'Scoring on Interested is turned off in Settings.' };
  const job = db.select({ userStatus: jobs.userStatus }).from(jobs).where(eq(jobs.id, jobId)).get();
  if (!job) return { status: 'error', reason: 'Job not found.' };
  // Checked when its turn comes, so an undo while it waited cancels it.
  if (job.userStatus !== 'interested') return { status: 'skipped', reason: 'No longer marked Interested.' };

  const matcher = activeMatcher(db, cfg, llm());
  const existing = db.select().from(jobMatches).where(eq(jobMatches.jobId, jobId)).get();
  if (existing?.status === 'scored' && !isStale(existing, getProfile(db).version, matcher.version)) {
    return { status: 'skipped', reason: 'Already scored.' };
  }

  let descriptionError: string | null = null;
  const desc = db.select({ text: jobDescriptions.text }).from(jobDescriptions).where(eq(jobDescriptions.jobId, jobId)).get();
  if (!desc?.text) {
    const got = await fetchAndStoreDescription(db, jobId, fetchImpl, render);
    if (!got.ok) descriptionError = got.message;
  }

  const result = await scoreJob(db, matcher, jobId);
  if (result.status !== 'scored') {
    // The matcher won't score without a description, so the fetch failure is the reason worth showing.
    return { status: 'error', reason: descriptionError ? `no description (${descriptionError})` : (result.warnings[0] ?? 'Scoring failed.') };
  }
  return { status: 'scored', score: result.score, descriptionError };
}
