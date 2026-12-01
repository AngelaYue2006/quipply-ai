import { Badge, cx } from '../../components/ui';
import type { JobDetail } from '../../../../src/shared/job';
import { CHECK_STATUSES, type CheckStatus, type EligibilityCheck } from '../../../../src/shared/match';

const ICON: Record<CheckStatus, { mark: string; color: string; title: string }> = {
  fail: { mark: '✗', color: 'text-red-300', title: 'Makes you ineligible' },
  unknown: { mark: '?', color: 'text-amber-200', title: 'Your profile doesn’t answer this' },
  warn: { mark: '!', color: 'text-amber-200', title: 'Worth checking; never blocks' },
  pass: { mark: '✓', color: 'text-emerald-300', title: 'You meet it' },
  pending: { mark: '…', color: 'text-slate-400', title: 'Judged when you score' },
  not_mentioned: { mark: '–', color: 'text-slate-500', title: 'Not in the posting' },
};

const PENDING_FIELD: EligibilityCheck = {
  rule: 'field_of_study',
  label: 'Field of study',
  status: 'pending',
  detail: 'Judged by the model when you score this job. It can lower the score but never makes you ineligible.',
  quote: null,
  source: 'model',
};

/**
 * Every eligibility rule and how it came out. Rule rows are computed live against your current profile;
 * model rows come from the last score.
 */
export function EligibilityChecklist({ job }: { job: JobDetail }) {
  const m = job.matchResult;
  const fromModel = m?.status === 'scored' && m.modelChecks ? m.modelChecks : [PENDING_FIELD];
  const rank = (c: EligibilityCheck) => CHECK_STATUSES.indexOf(c.status);
  const rows = [...job.eligibilityChecks, ...fromModel].filter((c) => c.status !== 'not_mentioned').sort((a, b) => rank(a) - rank(b));
  const notMentioned = [...job.eligibilityChecks, ...fromModel].filter((c) => c.status === 'not_mentioned').map((c) => c.label);
  // Rules you overrode ("Mark eligible anyway") stay listed, struck through; they don't count as blocking.
  const overridden = new Set((job.eligibility.overridden ?? []).map((b) => b.rule));
  const isOver = (c: EligibilityCheck) => c.status === 'fail' && c.source === 'rule' && overridden.has(c.rule);
  const count = (s: CheckStatus) => rows.filter((c) => c.status === s && !isOver(c)).length;
  const fails = count('fail');

  return (
    <section className={cx('rounded-lg border p-3', fails ? 'border-red-800 bg-red-950/40' : 'border-slate-800 bg-slate-950')}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h4 className={cx('text-sm font-semibold', fails ? 'text-red-200' : 'text-slate-200')}>
          {fails ? `Ineligible: ${fails} rule${fails === 1 ? '' : 's'} block${fails === 1 ? 's' : ''} you` : 'Eligibility'}
        </h4>
        <span className="text-xs text-slate-400">
          {[
            count('pass') && `${count('pass')} met`,
            count('unknown') && `${count('unknown')} need your answer`,
            count('warn') && `${count('warn')} to check`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>

      <ul className="space-y-2">
        {rows.map((c, i) => (
          <li key={`${c.rule}-${i}`} className="flex gap-2 text-sm">
            <span className={cx('w-4 shrink-0 text-center font-semibold', ICON[c.status].color)} title={ICON[c.status].title} aria-label={ICON[c.status].title}>
              {ICON[c.status].mark}
            </span>
            <div className="min-w-0">
              <p className="text-slate-200">
                <span className="font-medium">{c.label}</span>
                {c.source === 'model' && (
                  <Badge color="violet" className="ml-1.5 align-middle">
                    model
                  </Badge>
                )}
                {isOver(c) ? (
                  <span className="text-slate-400"> <s>{c.detail}</s> <Badge color="amber" className="ml-1 align-middle">you overrode this</Badge></span>
                ) : (
                  <span className="text-slate-300"> {c.detail}</span>
                )}
                {c.status === 'unknown' && c.source === 'rule' && (
                  <a href="#/profile" className="text-accent ml-1 text-xs hover:underline">
                    Update profile ↗
                  </a>
                )}
              </p>
              {c.quote && <p className="mt-0.5 border-l-2 border-slate-800 pl-2 text-xs text-slate-400">“{c.quote}”</p>}
            </div>
          </li>
        ))}
      </ul>

      {notMentioned.length > 0 && <p className="mt-2 text-xs text-slate-400">Not mentioned: {notMentioned.join(', ')}.</p>}
      <p className="mt-2 text-[11px] text-slate-500">
        {job.hasDescription ? 'Checked against the listing and description' : 'Checked against the listing only; fetch the description for the full check'}, using your current profile. Only ✗ rules make you ineligible; rows marked model only affect the score.
        {m?.stale && m.modelChecks && ' Model rows are from your last score.'}
      </p>
    </section>
  );
}
