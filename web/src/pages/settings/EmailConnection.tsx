import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { Badge, Button, Card } from '../../components/ui';

type EmailStatus = { configured: boolean; address: string; senderDomains: string[] };
type Test = { ok: true; count: number } | { ok: false; error: string };

/**
 * Settings › Email: Gmail for emailed verification codes and links. Read-only IMAP with an app password from .env;
 * the app reads mail only while a run waits for a code, and never shows or sends email content anywhere.
 */
export function EmailConnection() {
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<{ email?: EmailStatus }>('/settings') });
  const test = useMutation({ mutationFn: () => api<Test>('/settings/email/test', { body: {} }) });
  const email = q.data?.email;
  if (!email) return null;
  const result = test.data;

  return (
    <Card
      title="Email"
      description="Lets the app read verification codes and links that job sites email you, so it can finish those steps."
      actions={
        <Button size="sm" variant="ghost" loading={test.isPending} disabled={!email.configured} onClick={() => test.mutate()}>
          Test connection
        </Button>
      }
    >
      <div className="space-y-3 text-sm">
        <p className="flex flex-wrap items-center gap-2">
          {email.configured ? <Badge color="green">connected</Badge> : <Badge>not connected</Badge>}
          {email.configured && <span className="text-slate-300">Gmail: {email.address}</span>}
        </p>
        {result && (
          <p role="status" className={result.ok ? 'text-xs text-teal-200' : 'text-xs text-red-300'}>
            {result.ok ? `Signed in. ${result.count} message${result.count === 1 ? '' : 's'} from job sites in the last 7 days (content not shown).` : result.error}
          </p>
        )}
        {test.error && <p className="text-xs text-red-300">{(test.error as Error).message}</p>}
        <div className="text-xs text-slate-400">
          <p className="font-medium text-slate-300">How it works</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>The app reads Gmail only while an application you started is waiting for a code, for up to 10 minutes.</li>
            <li>Read-only: nothing is marked read, moved, deleted or sent. Only mail from job-site senders ({email.senderDomains.join(', ')}) that names the company you're applying to is used.</li>
            <li>Codes and links are found by the app itself; email content never goes to an AI model. The run's log shows only the sender and a masked code.</li>
          </ul>
        </div>
        {!email.configured && (
          <div className="text-xs text-slate-400">
            <p className="font-medium text-slate-300">Set it up</p>
            <ol className="mt-1 list-decimal space-y-1 pl-5">
              <li>Turn on 2-Step Verification for your Google account.</li>
              <li>Create an app password at myaccount.google.com/apppasswords (16 characters).</li>
              <li>
                Add <code>GMAIL_ADDRESS</code> and <code>GMAIL_APP_PASSWORD</code> to the <code>.env</code> file, then restart the app.
              </li>
              <li>Come back here and press Test connection.</li>
            </ol>
          </div>
        )}
      </div>
    </Card>
  );
}
