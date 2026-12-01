import { useMutation } from '@tanstack/react-query';
import { api } from '../../api';
import { Button } from '../../components/ui';
import { useToast } from '../../components/toast';
import type { JobDetail } from '../../../../src/shared/job';
import { rankScore, rankWhy } from '../../../../src/shared/rank';
import { SkillChips, TierBadge } from '../swipe/SwipeCard';
import { useUpdateJobRow } from './useJobs';

/**
 * The job panel's placement line (tier and why), the stack or keyword chips from the list data, and
 * "Mark eligible anyway" for a job a rule blocks. The override is your decision only: it lets scoring and filling go
 * ahead and ranks the job near the bottom. The blockers stay listed, and your profile answers don't change.
 */
export function OverrideAndStack({ job }: { job: JobDetail }) {
  const toast = useToast();
  const updateRow = useUpdateJobRow();
  const set = useMutation({
    mutationFn: (on: boolean) => api<JobDetail>(`/jobs/${job.id}/eligibility-override`, { body: { on } }),
    onSuccess: (d, on) => {
      updateRow(d);
      toast(on ? 'Marked eligible anyway. It ranks near the bottom, in the Overridden filter.' : 'Override removed.', 'success');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const blocked = job.eligibility.blockers.length > 0;
  const over = job.eligibility.overridden ?? [];
  return (
    <section className="space-y-2" aria-label="Placement and stack">
      <p className="flex flex-wrap items-center gap-2 text-xs text-slate-400"><TierBadge job={job} /> {rankWhy(job)}</p>
      <SkillChips job={job} aiScored={rankScore(job) !== null} />
      {(blocked || job.eligibilityOverride) && (
        <div className="rounded-md border border-slate-800 p-3 text-xs">
          {job.eligibilityOverride && over.length > 0 && <p className="text-amber-200">You marked this eligible anyway. Overridden: {over.map((b) => b.detail).join('; ')}</p>}
          {job.eligibilityOverride && blocked && <p className="text-red-200">New blocker since you overrode: {job.eligibility.blockers.map((b) => b.detail).join('; ')}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            {blocked && (
              <Button size="sm" loading={set.isPending && set.variables === true} onClick={() => set.mutate(true)} title="Your decision: scoring and filling may go ahead; it ranks near the bottom.">
                Mark eligible anyway
              </Button>
            )}
            {job.eligibilityOverride && (
              <Button size="sm" variant="ghost" loading={set.isPending && set.variables === false} onClick={() => set.mutate(false)}>
                Remove override
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
