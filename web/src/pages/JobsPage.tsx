import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type RowSelectionState,
  type SortingState,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { api } from '../api';
import { Badge, Button, EmptyState, Select, cx } from '../components/ui';
import { PageTitle } from '../components/PageTitle';
import { useToast } from '../components/toast';
import { VERDICT_COLOR, companyInitials, shortDate, timeAgo } from '../format';
import { type JobRow, type PullSummary, type UserStatus } from '../../../src/shared/job';
import type { Profile } from '../../../src/shared/profile';
import { JobPanel } from './jobs/JobPanel';
import type { JobsResponse } from './jobs/useJobs';
import { Icon } from '../components/Icon';
import { JobFilters } from './jobs/JobFilters';
import { applyFilters, NO_FILTERS, type Filters } from './jobs/filters';
import { WINDOW_OPTIONS } from './SettingsPage';
import { ScoreRing } from '../components/ScoreRing';
import { useTheme } from '../theme';
import { ScoringBar } from '../components/ScoringBar';
import { RANK_LABEL, compareRecommended, rankGroup, rankWhy, type RankGroup } from '../../../src/shared/rank';
import { TierBadge } from './swipe/SwipeCard';

type SortMode = 'recommended' | 'newest' | 'score' | 'custom';
const SORTS: Record<Exclude<SortMode, 'custom'>, SortingState> = { recommended: [], newest: [{ id: 'datePosted', desc: true }], score: [{ id: 'score', desc: true }] };
const sortModeOf = (s: SortingState): SortMode => (!s.length ? 'recommended' : (Object.entries(SORTS).find(([, v]) => JSON.stringify(v) === JSON.stringify(s))?.[0] as SortMode | undefined) ?? 'custom');
/** The job id in #/jobs/<id>, if any (the panel opens on it). */
const hashJobId = () => Number(/^#\/jobs\/(\d+)/.exec(window.location.hash)?.[1]) || null;

/** One line under the company: pay and the first few skills (a dot marks ones you have), from the list payload. */
function RowStack({ job }: { job: JobRow }) {
  const s = job.card?.skills;
  const names = s ? [...s.required, ...s.preferred, ...s.mentioned].slice(0, 4) : (job.keyword?.matched ?? []).slice(0, 4);
  const have = new Set((s?.have ?? job.keyword?.matched ?? []).map((n) => n.toLowerCase()));
  if (!names.length && !job.card?.salary) return null;
  return (
    <div className="row-stack">
      {job.card?.salary && <span>{job.card.salary}</span>}
      {names.map((n) => <span key={n} className={cx(have.has(n.toLowerCase()) && 'is-have')}>{have.has(n.toLowerCase()) ? '• ' : ''}{n}</span>)}
    </div>
  );
}

function pullText(p: PullSummary) {
  if (p.error) return `Last pull failed ${timeAgo(p.startedAt)}: ${p.error}`;
  const when = `Last pull ${timeAgo(p.startedAt)}`;
  if (p.notModified || p.added + p.updated + p.closed === 0) return `${when} · no changes`;
  return `${when} · ${p.added} new · ${p.updated} updated · ${p.closed} closed`;
}

const distinct = (jobs: JobRow[], pick: (j: JobRow) => string[]) =>
  [...new Set(jobs.flatMap(pick))].filter(Boolean).sort((a, b) => a.localeCompare(b));

function ScoreCell({ job }: { job: JobRow }) {
  const m = job.match;
  const { blockers, usedDescription } = job.eligibility;
  const theme = useTheme();
  if (blockers.length) {
    const why = blockers.map((b) => b.detail).join('\n');
    return (
      <span className="inline-flex flex-col items-start gap-1" title={`${why}\n(Checked by rules against your current profile, no model.)`}>
        <Badge color="red">Ineligible</Badge>
        <span className="max-w-[100px] truncate text-[11px] text-red-200">{blockers.map((b) => b.rule.replace('_', ' ')).join(', ')}</span>
      </span>
    );
  }
  if (!m || m.status === 'not_scored' || (m.verdict === 'ineligible' && job.eligibilityOverride))
    return (
      <span className="inline-flex flex-col items-start gap-1" title={usedDescription ? rankWhy(job) : 'Eligibility checked on listing fields only; the description gives the full check and the keyword match.'}>
        {job.keyword ? <span className="text-xs font-semibold text-slate-200 tabular-nums">Keyword {job.keyword.pct}%</span> : <span className="text-xs text-slate-400">Not scored</span>}
        <TierBadge job={job} />
      </span>
    );
  if (m.status === 'error') return <Badge color="red">error</Badge>;
  const color = m.verdict ? VERDICT_COLOR[m.verdict] : 'gray';
  const b = m.verdict === 'ineligible' ? undefined : m.basis;
  const basisText = b ? `Based on ${b.judged} of ${b.total} requirements` : '';
  if (theme === 'observe' && m.verdict !== 'ineligible') {
    // Observe: the score ring (number plus a ring filled to the score) and the verdict as a word.
    return (
      <span className={cx('score-cell', m.stale && 'opacity-50')} title={[m.stale ? 'Profile or matcher changed; rescore' : m.verdict ?? '', basisText].filter(Boolean).join(' · ')}>
        <ScoreRing score={m.score} size={34} stale={m.stale} />
        <span className="score-cell-text">
          {m.verdict && <Badge color={color} verdict={m.verdict}>{m.verdict}</Badge>}
          {b && <span className={cx('score-basis text-[11px] tabular-nums', b.judged < 3 ? 'text-amber-200' : 'text-slate-400')}>{b.judged} of {b.total}</span>}
        </span>
      </span>
    );
  }
  return (
    <span
      className={cx('inline-flex flex-col items-start gap-1', m.stale && 'opacity-50')}
      title={[m.stale ? 'Profile or matcher changed; rescore' : m.verdict ?? '', basisText].filter(Boolean).join(' · ')}
    >
      <span className="inline-flex items-center gap-1">
        <Badge color={color}>{m.verdict === 'ineligible' ? 'Ineligible' : (m.score === null ? 'No score' : `${m.score} / 100`)}</Badge>
        {m.stale && <span className="text-xs text-slate-400">↻</span>}
      </span>
      {b && <span className={cx('score-basis text-[11px] tabular-nums', b.judged < 3 ? 'text-amber-200' : 'text-slate-400')}>{b.judged} of {b.total} judged</span>}
    </span>
  );
}

const STATUS_COLOR: Record<UserStatus, 'gray' | 'blue' | 'amber' | 'green'> = { new: 'gray', interested: 'blue', skipped: 'amber', applied: 'green' };
const col = createColumnHelper<JobRow>();
/** Column widths live in index.css (--jobs-grid) so phones can drop the Location and Posted columns. */
const GRID = 'var(--jobs-grid)';

/** Bulk changes to more jobs than this ask first (the server also refuses an unconfirmed Interested over 25). */
const BULK_CONFIRM_OVER = 3;

/** What a bulk change does, in the confirm box. */
function bulkEffect(status: UserStatus, n: number, already: number): string {
  const jobs = `${n} job${n === 1 ? '' : 's'}`;
  const rest = already ? ` ${already} selected job${already === 1 ? ' is' : 's are'} already ${status} and won't change.` : '';
  if (status === 'interested') return `Mark ${jobs} Interested. This adds them to Ready to fill, and scores them. Nothing is filled until you press Start filling on the Applying page.${rest}`;
  if (status === 'new') return `Move ${jobs} back to New. Their queued scoring and filling stops.${rest}`;
  if (status === 'skipped') return `Mark ${jobs} Skipped. Their queued scoring and filling stops.${rest}`;
  return `Mark ${jobs} Applied. Their queued scoring and filling stops.${rest}`;
}

export function JobsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [showClosed, setShowClosed] = useState(false);
  const jobsQ = useQuery({ queryKey: ['jobs', showClosed], queryFn: () => api<JobsResponse>(`/jobs?includeClosed=${showClosed ? 1 : 0}`) });
  const profileQ = useQuery({ queryKey: ['profile'], queryFn: () => api<{ data: Profile; version: number }>('/profile') });
  const settingsQ = useQuery({ queryKey: ['settings'], queryFn: () => api<{ settings: { pullWindowDays: number } }>('/settings') });
  const [windowDays, setWindowDays] = useState<number | null>(null);
  useEffect(() => {
    if (windowDays === null && settingsQ.data) setWindowDays(settingsQ.data.settings.pullWindowDays);
  }, [settingsQ.data, windowDays]);

  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => { setFilters((f) => ({ ...f, [k]: v })); setSelection({}); };
  const resetFilters = () => { setFilters(NO_FILTERS); setShowClosed(false); setSelection({}); };
  // Recommended (the tiers in src/shared/rank.ts) by default; a column header click sorts by that column instead.
  const [sorting, setSorting] = useState<SortingState>(SORTS.recommended);
  const sortMode = sortModeOf(sorting);
  const [selection, setSelection] = useState<RowSelectionState>({});
  // A bulk change to more than BULK_CONFIRM_OVER jobs waits here until you confirm it.
  const [pendingBulk, setPendingBulk] = useState<UserStatus | null>(null);
  // #/jobs/<id> opens a job's panel (links from Swipe and the queue); opening and closing keep the address in step.
  const [openId, setOpenIdState] = useState<number | null>(hashJobId);
  const setOpenId = useCallback((id: number | null) => {
    setOpenIdState(id);
    try {
      history.replaceState(history.state, '', id === null ? '#/jobs' : `#/jobs/${id}`);
    } catch {
      // the panel still opens
    }
  }, []);
  const close = useCallback(() => setOpenId(null), [setOpenId]);

  const pull = useMutation({
    mutationFn: () => api<PullSummary & { queued?: number; undescribed?: number; aiScored?: boolean }>('/jobs/pull', { body: { windowDays: windowDays ?? 7 } }),
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ['jobs'] });
      qc.invalidateQueries({ queryKey: ['queue'] }); // new eligible jobs joined the scoring queue
      const queued = p.queued ? ` ${p.queued} eligible job(s) queued ${p.aiScored ? 'for AI scoring' : 'to read (keyword match)'}.` : '';
      const older = p.undescribed && p.undescribed > (p.queued ?? 0) ? ` ${p.undescribed - (p.queued ?? 0)} older eligible job(s) have no description yet: Read descriptions.` : '';
      toast(p.notModified ? `No changes since your last pull.${older}` : `Pulled jobs: ${p.added} new, ${p.updated} updated, ${p.closed} closed.${queued}${older}`, 'success');
    },
    onError: (e) => {
      qc.invalidateQueries({ queryKey: ['jobs'] });
      toast((e as Error).message, 'error');
    },
  });

  const bulk = useMutation({
    mutationFn: (body: { userStatus: UserStatus; ids: number[]; confirm?: boolean }) =>
      api<{ changed: number; changedIds: number[] }>('/jobs/bulk-status', { body }),
    onSuccess: (r, { userStatus, ids: submittedIds }) => {
      const ids = new Set(submittedIds);
      qc.setQueriesData<JobsResponse>({ queryKey: ['jobs'] }, (old) =>
        old ? { ...old, jobs: old.jobs.map((j) => (ids.has(j.id) ? { ...j, userStatus } : j)) } : old,
      );
      ids.forEach((id) => qc.invalidateQueries({ queryKey: ['job', id] }));
      setSelection({});
      setPendingBulk(null);
      qc.invalidateQueries({ queryKey: ['queue'] }); // Interested jobs were scored or joined Ready to fill; others' work stopped
      toast(`Marked ${r.changed} job${r.changed === 1 ? '' : 's'} ${userStatus}.${r.changed < submittedIds.length ? ` ${submittedIds.length - r.changed} already were.` : ''}`, 'success');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const all = useMemo(() => jobsQ.data?.jobs ?? [], [jobsQ.data]);
  // Observe: rows that just got a score flash emerald once (600 ms). Remembered by id, so only a real change counts.
  const theme = useTheme();
  const wasScored = useRef<Map<number, boolean> | null>(null);
  const scoredAt = useRef(new Map<number, number>());
  useMemo(() => {
    const now = Date.now();
    const next = new Map(all.map((j) => [j.id, j.match?.status === 'scored']));
    if (wasScored.current) for (const [id, scored] of next) if (scored && wasScored.current.get(id) === false) scoredAt.current.set(id, now);
    wasScored.current = next;
  }, [all]);
  const isFresh = (id: number) => theme === 'observe' && Date.now() - (scoredAt.current.get(id) ?? 0) < 1500;
  const rows = useMemo(() => {
    const out = applyFilters(all, filters, profileQ.data?.data);
    return sortMode === 'recommended' ? [...out].sort(compareRecommended) : out;
  }, [all, filters, profileQ.data, sortMode]);
  const options = useMemo(
    () => ({
      categories: distinct(all, (j) => [j.category]),
      terms: distinct(all, (j) => j.terms),
      degrees: distinct(all, (j) => j.degrees),
      ats: distinct(all, (j) => [j.atsType]),
    }),
    [all],
  );

  const columns = useMemo(
    () => [
      col.display({
        id: 'select',
        header: ({ table }) => (
          <input
            type="checkbox"
            className="size-4"
            aria-label="Select all"
            checked={table.getIsAllRowsSelected()}
            ref={(el) => {
              if (el) el.indeterminate = table.getIsSomeRowsSelected();
            }}
            onChange={table.getToggleAllRowsSelectedHandler()}
          />
        ),
        cell: ({ row }) => (
          <input type="checkbox" className="size-4" aria-label={`Select ${row.original.title} at ${row.original.company}`} checked={row.getIsSelected()} onChange={row.getToggleSelectedHandler()} onClick={(e) => e.stopPropagation()} />
        ),
      }),
      col.accessor('company', {
        header: 'Opportunity',
        cell: (c) => <div className="opportunity-cell"><span className="company-avatar" aria-hidden="true">{companyInitials(c.getValue())}</span><div className="min-w-0"><button className="job-title" onClick={(e) => { e.stopPropagation(); setOpenId(c.row.original.id); }}>{c.row.original.title}</button><div className="company-line"><span className="truncate">{c.getValue()}</span>{c.row.original.isNew && <span className="new-dot">New</span>}</div><RowStack job={c.row.original} /></div></div>,
      }),
      col.accessor((j) => j.locations.join('; '), { id: 'location', header: 'Location', cell: (c) => <div className="min-w-0"><div className="truncate text-slate-300" title={c.getValue()}>{c.getValue() || 'Not specified'}</div><div className="mt-1 truncate text-xs text-slate-400">{c.row.original.terms.join(', ')}</div></div> }),
      // Ineligible jobs sort below unscored ones.
      col.accessor((j) => (j.eligibility.blockers.length ? -2 : j.match?.score ?? -1), { id: 'score', header: 'Match score', cell: (c) => <ScoreCell job={c.row.original} />, sortDescFirst: true }),
      col.accessor('datePosted', { header: 'Posted', cell: (c) => <span className="text-slate-300 tabular-nums">{shortDate(c.getValue())}</span>, sortDescFirst: true }),
      col.accessor('userStatus', {
        header: 'Status',
        cell: (c) => (
          <span className="flex items-center gap-1">
            <Badge color={STATUS_COLOR[c.getValue()]}>{c.getValue()}</Badge>
            {!c.row.original.active && <Badge color="red">closed</Badge>}
          </span>
        ),
      }),
    ],
    [setOpenId],
  );

  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting, rowSelection: selection },
    onSortingChange: setSorting,
    onRowSelectionChange: setSelection,
    getRowId: (j) => String(j.id),
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });
  const tableRows = table.getRowModel().rows;
  // Recommended order: a header row before each tier, with its count. Other sorts: just the rows.
  type Line = { kind: 'header'; group: RankGroup; count: number } | { kind: 'row'; row: (typeof tableRows)[number] };
  const lines = useMemo<Line[]>(() => {
    if (sortMode !== 'recommended') return tableRows.map((row) => ({ kind: 'row', row }));
    const counts = new Map<RankGroup, number>();
    for (const r of tableRows) counts.set(rankGroup(r.original), (counts.get(rankGroup(r.original)) ?? 0) + 1);
    const out: Line[] = [];
    let last: RankGroup | null = null;
    for (const row of tableRows) {
      const g = rankGroup(row.original);
      if (g !== last) out.push({ kind: 'header', group: g, count: counts.get(g)! });
      last = g;
      out.push({ kind: 'row', row });
    }
    return out;
  }, [tableRows, sortMode]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const virtual = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (lines[i]?.kind === 'header' ? 34 : 76),
    overscan: 12,
    scrollMargin,
  });
  // Use only visible rows, and capture their IDs when the action starts.
  // A filter or query refresh during the request must not change the target set.
  const selectedIds = rows.filter(j => selection[String(j.id)]).map(j => j.id);
  const selectedCount = selectedIds.length;
  // A bulk change only sends (and counts) the selected jobs that don't already have that status.
  const changingIds = (s: UserStatus) => rows.filter((j) => selection[String(j.id)] && j.userStatus !== s).map((j) => j.id);
  const startBulk = (s: UserStatus) => {
    const ids = changingIds(s);
    if (!ids.length) toast(`All ${selectedCount} selected job${selectedCount === 1 ? ' is' : 's are'} already ${s}.`, 'info');
    else if (ids.length > BULK_CONFIRM_OVER) setPendingBulk(s);
    else bulk.mutate({ userStatus: s, ids });
  };
  const pendingIds = pendingBulk ? changingIds(pendingBulk) : [];
  const lastPull = jobsQ.data?.lastPull ?? null;

  // The virtual rows share the page's scroll area. Re-measure their starting
  // position when filters expand, text wraps, or the viewport changes size.
  useLayoutEffect(() => {
    const page = scrollRef.current;
    const list = listRef.current;
    if (!page || !list) return;
    const measure = () => setScrollMargin(list.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop);
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    page.querySelectorAll('.page-heading, .board-overview, .board-tabs, .filter-area, .bulk-actions').forEach(el => observer.observe(el));
    measure();
    return () => observer.disconnect();
  }, [jobsQ.isLoading, tableRows.length, selectedCount]);

  const pullControls = (
    <div className="pull-controls">
      <Select className="h-9 w-28" value={windowDays ?? 7} onChange={(e) => setWindowDays(Number(e.target.value))} aria-label="Pull window">
        {windowDays !== null && !WINDOW_OPTIONS.some(([d]) => d === windowDays) && <option value={windowDays}>Last {windowDays} days</option>}
        {WINDOW_OPTIONS.map(([d, l]) => (
          <option key={d} value={d}>
            {d === 0 ? 'All dates' : `Last ${l}`}
          </option>
        ))}
      </Select>
      <Button variant="primary" onClick={() => pull.mutate()} loading={pull.isPending} trailingIcon="refresh">
        <Icon name="refresh" size={16} /> Pull jobs
      </Button>
    </div>
  );

  if (jobsQ.isLoading) return <div className="p-6 text-sm text-slate-400">Loading jobs…</div>;
  if (jobsQ.error) return <div className="p-6"><EmptyState title="Could not load your job board."><p className="mb-4">{(jobsQ.error as Error).message}</p><Button onClick={() => jobsQ.refetch()} loading={jobsQ.isFetching}>Try again</Button></EmptyState></div>;

  const counts = { interested: all.filter(j => j.userStatus === 'interested').length, applied: all.filter(j => j.userStatus === 'applied').length, new: all.filter(j => j.isNew).length };
  const ineligibleCount = all.filter((j) => j.eligibility.blockers.length > 0).length;
  const overriddenCount = all.filter((j) => j.eligibilityOverride && !j.eligibility.blockers.length && (j.eligibility.overridden?.length ?? 0) > 0).length;
  return (
    <div ref={scrollRef} className="jobs-page">
      <div className="page-heading">
        <div><p className="eyebrow">MAKE YOUR NEXT MOVE</p><PageTitle em="opportunity">Find your next opportunity.</PageTitle><p className="page-description">Explore internships, find your fit, and keep your search in focus.</p></div>
        {pullControls}
      </div>
      <div className="board-overview">
        <div><span className="overview-icon"><Icon name="jobs" /></span><div><strong>{all.length.toLocaleString()}</strong><span>In your job board</span></div></div>
        <div><span className="overview-icon"><Icon name="refresh" /></span><div><strong>{counts.new.toLocaleString()}</strong><span>New in latest pull</span></div></div>
        <div><span className="overview-icon"><Icon name="check" /></span><div><strong>{counts.interested.toLocaleString()}</strong><span>Interested</span></div></div>
        <div><span className="overview-icon"><Icon name="arrow" /></span><div><strong>{counts.applied.toLocaleString()}</strong><span>Applied</span></div></div>
      </div>
      <ScoringBar jobs={all} className="board-scoring" />
      <section className="job-board" aria-label="Internship listings">
      <div className="board-tabs">
        <div className="status-tabs" aria-label="Filter by status">
          {([['not_skipped', 'Explore'], ['interested', 'Interested'], ['applied', 'Applied'], ['skipped', 'Skipped'], ['', 'All jobs']] as const).map(([value, label]) => <button key={value} className={cx(filters.status === value && 'active')} aria-pressed={filters.status === value} onClick={() => set('status', value)}>{label}</button>)}
        </div>
        <span className="flex items-center gap-4">
          <label className="board-sort">
            <span>Sort</span>
            <Select className="h-8 w-40" aria-label="Sort jobs" value={sortMode} onChange={(e) => { const v = e.target.value as SortMode; if (v !== 'custom') setSorting(SORTS[v]); }}>
              <option value="recommended">Recommended</option>
              <option value="newest">Newest</option>
              <option value="score">Match score</option>
              {sortMode === 'custom' && <option value="custom">By column</option>}
            </Select>
          </label>
          <label className="board-sort" title="Rules run in code against your current profile, using the listing and any saved description. No model, no cost.">
            <span>Eligibility</span>
            <Select className="h-8 w-36" aria-label="Eligibility filter" value={filters.eligibility} onChange={(e) => set('eligibility', e.target.value as Filters['eligibility'])}>
              <option value="">All</option>
              <option value="eligible">Eligible</option>
              <option value="overridden">Overridden ({overriddenCount})</option>
              <option value="ineligible">Ineligible ({ineligibleCount.toLocaleString()})</option>
            </Select>
          </label>
          <span className="results-count" aria-live="polite">{rows.length.toLocaleString()} results</span>
        </span>
      </div>
      <JobFilters filters={filters} set={set} options={options} showClosed={showClosed} setShowClosed={(value) => { setShowClosed(value); setSelection({}); }} reset={resetFilters} profileAvailable={!!profileQ.data} />
      {selectedCount > 0 && (
        <div className="bulk-actions flex flex-wrap items-center gap-2 border-b border-indigo-800 bg-indigo-950 px-5 py-2 text-sm">
          <span className="font-medium text-indigo-200">{selectedCount} selected</span>
          {(['interested', 'skipped', 'applied', 'new'] as const).map((s) => (
            <Button key={s} size="sm" onClick={() => startBulk(s)} disabled={bulk.isPending}>
              Mark {s}
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => { setSelection({}); setPendingBulk(null); }}>
            Clear
          </Button>
          {pendingBulk && (
            <div className="basis-full rounded-md border border-amber-500/40 bg-amber-500/5 p-3" role="region" aria-label="Confirm bulk change">
              <p className="text-sm font-medium text-amber-100">{bulkEffect(pendingBulk, pendingIds.length, selectedCount - pendingIds.length)}</p>
              <div className="mt-2 flex flex-wrap justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setPendingBulk(null)}>Cancel</Button>
                <Button size="sm" variant="primary" loading={bulk.isPending} disabled={!pendingIds.length} onClick={() => bulk.mutate({ userStatus: pendingBulk, ids: pendingIds, confirm: true })}>
                  Mark {pendingIds.length} {pendingBulk}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="jobs-scroll bg-slate-900">
        <div className={cx('jobs-table', !tableRows.length && 'is-empty')} role="table" aria-label="Jobs" aria-rowcount={tableRows.length + 1}>
          <div role="row" className={cx('sticky top-0 z-10 grid border-b border-slate-800 bg-slate-900 text-xs font-medium text-slate-400', tableRows.length === 0 && 'hidden')} style={{ gridTemplateColumns: GRID }}>
            {table.getHeaderGroups()[0]!.headers.map((h) => {
              const sorted = h.column.getIsSorted();
              return (
                <div
                  key={h.id}
                  role="columnheader"
                  aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
                  className={cx('flex items-center gap-1 px-3 py-3', h.column.getCanSort() && 'cursor-pointer select-none hover:text-slate-200')}
                  
                >
                  {h.column.getCanSort() ? <button className="sort-button" onClick={h.column.getToggleSortingHandler()} aria-label={`Sort by ${h.column.columnDef.header}, ${sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'not sorted'}`}>{flexRender(h.column.columnDef.header, h.getContext())}<span>{sorted === 'asc' ? '↑' : sorted === 'desc' ? '↓' : '↕'}</span></button> : flexRender(h.column.columnDef.header, h.getContext())}
                </div>
              );
            })}
          </div>
          {tableRows.length === 0 ? (
            <div className="board-empty"><span className="empty-icon"><Icon name="jobs" size={28} /></span><EmptyState title={all.length ? 'No matches just yet.' : 'Your next chapter starts here.'}><p>{all.length ? 'Try a different keyword or loosen your filters to see more opportunities.' : 'Pull internships from Simplify / Pitt CSC, then open a role to explore your match.'}</p><div className="mt-4">{all.length ? <Button onClick={resetFilters}>Reset filters</Button> : <Button variant="primary" loading={pull.isPending} onClick={() => pull.mutate()}>Pull jobs</Button>}</div></EmptyState></div>
          ) : (
            <div ref={listRef} style={{ height: virtual.getTotalSize(), position: 'relative' }}>
              {virtual.getVirtualItems().map((v) => {
                const line = lines[v.index]!;
                if (line.kind === 'header') {
                  return (
                    <div key={`h-${line.group}`} role="row" className="group-header absolute inset-x-0" style={{ height: v.size, transform: `translateY(${v.start - scrollMargin}px)` }}>
                      <span role="rowheader" aria-label={`${RANK_LABEL[line.group]}, ${line.count} job${line.count === 1 ? '' : 's'}`}>{RANK_LABEL[line.group]}</span>
                      <span className="group-count" aria-hidden="true">{line.count}</span>
                    </div>
                  );
                }
                const row = line.row;
                return (
                  <div
                    key={row.id}
                    role="row"
                    aria-rowindex={v.index + 2}
                    title={sortMode === 'recommended' ? rankWhy(row.original) : undefined}
                    onClick={() => setOpenId(row.original.id)}
                    className={cx(
                      'absolute inset-x-0 grid cursor-pointer items-center border-b border-slate-800 text-sm hover:bg-slate-950',
                      (openId === row.original.id || row.getIsSelected()) && 'bg-teal-950 hover:bg-teal-950',
                      !row.original.active && 'text-slate-400',
                      isFresh(row.original.id) && 'is-fresh',
                    )}
                    style={{ gridTemplateColumns: GRID, height: v.size, transform: `translateY(${v.start - scrollMargin}px)` }}
                  >
                    {row.getVisibleCells().map((cell) => (
                      <div key={cell.id} role="cell" className="flex min-w-0 items-center px-3">
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <footer className="board-footer"><span>{lastPull ? pullText(lastPull) : 'Simplify / Pitt CSC internship listings'}</span><span>Updated only when you pull</span></footer>
      </section>
      {openId !== null && <JobPanel key={openId} id={openId} onClose={close} />}
    </div>
  );
}
