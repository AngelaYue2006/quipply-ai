/**
 * Pure, code-only reading of verification emails: which senders count, codes, verification links, and whether a
 * message belongs to this application. Email content never goes to a model (CLAUDE.md, SPEC "Email codes").
 */

/**
 * ATS sender domains a verification email may come from. A message counts only when its From domain IS one of these
 * or a subdomain of one (so "greenhouse.io.example.com" or "greenhouse-io.com" never match).
 * Verified 2026-11-30: Greenhouse sends from no-reply@greenhouse.io and no-reply@us./eu.greenhouse-mail.io
 * (support.greenhouse.io, "Greenhouse Recruiting no-reply email addresses"). The others are the vendors' own domains;
 * extend or replace the list with EMAIL_SENDER_DOMAINS in .env.
 */
export const DEFAULT_SENDER_DOMAINS = [
  'greenhouse.io',
  'greenhouse-mail.io',
  'lever.co',
  'myworkday.com',
  'myworkdayjobs.com',
  'workday.com',
  'icims.com',
  'ashbyhq.com',
  'smartrecruiters.com',
  'oraclecloud.com',
] as const;

/** The domain of an address like `"Name" <no-reply@us.greenhouse-mail.io>`, lower-cased; null when there is none. */
export function senderDomain(from: string): string | null {
  const m = /@([a-z0-9.-]+\.[a-z]{2,})\s*>?\s*$/i.exec(from.trim());
  return m ? m[1]!.toLowerCase().replace(/\.$/, '') : null;
}

/** True when `host` is `domain` or a subdomain of it. */
export function hostMatches(host: string, domain: string): boolean {
  const h = host.toLowerCase();
  const d = domain.toLowerCase().replace(/^\.+/, '');
  return h === d || h.endsWith(`.${d}`);
}

export function isAllowedSender(from: string, allow: readonly string[]): boolean {
  const d = senderDomain(from);
  return Boolean(d && allow.some((a) => hostMatches(d, a)));
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Whether a message is about this application: the company name appears in the subject or text, or the posting's
 * site (for example "greenhouse") is the sender. With a company given, a message naming a different company is refused.
 */
export function matchesJob(msg: { from: string; subject: string; text: string }, job: { company: string; site?: string | null }): boolean {
  const company = norm(job.company);
  if (!company) return false;
  const hay = ` ${norm(`${msg.subject} ${msg.text}`)} `;
  // The full name, or its first word when that's distinctive (≥ 4 letters): "Acme Robotics" matches "Acme".
  const first = company.split(' ')[0]!;
  const named = hay.includes(` ${company} `) || (first.length >= 4 && hay.includes(` ${first} `));
  if (!named) return false;
  if (job.site) {
    const d = senderDomain(msg.from) ?? '';
    return d.includes(job.site.toLowerCase());
  }
  return true;
}

/** Words that look like codes but aren't. */
const NOT_CODES = new Set(['code', 'codes', 'verify', 'security', 'please', 'below', 'email', 'enter', 'your', 'this', 'that', 'here', 'account', 'expires', 'minutes', 'application', 'password', 'verification', 'confirm', 'submit']);

/**
 * Codes near "code", "verification", "security", "passcode" or "one-time": 4–8 letters and digits, containing a digit
 * or written all in capitals. Returns distinct candidates in the order found.
 */
export function extractCodes(text: string): string[] {
  const out: string[] = [];
  const ok = (c: string | undefined): c is string =>
    Boolean(c) &&
    c!.length >= 4 &&
    c!.length <= 8 &&
    (/\d/.test(c!) || c === c!.toUpperCase()) &&
    !NOT_CODES.has(c!.toLowerCase()) &&
    !(/^\d{4}$/.test(c!) && Number(c) >= 1990 && Number(c) <= 2100); // a year
  const add = (c: string | undefined) => {
    if (ok(c) && !out.includes(c)) out.push(c);
  };
  const t = text.replace(/\r/g, '');
  const keyword = '(?:verification|security|confirmation|one[- ]time|access|passcode|code)';
  // "Your security code is: AB12CD34" / "Code: 482913" / "Enter this code 482913": the first code-like word
  // within 60 characters after each code word, on the same line.
  for (const m of t.matchAll(new RegExp(keyword, 'gi'))) {
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 60).split('\n')[0]!;
    add((after.match(/\b[A-Za-z0-9]{4,8}\b/g) ?? []).find(ok));
  }
  // A line mentioning the code, then the code alone on one of the next lines (Greenhouse's security-code email).
  for (const m of t.matchAll(new RegExp(`${keyword}[^\\n]*\\n(?:[ \\t]*\\n){0,2}[ \\t]*([A-Za-z0-9]{4,8})[ \\t]*(?:\\n|$)`, 'gi'))) add(m[1]);
  // "482913 is your verification code"
  for (const m of t.matchAll(new RegExp(`\\b([A-Za-z0-9]{4,8})\\b\\s+is\\s+your\\s+[a-z ]{0,20}${keyword}`, 'gi'))) add(m[1]);
  return out;
}

/** A verification link's path or text: verify, confirm, activate, validate. */
const VERIFY_WORDS = /verif|confirm|activat|validat/i;

/**
 * Links that verify an email address: https only, the host on the sender allowlist, and the path or the link text
 * saying verify / confirm / activate. Every other link is ignored.
 */
export function extractLinks(html: string | null, text: string, allow: readonly string[]): string[] {
  const found: { href: string; label: string }[] = [];
  if (html) for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) found.push({ href: m[1]!.replace(/&amp;/g, '&'), label: m[2]!.replace(/<[^>]+>/g, ' ') });
  for (const m of text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) found.push({ href: m[0], label: '' });
  const out: string[] = [];
  for (const { href, label } of found) {
    let u: URL;
    try {
      u = new URL(href);
    } catch {
      continue;
    }
    if (u.protocol !== 'https:' || u.username || u.password) continue;
    if (!allow.some((a) => hostMatches(u.hostname, a))) continue;
    if (!VERIFY_WORDS.test(u.pathname) && !VERIFY_WORDS.test(label)) continue;
    if (!out.includes(u.href)) out.push(u.href);
  }
  return out;
}

/** "12345678" -> "12••78": what the run log and the dashboard show. */
export function maskCode(code: string): string {
  if (code.length <= 4) return `${code[0]}••${code.at(-1)}`;
  return `${code.slice(0, 2)}••${code.slice(-2)}`;
}
