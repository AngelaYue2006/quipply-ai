import { useMemo } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { Button, cx } from './ui';
import { useToast } from './toast';
import { QUEUE_KEY, useQueue } from '../queue';
import { PENDING_WORK, type QueueBatch, type QueueStatus } from '../../../src/shared/queue';
import type { JobRow } from '../../../src/shared/job';
import { needsScore } from '../../../src/shared/rank';

/** Open, undecided-or-interested, eligible (or overridden) jobs with no description and no failed fetch. */
export function needsDescription(j: JobRow): boolean {
  return j.active && j.userStatus !== 'skipped' && j.userStatus !== 'applied' && !j.eligibility.blockers.length && !j.hasDescription && !j.descriptionError;
}

function BatchRow({ label, b }: { label: string; b: QueueBatch }) {
  const pct = b.total ? Math.round((b.done / b.total) * 100) : 0;
  const extra = [b.ineligible && `${b.ineligible} ineligible after reading`, b.failed && `${b.failed} couldn't fetch`].filter(Boolean).join(' · ');
  return (
    <div className="scoring-batch">
      <p className="text-xs text-slate-200">
        <strong className="tabular-nums">{label} {b.done} of {b.total}</strong>
        {extra && <span className="text-slate-400"> · {extra}</span>}
      </p>
      <div className="progress-track thin" role="progressbar" aria-label={`${label} progress`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/**
 * Swipe and the board: what's being read and scored ("Reading descriptions 120 of 516", "AI scoring 3 of 5"), and the
 * two buttons that start work on the backlog. Reading descriptions is free (no model) and feeds the keyword match;
 * AI-scoring every eligible job is one model call each. Nothing here starts on its own.
 */
export function ScoringBar({ jobs, className }: { jobs: JobRow[]; className?: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQueue();
  const s = q.data;
  const pendingBy = useMemo(() => {
    const out = { describe: new Set<number>(), score: new Set<number>() };
    for (const i of s?.items ?? []) if (PENDING_WORK.includes(i.state) && (i.kind === 'describe' || i.kind === 'score')) out[i.kind].add(i.jobId);
    return out;
  }, [s]);
  const undescribed = useMemo(() => jobs.filter((j) => needsDescription(j) && !pendingBy.describe.has(j.id) && !pendingBy.score.has(j.id)).length, [jobs, pendingBy]);
  const unscored = useMemo(() => jobs.filter((j) => needsScore(j) && !pendingBy.score.has(j.id)).length, [jobs, pendingBy]);

  const act = useMutation({
    mutationFn: (path: string) => api<{ added?: number; status: QueueStatus } | QueueStatus>(path, { body: {} }),
    onSuccess: (r, path) => {
      const status = 'status' in r ? r.status : r;
      qc.setQueryData(QUEUE_KEY, status);
      if ('added' in r && path.endsWith('eligible')) toast(r.added ? `Added ${r.added} to the queue.` : 'Nothing new to add.', 'info');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  if (!s) return null;
  const paused = s.counts.paused;
  const rd = s.describeBatch;
  const sc = s.scoreBatch;
  if (!rd && !sc && !paused && !undescribed && !unscored) return null;
  return (
    <section className={cx('scoring-bar', className)} aria-label="Scoring progress" role="status">
      <div className="scoring-batches">
        {rd && <BatchRow label="Reading descriptions" b={rd} />}
        {sc && <BatchRow label="AI scoring" b={sc} />}
        {!rd && !sc && (
          <p className="text-xs text-slate-300">
            {undescribed ? <><strong className="tabular-nums">{undescribed}</strong> eligible job{undescribed === 1 ? '' : 's'} without a description (no keyword match yet)</> : <><strong className="tabular-nums">{unscored}</strong> eligible job{unscored === 1 ? '' : 's'} without an AI score</>}
            {paused ? ` · ${paused} paused` : ''}
          </p>
        )}
      </div>
      <div className="scoring-actions">
        {paused > 0 && <Button size="sm" variant="secondary" loading={act.isPending && act.variables === '/queue/resume'} onClick={() => act.mutate('/queue/resume')}>Resume</Button>}
        {undescribed > 0 && (
          <Button size="sm" variant="secondary" loading={act.isPending && act.variables === '/queue/describe-eligible'} onClick={() => act.mutate('/queue/describe-eligible')} title="Fetch each description (no model, one request at a time per site) for its keyword match">
            Read {undescribed} description{undescribed === 1 ? '' : 's'}
          </Button>
        )}
        {unscored > 0 && (
          <Button size="sm" variant="ghost" loading={act.isPending && act.variables === '/queue/score-eligible'} onClick={() => act.mutate('/queue/score-eligible')} title="One model call per job: the AI fit score for every eligible job without a current one">
            AI-score {unscored} eligible
          </Button>
        )}
        {(rd || sc) && !paused && <Button size="sm" variant="ghost" loading={act.isPending && act.variables === '/queue/pause'} onClick={() => act.mutate('/queue/pause')}>Pause</Button>}
      </div>
    </section>
  );
}
