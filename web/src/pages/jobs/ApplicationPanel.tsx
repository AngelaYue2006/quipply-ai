import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, openBlob } from '../../api';
import { Badge, Button, Input, Select } from '../../components/ui';
import { useToast } from '../../components/toast';
import { timeAgo } from '../../format';
import { ACTIVE_RUN_STATES, SUBMITTED_RUN_STATES, type ApplicationPlanView, type ApplicationView, type PlannedField, type RunState, type RunView } from '../../../../src/shared/apply';
import type { JobDetail } from '../../../../src/shared/job';
import { EmailCodeNotice } from './EmailCodeNotice';

const SOURCE_LABEL = { profile: 'profile', memory: 'your answer', default: 'default', none: '', agent: 'AI-chosen, review' } as const;
const SOURCE_COLOR = { profile: 'green', memory: 'blue', default: 'gray', none: 'gray', agent: 'violet' } as const;
const SUPPORTED = new Set(['greenhouse', 'lever']);

const show = (v: PlannedField['value']) => (v === null ? '' : Array.isArray(v) ? v.join(', ') : v);

type SubmitMode = 'manual' | 'dashboard' | 'auto';
const FILL_BADGE = { filled: 'green', failed: 'red', unverified: 'amber', skipped: 'gray' } as const;

