import { cx } from './ui';

/**
 * Observe theme: a 0–100 match score as a number in a 4px ring whose fill equals the score (design system "Score").
 * Below 50 the ring is slate; ineligible shows "—". Classic keeps the number and badge, so callers render this only
 * under observe. The number is always shown, so the ring is never the only signal.
 */
export function ScoreRing({ score, size = 44, ineligible, stale, className }: { score: number | null; size?: number; ineligible?: boolean; stale?: boolean; className?: string }) {
  const r = 18;
  const c = 2 * Math.PI * r;
  const value = ineligible || score === null ? 0 : Math.max(0, Math.min(100, score));
  const label = ineligible ? 'Ineligible' : score === null ? 'No score' : `Match score ${score} of 100${stale ? ', profile changed since' : ''}`;
  return (
    <span
      className={cx('score-ring', value < 50 && 'is-low', ineligible && 'is-ineligible', stale && 'is-stale', className)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.34) }}
      role="img"
      aria-label={label}
      title={label}
    >
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <circle className="score-ring-track" cx="22" cy="22" r={r} />
        {value > 0 && <circle className="score-ring-fill" cx="22" cy="22" r={r} strokeDasharray={`${(value / 100) * c} ${c}`} />}
      </svg>
      <span className="score-ring-value" aria-hidden="true">{ineligible || score === null ? '—' : score}</span>
    </span>
  );
}
