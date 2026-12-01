import { useQueue } from '../queue';
import { cx } from './ui';

/**
 * One line on every page: what the server's work queue is doing ("Reading 120 of 516 · Scoring 3 of 5 · 2 waiting
 * for you"). `compact` is the phone pill in the top bar (the header is hidden there).
 */
export function QueueIndicator({ compact = false }: { compact?: boolean }) {
  const q = useQueue();
  const s = q.data;
  if (!s) return null;
  const c = s.counts;
  const parts: string[] = [];
  const rd = s.describeBatch;
  const sc = s.scoreBatch;
  if (rd) parts.push(compact ? `Reading ${rd.done}/${rd.total}` : `Reading descriptions ${rd.done} of ${rd.total}`);
  if (sc) parts.push(compact ? `Scoring ${sc.done}/${sc.total}` : `Scoring ${sc.done} of ${sc.total}`);
  else if (c.scoreQueued + c.scoreRunning) parts.push(`Scoring ${c.scoreRunning} of ${c.scoreQueued + c.scoreRunning}`);
  if (c.fillRunning || c.fillQueued) parts.push(c.fillRunning ? `Filling ${c.fillRunning}${c.fillQueued ? ` (+${c.fillQueued} queued)` : ''}` : `${c.fillQueued} to fill`);
  if (c.waitingForYou) parts.push(compact ? `${c.waitingForYou} waiting` : `${c.waitingForYou} waiting for you`);
  if (c.paused) parts.push(`${c.paused} paused`);
  if (c.readyToFill && !compact) parts.push(`${c.readyToFill} ready to fill`);
  if (!parts.length) return null;
  const busy = c.scoreRunning || c.fillRunning || (c.describeRunning ?? 0);
  return (
    <a href="#/applying" className={cx('queue-indicator', compact && 'is-compact')} title={s.fillBlocked ?? 'Open the Applying page to see the queue'} aria-live="polite" aria-label={`Queue: ${parts.join(', ')}`}>
      <span className={busy ? 'queue-dot is-busy' : 'queue-dot'} aria-hidden="true" />
      {(compact ? parts.slice(0, 2) : parts).join(' · ')}
    </a>
  );
}
