import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { simpleParser } from 'mailparser';
import { DEFAULT_SENDER_DOMAINS, extractCodes, extractLinks, isAllowedSender, maskCode, matchesJob, senderDomain } from '../src/email/extract';
import { waitForVerification, type EmailAudit } from '../src/email/reader';
import { FixtureMailSource, type MailMessage } from '../src/email/source';
import { maskAddress, testEmailConnection } from '../src/email';
import { buildApp } from '../src/server/app';
import { TOKEN_HEADER } from '../src/server/security';
import { TEST_TOKEN, testConfig, testDb } from './helpers';

/** Verification emails, offline: saved .eml files of fake emails, never Gmail. */

const ALLOW = [...DEFAULT_SENDER_DOMAINS];

/** A saved fake email as the reader sees it, received `agoMs` before now. */
export async function eml(name: string, agoMs = 0, uid = name): Promise<MailMessage> {
  const p = await simpleParser(readFileSync(`fixtures/email/${name}.eml`));
  return { uid, date: new Date(Date.now() - agoMs), from: p.from?.text ?? '', subject: p.subject ?? '', text: p.text ?? '', html: typeof p.html === 'string' ? p.html : null };
}

describe('reading verification emails', () => {
  it('accepts only allowlisted sender domains and their subdomains, never look-alikes', () => {
    expect(senderDomain('Greenhouse <no-reply@us.greenhouse-mail.io>')).toBe('us.greenhouse-mail.io');
    expect(isAllowedSender('Greenhouse <no-reply@us.greenhouse-mail.io>', ALLOW)).toBe(true);
    expect(isAllowedSender('no-reply@hire.lever.co', ALLOW)).toBe(true);
    expect(isAllowedSender('Greenhouse <alerts@greenhouse.io.account-verify.example>', ALLOW)).toBe(false);
    expect(isAllowedSender('x@greenhouse-io.com', ALLOW)).toBe(false);
    expect(isAllowedSender('x@evilgreenhouse.io', ALLOW)).toBe(false);
    expect(isAllowedSender('no address', ALLOW)).toBe(false);
  });

  it('extracts codes near code words, and masks them', async () => {
    expect(extractCodes((await eml('greenhouse-code')).text)).toEqual(['X7KQ2M9P']);
    expect(extractCodes('482913 is your verification code')).toEqual(['482913']);
    expect(extractCodes('Your security code is: 731904. It expires in 10 minutes.')).toEqual(['731904']);
    expect(extractCodes('Thanks for applying in 2026! We will review your application.')).toEqual([]);
    expect(maskCode('X7KQ2M9P')).toBe('X7••9P');
    expect(maskAddress('testy@example.com')).toBe('t•••@example.com');
  });

  it('keeps only https verification links on allowlisted hosts', async () => {
    const lever = await eml('lever-confirm');
    expect(extractLinks(lever.html, lever.text, ALLOW)).toEqual(['https://jobs.lever.co/examplelabs/confirm-email?token=fake-token-123']);
    const workday = await eml('workday-activation');
    expect(extractLinks(workday.html, workday.text, ALLOW)).toEqual(['https://globex.wd5.myworkdayjobs.com/en-US/Careers/activate/fake-token-456']);
    const phish = await eml('phishing-lookalike');
    expect(extractLinks(phish.html, phish.text, ALLOW)).toEqual([]);
  });

  it('uses the code for this company only, ignoring look-alikes, other companies and unrelated mail', async () => {
    const source = new FixtureMailSource([
      await eml('phishing-lookalike', 1000),
      await eml('other-company-code', 200),
      await eml('unrelated-newsletter', 1000),
      await eml('greenhouse-code', 2000),
    ]);
    const audit: EmailAudit[] = [];
    const found = await waitForVerification(source, { since: new Date(Date.now() - 60_000), job: { company: 'Acme Robotics', site: 'greenhouse' }, want: 'code', senderDomains: ALLOW, timeoutMs: 1000, audit: (a) => audit.push(a) });
    expect(found).toMatchObject({ kind: 'code', code: 'X7KQ2M9P', masked: 'X7••9P', senderDomain: 'us.greenhouse-mail.io' });
    // The source only returned allowlisted senders; the other company's code was refused.
    expect(source.searches[0]!.senders).toEqual(ALLOW);
    expect(audit.some((a) => a.kind === 'ignored' && /not about Acme Robotics/.test(a.detail))).toBe(true);
    // The audit never holds a full code or any email text.
    expect(JSON.stringify(audit)).not.toMatch(/X7KQ2M9P|QW3RT7Y2|99887766|paste/);
  });

  it("refuses another company's code and gives up after the timeout", async () => {
    const source = new FixtureMailSource([await eml('other-company-code', 1000)]);
    const t0 = Date.now();
    const found = await waitForVerification(source, { since: new Date(Date.now() - 60_000), job: { company: 'Acme Robotics', site: 'greenhouse' }, want: 'code', senderDomains: ALLOW, timeoutMs: 300 });
    expect(found).toBeNull();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
  });

  it('ignores mail older than the moment the run started waiting', async () => {
    const source = new FixtureMailSource([await eml('greenhouse-code', 10 * 60_000)]);
    const found = await waitForVerification(source, { since: new Date(Date.now() - 60_000), job: { company: 'Acme Robotics' }, want: 'code', senderDomains: ALLOW, timeoutMs: 200 });
    expect(found).toBeNull();
  });

  it('waits (IDLE) for a code that arrives later', async () => {
    const msg = await eml('greenhouse-code', 0);
    const source = new FixtureMailSource([{ ...msg, date: new Date(Date.now() + 200), arrivesAfterMs: 200 }]);
    const found = await waitForVerification(source, { since: new Date(), job: { company: 'Acme Robotics', site: 'greenhouse' }, want: 'code', senderDomains: ALLOW, timeoutMs: 3000 });
    expect(found).toMatchObject({ kind: 'code', code: 'X7KQ2M9P' });
  });

  it('finds a verification link for the right company', async () => {
    const source = new FixtureMailSource([await eml('lever-confirm', 1000)]);
    const found = await waitForVerification(source, { since: new Date(Date.now() - 60_000), job: { company: 'Example Labs', site: 'lever' }, want: 'link', senderDomains: ALLOW, timeoutMs: 200 });
    expect(found).toMatchObject({ kind: 'link', url: 'https://jobs.lever.co/examplelabs/confirm-email?token=fake-token-123' });
    expect(matchesJob(await eml('lever-confirm'), { company: 'Acme Robotics' })).toBe(false);
  });
});

