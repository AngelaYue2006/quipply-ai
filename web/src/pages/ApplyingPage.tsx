import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, openBlob } from '../api';
import { Badge, Button, Card, EmptyState } from '../components/ui';
import { PageTitle } from '../components/PageTitle';
import { useToast } from '../components/toast';
import { timeAgo } from '../format';
import { ACTIVE_RUN_STATES, SUBMITTED_RUN_STATES, canRemoveRun, groupRunsByJob, type ApplyOverview, type RunSummary } from '../../../src/shared/apply';
import { RUN_COLOR, RUN_LABEL } from './jobs/ApplicationPanel';
import { JobPanel } from './jobs/JobPanel';
import { QueueSection } from './applying/QueueSection';
import { ReadyToFillSection } from './applying/ReadyToFillSection';
import { OpenQuestionsSection } from './applying/OpenQuestionsSection';

const KEY = ['apply-overview'];

/** The run in progress: which job, what step, and how far the fill has got. */
function NowApplying({ run, onOpen }: { run: RunSummary | null; onOpen: (id: number) => void }) {
  const qc = useQueryClient();
  const cancel = useMutation({
    mutationFn: (r: RunSummary) => api(`/jobs/${r.jobId}/application/${r.state === 'taking_over' ? 'takeover/end' : 'run/cancel'}`, { body: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  if (!run) {
    return (
      <Card title="Now applying">
        <p className="text-sm text-slate-400">
          Nothing is being filled right now. Start one from a job's panel: <strong>Prepare application</strong>, then <strong>Fill in background</strong>.
        </p>
      </Card>
    );
  }
  return (
    <Card
      title="Now applying"
      description={`${run.company} · ${run.title}`}
      actions={
        <>
          <Button size="sm" variant="ghost" onClick={() => onOpen(run.jobId)}>Open job</Button>
          {run.state !== 'submitting' && (
            <Button size="sm" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate(run)}>{run.state === 'taking_over' ? 'Close window' : 'Cancel'}</Button>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
          <Badge color={RUN_COLOR[run.state]}>{RUN_LABEL[run.state]}</Badge>
          <span>{run.counts.filled} filled · {run.counts.failed} failed so far · started {timeAgo(run.startedAt)}</span>
        </div>
        <ol className="applying-steps">
          {run.steps.slice(-8).map((s, i) => (
            <li key={i}>
              <span className="text-slate-500">{new Date(s.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
              <span className="text-slate-200">{s.message}</span>
            </li>
          ))}
        </ol>
        <p className="text-[11px] text-slate-500">
          {run.state === 'taking_over'
            ? "It's your turn in the Chrome window: finish the outlined fields and click Submit there. The app only watches and records the result."
            : run.state === 'submitting'
              ? 'Checking every answer once more, then pressing Submit once (Settings › Applying). This can’t be cancelled once it starts; a CAPTCHA or an error hands the window to you.'
              : run.mode === 'takeover'
                ? 'Filling in a Chrome window while you watch; it hands over to you when done.'
                : 'Filling in a browser on this computer; it presses Submit only if Settings › Applying allows it.'}{' '}
          This view refreshes while the run is going.
        </p>
      </div>
    </Card>
  );
}

/** States after which a fresh fill or a window makes sense for the job's newest run. */
const CAN_ACT = new Set(['needs_input', 'ready_for_review', 'failed', 'abandoned', 'cancelled']);

/** The one action a job's newest run offers: show its open window, fill again (plan changed), or fill in a window. */
function nextAction(r: RunSummary): { kind: 'takeover' | 'refill' | 'window'; label: string; title: string } | null {
  if (!CAN_ACT.has(r.state)) return null;
  if (r.windowOpen && !r.stale) return { kind: 'takeover', label: 'Take over', title: 'Bring the filled form onto your screen (nothing refilled), then finish and submit it' };
  if (r.stale) return { kind: 'refill', label: 'Fill again', title: 'Your answers changed since this run: fill the form again in the background with your current answers' };
  return { kind: 'window', label: 'Fill in a window', title: 'Open Chrome, fill this form while you watch, then finish and submit it yourself' };
}

function RunRow({ r, onOpen, primary }: { r: RunSummary; onOpen: (id: number) => void; primary: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const act = useMutation({
    mutationFn: (kind: 'takeover' | 'refill' | 'window') =>
      kind === 'refill' ? api(`/jobs/${r.jobId}/application/run`, { body: { allowIncomplete: true } }) : api(`/jobs/${r.jobId}/application/takeover`, { body: {} }),
    onSuccess: refresh,
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const remove = useMutation({
    mutationFn: () => api(`/jobs/${r.jobId}/application/runs/${r.id}`, { method: 'DELETE' }),
    onSuccess: refresh,
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const needs = r.fields.filter((f) => f.required && (f.status === 'failed' || f.planned === 'needs_input'));
  const action = primary ? nextAction(r) : null;
  const sent = SUBMITTED_RUN_STATES.includes(r.state);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="min-w-0 flex-1 max-sm:basis-full">
        {primary && <p className="truncate text-sm font-medium text-slate-100">{r.title}</p>}
        <p className="truncate text-xs text-slate-400">
          {primary ? `${r.company} · ` : ''}{timeAgo(r.startedAt)} · {r.counts.filled} filled{r.counts.failed ? ` · ${r.counts.failed} failed` : ''}
          {r.captcha ? ' · CAPTCHA on page' : ''}
        </p>
        {primary && needs.length > 0 && <p className="mt-0.5 truncate text-[11px] text-amber-200">Left for you: {needs.map((f) => f.label).join(', ')}</p>}
        {r.error && <p className="mt-0.5 truncate text-[11px] text-red-300">{r.error}</p>}
      </div>
      <Badge color={RUN_COLOR[r.state]}>{RUN_LABEL[r.state]}</Badge>
      {r.autoSubmitted && <Badge color="blue">auto-submitted</Badge>}
      {r.stale && !sent && <Badge color="amber">plan changed since</Badge>}
      {action && (
        <Button size="sm" variant="primary" loading={act.isPending} onClick={() => act.mutate(action.kind)} title={action.title}>
          {action.label}
        </Button>
      )}
      {primary && <Button size="sm" variant="ghost" onClick={() => onOpen(r.jobId)}>Open</Button>}
      {r.hasScreenshot && primary && (
        <Button size="sm" variant="ghost" onClick={() => openBlob(`/jobs/${r.jobId}/application/run/screenshot`).catch((e) => toast((e as Error).message, 'error'))}>
          Screenshot
        </Button>
      )}
      {canRemoveRun(r) ? (
        <Button size="sm" variant="ghost" loading={remove.isPending} onClick={() => remove.mutate()} title="Remove this run and its screenshot">
          Remove
        </Button>
      ) : sent ? (
        <span className="text-[11px] text-slate-500" title="Sent applications are kept: they stop the app from applying to this job twice.">🔒 kept</span>
      ) : null}
    </div>
  );
}

function RunGroupRow({ latest, earlier, onOpen }: { latest: RunSummary; earlier: RunSummary[]; onOpen: (id: number) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="px-6 py-3">
      <RunRow r={latest} onOpen={onOpen} primary />
      {earlier.length > 0 && (
        <div className="mt-2">
          <button type="button" className="inline-block py-1.5 text-[11px] text-slate-400 underline decoration-slate-600 underline-offset-2 hover:text-accent" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? 'Hide' : 'Show'} {earlier.length} earlier run{earlier.length === 1 ? '' : 's'}
          </button>
          {open && (
            <ul className="mt-2 space-y-2 border-l border-slate-800 pl-3">
              {earlier.map((r) => (
                <li key={r.id}>
                  <RunRow r={r} onOpen={onOpen} primary={false} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

function RecentRuns({ runs, onOpen }: { runs: RunSummary[]; onOpen: (id: number) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const clear = useMutation({
    mutationFn: () => api<{ removed: number }>('/apply/runs/clear-finished', { body: {} }),
    onSuccess: (r) => {
      toast(r.removed ? `Removed ${r.removed} finished run${r.removed === 1 ? '' : 's'}.` : 'Nothing to clear.', 'success');
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  if (runs.length === 0) return <EmptyState title="No applications filled yet">Runs you start from a job's panel show up here.</EmptyState>;
  const groups = groupRunsByJob(runs);
  return (
    <Card
      title="Recent runs"
      description="One row per job: its latest run. Sent applications are kept so the app never applies twice."
      actions={
        <Button size="sm" variant="ghost" loading={clear.isPending} onClick={() => clear.mutate()} title="Remove failed, cancelled and closed runs, and filled forms that are no longer open. Sent applications stay.">
          Clear finished
        </Button>
      }
    >
      <ul className="-mx-6 -my-5 divide-y divide-slate-800">
        {groups.map((g) => (
          <RunGroupRow key={g.latest.jobId} latest={g.latest} earlier={g.earlier} onOpen={onOpen} />
        ))}
      </ul>
    </Card>
  );
}

/** Where the app is filling applications, what it left for you, and what it filled before. */
export function ApplyingPage() {
  const [openId, setOpenId] = useState<number | null>(null);
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => api<ApplyOverview>('/apply/overview'),
    // Refresh only while a run is in progress (the same rule as the job panel); otherwise it's static.
    refetchInterval: (query) => (query.state.data?.active && ACTIVE_RUN_STATES.includes(query.state.data.active.state) ? 1500 : false),
  });
  const d = q.data;
  return (
    <div className="content-page">
      <div className="content-container max-w-5xl space-y-6">
        <div className="page-heading">
          <div>
            <p className="eyebrow">AUTO-APPLY</p>
            <PageTitle em="Applying">Applying.</PageTitle>
            <p className="page-description">What the app is filling right now, the questions it left for you, and its recent runs.</p>
          </div>
        </div>
        {!d ? (
          <p className="text-sm text-slate-400">{q.error ? (q.error as Error).message : 'Loading…'}</p>
        ) : (
          <>
            <NowApplying run={d.active} onOpen={setOpenId} />
            <ReadyToFillSection onOpen={setOpenId} />
            <QueueSection onOpen={setOpenId} />
            <OpenQuestionsSection data={d.openQuestions} suggestions={Boolean(d.suggestions)} onOpen={setOpenId} />
            <RecentRuns runs={d.recent.filter((r) => r.id !== d.active?.id)} onOpen={setOpenId} />
          </>
        )}
      </div>
      {openId !== null && <JobPanel key={openId} id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}