/** Before the app presses Submit: every answer it filled, sensitive ones and statements highlighted. */
function SubmitConfirm({ run, onCancel, onConfirm, busy }: { run: RunView; onCancel: () => void; onConfirm: () => void; busy: boolean }) {
  const filled = run.fields.filter((f) => f.status === 'filled');
  return (
    <div className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/5 p-3" role="region" aria-label="Check before submitting">
      <p className="text-sm font-medium text-amber-100">Check every answer before the app presses Submit</p>
      <p className="mt-1 text-xs text-amber-100/80">
        These are sent in your name. Highlighted rows are sensitive (work authorization, EEO) or statements. If a CAPTCHA or an error appears, the window opens
        for you instead; nothing is retried.
      </p>
      <ul className="relative mt-2 max-h-72 divide-y divide-slate-800 overflow-y-auto rounded-md border border-slate-800">
        {filled.map((f) => (
          <li key={f.key} className={`flex items-start gap-2 px-3 py-1.5 text-xs ${f.sensitive || f.attestation ? 'bg-amber-500/10' : ''}`}>
            <span className="min-w-0 flex-1 text-slate-300">
              {f.label}
              {(f.sensitive || f.attestation) && <span className="ml-1 text-amber-200">· {f.attestation ? 'statement' : 'sensitive'}</span>}
            </span>
            <span className="min-w-0 max-w-[50%] break-words text-slate-100">{f.readBack ?? '—'}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>Not yet</Button>
        <Button size="sm" variant="primary" loading={busy} onClick={onConfirm}>Submit application</Button>
      </div>
    </div>
  );
}

/** Finish in your own browser: every planned answer with a copy button, and the posting's link. */
function CopyAnswers({ job, plan }: { job: JobDetail; plan: ApplicationPlanView }) {
  const toast = useToast();
  const rows = plan.fields.filter((f) => f.status === 'answered' && f.type !== 'file' && f.type !== 'hidden');
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => toast('Copied.', 'success'),
      () => toast("Couldn't copy; select the text instead.", 'error'),
    );
  return (
    <div className="mt-3 rounded-md border border-slate-800 p-3">
      <p className="text-xs text-slate-300">
        Open the posting in your usual browser and paste your answers.{' '}
        <a className="inline-block py-1 text-accent underline underline-offset-2" href={job.url} target="_blank" rel="noreferrer noopener">Open the posting</a>
      </p>
      <ul className="relative mt-2 max-h-72 divide-y divide-slate-800 overflow-y-auto rounded-md border border-slate-800">
        {rows.map((f) => (
          <li key={f.key} className="flex items-center gap-2 px-3 py-1.5 text-xs">
            <span className="min-w-0 flex-1 text-slate-400">{f.label}</span>
            <span className="min-w-0 max-w-[45%] truncate text-slate-100" title={show(f.value)}>{show(f.value)}</span>
            <Button size="sm" variant="ghost" onClick={() => void copy(show(f.value))} aria-label={`Copy answer for ${f.label}`}>Copy</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Answerable = Pick<PlannedField, 'questionId' | 'type' | 'options' | 'label'>;

/** One field waiting for you: pick an option or type an answer. Saved for every job that asks it. */
export function AnswerBox({ f, onSaved, wordings }: { f: Answerable; onSaved: () => void; wordings?: string[] }) {
  const toast = useToast();
  const [value, setValue] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api<{ savedTo?: string }>(`/apply/questions/${f.questionId}/answer`, { method: 'PUT', body: { value: f.type === 'multiselect' ? [value] : value, ...(wordings?.length ? { wordings } : {}) } }),
    onSuccess: (r) => {
      toast(`Saved to your profile${r?.savedTo ? ` (${r.savedTo})` : ''}. Every job that asks this question, in any wording, uses it.`, 'success');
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
      <Button size="sm" type="submit" variant={value.trim() ? 'primary' : 'ghost'} loading={save.isPending} disabled={!value.trim()}>Save</Button>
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
  submitting: 'submitting now',
  submitted: 'submitted',
  submit_unconfirmed: 'sent; no confirmation seen',
  abandoned: 'window closed; not submitted',
};
export const RUN_COLOR: Record<RunState, 'gray' | 'blue' | 'amber' | 'green' | 'red'> = {
  queued: 'blue', opening: 'blue', filling: 'blue', needs_input: 'amber', ready_for_review: 'green', failed: 'red', cancelled: 'gray',
  taking_over: 'amber', submitting: 'blue', submitted: 'green', submit_unconfirmed: 'amber', abandoned: 'gray',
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
  const settingsQ = useQuery({ queryKey: ['settings'], queryFn: () => api<{ settings: { submitMode: SubmitMode } }>('/settings') });
  const submitMode: SubmitMode = settingsQ.data?.settings.submitMode ?? 'manual';
  const [confirming, setConfirming] = useState(false);
  const [copying, setCopying] = useState(false);
  const submit = useMutation({
    mutationFn: () => api<{ run: RunView }>(`/jobs/${job.id}/application/submit`, { body: { confirm: true } }),
    onSuccess: (r) => {
      qc.setQueryData(key, { run: r.run });
      setConfirming(false);
      toast(r.run.state === 'submitted' ? 'Submitted. The job is marked Applied.' : RUN_LABEL[r.run.state], r.run.state === 'submitted' ? 'success' : 'info');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const refill = useMutation({
    mutationFn: () => api<{ run: RunView | null }>(`/jobs/${job.id}/application/refill`, { body: {} }),
    onSuccess: (r) => qc.setQueryData(key, r),
    onError: (e) => toast((e as Error).message, 'error'),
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
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {active && run?.state === 'taking_over' ? (
          <>
            {run.wiped && (
              <Button size="sm" variant="primary" loading={refill.isPending} onClick={() => refill.mutate()} title="The site cleared the form after a refused submit: fill it again in the same window">
                Refill
              </Button>
            )}
            <Button size="sm" variant="ghost" loading={closeWindow.isPending} onClick={() => closeWindow.mutate()}>Close window</Button>
          </>
        ) : run?.state === 'submitting' ? (
          <span className="text-xs text-slate-400">Pressing Submit; this can’t be cancelled.</span>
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
            <Button size="sm" variant={run?.submitReady && submitMode !== 'manual' ? 'ghost' : 'primary'} loading={takeover.isPending} disabled={!canTakeOver} onClick={() => takeover.mutate()} title={waiting ? 'Bring the filled form onto your screen and finish it' : 'Open Chrome, fill the form while you watch, then you finish and submit'}>
              {waiting ? 'Take over' : 'Fill in a window'}
            </Button>
            {run?.submitReady && submitMode !== 'manual' && (
              <Button size="sm" variant="primary" disabled={confirming} onClick={() => setConfirming(true)} title="Check every answer, then the app presses this form's Submit button once">
                Submit…
              </Button>
            )}
          </>
        )}
      </div>
      {confirming && run?.submitReady && <SubmitConfirm run={run} busy={submit.isPending} onCancel={() => setConfirming(false)} onConfirm={() => submit.mutate()} />}
      {run?.wiped && run.state === 'taking_over' && (
        <p className="mt-2 text-xs text-amber-200">The site refused the submit and cleared the form. Press <strong>Refill</strong> to put your answers back in the same window, then submit there yourself. Nothing is retried automatically.</p>
      )}
      {waiting && (
        <p className="mt-2 text-xs text-teal-200">The filled form is waiting in a hidden Chrome window. <strong>Take over</strong> brings that same window onto your screen, with nothing refilled, so you finish the rest and click Submit.</p>
      )}
      {note && !(run?.wiped && run.state === 'taking_over') && <p className={`mt-2 text-xs ${note.color}`}>{note.text}</p>}
      {run && <EmailCodeNotice jobId={job.id} active={run.state === 'taking_over'} />}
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
        <strong className="text-slate-400">Fill in a window</strong> opens Chrome, fills the form while you watch, outlines anything left for you, and hands over: you finish and click Submit. <strong className="text-slate-400">Fill in background</strong> fills in a hidden browser and stops.{' '}
        {submitMode === 'manual'
          ? 'The app never clicks Submit itself (Settings › Applying).'
          : submitMode === 'dashboard'
            ? 'When a form is fully filled, Submit… lets you approve every answer before the app presses Submit once.'
            : 'Automatic mode is on: a fully verified Greenhouse or Lever form is submitted by itself (daily cap, one per company); anything uncertain stops for you.'}{' '}
        Your default resume uploads to the company's site when it's attached, under its original file name.
      </p>
      <Button size="sm" variant="ghost" className="mt-1 -ml-3" aria-expanded={copying} onClick={() => setCopying((c) => !c)} title="Every answer with a copy button, to paste into the posting in your usual browser">
        {copying ? 'Hide answers' : 'Finish in your own browser'}
      </Button>
      {copying && <CopyAnswers job={job} plan={plan} />}
      {run && (
        <>
          <p className="mt-2 text-xs text-slate-400">
            {run.counts.filled} filled · {run.counts.failed} failed{run.counts.unverified ? ` · ${run.counts.unverified} unverified` : ''} · {run.counts.skipped} skipped · started {timeAgo(run.startedAt)}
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
                        <span className={f.aiChosen ? 'ml-1 text-violet-200' : 'ml-1 text-teal-300'} title={f.note}>
                          · {f.aiChosen ? 'AI-chosen, review' : 'agent'}
                        </span>
                      )}
                    </span>
                    <span className="min-w-0 max-w-[45%] truncate text-slate-100" title={f.readBack ?? ''}>{f.readBack ?? '—'}</span>
                    <Badge color={FILL_BADGE[f.status]}>{f.status === 'unverified' ? 'check it' : f.status}</Badge>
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
  // AI suggestions (Settings › Applying): situational multiple-choice questions only, never sensitive ones.
  const settingsQ = useQuery({ queryKey: ['settings'], queryFn: () => api<{ settings: { contextualAnswers?: boolean } }>('/settings') });
  const suggestable =
    v?.state === 'planned'
      ? v.fields.filter((f) => !f.sensitive && !f.attestation && f.options.length > 0 && f.status === 'needs_input' && (!f.canonicalId || ['location', 'city', 'state', 'country'].includes(f.canonicalId))).length
      : 0;
  const suggest = useMutation({
    mutationFn: () => api<{ asked: number; chosen: number; notApplicable: number; rejected: number }>(`/jobs/${job.id}/application/suggest`, { body: {} }),
    onSuccess: (r) => {
      void refetchAll();
      void qc.invalidateQueries({ queryKey: ['apply-overview'] });
      toast(`AI picked ${r.chosen} of ${r.asked}; ${r.notApplicable} had no fitting option${r.rejected ? `; ${r.rejected} refused (not an option)` : ''}. Each is marked “AI-chosen, review”.`, 'success');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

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
          {settingsQ.data?.settings.contextualAnswers && suggestable > 0 && (
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <Button size="sm" loading={suggest.isPending} onClick={() => suggest.mutate()}>Suggest with AI ({suggestable})</Button>
              <span>One model call, from your location, relocation, date and term facts only. You review each pick.</span>
            </div>
          )}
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
                  {f.status === 'answered' && f.aiChosen && <p className="mt-0.5 text-xs text-violet-200">{f.note}. Save your own answer below to replace it.</p>}
                  {f.status === 'answered' && f.aiChosen && <AnswerBox f={f} onSaved={refetchAll} />}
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
