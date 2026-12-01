import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { Badge, Button, Card } from '../../components/ui';
import { useToast } from '../../components/toast';
import { timeAgo } from '../../format';
import { PENDING_WORK, type QueueStatus, type WorkItemView, type WorkState } from '../../../../src/shared/queue';
import { QUEUE_KEY, useQueue } from '../../queue';

const STATE_COLOR: Record<WorkState, 'gray' | 'blue' | 'amber' | 'green' | 'red'> = {
  queued: 'gray',
  running: 'blue',
  paused: 'amber',
  done: 'green',
  skipped: 'gray',
  failed: 'red',
  cancelled: 'gray',
};

function ItemRow({ item, onOpen }: { item: WorkItemView; onOpen: (jobId: number) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const cancel = useMutation({
    mutationFn: () => api<QueueStatus>(`/queue/items/${item.id}/cancel`, { body: {} }),
    onSuccess: (s) => qc.setQueryData(QUEUE_KEY, s),
    onError: (e) => toast((e as Error).message, 'error'),
  });
  return (
    <li className="flex flex-wrap items-center gap-2 px-6 py-2">
      <Badge color={item.kind === 'score' ? 'blue' : item.kind === 'describe' ? 'gray' : 'amber'}>{item.kind === 'describe' ? 'read' : item.kind}</Badge>
      <button type="button" className="min-w-0 basis-full truncate py-1 text-left text-sm text-slate-200 hover:text-accent sm:basis-0 sm:flex-1" onClick={() => onOpen(item.jobId)}>
        {item.company} · {item.title}
      </button>
      {item.detail && <span className="max-w-full truncate text-xs text-slate-400 sm:max-w-[45%]" title={item.detail}>{item.detail}</span>}
      <Badge color={STATE_COLOR[item.state]}>{item.state}</Badge>
      {!PENDING_WORK.includes(item.state) && item.finishedAt && <span className="text-[11px] text-slate-500">{timeAgo(item.finishedAt)}</span>}
      {(item.state === 'queued' || item.state === 'paused' || (item.state === 'running' && item.kind === 'fill')) && (
        <Button size="sm" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate()} aria-label={`Cancel ${item.kind} for ${item.company}`}>
          Cancel
        </Button>
      )}
    </li>
  );
}

/**
 * The server's work queue: jobs being scored and applications being filled. It keeps going when you leave the page;
 * after a restart it waits for Resume. Every button here is the only way work is added.
 */
export function QueueSection({ onOpen }: { onOpen: (jobId: number) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQueue();
  const [showDone, setShowDone] = useState(false);
  const act = useMutation({
    mutationFn: (path: string) => api<QueueStatus | { added: number; status: QueueStatus }>(path, { body: {} }),
    onSuccess: (r) => {
      const status = 'status' in r ? r.status : r;
      qc.setQueryData(QUEUE_KEY, status);
      if ('added' in r) toast(r.added ? `Added ${r.added} to the queue.` : 'Nothing new to add.', 'info');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const s = q.data;
  if (!s) return null;
  const pending = s.items.filter((i) => PENDING_WORK.includes(i.state));
  const finished = s.items.filter((i) => !PENDING_WORK.includes(i.state));
  const c = s.counts;
  return (
    <Card
      title="Queue"
      description={`Scoring ${c.scoreQueued + c.scoreRunning} · filling ${c.fillQueued + c.fillRunning} · ${c.waitingForYou} of ${s.cap} filled forms waiting for you · ${c.fillsToday} of ${s.dailyFillCap} fills today. Runs on this computer, ${s.concurrency} at a time; it keeps going if you leave this page.`}
      actions={
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="ghost" loading={act.isPending && act.variables === '/queue/score-eligible'} onClick={() => act.mutate('/queue/score-eligible')} title="Queue every eligible job that has no current score">
            Score eligible
          </Button>
          {c.paused > 0 ? (
            <Button size="sm" variant="primary" onClick={() => act.mutate('/queue/resume')}>Resume queue</Button>
          ) : (
            pending.some((i) => i.state === 'queued') && <Button size="sm" variant="ghost" onClick={() => act.mutate('/queue/pause')}>Pause</Button>
          )}
          {finished.length > 0 && <Button size="sm" variant="ghost" onClick={() => act.mutate('/queue/clear-finished')}>Clear finished</Button>}
        </div>
      }
    >
      {s.fillBlocked && <p className="mb-3 text-xs text-amber-200">{s.fillBlocked}</p>}
      {c.paused > 0 && <p className="mb-3 text-xs text-amber-200">{c.paused} item(s) are paused. Nothing resumes by itself; press Resume queue.</p>}
      {pending.length === 0 ? (
        <p className="text-sm text-slate-400">Nothing queued. Marking a job Interested (on the board or in Swipe) or pulling new jobs adds scoring; fills are added from Ready to fill.</p>
      ) : (
        <ul className="-mx-6 divide-y divide-slate-800">
          {pending.map((i) => <ItemRow key={i.id} item={i} onOpen={onOpen} />)}
        </ul>
      )}
      {finished.length > 0 && (
        <div className="mt-3">
          <button type="button" className="py-1 text-[11px] text-slate-400 underline decoration-slate-600 underline-offset-2 hover:text-accent" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            {showDone ? 'Hide' : 'Show'} {finished.length} finished
          </button>
          {showDone && (
            <ul className="-mx-6 mt-1 divide-y divide-slate-800">
              {finished.map((i) => <ItemRow key={i.id} item={i} onOpen={onOpen} />)}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}