describe('Settings › Email', () => {
  it('reports not connected without ever exposing a password, and tests a connection by counting', async () => {
    const db = testDb();
    const headers = { host: '127.0.0.1:4317', [TOKEN_HEADER]: TEST_TOKEN };
    const off = await buildApp({ db, cfg: testConfig() });
    const view = (await off.inject({ method: 'GET', url: '/api/settings', headers })).json();
    expect(view.email).toMatchObject({ configured: false });
    expect((await off.inject({ method: 'POST', url: '/api/settings/email/test', headers, payload: {} })).json()).toMatchObject({ ok: false, error: expect.stringMatching(/GMAIL_APP_PASSWORD/) });

    const cfg = testConfig({ gmailAddress: 'testy@example.com', gmailAppPassword: 'abcdabcdabcdabcd' });
    const source = new FixtureMailSource([await eml('greenhouse-code', 1000), await eml('phishing-lookalike', 1000)]);
    const on = await buildApp({ db, cfg, mailSource: () => source });
    const v2 = (await on.inject({ method: 'GET', url: '/api/settings', headers })).json();
    expect(v2.email).toMatchObject({ configured: true, address: 't•••@example.com' });
    expect(JSON.stringify(v2)).not.toContain('abcdabcdabcdabcd');
    expect((await on.inject({ method: 'POST', url: '/api/settings/email/test', headers, payload: {} })).json()).toEqual({ ok: true, count: 1 });
  });

  it('turns a failed login into a plain message without credentials', async () => {
    const failing = { search: async () => Promise.reject(Object.assign(new Error('AUTHENTICATIONFAILED user secret'), { authenticationFailed: true })), waitForNew: async () => undefined, close: async () => undefined };
    const r = await testEmailConnection(failing, ALLOW);
    expect(r).toMatchObject({ ok: false });
    expect(JSON.stringify(r)).not.toMatch(/secret/);
  });
});
