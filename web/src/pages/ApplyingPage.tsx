import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, openBlob } from '../api';
import { Badge, Button, Card, EmptyState } from '../components/ui';
import { useToast } from '../components/toast';
import { timeAgo } from '../format';
import { ACTIVE_RUN_STATES, type ApplyOverview, type RunSummary } from '../../../src/shared/apply';
import { AnswerBox, RUN_COLOR, RUN_LABEL } from './jobs/ApplicationPanel';
import { JobPanel } from './jobs/JobPanel';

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
          <Button size="sm" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate(run)}>{run.state === 'taking_over' ? 'Close window' : 'Cancel'}</Button>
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
            : run.mode === 'takeover'
              ? 'Filling in a Chrome window while you watch; it hands over to you when done. It never clicks Submit.'
              : 'Filling in a hidden browser on this computer; it never clicks Submit.'}{' '}
          This view refreshes while the run is going.
        </p>
      </div>
    </Card>
  );
}

function OpenQuestions({ data, onOpen }: { data: ApplyOverview['openQuestions']; onOpen: (id: number) => void }) {
  const qc = useQueryClient();
  return (
    <Card title="Needs your answers" description="Questions the app couldn't answer from your profile. Answer once here and every job that asks it uses your answer.">
      {data.length === 0 ? (
        <p className="text-sm text-slate-400">Nothing waiting. Prepared applications have everything they need.</p>
      ) : (
        <ul className="-mx-6 -my-5 divide-y divide-slate-800">
          {data.map((q) => (
            <li key={q.questionId} className="px-6 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm text-slate-100">{q.label}</p>
                {q.sensitive && <Badge color="amber">sensitive: only you answer this</Badge>}
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                Asked by{' '}
                {q.jobs.map((j, i) => (
                  <span key={j.jobId}>
                    {i > 0 && ', '}
                    <button type="button" className="underline decoration-slate-600 underline-offset-2 hover:text-accent" onClick={() => onOpen(j.jobId)}>{j.company}</button>
                  </span>
                ))}
              </p>
              <AnswerBox f={q} onSaved={() => qc.invalidateQueries({ queryKey: KEY })} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const CAN_TAKE_OVER = new Set(['needs_input', 'ready_for_review', 'failed', 'abandoned', 'cancelled']);

function RecentRuns({ runs, onOpen }: { runs: RunSummary[]; onOpen: (id: number) => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const takeover = useMutation({
    mutationFn: (jobId: number) => api(`/jobs/${jobId}/application/takeover`, { body: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
    onError: (e) => toast((e as Error).message, 'error'),
  });
  // Only the newest run per job offers "Take over".
  const newest = new Set<number>();
  const firstPerJob = new Set(runs.filter((r) => (newest.has(r.jobId) ? false : (newest.add(r.jobId), true))).map((r) => r.id));
  if (runs.length === 0) return <EmptyState title="No applications filled yet">Runs you start from a job's panel show up here.</EmptyState>;
  return (
    <Card title="Recent runs">
      <ul className="-mx-6 -my-5 divide-y divide-slate-800">
        {runs.map((r) => {
          const needs = r.fields.filter((f) => f.required && (f.status === 'failed' || f.planned === 'needs_input'));
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-3 px-6 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-100">{r.title}</p>
                <p className="truncate text-xs text-slate-400">
                  {r.company} · {timeAgo(r.startedAt)} · {r.counts.filled} filled{r.counts.failed ? ` · ${r.counts.failed} failed` : ''}
                  {r.captcha ? ' · CAPTCHA on page' : ''}
                </p>
                {needs.length > 0 && <p className="mt-0.5 truncate text-[11px] text-amber-200">Left for you: {needs.map((f) => f.label).join(', ')}</p>}
                {r.error && <p className="mt-0.5 truncate text-[11px] text-red-300">{r.error}</p>}
              </div>
              <Badge color={RUN_COLOR[r.state]}>{RUN_LABEL[r.state]}</Badge>
              {r.stale && <Badge color="amber">plan changed since</Badge>}
              {firstPerJob.has(r.id) && CAN_TAKE_OVER.has(r.state) && (
                <Button size="sm" variant="primary" loading={takeover.isPending && takeover.variables === r.jobId} onClick={() => takeover.mutate(r.jobId)} title={r.windowOpen ? 'Bring the filled form onto your screen (nothing refilled)' : 'Open Chrome, fill this form while you watch, then finish and submit it yourself'}>
                  Take over
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => onOpen(r.jobId)}>Open</Button>
              {r.hasScreenshot && (
                <Button size="sm" variant="ghost" onClick={() => openBlob(`/jobs/${r.jobId}/application/run/screenshot`).catch((e) => toast((e as Error).message, 'error'))}>
                  Screenshot
                </Button>
              )}
            </li>
          );
        })}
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
            <h1>Applying.</h1>
            <p className="page-description">What the app is filling right now, the questions it left for you, and its recent runs.</p>
          </div>
        </div>
        {!d ? (
          <p className="text-sm text-slate-400">{q.error ? (q.error as Error).message : 'Loading…'}</p>
        ) : (
          <>
            <NowApplying run={d.active} onOpen={setOpenId} />
            <OpenQuestions data={d.openQuestions} onOpen={setOpenId} />
            <RecentRuns runs={d.recent.filter((r) => r.id !== d.active?.id)} onOpen={setOpenId} />
          </>
        )}
      </div>
      {openId !== null && <JobPanel key={openId} id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}
