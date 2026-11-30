import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, openBlob } from '../../api';
import { Badge, Button, Input, Select } from '../../components/ui';
import { useToast } from '../../components/toast';
import { timeAgo } from '../../format';
import { ACTIVE_RUN_STATES, SUBMITTED_RUN_STATES, type ApplicationPlanView, type ApplicationView, type PlannedField, type RunState, type RunView } from '../../../../src/shared/apply';
import type { JobDetail } from '../../../../src/shared/job';

const SOURCE_LABEL = { profile: 'profile', memory: 'your answer', default: 'default', none: '' } as const;
const SOURCE_COLOR = { profile: 'green', memory: 'blue', default: 'gray', none: 'gray' } as const;
const SUPPORTED = new Set(['greenhouse', 'lever']);

const show = (v: PlannedField['value']) => (v === null ? '' : Array.isArray(v) ? v.join(', ') : v);

type Answerable = Pick<PlannedField, 'questionId' | 'type' | 'options' | 'label'>;

/** One field waiting for you: pick an option or type an answer. Saved for every job that asks it. */
export function AnswerBox({ f, onSaved }: { f: Answerable; onSaved: () => void }) {
  const toast = useToast();
  const [value, setValue] = useState('');
  const save = useMutation({
    mutationFn: () => api(`/apply/questions/${f.questionId}/answer`, { method: 'PUT', body: { value: f.type === 'multiselect' ? [value] : value } }),
    onSuccess: () => {
      toast('Saved. Every job that asks this question now uses it.', 'success');
      onSaved();
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const id = `answer-${f.questionId}`;
  if (f.type === 'file') return <p className="text-xs text-amber-200">Upload a default resume on your profile.</p>;
  return (
    <form className="mt-1 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (value.trim()) save.mutate(); }}>
      <label htmlFor={id} className="sr-only">Answer for {f.label}</label>
      {f.options.length > 0 ? (
        <Select id={id} value={value} onChange={(e) => setValue(e.target.value)} className="min-w-0 flex-1">
          <option value="">Choose…</option>
          {f.options.map((o) => <option key={o.value} value={o.label}>{o.label}</option>)}
        </Select>
      ) : (
        <Input id={id} value={value} onChange={(e) => setValue(e.target.value)} className="min-w-0 flex-1" placeholder={f.type === 'textarea' ? 'Your answer' : ''} />
      )}
      <Button size="sm" type="submit" loading={save.isPending} disabled={!value.trim()}>Save</Button>
    </form>
  );
}


export const RUN_LABEL: Record<RunState, string> = {
  queued: 'starting',
  opening: 'opening the form',
  filling: 'filling',
  needs_input: 'filled; some required fields need you',
  ready_for_review: 'filled; ready for your review',
  failed: 'failed',
  cancelled: 'cancelled',
  taking_over: 'your turn in the window',
  submitted: 'submitted',
  submit_unconfirmed: 'sent; no confirmation seen',
  abandoned: 'window closed; not submitted',
};
export const RUN_COLOR: Record<RunState, 'gray' | 'blue' | 'amber' | 'green' | 'red'> = {
  queued: 'blue', opening: 'blue', filling: 'blue', needs_input: 'amber', ready_for_review: 'green', failed: 'red', cancelled: 'gray',
  taking_over: 'amber', submitted: 'green', submit_unconfirmed: 'amber', abandoned: 'gray',
};
const ACTIVE = new Set<RunState>(ACTIVE_RUN_STATES);
const SENT = new Set<RunState>(SUBMITTED_RUN_STATES);

/** What to tell you after a takeover, in plain words. */
const TAKEOVER_NOTE: Partial<Record<RunState, { color: string; text: string }>> = {
  taking_over: { color: 'text-amber-200', text: 'Your turn: a Chrome window is open with the form filled. Finish the outlined fields, then click Submit in that window. The app is only watching and will record the result.' },
  submitted: { color: 'text-teal-200', text: 'Submitted by you. The job is marked Applied.' },
  submit_unconfirmed: { color: 'text-amber-200', text: 'The application was sent, but no confirmation page appeared. Check your email before trying again.' },
  abandoned: { color: 'text-slate-400', text: 'The window was closed without submitting. Your answers are kept; open it again any time.' },
};

/** A2: fill the form in a background browser. Never submits; you review the result here. */
function RunSection({ job, plan }: { job: JobDetail; plan: ApplicationPlanView }) {
  const toast = useToast();
  const qc = useQueryClient();
  const key = ['application-run', job.id];
  const [allowIncomplete, setAllowIncomplete] = useState(false);
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<{ run: RunView | null }>(`/jobs/${job.id}/application/run`),
    // Refresh the view only while a run is in progress and this panel is open.
    refetchInterval: (query) => (query.state.data?.run && ACTIVE.has(query.state.data.run.state) ? 1500 : false),
  });
  const start = useMutation({
    mutationFn: () => api<{ run: RunView; started: boolean }>(`/jobs/${job.id}/application/run`, { body: { allowIncomplete } }),
    onSuccess: (r) => {
      qc.setQueryData(key, { run: r.run });
      if (!r.started) toast('Nothing changed since the last fill, so it was kept.', 'info');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const cancel = useMutation({
    mutationFn: () => api<{ run: RunView | null }>(`/jobs/${job.id}/application/run/cancel`, { body: {} }),
    onSuccess: (r) => qc.setQueryData(key, r),
  });
  const takeover = useMutation({
    mutationFn: () => api<{ run: RunView; started: boolean }>(`/jobs/${job.id}/application/takeover`, { body: {} }),
    onSuccess: (r) => qc.setQueryData(key, { run: r.run }),
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const closeWindow = useMutation({
    mutationFn: () => api<{ run: RunView | null }>(`/jobs/${job.id}/application/takeover/end`, { body: {} }),
    onSuccess: (r) => qc.setQueryData(key, r),
  });
  const run = q.data?.run ?? null;
  const active = run ? ACTIVE.has(run.state) : false;
  const sent = run ? SENT.has(run.state) : false;
  const supported = plan.ats === 'greenhouse' || plan.ats === 'lever';
  // Lever forms are filled by the apply agent, which may answer questions the plan couldn't.
  const byAgent = plan.ats === 'lever';
  const canStart = supported && !active && !sent && (byAgent || plan.status === 'ready' || allowIncomplete);
  const canTakeOver = supported && !active && !sent;
  // A background run that needs you keeps its filled form in an off-screen window; Take over shows that same window.
  const waiting = Boolean(run && run.mode === 'background' && run.windowOpen && !run.stale);
  const note = run ? TAKEOVER_NOTE[run.state] : undefined;

  return (
    <div className="mt-4 rounded-md border border-slate-800 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-medium text-slate-200">Fill the form</h4>
        {run && <Badge color={RUN_COLOR[run.state]}>{RUN_LABEL[run.state]}</Badge>}
        {run?.stale && !active && <Badge color="amber">plan changed since</Badge>}
        <div className="flex-1" />
        {active && run?.state === 'taking_over' ? (
          <Button size="sm" variant="ghost" loading={closeWindow.isPending} onClick={() => closeWindow.mutate()}>Close window</Button>
        ) : active ? (
          <Button size="sm" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate()}>Cancel</Button>
        ) : (
          <>
            <Button size="sm" variant="ghost" loading={start.isPending} disabled={!canStart} onClick={() => start.mutate()} title="Fill in a hidden browser and stop; nothing for you to do in a window">
              {run?.mode === 'background' ? 'Fill again in background' : 'Fill in background'}
            </Button>
            {waiting && (
              <Button size="sm" variant="ghost" loading={closeWindow.isPending} onClick={() => closeWindow.mutate()} title="Close the hidden window with the filled form">
                Discard
              </Button>
            )}
            <Button size="sm" variant="primary" loading={takeover.isPending} disabled={!canTakeOver} onClick={() => takeover.mutate()} title={waiting ? 'Bring the filled form onto your screen and finish it' : 'Open Chrome, fill the form while you watch, then you finish and submit'}>
              {waiting ? 'Take over' : 'Fill in a window'}
            </Button>
          </>
        )}
      </div>
      {waiting && (
        <p className="mt-2 text-xs text-teal-200">The filled form is waiting in a hidden Chrome window. <strong>Take over</strong> brings that same window onto your screen, with nothing refilled, so you finish the rest and click Submit.</p>
      )}
      {note && <p className={`mt-2 text-xs ${note.color}`}>{note.text}</p>}
      {!supported && <p className="mt-2 text-xs text-slate-400">Filling supports Greenhouse and Lever so far.</p>}
      {byAgent && (
        <p className="mt-2 text-xs text-slate-400">
          The apply agent fills this form. Your profile and saved answers come first; for questions it doesn't recognize, the model only says which of your answers fits (it never sees your answers or writes one). Work authorization, sponsorship and EEO questions never go to the model. Anything left is outlined for you.
        </p>
      )}
      {supported && !byAgent && plan.status === 'needs_input' && !active && !sent && (
        <label className="mt-2 flex items-center gap-2 text-xs text-slate-300">
          <input type="checkbox" checked={allowIncomplete} onChange={(e) => setAllowIncomplete(e.target.checked)} />
          Fill anyway and leave the {plan.counts.needs_input} field(s) that need you empty
        </label>
      )}
      <p className="mt-2 text-xs text-slate-500">
        <strong className="text-slate-400">Fill in a window</strong> opens Chrome, fills the form while you watch, outlines anything left for you, and hands over: you finish and click Submit. <strong className="text-slate-400">Fill in background</strong> fills in a hidden browser and stops. The app never clicks Submit itself. Your default resume uploads to the company's site (Greenhouse or Lever) when it's attached, under its original file name.
      </p>
      {run && (
        <>
          <p className="mt-2 text-xs text-slate-400">
            {run.counts.filled} filled · {run.counts.failed} failed · {run.counts.skipped} skipped · started {timeAgo(run.startedAt)}
            {run.captcha && <span className="text-amber-200"> · CAPTCHA on page: {run.captcha} (never touched)</span>}
          </p>
          {run.error && <p className="mt-1 text-xs text-red-300">{run.error}</p>}
          {run.hasScreenshot && !active && (
            <Button size="sm" variant="ghost" className="mt-1" onClick={() => openBlob(`/jobs/${job.id}/application/run/screenshot`).catch((e) => toast((e as Error).message, 'error'))}>
              View screenshot
            </Button>
          )}
          {run.fields.some((f) => f.status !== 'skipped') && (
            <ul className="mt-2 divide-y divide-slate-800 rounded-md border border-slate-800">
              {run.fields
                .filter((f) => f.status !== 'skipped')
                .sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed'))
                .map((f) => (
                  <li key={f.key} className="flex items-start gap-2 px-3 py-1.5 text-xs">
                    <span className="min-w-0 flex-1 text-slate-300">
                      {f.label}
                      {f.source === 'agent' && f.status === 'filled' && (
                        <span className="ml-1 text-teal-300" title={f.note}>
                          · agent
                        </span>
                      )}
                    </span>
                    <span className="min-w-0 max-w-[45%] truncate text-slate-100" title={f.readBack ?? ''}>{f.readBack ?? '—'}</span>
                    <Badge color={f.status === 'filled' ? 'green' : 'red'}>{f.status === 'filled' ? 'filled' : 'failed'}</Badge>
                  </li>
                ))}
            </ul>
          )}
          {run.fields.some((f) => f.status === 'failed') && <p className="mt-1 text-xs text-slate-500">Failed fields: {run.fields.filter((f) => f.status === 'failed').map((f) => `${f.label} (${f.note})`).join('; ')}</p>}
        </>
      )}
    </div>
  );
}

/** Auto-apply milestone A1: read the form without a browser and show how each field would be answered. */
export function ApplicationPanel({ job }: { job: JobDetail }) {
  const toast = useToast();
  const qc = useQueryClient();
  const key = ['application', job.id];
  const q = useQuery({ queryKey: key, queryFn: () => api<ApplicationView>(`/jobs/${job.id}/application`) });
  const prepare = useMutation({
    mutationFn: (refresh: boolean) => api<ApplicationView>(`/jobs/${job.id}/application/prepare`, { body: { refresh } }),
    onSuccess: (v) => qc.setQueryData(key, v),
    onError: (e) => toast((e as Error).message, 'error'),
  });
  // A saved answer can change other jobs' plans too.
  const refetchAll = () => qc.invalidateQueries({ queryKey: ['application'] });
  const v = q.data;
  const supported = SUPPORTED.has(job.atsType);

  return (
    <section aria-labelledby={`apply-${job.id}`}>
      <div className="mb-2 flex items-center gap-2">
        <h3 id={`apply-${job.id}`} className="text-xs font-semibold tracking-wide text-slate-400 uppercase">Application</h3>
        {v?.state === 'planned' && (v.status === 'ready' ? <Badge color="green">ready to fill</Badge> : <Badge color="amber">{v.counts.needs_input} need you</Badge>)}
        <div className="flex-1" />
        {v?.state === 'planned' ? (
          <Button size="sm" variant="ghost" loading={prepare.isPending} onClick={() => prepare.mutate(true)}>Re-read form</Button>
        ) : (
          <Button size="sm" loading={prepare.isPending} disabled={!supported} onClick={() => prepare.mutate(false)}>Prepare application</Button>
        )}
      </div>

      {!supported && v?.state !== 'planned' && (
        <p className="text-sm text-slate-400">Auto-apply reads Greenhouse and Lever forms so far{job.atsType === 'ashby' ? '; Ashby comes with the browser step' : ''}.</p>
      )}
      {supported && v?.state === 'none' && (
        <p className="text-sm text-slate-400">Reads the application form without opening it and answers what it can from your profile. Nothing is filled or submitted.</p>
      )}
      {v?.state === 'error' && <p className="rounded-md border border-red-900 bg-red-950/40 p-3 text-sm text-red-200">{v.error}</p>}

      {v?.state === 'planned' && (
        <>
          <p className="mb-2 text-xs text-slate-400">
            {v.counts.answered} answered · {v.counts.needs_input} need you · {v.counts.blank} left blank · form read {timeAgo(v.formFetchedAt)}
            {v.lastRefreshError && <span className="text-amber-200"> · last re-read failed: {v.lastRefreshError}</span>}
          </p>
          <ul className="divide-y divide-slate-800 rounded-md border border-slate-800">
            {[...v.fields]
              .filter((f) => f.status !== 'auto')
              .sort((a, b) => Number(b.status === 'needs_input') - Number(a.status === 'needs_input'))
              .map((f) => (
                <li key={f.key} className="px-3 py-2 text-sm">
                  <div className="flex items-start gap-2">
                    <span className="min-w-0 flex-1 text-slate-300">
                      {f.label}
                      {f.required && <span className="text-amber-300"> *</span>}
                    </span>
                    {f.status === 'answered' && <Badge color={SOURCE_COLOR[f.source]}>{SOURCE_LABEL[f.source]}</Badge>}
                    {f.status === 'needs_input' && <Badge color="amber">needs you</Badge>}
                    {f.status === 'blank' && <Badge>blank</Badge>}
                  </div>
                  {f.status === 'answered' && <p className="mt-0.5 break-words text-slate-100">{show(f.value)}</p>}
                  {f.status !== 'answered' && <p className="mt-0.5 text-xs text-slate-500">{f.note}{f.sensitive ? ' · sensitive: only you or your profile answer this' : ''}</p>}
                  {f.status === 'needs_input' && <AnswerBox f={f} onSaved={refetchAll} />}
                </li>
              ))}
          </ul>
          <RunSection job={job} plan={v} />
        </>
      )}
    </section>
  );
}
