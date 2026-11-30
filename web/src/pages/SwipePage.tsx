import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { Badge, Button, EmptyState, Select, cx } from '../components/ui';
import { Icon } from '../components/Icon';
import { useToast } from '../components/toast';
import { VERDICT_COLOR, shortDate } from '../format';
import type { JobDetail, JobRow, UserStatus } from '../../../src/shared/job';
import { buildDeck, pipelineCounts, type SwipeDecision } from '../../../src/shared/swipe';
import { autoScoreLabel, useAutoScore, useUpdateJobRow, type JobsResponse } from './jobs/useJobs';

/** How far (px) a card must be dragged, or how fast it must be flicked, to count as a swipe. */
const SWIPE_DISTANCE = 110;
const FLICK_SPEED = 0.6; // px per ms
const STACK = 3;

type Decided = { id: number; decision: SwipeDecision; index: number };
type Exiting = { job: JobRow; dir: 1 | -1; x: number; y: number };

const initials = (company: string) =>
  company
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');

type CardDetails = { detail: JobDetail | undefined; fetching: boolean; onFetch: () => void };

/** Pay and key requirements, read from the description by code. Only the top card gets this. */
function DetailsBlock({ detail, fetching, onFetch }: CardDetails) {
  const stop = (e: ReactPointerEvent) => e.stopPropagation();
  if (!detail) return <p className="swipe-details text-slate-500">Loading details…</p>;
  const d = detail.description;
  if (!d?.text) {
    return (
      <div className="swipe-details">
        <p className="text-slate-400">
          {fetching ? 'Getting the description…' : d?.error ? `Couldn't get the description: ${d.error.replace(/^\w+: /, '')}` : 'No description yet, so no pay or requirements.'}
        </p>
        {!fetching && (
          <button type="button" className="swipe-mini-btn" onPointerDown={stop} onClick={onFetch}>{d?.error ? 'Try again' : 'Get details'}</button>
        )}
      </div>
    );
  }
  const { requirements } = detail.details;
  return (
    <div className="swipe-details">
      <p className="eyebrow">KEY REQUIREMENTS</p>
      {requirements.length ? (
        <ul className="swipe-reqs">{requirements.map((r, i) => <li key={i}>{r}</li>)}</ul>
      ) : (
        <p className="text-slate-500">No requirements section found in the description.</p>
      )}
    </div>
  );
}

function SwipeCard({ job, style, className, stamp, details }: { job: JobRow; style?: CSSProperties; className?: string; stamp?: number; details?: CardDetails }) {
  const m = job.match;
  const blockers = job.eligibility.blockers;
  const locations = job.locations.slice(0, 3);
  return (
    <article className={cx('swipe-card', className)} style={style} aria-label={`${job.title} at ${job.company}`}>
      {stamp !== undefined && (
        <>
          <span className="swipe-stamp like" style={{ opacity: Math.max(0, Math.min(1, stamp)) }}>Interested</span>
          <span className="swipe-stamp nope" style={{ opacity: Math.max(0, Math.min(1, -stamp)) }}>Skip</span>
        </>
      )}
      <div className="flex items-center gap-3">
        <span className="company-avatar swipe-avatar">{initials(job.company) || '?'}</span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-slate-100">{job.company}</p>
          <p className="text-xs text-slate-400">Posted {shortDate(job.datePosted)}{job.isNew && <span className="new-dot"> · NEW</span>}</p>
        </div>
      </div>

      <h2 className="mt-5 text-[22px] leading-snug font-semibold tracking-tight text-slate-100">{job.title}</h2>

      <div className="mt-4 flex flex-wrap gap-1.5">
        {locations.map((l) => <Badge key={l}>{l}</Badge>)}
        {job.locations.length > locations.length && <Badge>+{job.locations.length - locations.length} more</Badge>}
        {job.terms.map((t) => <Badge key={t} color="indigo">{t}</Badge>)}
        {job.category && <Badge color="violet">{job.category}</Badge>}
        {details?.detail?.details.salary && <Badge color="green">{details.detail.details.salary}</Badge>}
      </div>

      <div className="swipe-score">
        {m?.score != null ? (
          <>
            <strong>{m.score}</strong>
            <div>
              {m.verdict && <Badge color={VERDICT_COLOR[m.verdict]}>{m.verdict}</Badge>}
              <p className="mt-1 text-[11px] text-slate-400">match score{m.stale ? ' · profile changed since' : ''}</p>
            </div>
          </>
        ) : (
          <p className="text-xs text-slate-400">Not scored yet. Swipe right to score it.</p>
        )}
      </div>

      <div className="mt-4 text-xs">
        {blockers.length ? (
          <ul className="space-y-1 text-red-200">
            {blockers.slice(0, 3).map((b, i) => <li key={i}>✕ {b.detail}</li>)}
          </ul>
        ) : (
          <p className="text-teal-200">✓ No eligibility blockers found{job.eligibility.unknown ? ` · ${job.eligibility.unknown} unknown` : ''}</p>
        )}
        {job.sponsorship && <p className="mt-1 text-slate-400">Sponsorship: {job.sponsorship}</p>}
      </div>

      {details && <DetailsBlock {...details} />}

      <div className="flex-1" />
      {/* A padded button-sized link: clicking anywhere on it opens the posting, and it can't start a drag. */}
      <a href={job.url} target="_blank" rel="noopener noreferrer" draggable={false} className="swipe-link" onPointerDown={(e) => e.stopPropagation()}>
        Open posting <Icon name="external" size={14} />
      </a>
    </article>
  );
}

