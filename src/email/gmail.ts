import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { isAllowedSender } from './extract';
import type { MailMessage, MailSource } from './source';

/**
 * Gmail over IMAP with an app password (decided Nov 30, 2026). Verified 2026-11-30 against Google's docs:
 * - imap.gmail.com, port 993, implicit SSL/TLS (developers.google.com/workspace/gmail/imap/imap-smtp);
 * - IMAP is always on for personal accounts since January 2025 (support.google.com/mail/answer/7126229);
 * - an app password is a 16-character code that needs 2-Step Verification (support.google.com/accounts/answer/185833).
 *
 * Read-only by construction: INBOX is opened with EXAMINE (readOnly), message bodies are fetched with BODY.PEEK (so
 * nothing is marked read), and nothing is ever stored, moved, flagged, deleted or sent. The address and password come
 * from .env (GMAIL_ADDRESS, GMAIL_APP_PASSWORD) and are never logged or sent anywhere but Google's IMAP server.
 */
export const GMAIL_IMAP = { host: 'imap.gmail.com', port: 993, secure: true } as const;

export class GmailMailSource implements MailSource {
  private client: ImapFlow | null = null;
  private lock: { release: () => void } | null = null;

  constructor(private readonly auth: { user: string; pass: string }) {}

  private async open(): Promise<ImapFlow> {
    if (this.client?.usable) return this.client;
    const client = new ImapFlow({ ...GMAIL_IMAP, auth: this.auth, logger: false, disableAutoIdle: false });
    // A failed login says why without echoing credentials.
    client.on('error', () => undefined);
    await client.connect();
    this.lock = await client.getMailboxLock('INBOX', { readOnly: true });
    this.client = client;
    return client;
  }

  async search(since: Date, senderDomains: readonly string[]): Promise<MailMessage[]> {
    const client = await this.open();
    const from = senderDomains.map((d) => ({ from: d }));
    // IMAP SINCE is a whole day (and FROM a substring), so both are checked again in code below.
    const query = from.length > 1 ? { since, or: from } : { since, ...(from[0] ?? {}) };
    const uids = await client.search(query, { uid: true });
    if (!uids || uids.length === 0) return [];
    const out: MailMessage[] = [];
    // `source` is fetched with BODY.PEEK[]; the mailbox is read-only as well.
    for await (const msg of client.fetch(uids, { uid: true, internalDate: true, source: true }, { uid: true })) {
      if (!msg.source) continue;
      const parsed = await simpleParser(msg.source);
      const date = parsed.date ?? (msg.internalDate instanceof Date ? msg.internalDate : new Date(0));
      const fromText = parsed.from?.text ?? '';
      if (date.getTime() < since.getTime() || !isAllowedSender(fromText, senderDomains)) continue;
      out.push({ uid: String(msg.uid), date, from: fromText, subject: parsed.subject ?? '', text: parsed.text ?? '', html: typeof parsed.html === 'string' ? parsed.html : null });
    }
    return out;
  }

  async waitForNew(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const client = await this.open();
    // imapflow sits in IDLE while nothing else runs; "exists" fires when the server reports a new message.
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        client.off('exists', done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      client.on('exists', done);
      signal?.addEventListener('abort', done);
    });
  }

  async close(): Promise<void> {
    this.lock?.release();
    this.lock = null;
    const c = this.client;
    this.client = null;
    if (c) await c.logout().catch(() => undefined);
  }
}
