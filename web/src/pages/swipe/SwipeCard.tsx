import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { Badge, cx } from '../../components/ui';
import { Icon } from '../../components/Icon';
import { ScoreRing } from '../../components/ScoreRing';
import { useTheme } from '../../theme';
import { VERDICT_COLOR, companyInitials, shortDate } from '../../format';
import type { JobRow } from '../../../../src/shared/job';
import { RANK_BADGE, rankGroup, rankScore, rankWhy } from '../../../../src/shared/rank';

const stop = (e: ReactPointerEvent) => e.stopPropagation();

/** What the top card can do and know beyond the job row (all optional: cards behind the top one get none). */
export type CardExtras = {
  /** The job's queue state ("queued to score", "reading the description…"). */
  queueLabel?: string | null;
  /** Read this job's description now (no model). */
  onRead?: () => void;
  reading?: boolean;
  /** "Mark eligible anyway" (your decision). */
  onOverride?: () => void;
  overriding?: boolean;
  scoresOnSwipe?: boolean;
  /** Older servers send no card data: the page fetched the job instead. */
  legacy?: { salary: string | null; requirements: string[]; hasText: boolean } | null;
};

export function TierBadge({ job }: { job: JobRow }) {
  const g = rankGroup(job);
  return <span className="tier-badge" data-tier={g} title={rankWhy(job)}>{RANK_BADGE[g]}</span>;
}

function Chip({ name, have, kind }: { name: string; have: boolean; kind: 'required' | 'preferred' | 'mentioned' | 'missing' }) {
  return (
    <li className={cx('skill-chip', `is-${kind}`, have && 'is-have')} aria-label={have ? `${name}, you have this` : name}>
      {have && <span className="skill-dot" aria-hidden="true" />}
      {name}
    </li>
  );
}

/**
 * The stack or keyword chips. With an AI score: the posting's required then preferred skills, a dot on the ones
 * you have. Without one: the keyword match's matched terms (dot) then the missing ones.
 */
export function SkillChips({ job, aiScored }: { job: JobRow; aiScored: boolean }) {
  const s = job.card?.skills;
  const kw = job.keyword;
  if (aiScored && s) {
    const have = new Set(s.have.map((h) => h.toLowerCase()));
    const has = (n: string) => have.has(n.toLowerCase());
    const shown = s.required.length + s.preferred.length + s.mentioned.length;
    return (
      <div className="oc-skills">
        <p className="eyebrow">STACK <span className="oc-skills-count">{s.haveCount} of {s.total} you have{s.basis === 'match' ? ' · from the match checklist' : ' · from the description'}</span></p>
        <ul className="skill-chips" aria-label="Skills the posting asks for">
          {s.required.map((n) => <Chip key={`r-${n}`} name={n} have={has(n)} kind="required" />)}
          {s.preferred.map((n) => <Chip key={`p-${n}`} name={n} have={has(n)} kind="preferred" />)}
          {s.mentioned.map((n) => <Chip key={`m-${n}`} name={n} have={has(n)} kind="mentioned" />)}
          {s.total > shown && <li className="skill-chip is-more">+{s.total - shown}</li>}
        </ul>
      </div>
    );
  }
  if (kw && kw.matched.length + kw.missing.length > 0) {
    return (
      <div className="oc-skills">
        <p className="eyebrow">KEYWORDS <span className="oc-skills-count">{kw.matched.length ? `${kw.matched.length} in your resume` : 'none in your resume'}{kw.missing.length ? ` · ${kw.missing.length}${kw.missing.length >= 8 ? '+' : ''} missing` : ''}</span></p>
        <ul className="skill-chips" aria-label="Posting keywords">
          {kw.matched.map((n) => <Chip key={`h-${n}`} name={n} have kind="required" />)}
          {kw.missing.map((n) => <Chip key={`x-${n}`} name={n} have={false} kind="missing" />)}
        </ul>
      </div>
    );
  }
  return null;
}

function Requirements({ items, max = 3 }: { items: string[]; max?: number }) {
  if (!items.length) return null;
  return (
    <div className="oc-reqs">
      <p className="eyebrow">KEY REQUIREMENTS</p>
      <ul className="swipe-reqs">{items.slice(0, max).map((r, i) => <li key={i}>{r}</li>)}</ul>
    </div>
  );
}