function ProgressSidebar({ total, done, liked, skipped, pipeline, practice, scoring }: {
  total: number;
  done: number;
  liked: JobRow[];
  skipped: number;
  pipeline: Record<UserStatus, number>;
  practice: boolean;
  scoring: Record<number, string>;
}) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  const all = Object.values(pipeline).reduce((a, b) => a + b, 0) || 1;
  const rows: [UserStatus, string, string][] = [
    ['new', 'To review', '#8790aa'],
    ['interested', 'Interested', '#9be0c6'],
    ['applied', 'Applied', '#b4a0ff'],
    ['skipped', 'Skipped', '#e58f8f'],
  ];
  return (
    <aside className="swipe-progress" aria-label="Progress">
      <section>
        <h3 className="eyebrow">THIS DECK</h3>
        <p className="text-sm text-slate-200"><strong className="text-2xl font-semibold text-slate-100 tabular-nums">{done}</strong> of {total} reviewed</p>
        <div className="progress-track mt-3" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Deck progress">
          <div style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <div className="stat-tile"><strong className="text-teal-200">{liked.length}</strong><span>interested</span></div>
          <div className="stat-tile"><strong className="text-red-200">{skipped}</strong><span>skipped</span></div>
        </div>
        {practice && <p className="mt-3 text-[11px] text-amber-200">Practice mode: swipes aren't saved.</p>}
      </section>

      <section>
        <h3 className="eyebrow">YOUR PIPELINE</h3>
        <ul className="space-y-2.5">
          {rows.map(([s, label, color]) => (
            <li key={s}>
              <div className="flex justify-between text-xs"><span className="text-slate-300">{label}</span><span className="text-slate-400 tabular-nums">{pipeline[s]}</span></div>
              <div className="progress-track thin mt-1"><div style={{ width: `${(pipeline[s] / all) * 100}%`, background: color }} /></div>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[11px] text-slate-500">Open jobs on your board.</p>
      </section>

      <section className="min-h-0">
        <h3 className="eyebrow">LIKED THIS SESSION</h3>
        {liked.length === 0 ? (
          <p className="text-xs text-slate-500">Swipe right on a job and it shows up here.</p>
        ) : (
          <ul className="space-y-2">
            {liked.slice(0, 8).map((j) => (
              <li key={j.id} className="min-w-0">
                <a href={j.url} target="_blank" rel="noopener noreferrer" className="block truncate text-xs font-medium text-slate-200 hover:text-accent">{j.title}</a>
                <p className="truncate text-[11px] text-slate-400">
                  {j.company}
                  {j.match?.score != null ? <span className="text-teal-200"> · {j.match.score}</span> : scoring[j.id] ? <span className="text-slate-500"> · {scoring[j.id]}</span> : null}
                </p>
              </li>
            ))}
            {liked.length > 8 && <li className="text-[11px] text-slate-500">+{liked.length - 8} more on the board's Interested tab</li>}
          </ul>
        )}
      </section>

      <section className="text-[11px] leading-6 text-slate-400">
        <h3 className="eyebrow">SHORTCUTS</h3>
        <p><kbd>←</kbd> skip · <kbd>→</kbd> interested · <kbd>Z</kbd> undo</p>
      </section>
    </aside>
  );
}

export function SwipePage() {
  const toast = useToast();
  const updateRow = useUpdateJobRow();
  const jobsQ = useQuery({ queryKey: ['jobs', false], queryFn: () => api<JobsResponse>('/jobs?includeClosed=0') });
  const jobs = jobsQ.data?.jobs;
  const byId = useMemo(() => new Map((jobs ?? []).map((j) => [j.id, j])), [jobs]);

  const [category, setCategory] = useState('');
  const [hideIneligible, setHideIneligible] = useState(false);
  const [practice, setPractice] = useState(false);
  const [deckKey, setDeckKey] = useState(0);

  // The deck is a snapshot: it's built when the jobs load or the filters change, so cards don't reshuffle mid-swipe.
  const [deck, setDeck] = useState<number[] | null>(null);
  const [pos, setPos] = useState(0);
  const [history, setHistory] = useState<Decided[]>([]);
  const [liked, setLiked] = useState<number[]>([]);
  const [skipped, setSkipped] = useState(0);
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const loaded = Boolean(jobs);
  useEffect(() => {
    if (!jobsRef.current) return;
    setDeck(buildDeck(jobsRef.current, { category, hideIneligible }).map((j) => j.id));
    setPos(0);
    setHistory([]);
  }, [loaded, category, hideIneligible, deckKey]);

  const categories = useMemo(() => [...new Set((jobs ?? []).filter((j) => j.active && j.userStatus === 'new').map((j) => j.category))].filter(Boolean).sort(), [jobs]);

  // Per-job note for the "liked" list while a right swipe is being scored (or why it wasn't).
  const [scoring, setScoring] = useState<Record<number, string>>({});
  const autoScore = useAutoScore();
  const note = (id: number, text: string | null) =>
    setScoring((s) => {
      const next = { ...s };
      if (text) next[id] = text;
      else delete next[id];
      return next;
    });
  const save = useMutation({
    mutationFn: ({ id, status }: { id: number; status: UserStatus }) => api<JobDetail>(`/jobs/${id}`, { method: 'PATCH', body: { userStatus: status } }),
    onSuccess: (detail, { status }) => {
      updateRow(detail);
      if (status !== 'interested') return;
      note(detail.id, 'scoring…');
      autoScore(detail.id).then(
        (o) => note(detail.id, autoScoreLabel(o)),
        (e) => note(detail.id, `not scored: ${(e as Error).message}`),
      );
    },
    onError: (e) => toast(`Couldn't save that swipe: ${(e as Error).message}`, 'error'),
  });

  const [autoDetails, setAutoDetails] = useState(() => {
    try {
      return localStorage.getItem('swipe.autoDetails') === '1';
    } catch {
      return false;
    }
  });
  const toggleAutoDetails = (on: boolean) => {
    setAutoDetails(on);
    try {
      localStorage.setItem('swipe.autoDetails', on ? '1' : '0');
    } catch {
      // private window: the choice just isn't remembered
    }
  };
  const currentId = deck && pos < deck.length ? deck[pos]! : null;
  const detailQ = useQuery({
    queryKey: ['job', currentId],
    queryFn: () => api<JobDetail>(`/jobs/${currentId}`),
    enabled: currentId !== null,
  });
  const fetchDetails = useMutation({
    mutationFn: (id: number) => api<{ job: JobDetail | null }>(`/jobs/${id}/description/fetch`, { body: {} }),
    onSuccess: (r) => r.job && updateRow(r.job),
    onError: (e) => toast(`Couldn't get details: ${(e as Error).message}`, 'error'),
  });
  // With "Fetch details for each card" on, the card on top gets its description once (never retried automatically).
  const tried = useRef(new Set<number>());
  useEffect(() => {
    const d = detailQ.data;
    if (!autoDetails || !d || d.id !== currentId || d.description || tried.current.has(d.id)) return;
    tried.current.add(d.id);
    fetchDetails.mutate(d.id);
  }, [autoDetails, detailQ.data, currentId, fetchDetails]);

  const [drag, setDrag] = useState({ x: 0, y: 0, dragging: false });
  const start = useRef<{ x: number; y: number; t: number } | null>(null);
  const [exiting, setExiting] = useState<Exiting | null>(null);

  const current = deck && pos < deck.length ? byId.get(deck[pos]!) : undefined;

  const decide = useCallback(
    (decision: SwipeDecision, from = { x: 0, y: 0 }) => {
      if (!deck || pos >= deck.length) return;
      const job = byId.get(deck[pos]!);
      if (!job) return;
      setExiting({ job, dir: decision === 'interested' ? 1 : -1, x: from.x, y: from.y });
      setHistory((h) => [...h, { id: job.id, decision, index: pos }]);
      setPos((p) => p + 1);
      setDrag({ x: 0, y: 0, dragging: false });
      if (decision === 'interested') setLiked((l) => [job.id, ...l]);
      else setSkipped((n) => n + 1);
      if (!practice) save.mutate({ id: job.id, status: decision });
    },
    [deck, pos, byId, practice, save],
  );

  const undo = useCallback(() => {
    const last = history[history.length - 1];
    if (!last) return;
    setHistory((h) => h.slice(0, -1));
    setPos(last.index);
    setExiting(null);
    if (last.decision === 'interested') setLiked((l) => l.filter((id) => id !== last.id));
    else setSkipped((n) => Math.max(0, n - 1));
    if (!practice) save.mutate({ id: last.id, status: 'new' });
  }, [history, practice, save]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, select, textarea, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowRight') decide('interested');
      else if (e.key === 'ArrowLeft') decide('skipped');
      else if (e.key === 'z' || e.key === 'Z' || e.key === 'Backspace') undo();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [decide, undo]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, y: e.clientY, t: performance.now() };
    setDrag({ x: 0, y: 0, dragging: true });
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    setDrag({ x: e.clientX - start.current.x, y: e.clientY - start.current.y, dragging: true });
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    const dx = e.clientX - start.current.x;
    const dy = e.clientY - start.current.y;
    const speed = Math.abs(dx) / Math.max(1, performance.now() - start.current.t);
    start.current = null;
    if (Math.abs(dx) > SWIPE_DISTANCE || (speed > FLICK_SPEED && Math.abs(dx) > 40)) decide(dx > 0 ? 'interested' : 'skipped', { x: dx, y: dy });
    else setDrag({ x: 0, y: 0, dragging: false });
  };

  const total = deck?.length ?? 0;
  const pipeline = useMemo(() => pipelineCounts(jobs ?? []), [jobs]);
  const likedJobs = liked.map((id) => byId.get(id)).filter((j): j is JobRow => Boolean(j));
  const behind = deck ? deck.slice(pos + 1, pos + STACK).map((id) => byId.get(id)).filter((j): j is JobRow => Boolean(j)) : [];

  return (
    <div className="swipe-page">
      <div className="swipe-main">
        <div className="page-heading">
          <div>
            <div className="eyebrow">QUICK REVIEW</div>
            <h1>Swipe through new jobs</h1>
            <p className="page-description">Right for interested, left to skip. Best matches come first, and every swipe updates the job board.</p>
          </div>
        </div>

        <div className="swipe-controls">
          <label className="filter-field">
            <span>Category</span>
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">All categories</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={hideIneligible} onChange={(e) => setHideIneligible(e.target.checked)} /> Hide jobs I'm not eligible for</label>
          <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={practice} onChange={(e) => setPractice(e.target.checked)} /> Practice (don't save swipes)</label>
          <label className="flex items-center gap-2 text-xs text-slate-300" title="Fetches each card's description from the job site when it reaches the top, for pay and requirements"><input type="checkbox" checked={autoDetails} onChange={(e) => toggleAutoDetails(e.target.checked)} /> Fetch details for each card</label>
          <div className="flex-1" />
          <Button size="sm" variant="ghost" onClick={() => setDeckKey((k) => k + 1)}><Icon name="refresh" size={14} /> New deck</Button>
        </div>

        {jobsQ.isLoading && <p className="text-sm text-slate-400">Loading jobs…</p>}
        {jobsQ.isError && <p className="text-sm text-red-300">{(jobsQ.error as Error).message}</p>}

        {deck && (
          <div className="swipe-stage">
            <div className="swipe-stack">
              {!current && !exiting && (
                <EmptyState title={total ? 'You reached the end of this deck' : 'No new jobs to review'}>
                  {total ? 'Every card here has a decision. Find your picks on the job board\'s Interested tab.' : <>Pull the latest jobs from the <a className="text-accent underline" href="#/jobs">job board</a>, or change the filters above.</>}
                </EmptyState>
              )}
              {[...behind].reverse().map((j, i, arr) => {
                const depth = arr.length - i;
                return <SwipeCard key={j.id} job={j} className="is-behind" style={{ transform: `translateY(${depth * 18}px) scale(${1 - depth * 0.04})`, filter: `brightness(${1 - depth * 0.2})` }} />;
              })}
              {current && (
                <div
                  className={cx('swipe-drag', drag.dragging && 'is-dragging')}
                  style={{ transform: `translate(${drag.x}px, ${drag.y * 0.3}px) rotate(${drag.x / 18}deg)` }}
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  onPointerCancel={() => { start.current = null; setDrag({ x: 0, y: 0, dragging: false }); }}
                >
                  <SwipeCard
                    key={current.id}
                    job={current}
                    stamp={drag.x / SWIPE_DISTANCE}
                    details={{
                      detail: detailQ.data?.id === current.id ? detailQ.data : undefined,
                      fetching: fetchDetails.isPending && fetchDetails.variables === current.id,
                      onFetch: () => fetchDetails.mutate(current.id),
                    }}
                  />
                </div>
              )}
              {exiting && (
                <div
                  key={`exit-${exiting.job.id}`}
                  className="swipe-exit"
                  style={{ '--from-x': `${exiting.x}px`, '--from-y': `${exiting.y * 0.3}px`, '--from-r': `${exiting.x / 18}deg`, '--dir': exiting.dir } as CSSProperties}
                  onAnimationEnd={() => setExiting(null)}
                >
                  <SwipeCard job={exiting.job} stamp={exiting.dir * 1.2} />
                </div>
              )}
            </div>

            <div className="swipe-actions">
              <button type="button" className="swipe-btn nope" aria-label="Skip" disabled={!current} onClick={() => decide('skipped')}><Icon name="close" size={26} /></button>
              <button type="button" className="swipe-btn undo" aria-label="Undo last swipe" disabled={!history.length} onClick={undo}><Icon name="undo" size={18} /></button>
              <button type="button" className="swipe-btn like" aria-label="Interested" disabled={!current} onClick={() => decide('interested')}><Icon name="heart" size={26} /></button>
            </div>
          </div>
        )}
      </div>

      <ProgressSidebar total={total} done={Math.min(pos, total)} liked={likedJobs} skipped={skipped} pipeline={pipeline} practice={practice} scoring={scoring} />
    </div>
  );
}
