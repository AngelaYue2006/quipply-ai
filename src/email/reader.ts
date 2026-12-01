import { extractCodes, extractLinks, isAllowedSender, maskCode, matchesJob, senderDomain } from './extract';
import type { MailMessage, MailSource } from './source';

/**
 * Wait for a verification code or link for ONE run, which a button you pressed started. Never in the background:
 * it reads only while that run is waiting, for at most `timeoutMs` (10 minutes by default), using IMAP IDLE between
 * looks. Everything is code: no email text goes to a model.
 *
 * A message counts only when: its sender's domain is on the allowlist; it arrived at or after `since` (when the run
 * started waiting); and it names this job's company (and comes from this posting's site, when given). A code for
 * another company is never used.
 */

export const EMAIL_WAIT_MS = 10 * 60_000;

export type EmailFind =
  | { kind: 'code'; code: string; masked: string; senderDomain: string; receivedAt: Date; uid: string }
  | { kind: 'link'; url: string; senderDomain: string; receivedAt: Date; uid: string };

/** One audit line: never the body, never a full code. */
export type EmailAudit = { at: number; senderDomain: string; kind: 'code' | 'link' | 'ignored'; detail: string };

export type WaitOptions = {
  since: Date;
  job: { company: string; site?: string | null };
  want: 'code' | 'link' | 'any';
  senderDomains: readonly string[];
  /** Hosts a verification link may point to (normally the same allowlist). */
  linkDomains?: readonly string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Audit lines for the run's log (no bodies). */
  audit?: (a: EmailAudit) => void;
};

function find(msg: MailMessage, o: WaitOptions): EmailFind | null {
  const domain = senderDomain(msg.from) ?? '?';
  if (o.want !== 'link') {
    const code = extractCodes(`${msg.subject}\n${msg.text}`)[0];
    if (code) return { kind: 'code', code, masked: maskCode(code), senderDomain: domain, receivedAt: msg.date, uid: msg.uid };
  }
  if (o.want !== 'code') {
    const url = extractLinks(msg.html, msg.text, o.linkDomains ?? o.senderDomains)[0];
    if (url) return { kind: 'link', url, senderDomain: domain, receivedAt: msg.date, uid: msg.uid };
  }
  return null;
}

/** Look now; if nothing fits, wait for new mail (IDLE) and look again, until found or the timeout. Null on timeout. */
export async function waitForVerification(source: MailSource, o: WaitOptions): Promise<EmailFind | null> {
  const deadline = Date.now() + (o.timeoutMs ?? EMAIL_WAIT_MS);
  const seen = new Set<string>();
  for (;;) {
    if (o.signal?.aborted) return null;
    const msgs = (await source.search(o.since, o.senderDomains)).sort((a, b) => b.date.getTime() - a.date.getTime());
    for (const m of msgs) {
      if (seen.has(m.uid)) continue;
      seen.add(m.uid);
      const domain = senderDomain(m.from) ?? '?';
      // Defence in depth: the source already filters, but a look-alike sender or an old message is never used.
      if (!isAllowedSender(m.from, o.senderDomains) || m.date.getTime() < o.since.getTime()) {
        o.audit?.({ at: Date.now(), senderDomain: domain, kind: 'ignored', detail: 'sender or time outside the rules' });
        continue;
      }
      if (!matchesJob(m, o.job)) {
        o.audit?.({ at: Date.now(), senderDomain: domain, kind: 'ignored', detail: `not about ${o.job.company}` });
        continue;
      }
      const hit = find(m, o);
      if (hit) {
        o.audit?.({ at: Date.now(), senderDomain: domain, kind: hit.kind, detail: hit.kind === 'code' ? `code ${hit.masked}` : `link to ${new URL(hit.url).hostname}` });
        return hit;
      }
      o.audit?.({ at: Date.now(), senderDomain: domain, kind: 'ignored', detail: 'no code or verification link in it' });
    }
    const left = deadline - Date.now();
    if (left <= 0) return null;
    await source.waitForNew(Math.min(left, 60_000), o.signal);
  }
}