/** Pay, stack and requirements from the list payload; or, with no description yet, its state and a Read button. */
function Details({ job, x, aiScored }: { job: JobRow; x: CardExtras; aiScored: boolean }) {
  const legacy = x.legacy;
  const hasText = job.hasDescription || Boolean(legacy?.hasText);
  if (!hasText) {
    return (
      <div className="swipe-details oc-nodesc">
        <p className="text-slate-300">Description not fetched yet{x.queueLabel ? ` · ${x.queueLabel}` : ''}.</p>
        {job.descriptionError && <p className="text-slate-500">Last try: {job.descriptionError.replace(/^\w+: /, '').slice(0, 120)}</p>}
        {x.onRead && !x.queueLabel && (
          <button type="button" className="swipe-mini-btn" onPointerDown={stop} onClick={x.onRead} disabled={x.reading}>
            {x.reading ? 'Reading…' : job.descriptionError ? 'Try again' : 'Read it now'}
          </button>
        )}
      </div>
    );
  }
  const reqs = job.card?.requirements ?? legacy?.requirements ?? [];
  return (
    <div className="swipe-details">
      <SkillChips job={job} aiScored={aiScored} />
      <Requirements items={reqs} />
      {!reqs.length && !job.card?.skills && !job.keyword && <p className="text-slate-500">No requirements section found in the description.</p>}
    </div>
  );
}

/** The score area: the AI fit ring as the main signal when there is one (keyword % small), else the keyword match. */
function Signal({ job, x }: { job: JobRow; x: CardExtras }) {
  const m = job.match;
  const s = rankScore(job);
  const kw = job.keyword;
  const salary = job.card?.salary ?? x.legacy?.salary ?? null;
  return (
    <div className="oc-score">
      {s !== null ? (
        <>
          <ScoreRing score={s} size={48} stale={m?.stale} />
          <div className="min-w-0">
            <p className="oc-score-line"><TierBadge job={job} />{m?.verdict && <span className="sr-only">verdict {m.verdict}</span>}</p>
            <p className="oc-score-note">AI fit score{m?.stale ? ' · profile changed, rescore' : ''}{kw ? ` · Keyword match ${kw.pct}%` : ''}</p>
          </div>
        </>
      ) : (
        <div className="min-w-0">
          <p className="oc-score-line">
            {kw ? <strong className="oc-kw" title="Your resume and skills against the posting's terms, by code. Not the AI fit score.">Keyword match {kw.pct}%</strong> : <strong className="oc-kw is-none">No keyword match yet</strong>}
            <TierBadge job={job} />
          </p>
          <p className="oc-score-note">{x.queueLabel && /scor/.test(x.queueLabel) ? `AI score: ${x.queueLabel}` : x.scoresOnSwipe === false ? 'Not AI-scored yet' : 'Not AI-scored yet · scored as you get close'}</p>
        </div>
      )}
      {salary && <span className="oc-chip is-salary">{salary}</span>}
    </div>
  );
}

function Eligibility({ job, x, max }: { job: JobRow; x: CardExtras; max: number }) {
  const blockers = job.eligibility.blockers;
  const over = job.eligibility.overridden ?? [];
  if (blockers.length) {
    return (
      <div className="oc-eligibility">
        <ul>{blockers.slice(0, max).map((b, i) => <li key={i} className="is-blocked">✕ {b.detail}</li>)}</ul>
        {x.onOverride && (
          <button type="button" className="swipe-mini-btn" onPointerDown={stop} onClick={x.onOverride} disabled={x.overriding} title="Your decision: scoring and filling may go ahead; it ranks near the bottom. Your profile answers don't change.">
            Mark eligible anyway
          </button>
        )}
      </div>
    );
  }
  if (over.length) return <div className="oc-eligibility"><p className="is-override">Eligible by your override · <s>{over[0]!.detail}</s></p></div>;
  return <div className="oc-eligibility"><p className="is-clear">✓ No eligibility blockers{job.eligibility.unknown ? ` · ${job.eligibility.unknown} unknown` : ''}</p></div>;
}

type Props = { job: JobRow; style?: CSSProperties; className?: string; stamp?: number; extras?: CardExtras };

function Stamps({ stamp }: { stamp?: number }) {
  if (stamp === undefined) return null;
  return (
    <>
      <span className="swipe-stamp like" style={{ opacity: Math.max(0, Math.min(1, stamp)) }}>Interested</span>
      <span className="swipe-stamp nope" style={{ opacity: Math.max(0, Math.min(1, -stamp)) }}>Skip</span>
    </>
  );
}

function Title({ job, className }: { job: JobRow; className: string }): ReactNode {
  return (
    <h2 className={className}>
      <a href={job.url} target="_blank" rel="noopener noreferrer" draggable={false} onPointerDown={stop} className="oc-title-link">{job.title}</a>
    </h2>
  );
}

