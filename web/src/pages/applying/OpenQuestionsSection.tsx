import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { Badge, Button, Card } from '../../components/ui';
import { useToast } from '../../components/toast';
import type { OpenQuestion } from '../../../../src/shared/apply';
import { AnswerBox } from '../jobs/ApplicationPanel';

const KEY = ['apply-overview'];

type Suggested = { asked: number; chosen: number; notApplicable: number; rejected: number; notAFit: number };

/**
 * Applying › Needs your answers (brief 05): one row per unique question across the jobs in play, however each form
 * words it. One answer is saved to your profile (a profile field, or Profile › Application answers) and every
 * wording uses it. Dismiss hides a question (it still waits on the form, outlined at takeover).
 */
export function OpenQuestionsSection({ data, suggestions, onOpen }: { data: OpenQuestion[]; suggestions: boolean; onOpen: (id: number) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [showDismissed, setShowDismissed] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const dismiss = useMutation({
    mutationFn: (b: { key: string; jobId?: number; undo?: boolean }) => api('/apply/questions/dismiss', { body: b }),
    onSuccess: (_r, b) => {
      void refresh();
      if (!b.undo) toast(b.jobId ? 'Not needed for this job.' : 'Dismissed. It stays empty on the form; Show dismissed brings it back.', 'info', { action: { label: 'Undo', run: () => dismiss.mutate({ ...b, undo: true }) } });
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const visible = data.filter((q) => showDismissed || !q.dismissed);
  const hidden = data.length - data.filter((q) => !q.dismissed).length;
  const suggestKeys = visible.filter((q) => q.canSuggest && !q.dismissed).map((q) => q.key!).filter(Boolean);
  const suggest = useMutation({
    mutationFn: () => api<Suggested>('/apply/questions/suggest', { body: { keys: suggestKeys } }),
    onSuccess: (r) => {
      void refresh();
      toast(r.asked ? `AI picked ${r.chosen} of ${r.asked}; ${r.notApplicable} had no fitting option${r.rejected ? `, ${r.rejected} answer(s) were refused (not an option)` : ''}. Review them in each job.` : 'Nothing to suggest.', 'success');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  return (
    <Card
      title="Needs your answers"
      description="Questions your profile can't answer yet, one row per question however each form words it. Answer once: it's saved to your profile and every job uses it."
      actions={
        <>
          {hidden > 0 && (
            <Button size="sm" variant="ghost" aria-pressed={showDismissed} onClick={() => setShowDismissed((s) => !s)}>
              {showDismissed ? 'Hide dismissed' : `Show dismissed (${hidden})`}
            </Button>
          )}
          {suggestions && suggestKeys.length > 0 && (
            <Button size="sm" loading={suggest.isPending} onClick={() => suggest.mutate()} title="One model call picks an option for the multiple-choice questions here, from your city, state, country, relocation, remote, date and term facts only. Never for sensitive questions.">
              Suggest with AI ({suggestKeys.length})
            </Button>
          )}
        </>
      }
    >
      {visible.length === 0 ? (
        <p className="text-sm text-slate-400">{data.length ? 'Every question here is dismissed.' : 'Nothing waiting. Jobs you marked Interested have everything they need.'}</p>
      ) : (
        <ul className="-mx-6 -my-5 divide-y divide-slate-800">
          {visible.map((q) => (
            <QuestionRow key={q.key ?? q.questionId} q={q} onOpen={onOpen} onDismiss={(b) => dismiss.mutate(b)} onSaved={refresh} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function QuestionRow({ q, onOpen, onDismiss, onSaved }: { q: OpenQuestion; onOpen: (id: number) => void; onDismiss: (b: { key: string; jobId?: number; undo?: boolean }) => void; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const wordings = q.wordings ?? [q.label];
  const key = q.key ?? '';
  return (
    <li className={`px-6 py-3${q.dismissed ? ' opacity-60' : ''}`} data-ui="open-question">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-slate-100">{q.canonical ?? q.label}</p>
          <p className="mt-0.5 text-[11px] text-slate-400">
            <button type="button" className="inline-block py-1 underline decoration-slate-600 underline-offset-2 hover:text-accent" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              {q.jobs.length} job{q.jobs.length === 1 ? '' : 's'} · {wordings.length} wording{wordings.length === 1 ? '' : 's'}
            </button>
            {q.savesTo && <span> · saves to {q.savesTo}</span>}
          </p>
        </div>
        {q.sensitive && <Badge color="amber">sensitive: only you answer this</Badge>}
        {q.dismissed && <Badge>dismissed</Badge>}
        {key && (
          <Button size="sm" variant="ghost" onClick={() => onDismiss({ key, undo: q.dismissed })} title={q.dismissed ? 'Show it again' : 'Not needed: hide it everywhere. It stays empty on the form, outlined for you at takeover.'}>
            {q.dismissed ? 'Restore' : 'Dismiss'}
          </Button>
        )}
      </div>
      {open && (
        <ul className="mt-1 space-y-0.5 border-l border-slate-800 pl-3 text-[11px] text-slate-400" aria-label="Wordings seen">
          {wordings.map((w) => (
            <li key={w}>“{w}”</li>
          ))}
        </ul>
      )}
      <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
        Asked by
        {q.jobs.map((j) => (
          <span key={j.jobId} className={`inline-flex items-center rounded-full border border-slate-800${j.dismissed ? ' line-through opacity-60' : ''}`}>
            <button type="button" className="min-h-8 pl-2.5 pr-1 hover:text-accent" onClick={() => onOpen(j.jobId)} title={j.label}>
              {j.company}
            </button>
            {key && (
              <button
                type="button"
                className="inline-flex min-h-8 min-w-8 items-center justify-center text-slate-500 hover:text-accent"
                aria-label={j.dismissed ? `Restore for ${j.company}` : `Not needed for ${j.company}`}
                title={j.dismissed ? 'Needed again for this job' : 'Not needed for this job'}
                onClick={() => onDismiss({ key, jobId: j.jobId, undo: j.dismissed })}
              >
                {j.dismissed ? '↺' : '×'}
              </button>
            )}
          </span>
        ))}
      </p>
      <AnswerBox f={q} wordings={wordings} onSaved={onSaved} />
    </li>
  );
}
