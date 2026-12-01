import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { Button, EmptyState, Select, cx } from '../components/ui';
import { PageTitle } from '../components/PageTitle';
import { Icon } from '../components/Icon';
import { useToast } from '../components/toast';
import { ScoringBar } from '../components/ScoringBar';
import type { JobDetail, JobRow, UserStatus } from '../../../src/shared/job';
import { afterSwipe, afterUndo, deckSignature, deckView, pipelineCounts, type DeckEligibility, type DeckSort, type SwipeDecision } from '../../../src/shared/swipe';
import { useUpdateJobRow, type JobsResponse } from './jobs/useJobs';
import { latestByJob, queueLabel, useQueue, useQueueRefresh } from '../queue';
import { makeSwipeGate } from './swipe-gate';
import { useTheme } from '../theme';
import { SwipeCard } from './swipe/SwipeCard';
import { replaceSwipeHash, swipeHashId, useDeckState, useSwipeFilters } from './swipe-store';

/** How far (px) a card must be dragged, or how fast it must be flicked, to count as a swipe. */
const SWIPE_DISTANCE = 110;
const FLICK_SPEED = 0.6; // px per ms
const STACK = 3;
/** The look-ahead sends the deck from the top card on; the server picks the first 5 that need an AI score. */
const LOOKAHEAD_WINDOW = 20;

type FillModeSetting = 'confirm' | 'immediate' | 'off';
type Exiting = { job: JobRow; dir: 1 | -1; x: number; y: number };
type SwipeSettings = { autoScoreInterested: boolean; fillMode: FillModeSetting; scoreAhead?: boolean };

