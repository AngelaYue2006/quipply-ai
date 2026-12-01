import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { Badge, Button, Card } from '../../components/ui';
import { useToast } from '../../components/toast';
import { VERDICT_COLOR } from '../../format';
import type { QueueStatus, ReadyToFill } from '../../../../src/shared/queue';
import { QUEUE_KEY, useQueue } from '../../queue';

const READY_KEY = ['queue-ready'];

/** Unmark jobs (back to New) or mark them Interested again, through the job routes the board uses. */
function setStatus(ids: number[], userStatus: 'new' | 'interested') {
  if (ids.length === 1) return api(`/jobs/${ids[0]}`, { method: 'PATCH', body: { userStatus } });
  return api('/jobs/bulk-status', { body: { ids, userStatus, confirm: true } });
}

/**
 * The Ready to fill tray (brief 01): Interested Greenhouse and Lever jobs nothing has been queued for. Fills start
 * only from here (or a job's own Fill button), after a confirmation that shows the count and the daily cap.
 */
export function ReadyToFillSection({ onOpen }: { onOpen: (jobId: number) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const queue = useQueue();
  const q = useQuery({ queryKey: READY_KEY, queryFn: () => api<ReadyToFill>('/queue/ready') });
  // The header count changed (a swipe, a fill finished): read the list again.
  const count = queue.data?.counts.readyToFill;
  useEffect(() => {
    if (count !== undefined) void qc.invalidateQueries({ queryKey: READY_KEY });
  }, [count, qc]);

  const [ticked, setTicked] = useState<Set<number> | null>(null);
  const [confirming, setConfirming] = useState(false);
  const start = useMutation({
    mutationFn: (jobIds: number[]) => api<{ added: number; capped: boolean; status: QueueStatus; ready: ReadyToFill }>('/queue/confirm-fill', { body: { jobIds } }),
    onSuccess: (r) => {
      qc.setQueryData(QUEUE_KEY, r.status);
      qc.setQueryData(READY_KEY, r.ready);
      setTicked(null);
      setConfirming(false);
      toast(r.added ? `Queued ${r.added} application${r.added === 1 ? '' : 's'} to fill. They fill one at a time; you can leave this page.` : 'Nothing was queued: the list changed. Check it and try again.', r.added ? 'success' : 'info');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  // Remove: unmark Interested (back to New). The status change takes the job's pending items out of the queue.
  const refreshAll = () => {
    void qc.invalidateQueries({ queryKey: READY_KEY });
    void qc.invalidateQueries({ queryKey: QUEUE_KEY });
    void qc.invalidateQueries({ queryKey: ['apply-overview'] });
    void qc.invalidateQueries({ queryKey: ['jobs'] });
    void qc.invalidateQueries({ queryKey: ['job'] });
  };
  const [clearing, setClearing] = useState(false);
  const unmark = useMutation({
    mutationFn: (ids: number[]) => setStatus(ids, 'new'),
    onSuccess: (_r, ids) => {
      refreshAll();
      setTicked(null);
      setClearing(false);
      const what = ids.length === 1 ? (q.data?.jobs.find((j) => j.jobId === ids[0])?.company ?? 'Job') : `${ids.length} jobs`;
      toast(`${what} removed from Ready to fill (back to New).`, 'info', {
        action: {
          label: 'Undo',
          run: () => void setStatus(ids, 'interested').then(refreshAll, (e: Error) => toast(e.message, 'error')),
        },
      });
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const d = q.data;
  if (!d) return null;
  if (d.fillMode === 'off') {
    return (
      <Card title="Ready to fill">
        <p className="text-sm text-slate-400">Filling from the queue is off (Settings › Applying). Fill one job at a time from its panel.</p>
      </Card>
    );
  }
  const jobs = d.jobs;
  const picked = ticked ? jobs.filter((j) => ticked.has(j.jobId)) : jobs.slice(0, d.perClick);
  const pickedIds = new Set(picked.map((j) => j.jobId));
  const toggle = (id: number) => {
    const next = new Set(pickedIds);
    if (next.has(id)) next.delete(id);
    else if (next.size < d.perClick) next.add(id);
    setTicked(next);
  };
  const left = Math.max(0, d.dailyFillCap - d.fillsToday);
  const n = picked.length;

  return (
    <Card
      title={`Ready to fill${jobs.length ? ` (${jobs.length})` : ''}`}
      description={`Jobs you marked Interested wait here. Nothing is filled until you press Start filling; at most ${d.perClick} per click.`}
      actions={
        jobs.length > 0 && !confirming && !clearing ? (
          <>
            <Button size="sm" variant="ghost" onClick={() => setClearing(true)} title="Unmark every job here (back to New)">
              Clear tray
            </Button>
            <Button size="sm" variant="primary" disabled={n === 0} onClick={() => setConfirming(true)}>
              Start filling {n} application{n === 1 ? '' : 's'}
            </Button>
          </>
        ) : undefined
      }
    >
      {clearing && (
        <div className="mb-4 rounded-md border border-red-500/40 bg-red-500/5 p-3" role="region" aria-label="Confirm clearing the tray">
          <p className="text-sm font-medium text-red-100">Remove all {jobs.length} job{jobs.length === 1 ? '' : 's'} from Ready to fill?</p>
          <p className="mt-1 text-xs text-red-100/80">They go back to New on the board. Nothing is deleted, and you can undo it right after.</p>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setClearing(false)}>Keep them</Button>
            <Button size="sm" variant="danger" loading={unmark.isPending} onClick={() => unmark.mutate(jobs.map((j) => j.jobId))}>
              Clear {jobs.length}
            </Button>
          </div>
        </div>
      )}
      {confirming && (
        <div className="mb-4 rounded-md border border-amber-500/40 bg-amber-500/5 p-3" role="region" aria-label="Confirm filling">
          <p className="text-sm font-medium text-amber-100">
            Fill {n} application{n === 1 ? '' : 's'} in the background, one at a time{d.fillSpacingSeconds ? `, at least ${d.fillSpacingSeconds} s apart` : ''}.
          </p>
          <p className="mt-1 text-xs text-amber-100/80">
            {d.fillsToday} of {d.dailyFillCap} fills used today, {left} left.{n > left ? ` Only ${left} start today; the rest wait in the queue until tomorrow.` : ''} Submitting follows Settings › Applying.
          </p>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Not yet</Button>
            <Button size="sm" variant="primary" loading={start.isPending} onClick={() => start.mutate(picked.map((j) => j.jobId))}>
              Confirm: fill {n}
            </Button>
          </div>
        </div>
      )}
      {jobs.length === 0 ? (
        <p className="text-sm text-slate-400">Nothing ready. Greenhouse and Lever jobs you mark Interested (in Swipe, on the board or in a job's panel) wait here.</p>
      ) : (
        <ul className="-mx-6 -mb-5 divide-y divide-slate-800">
          {jobs.map((j) => {
            const on = pickedIds.has(j.jobId);
            return (
              <li key={j.jobId} className="flex items-center gap-3 px-6 py-2">
                <input type="checkbox" checked={on} disabled={!on && pickedIds.size >= d.perClick} onChange={() => toggle(j.jobId)} aria-label={`Fill ${j.company} · ${j.title}`} />
                <button type="button" className="min-w-0 flex-1 truncate py-1 text-left text-sm text-slate-200 hover:text-accent" onClick={() => onOpen(j.jobId)}>
                  {j.company} · {j.title}
                </button>
                {j.score !== null ? (
                  <span className="flex items-center gap-1.5 text-xs text-slate-300">
                    {j.score}
                    {j.verdict && <Badge color={VERDICT_COLOR[j.verdict as keyof typeof VERDICT_COLOR]} verdict={j.verdict}>{j.verdict}</Badge>}
                  </span>
                ) : (
                  <span className="text-[11px] text-slate-500">not scored</span>
                )}
                <Badge>{j.atsType}</Badge>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={unmark.isPending}
                  onClick={() => unmark.mutate([j.jobId])}
                  aria-label={`Remove ${j.company} · ${j.title} from Ready to fill`}
                  title="Unmark Interested (back to New)"
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {jobs.length > n && n > 0 && <p className="mt-6 text-[11px] text-slate-500">{jobs.length - n} more stay here for another click.</p>}
    </Card>
  );
}
