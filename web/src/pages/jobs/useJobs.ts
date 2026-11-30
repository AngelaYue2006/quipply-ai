import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import type { JobDetail, JobRow, PullSummary } from '../../../../src/shared/job';
import type { AutoScoreOutcome } from '../../../../src/shared/match';

export type JobsResponse = { jobs: JobRow[]; lastPull: PullSummary | null };

/** After a job changes, update its row in every cached job list without refetching thousands of rows. */
export function useUpdateJobRow() {
  const qc = useQueryClient();
  return (detail: JobDetail) => {
    qc.setQueryData(['job', detail.id], detail);
    qc.setQueriesData<JobsResponse>({ queryKey: ['jobs'] }, (old) => {
      if (!old) return old;
      const { companyUrl: _c, dateUpdated: _d, description: _desc, matchResult: _m, eligibilityChecks: _e, details: _x, ...row } = detail;
      return { ...old, jobs: old.jobs.map((j) => (j.id === detail.id ? { ...j, ...row } : j)) };
    });
  };
}

/**
 * Call right after a job is marked Interested: the server fetches its description if missing and scores it
 * (queued, one at a time; skipped if turned off in Settings or already scored). Updates the cached row.
 */
export function useAutoScore() {
  const updateRow = useUpdateJobRow();
  return async (id: number): Promise<AutoScoreOutcome> => {
    const r = await api<{ outcome: AutoScoreOutcome; job: JobDetail | null }>(`/jobs/${id}/auto-score`, { method: 'POST' });
    if (r.job) updateRow(r.job);
    return r.outcome;
  };
}

/** A short label for the outcome, or null when there's nothing worth showing. */
export function autoScoreLabel(o: AutoScoreOutcome): string | null {
  if (o.status === 'scored') return null;
  if (o.status === 'error') return `Couldn't score: ${o.reason}`;
  return o.reason === 'Already scored.' ? null : o.reason;
}