/**
 * Observe (design system "Swipe card"): initials and serif company, linked title, meta row, score ring and tier badge
 * (or the keyword match), salary chip, skill chips, up to 3 requirement bullets, Open posting. Everything comes from
 * the list payload; only the top card gets the extras.
 */
function ObserveCard({ job, style, className, stamp, extras }: Props) {
  const x = extras ?? {};
  const meta = [job.locations.slice(0, 2).join(' · ') + (job.locations.length > 2 ? ` +${job.locations.length - 2}` : ''), job.terms.join(', '), `Posted ${shortDate(job.datePosted)}`].filter(Boolean);
  const top = Boolean(extras);
  return (
    <article className={cx('swipe-card is-observe', className)} style={style} aria-label={`${job.title} at ${job.company}`} data-tier={rankGroup(job)}>
      <Stamps stamp={stamp} />
      <div className="oc-head">
        <span className="company-avatar swipe-avatar" aria-hidden="true">{companyInitials(job.company)}</span>
        <p className="oc-company">{job.company}</p>
        {job.isNew && <span className="oc-new">New</span>}
      </div>
      <Title job={job} className="oc-title" />
      <p className="oc-meta">{meta.join(' · ')}{job.category ? ` · ${job.category}` : ''}</p>
      <Signal job={job} x={x} />
      <Eligibility job={job} x={x} max={1} />
      {top && <Details job={job} x={x} aiScored={rankScore(job) !== null} />}
      <a href={job.url} target="_blank" rel="noopener noreferrer" draggable={false} className="swipe-link" onPointerDown={stop}>
        Open posting <Icon name="external" size={14} />
      </a>
    </article>
  );
}

function ClassicCard({ job, style, className, stamp, extras }: Props) {
  const x = extras ?? {};
  const m = job.match;
  const s = rankScore(job);
  const locations = job.locations.slice(0, 3);
  const salary = job.card?.salary ?? x.legacy?.salary ?? null;
  return (
    <article className={cx('swipe-card', className)} style={style} aria-label={`${job.title} at ${job.company}`} data-tier={rankGroup(job)}>
      <Stamps stamp={stamp} />
      <div className="flex items-center gap-3">
        <span className="company-avatar swipe-avatar" aria-hidden="true">{companyInitials(job.company)}</span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-slate-100">{job.company}</p>
          <p className="text-xs text-slate-400">Posted {shortDate(job.datePosted)}{job.isNew && <span className="new-dot"> · NEW</span>}</p>
        </div>
      </div>
      <Title job={job} className="mt-4 text-[20px] leading-snug font-semibold tracking-tight text-slate-100" />
      <div className="mt-3 flex flex-wrap gap-1.5">
        {locations.map((l) => <Badge key={l}>{l}</Badge>)}
        {job.locations.length > locations.length && <Badge>+{job.locations.length - locations.length} more</Badge>}
        {job.terms.map((t) => <Badge key={t} color="indigo">{t}</Badge>)}
        {salary && <Badge color="green">{salary}</Badge>}
      </div>
      <div className="swipe-score">
        {s !== null ? (
          <>
            <strong>{s}</strong>
            <div>
              {m?.verdict && <Badge color={VERDICT_COLOR[m.verdict]} verdict={m.verdict}>{m.verdict}</Badge>} <TierBadge job={job} />
              <p className="mt-1 text-[11px] text-slate-400">AI fit score{m?.stale ? ' · profile changed since' : ''}{job.keyword ? ` · keyword match ${job.keyword.pct}%` : ''}</p>
            </div>
          </>
        ) : (
          <div>
            <p className="text-xs text-slate-200">{job.keyword ? <strong>Keyword match {job.keyword.pct}%</strong> : 'No keyword match yet'} <TierBadge job={job} /></p>
            <p className="mt-1 text-[11px] text-slate-400">Not AI-scored yet{x.queueLabel ? ` · ${x.queueLabel}` : ''}</p>
          </div>
        )}
      </div>
      <div className="mt-3 text-xs"><Eligibility job={job} x={x} max={2} /></div>
      {extras && <Details job={job} x={x} aiScored={s !== null} />}
      <a href={job.url} target="_blank" rel="noopener noreferrer" draggable={false} className="swipe-link" onPointerDown={stop}>
        Open posting <Icon name="external" size={14} />
      </a>
    </article>
  );
}

export function SwipeCard(props: Props) {
  const theme = useTheme();
  return theme === 'observe' ? <ObserveCard {...props} /> : <ClassicCard {...props} />;
}
