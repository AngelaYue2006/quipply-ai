import type { AppConfig } from '../config';
import { DEFAULT_SENDER_DOMAINS } from './extract';
import { GmailMailSource } from './gmail';
import type { MailSource } from './source';

export { waitForVerification, EMAIL_WAIT_MS, type EmailFind, type EmailAudit } from './reader';
export type { MailMessage, MailSource } from './source';

/** The sender allowlist: EMAIL_SENDER_DOMAINS when set, otherwise the default ATS domains. */
export function senderDomainsOf(cfg: Pick<AppConfig, 'emailSenderDomains'>): string[] {
  return cfg.emailSenderDomains.length ? [...cfg.emailSenderDomains] : [...DEFAULT_SENDER_DOMAINS];
}

export function emailConfigured(cfg: Pick<AppConfig, 'gmailAddress' | 'gmailAppPassword'>): boolean {
  return Boolean(cfg.gmailAddress && cfg.gmailAppPassword);
}

/** A Gmail source when .env has the address and app password; null otherwise. */
export function gmailSourceFor(cfg: Pick<AppConfig, 'gmailAddress' | 'gmailAppPassword'>): MailSource | null {
  return emailConfigured(cfg) ? new GmailMailSource({ user: cfg.gmailAddress, pass: cfg.gmailAppPassword }) : null;
}

/** "t•••@gmail.com": enough to recognize the account, without showing it whole. */
export function maskAddress(address: string): string {
  const [user = '', host = ''] = address.split('@');
  return user ? `${user[0]}•••@${host}` : '';
}

export type ConnectionTest = { ok: true; count: number } | { ok: false; error: string };

/**
 * Settings › Email › Test connection: log in, open INBOX read-only and count allowlisted messages from the last 7
 * days. Shows no content. Errors never repeat the address or password.
 */
export async function testEmailConnection(source: MailSource, senderDomains: readonly string[]): Promise<ConnectionTest> {
  try {
    const since = new Date(Date.now() - 7 * 86_400_000);
    const msgs = await source.search(since, senderDomains);
    return { ok: true, count: msgs.length };
  } catch (err) {
    const e = err as { authenticationFailed?: boolean; code?: string };
    if (e.authenticationFailed) return { ok: false, error: 'Gmail refused the login. Check GMAIL_ADDRESS and the app password in .env (2-Step Verification must be on), then restart.' };
    if (e.code === 'ENOTFOUND' || e.code === 'ECONNREFUSED' || e.code === 'ETIMEDOUT') return { ok: false, error: "Couldn't reach imap.gmail.com. Check your internet connection." };
    return { ok: false, error: 'The Gmail connection failed. Check the settings in .env and try again.' };
  } finally {
    await source.close().catch(() => undefined);
  }
}
