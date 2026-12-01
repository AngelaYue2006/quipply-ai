import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { Button } from '../../components/ui';
import { useToast } from '../../components/toast';

type Found = { kind: 'code'; code: string; masked: string; senderDomain: string } | { kind: 'link'; url: string; senderDomain: string };

/**
 * Manual mode: while you finish a form in the window and the site asks for an emailed code, the app reads it from
 * Gmail (Settings › Email) and shows it here masked, with a copy button. Refreshes only while `active`.
 * Mount in the job panel's run section next to the takeover controls: <EmailCodeNotice jobId={job.id} active={run.state === 'taking_over'} />
 */
export function EmailCodeNotice({ jobId, active }: { jobId: number; active: boolean }) {
  const toast = useToast();
  const q = useQuery({
    queryKey: ['email-code', jobId],
    queryFn: () => api<{ found: Found | null }>(`/jobs/${jobId}/application/email-code`),
    enabled: active,
    refetchInterval: (query) => (active && !query.state.data?.found ? 3000 : false),
  });
  const f = q.data?.found;
  if (!active || !f) return null;
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => toast('Copied.', 'success'),
      () => toast("Couldn't copy.", 'error'),
    );
  return (
    <div role="status" className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-teal-500/40 bg-teal-500/10 px-3 py-2 text-xs text-teal-100">
      {f.kind === 'code' ? (
        <>
          <span>
            Code received: <strong className="font-mono">{f.masked}</strong> (from {f.senderDomain})
          </span>
          <Button size="sm" variant="primary" onClick={() => void copy(f.code)}>Copy code</Button>
        </>
      ) : (
        <>
          <span>Verification link received from {f.senderDomain}.</span>
          <Button size="sm" variant="ghost" onClick={() => void copy(f.url)}>Copy link</Button>
        </>
      )}
    </div>
  );
}
