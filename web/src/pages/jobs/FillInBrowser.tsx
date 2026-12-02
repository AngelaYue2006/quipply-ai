import { useMutation } from '@tanstack/react-query';
import { api } from '../../api';
import { Badge, Button, Spinner, cx } from '../../components/ui';
import { useToast } from '../../components/toast';
import type { FillOutcome, FillResult } from '../../../../src/shared/apply';
import type { JobDetail } from '../../../../src/shared/job';

const OUTCOME: Record<FillOutcome, { icon: string; cls: string; label: string }> = {
  filled: { icon: '✓', cls: 'text-emerald-300', label: 'Filled' },
  needs_you: { icon: '!', cls: 'text-amber-300', label: 'Needs you' },
  left_for_you: { icon: '!', cls: 'text-amber-300', label: 'Left for you' },
  your_call: { icon: '✋', cls: 'text-sky-300', label: 'Your call' },
  failed: { icon: '×', cls: 'text-red-300', label: "Couldn't fill" },
  optional: { icon: '–', cls: 'text-slate-500', label: 'Optional, blank' },
};

/** Greenhouse only: fills this job's real application in a Chrome window and hands it to you. Never submits. */
export function FillInBrowser({ job }: { job: JobDetail }) {
  const toast = useToast();
  const fill = useMutation({
    mutationFn: () => api<FillResult>(`/jobs/${job.id}/fill-in-browser`, { method: 'POST' }),
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const r = fill.data;
  const left = r ? r.counts.needsYou + r.counts.leftForYou + r.counts.failed : 0;

  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-xs font-semibold tracking-wide text-slate-400 uppercase">Apply</h3>
        <Button size="sm" variant={r ? 'ghost' : 'primary'} loading={fill.isPending} onClick={() => fill.mutate()}>
          {r ? 'Fill again' : 'Fill in browser'}
        </Button>
      </div>

      {!r && !fill.isPending && (
        <p className="text-sm text-slate-400">
          Opens this job's real Greenhouse application in a Chrome window and fills it from your profile. It never clicks Submit and
          never uploads your resume: you review the window, then submit it yourself or close it.
        </p>
      )}
      {fill.isPending && (
        <p className="flex items-center gap-2 text-sm text-slate-300">
          <Spinner /> Filling the form in a Chrome window…
        </p>
      )}

      {r && (
        <div className="space-y-3">
          <div className="rounded-md border border-slate-800 bg-slate-950 px-3 py-2">
            <p className="text-sm text-slate-200">
              <span className="font-semibold">{r.counts.filled} answers filled</span> in the Chrome window. Nothing was submitted.
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {left > 0 && <Badge color="amber">{left} left for you (amber/red outline)</Badge>}
              {r.counts.yourCall > 0 && <Badge color="blue">{r.counts.yourCall} your call (blue outline)</Badge>}
            </div>
            <p className="mt-1.5 text-xs text-slate-400">Finish those in the window, then click Submit there yourself, or just close it.</p>
          </div>
          <ul className="divide-y divide-slate-800">
            {r.questions.map((q, i) => {
              const o = OUTCOME[q.outcome];
              return (
                <li key={i} className="flex gap-2.5 py-1.5">
                  <span aria-hidden className={cx('mt-0.5 w-4 shrink-0 text-center text-sm', o.cls)}>
                    {o.icon}
                  </span>
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="text-slate-200">
                      {q.label}
                      {q.required && <span className="ml-1 text-xs text-slate-400">· required</span>}
                      <span className="sr-only"> ({o.label})</span>
                    </p>
                    {q.answer && <p className="font-medium break-words text-slate-100">{q.answer}</p>}
                    {(q.source || q.note) && (
                      <p className="text-xs text-slate-400">
                        {q.source}
                        {q.source && q.note ? ' · ' : ''}
                        {q.note}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {left > 0 && (
            <p className="text-xs text-slate-400">
              <a href="#/profile" className="text-indigo-200 hover:underline">
                Add the missing answers to your profile
              </a>{' '}
              so the next fill covers them.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
