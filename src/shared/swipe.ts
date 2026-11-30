import type { JobRow, UserStatus } from './job';

/** Swipe right marks a job "interested", swipe left marks it "skipped". */
export type SwipeDecision = 'interested' | 'skipped';

export type DeckOptions = {
  /** Only jobs in this category ('' = all). */
  category?: string;
  /** Leave out jobs the code eligibility rules already rule out. */
  hideIneligible?: boolean;
};

/**
 * The swipe deck: open jobs you haven't decided on yet, best first.
 * Order: eligible before ineligible, then match score (unscored last), then newest posting.
 */
export function buildDeck(jobs: JobRow[], opts: DeckOptions = {}): JobRow[] {
  return jobs
    .filter((j) => j.active && j.userStatus === 'new')
    .filter((j) => !opts.category || j.category === opts.category)
    .filter((j) => !opts.hideIneligible || j.eligibility.blockers.length === 0)
    .sort((a, b) => {
      const blocked = Number(a.eligibility.blockers.length > 0) - Number(b.eligibility.blockers.length > 0);
      if (blocked) return blocked;
      const sa = a.match?.score ?? -1;
      const sb = b.match?.score ?? -1;
      if (sa !== sb) return sb - sa;
      return b.datePosted - a.datePosted;
    });
}

/** Job counts by status across the whole board (open jobs only). */
export function pipelineCounts(jobs: JobRow[]): Record<UserStatus, number> {
  const out: Record<UserStatus, number> = { new: 0, interested: 0, skipped: 0, applied: 0 };
  for (const j of jobs) if (j.active) out[j.userStatus]++;
  return out;
}
