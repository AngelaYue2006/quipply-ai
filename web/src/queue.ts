import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { PENDING_WORK, type QueueStatus, type WorkItemView } from '../../src/shared/queue';

export const QUEUE_KEY = ['queue'];

const pendingCount = (s: QueueStatus | undefined) => (s ? s.items.filter((i) => PENDING_WORK.includes(i.state) && i.state !== 'paused').length : 0);

/**
 * The server's work queue. It's read from this computer's own API, every 2 s only while items are queued or
 * running (never a job site). When scores or fills finish, the job lists and the Applying page refresh.
 */
export function useQueue() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: QUEUE_KEY,
    queryFn: () => api<QueueStatus>('/queue'),
    refetchInterval: (query) => (pendingCount(query.state.data) > 0 ? 2000 : false),
  });
  const seen = useRef<{ scored: number; described: number; filled: number } | null>(null);
  const counts = q.data?.counts;
  useEffect(() => {
    if (!counts) return;
    const prev = seen.current;
    seen.current = { scored: counts.scoredDone, described: counts.describedDone ?? 0, filled: counts.fillDone };
    if (!prev) return;
    // A score or a description landed: the lists reload (new scores and keyword matches re-rank unseen cards).
    if (counts.scoredDone !== prev.scored || (counts.describedDone ?? 0) !== prev.described) void qc.invalidateQueries({ queryKey: ['jobs'] });
    if (counts.fillDone !== prev.filled) {
      void qc.invalidateQueries({ queryKey: ['apply-overview'] });
      void qc.invalidateQueries({ queryKey: ['application-run'] });
    }
  }, [counts, qc]);
  return q;
}

/** Call after something that adds to the queue (marking Interested, a pull), so the indicator wakes up. */
export function useQueueRefresh() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: QUEUE_KEY });
}

/** The latest item per job, for per-card labels. */
export function latestByJob(items: WorkItemView[] | undefined): Map<number, WorkItemView[]> {
  const m = new Map<number, WorkItemView[]>();
  for (const i of items ?? []) m.set(i.jobId, [...(m.get(i.jobId) ?? []), i]);
  return m;
}

/** A short label for a job's queue state ("scoring", "queued to fill", "filled: ready for review"), or null. */
export function queueLabel(list: WorkItemView[] | undefined): string | null {
  if (!list?.length) return null;
  const pick = (kind: 'score' | 'fill' | 'describe') => list.find((i) => i.kind === kind);
  const fill = pick('fill');
  const score = pick('score');
  const read = pick('describe');
  const VERB = { score: ['scoring…', 'queued to score'], fill: ['filling…', 'queued to fill'], describe: ['reading the description…', 'queued to read'] } as const;
  const describe = (i: WorkItemView) =>
    i.state === 'running' ? VERB[i.kind][0] : i.state === 'queued' ? VERB[i.kind][1] : i.state === 'paused' ? 'paused' : i.detail;
  if (fill && fill.state !== 'cancelled') return describe(fill);
  if (score && score.state !== 'cancelled') return describe(score);
  if (read && read.state !== 'cancelled') return describe(read);
  return null;
}
