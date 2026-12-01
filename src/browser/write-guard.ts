import type { CDPSession, Page } from 'playwright';

/**
 * The network backstop while the app fills a form: write requests (anything but GET, HEAD and OPTIONS) that could
 * send an application are aborted.
 *
 * Built on a raw CDP `Fetch` session, not `page.route()`: any Playwright route makes Chrome send
 * `Cache-Control: no-cache` / `Pragma: no-cache` on every request (a bot tell, verified 2026-11-30 in
 * docs/research/anti-bot-detection.md S18); a Fetch session doesn't, and it doesn't turn on CDP Runtime either.
 *
 * Bot-check traffic always goes through (hCaptcha, reCAPTCHA, Cloudflare challenges, DataDome): blocking it spoils the
 * check the final submit depends on, even when you submit by hand (S19). Those requests carry no application.
 *
 * Modes:
 * - default (sites without a known API, the agent): after the form has loaded, every write is aborted, except for a
 *   short window right after a file is attached (attaching the resume is itself an upload: Lever posts /parseResume);
 * - `hosts`: only writes to these hosts are aborted, at any time (Greenhouse: the application goes to greenhouse.io,
 *   the resume to its storage host);
 * - `strict`: every write is aborted from the start, uploads included (live checks with fake data).
 */
export type WriteGuard = {
  /** "METHOD url" of every request that was aborted. */
  blocked: string[];
  /** "METHOD url" of every write let through (before load, in an upload window, or a bot check). */
  allowed: string[];
  /** From now on, block writes (call once the form is on screen). */
  markLoaded: () => void;
  /** Let writes through for `ms` after a file is attached. */
  openUploadWindow: (ms?: number) => void;
  /** Stop intercepting (also happens when the app disconnects from the browser). */
  release: () => Promise<void>;
};

export const UPLOAD_WINDOW_MS = 10_000;
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Requests that carry a bot check, never an application. Let through in every mode. */
export function isBotCheck(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const h = u.hostname;
  return (
    h === 'hcaptcha.com' ||
    h.endsWith('.hcaptcha.com') ||
    ((h === 'www.recaptcha.net' || h === 'www.google.com') && u.pathname.startsWith('/recaptcha/')) ||
    h === 'challenges.cloudflare.com' ||
    u.pathname.startsWith('/cdn-cgi/challenge-platform/') ||
    h.endsWith('.captcha-delivery.com')
  );
}

type Paused = { requestId: string; request: { method: string; url: string } };

/** The guards on each page, so a takeover or an approved submit can lift them. */
const byPage = new WeakMap<Page, WriteGuard[]>();

/** Lift every write guard on a page (you're about to submit, or the app is). */
export async function releaseGuards(page: Page): Promise<void> {
  const list = byPage.get(page) ?? [];
  byPage.delete(page);
  await Promise.all(list.map((g) => g.release()));
}

export async function guardWrites(page: Page, opts: { strict?: boolean; hosts?: RegExp } = {}): Promise<WriteGuard> {
  let loaded = Boolean(opts.hosts);
  let uploadUntil = 0;
  let released = false;
  const blocked: string[] = [];
  const allowed: string[] = [];
  const cdp: CDPSession = await page.context().newCDPSession(page);

  const decide = (method: string, url: string): boolean => {
    if (READS.has(method)) return false;
    if (isBotCheck(url)) {
      allowed.push(`${method} ${url}`);
      return false;
    }
    let block: boolean;
    if (opts.strict) block = true;
    else if (opts.hosts) {
      let host = '';
      try {
        host = new URL(url).hostname;
      } catch {
        /* unparsable: block below */
      }
      block = !host || opts.hosts.test(host);
    } else block = loaded && Date.now() >= uploadUntil;
    (block ? blocked : allowed).push(`${method} ${url}`);
    return block;
  };

  cdp.on('Fetch.requestPaused', (ev: Paused) => {
    const block = decide(ev.request.method, ev.request.url);
    const call = block
      ? cdp.send('Fetch.failRequest', { requestId: ev.requestId, errorReason: 'BlockedByClient' })
      : cdp.send('Fetch.continueRequest', { requestId: ev.requestId });
    call.catch(() => undefined);
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });

  const guard: WriteGuard = {
    blocked,
    allowed,
    markLoaded: () => {
      loaded = true;
    },
    openUploadWindow: (ms = UPLOAD_WINDOW_MS) => {
      uploadUntil = Date.now() + ms;
    },
    release: async () => {
      if (released) return;
      released = true;
      await cdp.send('Fetch.disable').catch(() => undefined);
      await cdp.detach().catch(() => undefined);
    },
  };
  byPage.set(page, [...(byPage.get(page) ?? []), guard]);
  return guard;
}

/**
 * The blocked request that would have sent the application, if any: a write to the page's own address or its
 * form's action (Lever posts the whole form to /<company>/<posting>/apply).
 */
export function submitAttempt(blocked: string[], pageUrl: string, formAction: string | null): string | null {
  let targets: URL[];
  try {
    targets = [new URL(pageUrl), ...(formAction ? [new URL(formAction, pageUrl)] : [])];
  } catch {
    return null;
  }
  return (
    blocked.find((b) => {
      const raw = b.slice(b.indexOf(' ') + 1);
      try {
        const u = new URL(raw);
        return targets.some((t) => t.origin === u.origin && t.pathname.replace(/\/$/, '') === u.pathname.replace(/\/$/, ''));
      } catch {
        return false;
      }
    }) ?? null
  );
}
