/**
 * Where verification emails are read from. The real source is Gmail over IMAP (src/email/gmail.ts); tests use saved
 * .eml files of fake emails (FixtureMailSource below). A source only reads: it never marks, moves, deletes, flags or
 * sends anything.
 */

export type MailMessage = {
  /** Unique within the source (IMAP UID). */
  uid: string;
  date: Date;
  /** The From header, e.g. `"Greenhouse" <no-reply@us.greenhouse-mail.io>`. */
  from: string;
  subject: string;
  text: string;
  html: string | null;
};

export interface MailSource {
  /** Messages received at or after `since` whose From domain is one of `senderDomains` (or a subdomain). */
  search(since: Date, senderDomains: readonly string[]): Promise<MailMessage[]>;
  /** Resolve when new mail may have arrived (IMAP IDLE), or after `timeoutMs`, or when aborted. */
  waitForNew(timeoutMs: number, signal?: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

/** A source built from saved messages (tests). `arrivesAfterMs` makes a message appear only after a delay. */
export class FixtureMailSource implements MailSource {
  private readonly started = Date.now();
  readonly searches: { since: Date; senders: readonly string[] }[] = [];

  constructor(private readonly messages: (MailMessage & { arrivesAfterMs?: number })[]) {}

  private visible() {
    const now = Date.now();
    return this.messages.filter((m) => !m.arrivesAfterMs || now - this.started >= m.arrivesAfterMs);
  }

  async search(since: Date, senderDomains: readonly string[]): Promise<MailMessage[]> {
    this.searches.push({ since, senders: senderDomains });
    const { isAllowedSender } = await import('./extract');
    return this.visible().filter((m) => m.date.getTime() >= since.getTime() && isAllowedSender(m.from, senderDomains));
  }

  async waitForNew(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const pending = this.messages.filter((m) => m.arrivesAfterMs && Date.now() - this.started < m.arrivesAfterMs).map((m) => this.started + m.arrivesAfterMs! - Date.now());
    const wait = Math.max(0, Math.min(timeoutMs, ...(pending.length ? pending : [timeoutMs])));
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, wait);
      signal?.addEventListener('abort', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  async close(): Promise<void> {}
}