function ProgressSidebar({ jobs, total, done, liked, skipped, pipeline, practice, labels, readyToFill, fillMode }: {
  jobs: JobRow[];
  readyToFill: number;
  fillMode: FillModeSetting;
  total: number;
  done: number;
  liked: JobRow[];
  skipped: number;
  pipeline: Record<UserStatus, number>;
  practice: boolean;
  labels: Record<number, string>;
}) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  const all = Object.values(pipeline).reduce((a, b) => a + b, 0) || 1;
  const rows: [UserStatus, string, string][] = [
    ['new', 'To review', 'var(--c-text-3)'],
    ['interested', 'Interested', 'var(--c-success)'],
    ['applied', 'Applied', 'var(--c-accent)'],
    ['skipped', 'Skipped', 'var(--c-danger-2)'],
  ];
  return (
    <aside className="swipe-progress" aria-label="Progress">
      <ScoringBar jobs={jobs} className="is-sidebar" />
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
        {fillMode !== 'off' && readyToFill > 0 && (
          <div className="ready-row">
            <span className="ready-dot" aria-hidden="true" />
            <span className="text-xs text-slate-300"><strong className="tabular-nums text-slate-100">{readyToFill}</strong> ready to fill</span>
            <a href="#/applying" className="pill-link">Review {readyToFill} ready to fill →</a>
          </div>
        )}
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
        <h3 className="eyebrow">LIKED IN THIS DECK</h3>
        {liked.length === 0 ? (
          <p className="text-xs text-slate-500">Swipe right on a job and it shows up here.</p>
        ) : (
          <ul className="space-y-2">
            {liked.slice(0, 8).map((j) => (
              <li key={j.id} className="min-w-0">
                <a href={`#/jobs/${j.id}`} className="block truncate py-1 text-xs font-medium text-slate-200 hover:text-accent">{j.title}</a>
                <p className="truncate text-[11px] text-slate-400">
                  {j.company}
                  {j.match?.score != null ? <span className="text-teal-200"> · {j.match.score}</span> : labels[j.id] ? <span className="text-slate-500"> · {labels[j.id]}</span> : null}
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
        <p>{fillMode === 'immediate' ? 'Swipe right to score it and queue its application.' : fillMode === 'off' ? 'Swipe right to score it.' : 'Swipe right to score it. Fills start when you confirm.'}</p>
      </section>
    </aside>
  );
}

export function SwipePage() {
  const toast = useToast();
  const qc = useQueryClient();
  const updateRow = useUpdateJobRow();
  const jobsQ = useQuery({ queryKey: ['jobs', false], queryFn: () => api<JobsResponse>('/jobs?includeClosed=0') });
  const jobs = jobsQ.data?.jobs;
  const settingsQ = useQuery({ queryKey: ['settings'], queryFn: () => api<{ settings: SwipeSettings }>('/settings') });
  const scoresOnSwipe = settingsQ.data?.settings.autoScoreInterested ?? true;
  const scoreAhead = settingsQ.data?.settings.scoreAhead ?? false;
  const fillMode = settingsQ.data?.settings.fillMode ?? 'confirm';
  const byId = useMemo(() => new Map((jobs ?? []).map((j) => [j.id, j])), [jobs]);

  // The deck's place lives outside this component (swipe-store), so leaving the page, a list reload or a page
  // reload never restarts it. Each filter choice (and practice) is its own deck.
  const [filters, setFilters] = useSwipeFilters();
  const { category, eligibility, sort, practice } = filters;
  const signature = deckSignature(filters);
  const [deck, setDeck] = useDeckState(signature);
  const opts = useMemo(() => ({ category, eligibility, sort }), [category, eligibility, sort]);
  const view = useMemo(() => deckView(jobs ?? [], opts, deck), [jobs, opts, deck]);
  const current = jobs ? view.current : null;

  // A reload with #/swipe/<id> lands on that card even when storage is blocked.
  const hashId = useRef(swipeHashId());
  useEffect(() => {
    if (hashId.current !== null && deck.current === null) setDeck((s) => ({ ...s, current: hashId.current }));
    hashId.current = null;
  }, [deck.current, setDeck]);
  // Pin the card on top: a score landing re-ranks what's below it, never the card you're looking at.
  useEffect(() => {
    if (!jobs) return;
    const id = view.current?.id ?? null;
    if (id !== null && deck.current !== id) setDeck((s) => ({ ...s, current: id }));
    replaceSwipeHash(id);
  }, [jobs, view.current, deck.current, setDeck]);

  const categories = useMemo(() => [...new Set((jobs ?? []).filter((j) => j.active && j.userStatus === 'new').map((j) => j.category))].filter(Boolean).sort(), [jobs]);

  // Each job's state in the server's queue ("queued to score", "scoring…", "filled: ready for your review").
  const queueQ = useQueue();
  const refreshQueue = useQueueRefresh();
  const byJob = useMemo(() => latestByJob(queueQ.data?.items), [queueQ.data]);
  const readyToFill = queueQ.data?.counts.readyToFill ?? 0;
  const labels = useMemo(() => {
    const out: Record<number, string> = {};
    for (const [jobId, list] of byJob) {
      const label = queueLabel(list);
      if (label) out[jobId] = label;
    }
    return out;
  }, [byJob]);

  // The look-ahead: reaching a card asks the server to AI-score the next 5 that need it (your action, not a timer).
  const sentAhead = useRef('');
  useEffect(() => {
    if (!scoreAhead || !current) return;
    const ids = [current, ...view.upcoming].slice(0, LOOKAHEAD_WINDOW).map((j) => j.id);
    const key = ids.join(',');
    if (key === sentAhead.current) return;
    sentAhead.current = key;
    api<{ queued: number[] }>('/queue/lookahead', { body: { jobIds: ids } })
      .then((r) => r.queued?.length && refreshQueue())
      .catch(() => undefined); // an older server has no look-ahead; the deck works without it
  }, [scoreAhead, current, view.upcoming, refreshQueue]);

  // Swipes are saved one after another per job, so an Undo can never overtake the swipe it undoes.
  const chains = useRef(new Map<number, Promise<unknown>>());
  const save = useCallback(
    (id: number, status: UserStatus) => {
      const prev = chains.current.get(id) ?? Promise.resolve();
      const next = prev.catch(() => undefined).then(() => api<JobDetail>(`/jobs/${id}`, { method: 'PATCH', body: { userStatus: status } }));
      chains.current.set(id, next);
      next
        .then(
          (detail) => {
            updateRow(detail);
            // The server scored (or, on undo, stopped) its work; show it.
            refreshQueue();
          },
          (e: unknown) => toast(`Couldn't save that swipe: ${(e as Error).message}`, 'error'),
        )
        .finally(() => {
          if (chains.current.get(id) === next) chains.current.delete(id);
        });
    },
    [updateRow, refreshQueue, toast],
  );

  // Key protection: repeats ignored, 350 ms between key swipes, and a 3 s pause after 5 Interested in 10 s.
  const gate = useRef(makeSwipeGate());
  // 'burst': 5 Interested in 10 s (keys pause 3 s). 'held': a held or hammered key is being ignored.
  const [slowDown, setSlowDown] = useState<{ kind: 'burst' | 'held'; at: number } | null>(null);
  useEffect(() => {
    if (!slowDown) return;
    // UI only: hides the banner after the 3 s key pause. It sends no request.
    const t = setTimeout(() => setSlowDown(null), 3000);
    return () => clearTimeout(t);
  }, [slowDown]);
  const [lastLiked, setLastLiked] = useState<string | null>(null);
  useEffect(() => {
    if (!lastLiked) return;
    // UI only: the note over the card fades after 4 s (the sidebar keeps the Ready to fill link). No request.
    const t = setTimeout(() => setLastLiked(null), 4000);
    return () => clearTimeout(t);
  }, [lastLiked, deck.seen.length]);

  // Older servers send no card data: then (only then) the top card's details are fetched.
  const legacy = Boolean(current && current.card === undefined);
  const detailQ = useQuery({ queryKey: ['job', current?.id], queryFn: () => api<JobDetail>(`/jobs/${current!.id}`), enabled: legacy });
  const legacyDetails = legacy && detailQ.data?.id === current?.id ? { salary: detailQ.data!.details.salary, requirements: detailQ.data!.details.requirements, hasText: Boolean(detailQ.data!.description?.text) } : null;

  const read = useMutation({
    mutationFn: (id: number) => api('/queue/enqueue', { body: { kind: 'describe', jobIds: [id] } }),
    onSuccess: () => refreshQueue(),
    onError: (e) => toast(`Couldn't queue it: ${(e as Error).message}`, 'error'),
  });
  const override = useMutation({
    mutationFn: (id: number) => api<JobDetail>(`/jobs/${id}/eligibility-override`, { body: { on: true } }),
    onSuccess: (d) => {
      updateRow(d);
      toast('Marked eligible anyway. It stays on top now and ranks near the bottom of new decks.', 'success');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const [drag, setDrag] = useState({ x: 0, y: 0, dragging: false });
  const start = useRef<{ x: number; y: number; t: number } | null>(null);
  const [exiting, setExiting] = useState<Exiting | null>(null);

  const decide = useCallback(
    (decision: SwipeDecision, from = { x: 0, y: 0 }, fromKey = false) => {
      const job = current;
      if (!job) return;
      const at = Date.now();
      if (gate.current.record(decision, at, fromKey)) setSlowDown({ kind: 'burst', at });
      setLastLiked(decision === 'interested' ? job.company : null);
      setExiting({ job, dir: decision === 'interested' ? 1 : -1, x: from.x, y: from.y });
      setDeck((s) => afterSwipe(s, view, decision));
      setDrag({ x: 0, y: 0, dragging: false });
      if (!practice) save(job.id, decision);
    },
    [current, view, practice, save, setDeck],
  );

  const undo = useCallback(() => {
    const { state, undone } = afterUndo(deck);
    if (!undone) return;
    // Show it as undecided at once, so it's back on top before the server answers.
    if (!practice) qc.setQueriesData<JobsResponse>({ queryKey: ['jobs'] }, (old) => (old ? { ...old, jobs: old.jobs.map((j) => (j.id === undone.id ? { ...j, userStatus: 'new' } : j)) } : old));
    setDeck(state);
    setExiting(null);
    setLastLiked(null);
    if (!practice) save(undone.id, 'new');
  }, [deck, practice, save, setDeck, qc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      if ((t instanceof Element && t.closest('input, select, textarea, [contenteditable]')) || e.metaKey || e.ctrlKey || e.altKey) return;
      const isUndo = e.key === 'z' || e.key === 'Z' || e.key === 'Backspace';
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && !isUndo) return;
      e.preventDefault();
      const now = Date.now();
      // Undo is never held back (only a held key's repeats are ignored): it is how you stop a swipe.
      if (isUndo) {
        if (gate.current.checkUndo(e) === 'ok') undo();
        return;
      }
      // A held key, a key inside 350 ms of the last one, or the pause after a burst: dropped, not queued.
      if (gate.current.checkKey(e, now) !== 'ok') {
        if (gate.current.heldTooLong(now)) setSlowDown((s) => (s?.kind === 'burst' ? s : { kind: 'held', at: now }));
        return;
      }
      decide(e.key === 'ArrowRight' ? 'interested' : 'skipped', undefined, true);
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

  const theme = useTheme();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const pipeline = useMemo(() => pipelineCounts(jobs ?? []), [jobs]);
  const liked = useMemo(() => [...deck.seen].reverse().filter((s) => s.decision === 'interested').map((s) => byId.get(s.id)).filter((j): j is JobRow => Boolean(j)), [deck.seen, byId]);
  const skipped = deck.seen.filter((s) => s.decision === 'skipped').length;
  const behind = view.upcoming.slice(0, STACK - 1);
  const filterCount = [category, eligibility !== 'all', sort !== 'recommended', practice].filter(Boolean).length;

  return (
    <div className="swipe-page">
      <div className="swipe-main">
        <div className="page-heading">
          <div>
            <div className="eyebrow">QUICK REVIEW</div>
            <PageTitle em="new jobs">Swipe through new jobs</PageTitle>
            <p className="page-description">Right for interested, left to skip. Best matches come first: AI-scored tiers, then keyword match. Your place is kept.</p>
          </div>
          <div className="swipe-heading-actions">
            <button type="button" className="swipe-filters-toggle" aria-expanded={filtersOpen} aria-controls="swipe-controls" onClick={() => setFiltersOpen((o) => !o)}>
              <Icon name="filter" size={14} /> Filters{filterCount ? ` · ${filterCount}` : ''}
            </button>
            <Button size="sm" variant="ghost" onClick={() => setDeck({ current: null, seen: [] })}><Icon name="refresh" size={14} /> New deck</Button>
          </div>
        </div>

        <div id="swipe-controls" className={cx('swipe-controls', filtersOpen && 'is-open')}>
          <label className="filter-field">
            <span>Category</span>
            <Select value={category} onChange={(e) => setFilters({ category: e.target.value })}>
              <option value="">All categories</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </label>
          <label className="filter-field">
            <span>Show</span>
            <Select value={eligibility} onChange={(e) => setFilters({ eligibility: e.target.value as DeckEligibility })}>
              <option value="all" title="Ineligible jobs come last">All jobs</option>
              <option value="eligible">Eligible only</option>
              <option value="overridden">Overridden</option>
            </Select>
          </label>
          <label className="filter-field">
            <span>Order</span>
            <Select value={sort} onChange={(e) => setFilters({ sort: e.target.value as DeckSort })}>
              <option value="recommended">Recommended</option>
              <option value="newest">Newest first</option>
            </Select>
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={practice} onChange={(e) => setFilters({ practice: e.target.checked })} /> Practice (don't save swipes)</label>
        </div>

        {jobsQ.isLoading && <p className="text-sm text-slate-400">Loading jobs…</p>}
        {jobsQ.isError && <p className="text-sm text-red-300">{(jobsQ.error as Error).message}</p>}

        {jobs && (
          <div className="swipe-stage">
            <div className="swipe-stack">
              {!current && !exiting && (
                <EmptyState title={view.total ? 'You reached the end of this deck' : 'No new jobs to review'}>
                  {view.total ? 'Every card here has a decision. Find your picks on the job board\'s Interested tab.' : <>Pull the latest jobs from the <a className="text-accent underline" href="#/jobs">job board</a>, or change the filters above.</>}
                </EmptyState>
              )}
              {[...behind].reverse().map((j, i, arr) => {
                const depth = arr.length - i;
                return <SwipeCard key={j.id} job={j} className="is-behind" style={{ transform: `translateY(${depth * 12}px) scale(${1 - depth * 0.04})`, filter: `brightness(${1 - depth * 0.25})` }} />;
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
                    extras={{
                      queueLabel: labels[current.id] ?? null,
                      scoresOnSwipe,
                      onRead: () => read.mutate(current.id),
                      reading: read.isPending && read.variables === current.id,
                      onOverride: () => override.mutate(current.id),
                      overriding: override.isPending,
                      legacy: legacy ? legacyDetails ?? { salary: null, requirements: [], hasText: false } : null,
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
              {/* Notices sit over the top of the card, so a short window never pushes them below the fold. */}
              <div className="swipe-notices">
                {slowDown && (
                  <p className="swipe-slow-down" role="status">
                    {slowDown.kind === 'burst' ? "Slow down: that's 5 in 10 seconds. Arrow keys pause for 3 seconds." : 'Slow down: holding a key does nothing. Press it once per job.'}
                  </p>
                )}
                {!practice && lastLiked && fillMode !== 'off' && (
                  <p className="swipe-note" role="status">
                    Marked Interested.{' '}
                    {fillMode === 'confirm' ? <a href="#/applying" className="inline-block py-1.5 text-accent underline underline-offset-2">Ready to fill: {readyToFill}</a> : 'Its application is queued to fill.'}
                  </p>
                )}
              </div>
            </div>

            <div className="swipe-actions">
              <button type="button" className="swipe-btn nope" aria-label="Skip" disabled={!current} onClick={() => decide('skipped')}><Icon name="close" size={26} /></button>
              <button type="button" className="swipe-btn undo" aria-label="Undo last swipe" disabled={!deck.seen.length} onClick={undo}><Icon name="undo" size={18} /></button>
              <button type="button" className="swipe-btn like" aria-label="Interested" disabled={!current} onClick={() => decide('interested')}><Icon name={theme === 'observe' ? 'check' : 'heart'} size={26} /></button>
            </div>
          </div>
        )}
      </div>

      <ProgressSidebar jobs={jobs ?? []} total={view.total} done={view.done} liked={liked} skipped={skipped} pipeline={pipeline} practice={practice} labels={labels} readyToFill={readyToFill} fillMode={fillMode} />
    </div>
  );
}
