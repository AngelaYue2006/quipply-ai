import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { Badge, Button, Card, Input } from '../../components/ui';
import { useToast } from '../../components/toast';
import type { ProfileCoverage } from '../../../../src/shared/apply';
import type { BankEntry, Profile } from '../../../../src/shared/profile';

type Stored = { data: Profile; version: number };

/**
 * Profile › Application answers (brief 05): your answers to questions the profile has no field for, one per unique
 * question, used for every wording of it. Edit or delete them here; new ones come from Applying › Needs your answers.
 */
export function ApplicationAnswersSection({ p }: { p: Profile }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [openKey, setOpenKey] = useState<string | null>(null);
  useEffect(() => setDraft({}), [p.answerBank]);
  const save = useMutation({
    mutationFn: (bank: BankEntry[]) => api<Stored>('/profile/sections/answerBank', { method: 'PUT', body: bank }),
    onSuccess: (saved) => {
      qc.setQueryData(['profile'], saved);
      void qc.invalidateQueries({ queryKey: ['application'] });
      void qc.invalidateQueries({ queryKey: ['apply-overview'] });
      void qc.invalidateQueries({ queryKey: ['profile-coverage'] });
      toast('Application answers saved.', 'success');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const bank = p.answerBank;
  const show = (v: BankEntry['answer']) => (Array.isArray(v) ? v.join(', ') : v);
  const dirty = Object.keys(draft).length > 0;
  const commit = () =>
    save.mutate(
      bank.map((b) => {
        const next = draft[b.key];
        if (next === undefined) return b;
        return { ...b, answer: Array.isArray(b.answer) ? next.split(',').map((s) => s.trim()).filter(Boolean) : next, updatedAt: Date.now() };
      }).filter((b) => (Array.isArray(b.answer) ? b.answer.length > 0 : b.answer.trim() !== '')),
    );
  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          Application answers
          <Badge color="violet">you only</Badge>
        </span>
      }
      description="Your answers to form questions the profile has no field for. One answer per question, used for every wording of it. Answer new ones on the Applying page."
      actions={
        <>
          {dirty && <span className="text-xs text-amber-200">Unsaved changes</span>}
          <Button size="sm" variant="primary" disabled={!dirty} loading={save.isPending} onClick={commit}>
            Save
          </Button>
        </>
      }
    >
      {bank.length === 0 ? (
        <p className="text-sm text-slate-400">No saved answers yet. Questions you answer under Applying › Needs your answers land here.</p>
      ) : (
        <ul className="-mx-6 -my-5 divide-y divide-slate-800">
          {bank.map((b) => (
            <li key={b.key} className="px-6 py-3" data-ui="bank-entry">
              <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 text-sm text-slate-100">{b.question}</p>
                {b.sensitive && <Badge color="amber">sensitive</Badge>}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Delete the answer to ${b.question}`}
                  onClick={() => {
                    if (confirm(`Delete your answer to “${b.question}”? Forms that ask it will wait for you again.`)) save.mutate(bank.filter((x) => x.key !== b.key));
                  }}
                >
                  Delete
                </Button>
              </div>
              <label className="sr-only" htmlFor={`bank-${b.key}`}>Answer to {b.question}</label>
              <Input
                id={`bank-${b.key}`}
                className="mt-1"
                value={draft[b.key] ?? show(b.answer)}
                onChange={(e) => setDraft((d) => ({ ...d, [b.key]: e.target.value }))}
              />
              {b.wordings.length > 0 && (
                <button type="button" className="mt-1 inline-block py-1 text-[11px] text-slate-400 underline decoration-slate-600 underline-offset-2 hover:text-accent" aria-expanded={openKey === b.key} onClick={() => setOpenKey(openKey === b.key ? null : b.key)}>
                  {b.wordings.length} wording{b.wordings.length === 1 ? '' : 's'} seen
                </button>
              )}
              {openKey === b.key && (
                <ul className="mt-1 space-y-0.5 border-l border-slate-800 pl-3 text-[11px] text-slate-400">
                  {b.wordings.map((w) => (
                    <li key={w}>“{w}”</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** "What your profile can answer": empty fields ranked by how many questions on your board need them. */
export function CoverageCard() {
  const q = useQuery({ queryKey: ['profile-coverage'], queryFn: () => api<ProfileCoverage>('/profile/coverage') });
  const d = q.data;
  if (!d) return null;
  const jump = (path: string) => {
    const section = path.split('.')[0]!;
    document.getElementById(`profile-${section}`)?.scrollIntoView({ block: 'start' });
  };
  return (
    <Card title="What your profile can answer" description="Empty profile fields, ranked by how many questions on the forms of your board's jobs need them. Fill one and every form that asks re-plans locally.">
      {d.fields.length === 0 ? (
        <p className="text-sm text-slate-400">{d.total ? 'No empty field holds up a question on your board.' : 'Prepare an application (a job’s panel) to see what your profile answers.'}</p>
      ) : (
        <ul className="-mx-6 -mt-5 divide-y divide-slate-800" data-ui="coverage">
          {d.fields.slice(0, 12).map((f) => (
            <li key={f.path} className="px-6 py-2">
              <button type="button" className="text-left text-sm text-slate-200 hover:text-accent" onClick={() => jump(f.path)}>
                <strong className="font-medium">{f.label}</strong> is empty: {f.questions} question{f.questions === 1 ? '' : 's'} on your board need{f.questions === 1 ? 's' : ''} it ({f.jobs} job{f.jobs === 1 ? '' : 's'})
              </button>
              {f.examples.length > 0 && <p className="mt-0.5 truncate text-[11px] text-slate-500">e.g. {f.examples.map((e) => `“${e}”`).join(', ')}</p>}
            </li>
          ))}
        </ul>
      )}
      {d.total > 0 && <p className="mt-6 text-[11px] text-slate-500">{d.answered} of {d.total} questions on your board are answered.</p>}
    </Card>
  );
}
