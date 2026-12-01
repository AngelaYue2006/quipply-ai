import type { Page } from 'playwright';
import type { FieldResult } from '../shared/apply';
import { pageIdFor } from './greenhouse-fill';

/**
 * Manual takeover (docs/manual-takeover.md): after the app fills the form in a visible window, it outlines what's
 * left for you and then only watches. After handing over it never types or clicks, except when you press Refill.
 * Also the watcher for a submit you approve in the dashboard (setting submitFromDashboard).
 */

/**
 * Fields you still need to do: anything that failed or couldn't be read back, needed your answer, or is required and
 * still empty, plus AI-chosen answers to review (brief 05: a model picked the option from non-sensitive facts).
 */
export function fieldsForYou(fields: FieldResult[]): FieldResult[] {
  return fields.filter(
    (f) =>
      f.status === 'failed' || f.status === 'unverified' || f.planned === 'needs_input' || (f.required && f.status === 'skipped' && f.planned !== 'auto') || Boolean(f.aiChosen && f.status === 'filled'),
  );
}

/**
 * Outline each field's box on the page and scroll to the first one. Changes only styling, never values.
 * Greenhouse fields are found by id; fields the apply agent read, by the box it tagged (`data-quipply-box`).
 */
export async function outlineFields(page: Page, fields: FieldResult[]): Promise<number> {
  const ids = fields.map((f) => ({ id: pageIdFor(f.key), key: f.key }));
  return page.evaluate((list) => {
    let first: Element | null = null;
    let n = 0;
    const tagged = [...document.querySelectorAll('[data-quipply-box]')];
    for (const { id, key } of list) {
      const el = tagged.find((b) => b.getAttribute('data-quipply-box') === key) ?? document.getElementById(id);
      if (!el) continue;
      const box = el.hasAttribute('data-quipply-box') ? el : (el.closest('.file-upload, .field-wrapper, fieldset, .select__container') ?? el.parentElement ?? el);
      (box as HTMLElement).style.outline = '3px solid #f5b84a';
      (box as HTMLElement).style.outlineOffset = '4px';
      (box as HTMLElement).style.borderRadius = '6px';
      box.setAttribute('data-quipply-needs-you', '1');
      first ??= box;
      n++;
    }
    first?.scrollIntoView({ block: 'center' });
    return n;
  }, ids);
}

export type TakeoverOutcome = { outcome: 'submitted' | 'submit_unconfirmed' | 'abandoned'; detail: string };
export type Site = { host: RegExp; jobId: string };

/** How long to look for a confirmation after the application request succeeds. */
const CONFIRM_WAIT_MS = 15_000;

/**
 * Runs in the page. A confirmation is Greenhouse's /confirmation or Lever's /thanks URL, or explicit thank-you text
 * once the form's submit button is gone. The form disappearing alone, or a redirect, is not a confirmation.
 * "Thank you for your interest" isn't enough: job descriptions above the form often say it.
 */
const LOOKS_CONFIRMED = String.raw`(() => {
  if (/\/(confirmation|thanks)\b/i.test(location.pathname)) return true;
  const text = (document.body && document.body.innerText) || '';
  const thanks = /thank you for (applying|your application|submitting)|application (has been |was )?(received|submitted)|we('|’)ve received your application|your application has been (received|submitted)/i.test(text);
  const submitStill = document.querySelector('#application-form button[type=submit], #application-form #btn-submit');
  return thanks && !submitStill;
})()`;

/**
 * Runs in the page: what the page says after a submit attempt. A visible CAPTCHA challenge (the hCaptcha frames
 * Lever keeps hidden until then, verified live 2026-11-30), the site's own rejection text, and field errors.
 */
const PROBE = String.raw`(() => {
  const confirmed = ${LOOKS_CONFIRMED};
  let challenge = null;
  for (const f of document.querySelectorAll('iframe')) {
    const src = f.getAttribute('src') || '';
    const kind = /hcaptcha\.com/.test(src) ? 'hCaptcha' : /recaptcha\/(enterprise\/)?bframe/.test(src) ? 'reCAPTCHA' : /challenges\.cloudflare\.com/.test(src) ? 'Cloudflare Turnstile' : null;
    if (!kind) continue;
    const r = f.getBoundingClientRect();
    const shown = f.checkVisibility ? f.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : getComputedStyle(f).visibility !== 'hidden';
    if (shown && r.width > 100 && r.height > 100) { challenge = kind + ' challenge'; break; }
  }
  const text = (document.body && document.body.innerText) || '';
  const rej = /there was an error verifying your application[^\n]*|error (submitting|processing) your application[^\n]*/i.exec(text);
  const errors = [...document.querySelectorAll('#application-form .helper-text--error, #application-form [id$="-error"], #application-form .error-message, #application-form [role="alert"]')]
    .filter((e) => (e.checkVisibility ? e.checkVisibility() : true) && (e.textContent || '').trim())
    .map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80));
  const form = Boolean(document.querySelector('#application-form'));
  // A box asking for a code that was emailed to you (Greenhouse asks after a low reCAPTCHA score). It's marked so
  // the code can be typed into exactly this box.
  let codeInput = false;
  for (const i of document.querySelectorAll('input')) {
    const type = (i.getAttribute('type') || '').toLowerCase();
    if (!['', 'text', 'tel', 'number'].includes(type)) continue;
    const r = i.getBoundingClientRect();
    if (r.width < 20 || r.height < 10) continue;
    const said = [(i.labels && i.labels[0] && i.labels[0].textContent) || '', i.getAttribute('aria-label') || '', i.placeholder || '', i.name || '', i.id || ''].join(' ');
    if (/(security|verification|confirmation|one[- ]?time|access)[ _-]*code|passcode|enter (the |your )?code|code (was |we )?(sent|emailed)/i.test(said)) {
      i.setAttribute('data-quipply-code-input', '1');
      codeInput = true;
      break;
    }
  }
  const verifyWall = !form && /verify your email|confirm your email( address)?|check your (email|inbox)|we('|’)ve (just )?sent (you )?an? (email|link|verification)/i.test(text);
  return { confirmed, challenge, rejection: rej ? rej[0].slice(0, 160) : null, errors, form, codeInput, verifyWall };
})()`;

type Probe = { confirmed: boolean; challenge: string | null; rejection: string | null; errors: string[]; form: boolean; codeInput: boolean; verifyWall: boolean };
const probe = (page: Page) => page.evaluate(PROBE) as Promise<Probe>;

/** The application itself: a write to the site's host under this job's id. Uploads and location lookups aren't. */
function isApplication(method: string, url: string, site: Site): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return site.host.test(u.hostname) && Boolean(site.jobId) && u.pathname.includes(site.jobId) && !/presigned|uncacheable|parseResume|searchLocations/i.test(u.pathname);
}

/**
 * True when the text answers this run filled are mostly empty now: the site rejected a submit and served the form
 * again. Found by the agent's tag, the Greenhouse id or the input name (tags don't survive a reload).
 */
export async function formWiped(page: Page, fields: FieldResult[]): Promise<boolean> {
  const list = fields
    .filter((f) => f.status === 'filled' && f.readBack && !/\.(pdf|docx?|txt|rtf)$/i.test(f.readBack))
    .map((f) => ({ key: f.key, id: pageIdFor(f.key) }));
  if (list.length < 2) return false;
  return page.evaluate((items) => {
    let checked = 0;
    let empty = 0;
    for (const { key, id } of items) {
      const el = document.querySelector(`[data-quipply-key="${CSS.escape(key)}"]`) ?? document.getElementById(id) ?? document.querySelector(`[name="${CSS.escape(key)}"]`);
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) continue;
      if (['radio', 'checkbox', 'file', 'hidden'].includes(el.type) || el.getAttribute('role') === 'combobox') continue;
      checked++;
      if (!el.value.trim()) empty++;
    }
    return checked >= 2 && empty * 2 >= checked;
  }, list);
}

/** Why the page looks like a rejected submit, or null: the site's error text, or the form cleared. */
async function rejectedOnPage(page: Page, snapshot: FieldResult[] | undefined): Promise<string | null> {
  const p = await probe(page).catch(() => null);
  if (p?.rejection) return `The site said: "${p.rejection}". It may have cleared the form.`;
  if (snapshot && (await formWiped(page, snapshot).catch(() => false))) return 'The form was cleared after a submit attempt.';
  return null;
}

export type WatchOptions = {
  /** This run's answers, to notice when the site clears the form after a rejected submit. */
  snapshot?: FieldResult[];
  /** Called when a submit was rejected or the form was cleared; the watch goes on (it's still your turn). */
  onRejected?: (why: string) => void;
  /** Called once when the page asks for an emailed code or to verify your email; the watch goes on. */
  onCodeWanted?: (what: 'code' | 'link') => void;
  /** How often an attached watcher looks for a code box (tests use small numbers). */
  codePollMs?: number;
  confirmWaitMs?: number;
};

/**
 * Watch a takeover window until it ends. Resolves once:
 * - submitted: the application request succeeded and a confirmation showed;
 * - submit_unconfirmed: it was sent (or the window closed right after sending) but no confirmation was seen;
 * - abandoned: the window closed without a successful submit.
 * A failed submit (missing field, CAPTCHA refused, the form cleared) keeps watching: it's still your turn.
 */
export function watchTakeover(page: Page, site: Site, opts: WatchOptions = {}): Promise<TakeoverOutcome> {
  const confirmWait = opts.confirmWaitMs ?? CONFIRM_WAIT_MS;
  return new Promise((resolve) => {
    let sent = false;
    let settled = false;
    let lastRejected = 0;
    let codeTimer: ReturnType<typeof setInterval> | null = null;
    const finish = (o: TakeoverOutcome) => {
      if (settled) return;
      settled = true;
      if (codeTimer) clearInterval(codeTimer);
      resolve(o);
    };
    const rejected = (why: string) => {
      if (settled || Date.now() - lastRejected < 20_000) return;
      lastRejected = Date.now();
      opts.onRejected?.(why);
    };
    let askedForCode = false;
    /** True (and tells the caller once) when the page now asks for an emailed code or email verification. */
    const wantsCode = async () => {
      const p = page.isClosed() ? null : await probe(page).catch(() => null);
      if (!p || (!p.codeInput && !p.verifyWall)) return false;
      if (!askedForCode) {
        askedForCode = true;
        opts.onCodeWanted?.(p.codeInput ? 'code' : 'link');
      }
      return true;
    };
    page.on('response', (res) => {
      const req = res.request();
      if (!isApplication(req.method(), req.url(), site)) return;
      if (res.status() >= 400) {
        rejected(`The site refused the application (HTTP ${res.status()}).`);
        return;
      }
      sent = true;
      void page
        .waitForFunction(LOOKS_CONFIRMED, undefined, { timeout: confirmWait })
        .then(() => finish({ outcome: 'submitted', detail: `confirmation seen at ${page.url()}` }))
        .catch(async () => {
          if (settled) return;
          // Asking for an emailed code isn't a confirmation, and it isn't sent yet either: it's still your turn.
          if (await wantsCode()) {
            sent = false;
            return;
          }
          const why = page.isClosed() ? null : await rejectedOnPage(page, opts.snapshot);
          if (why) {
            sent = false;
            rejected(why);
            return;
          }
          finish({ outcome: 'submit_unconfirmed', detail: `sent (HTTP ${res.status()}) but no confirmation page appeared` });
        });
    });
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      if (/\/(confirmation|thanks)\b/i.test(new URL(frame.url()).pathname)) {
        finish({ outcome: 'submitted', detail: `confirmation page: ${frame.url()}` });
        return;
      }
      // A new page that isn't a confirmation: a code request, or the form sent back cleared?
      void page
        .waitForLoadState('domcontentloaded')
        .then(async () => ((await wantsCode()) ? null : rejectedOnPage(page, opts.snapshot)))
        .then((why) => {
          if (why) rejected(why);
        })
        .catch(() => undefined);
    });
    page.on('close', () =>
      finish(sent ? { outcome: 'submit_unconfirmed', detail: 'the window closed right after sending' } : { outcome: 'abandoned', detail: 'the window was closed without submitting' }),
    );
    // A code box can appear without a request or a navigation: look every couple of seconds while the window is open.
    if (opts.onCodeWanted) {
      codeTimer = setInterval(() => {
        if (askedForCode || settled) {
          if (codeTimer) clearInterval(codeTimer);
          return;
        }
        void wantsCode();
      }, opts.codePollMs ?? 2000);
    }
  });
}

export type SubmitOutcome =
  | { outcome: 'submitted' | 'submit_unconfirmed'; detail: string }
  /** Nothing was sent, or the site refused it: the window is handed to you. */
  | { outcome: 'captcha' | 'rejected' | 'invalid' | 'nothing'; detail: string }
  /** The site asks for a code emailed to you, or to verify your email by a link. */
  | { outcome: 'code' | 'verify_email'; detail: string }
  | { outcome: 'closed'; detail: string };

/**
 * Watch a page after the app clicked its submit button (dashboard submit). Never retries and never touches a CAPTCHA:
 * a challenge, the site's rejection, field errors or no reaction at all end the watch so the window goes to you.
 * Start it before the click so the request is seen.
 */
export function watchSubmit(page: Page, site: Site, opts: { waitMs?: number; confirmMs?: number; ignoreCode?: boolean } = {}): Promise<SubmitOutcome> {
  const waitMs = opts.waitMs ?? 25_000;
  const confirmMs = opts.confirmMs ?? CONFIRM_WAIT_MS;
  let sentAt = 0;
  let status: number | null = null;
  let closed = false;
  const onRequest = (req: { method: () => string; url: () => string }) => {
    if (isApplication(req.method(), req.url(), site) && !sentAt) sentAt = Date.now();
  };
  const onResponse = (res: { status: () => number; request: () => { method: () => string; url: () => string } }) => {
    const req = res.request();
    if (isApplication(req.method(), req.url(), site)) status = res.status();
  };
  const onClose = () => {
    closed = true;
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('close', onClose);
  const started = Date.now();
  return (async (): Promise<SubmitOutcome> => {
    try {
      for (;;) {
        if (closed) return sentAt ? { outcome: 'submit_unconfirmed', detail: 'the window closed right after sending' } : { outcome: 'closed', detail: 'the window closed' };
        // null while the page is between documents.
        const p = await probe(page).catch(() => null);
        if (p?.confirmed) return { outcome: 'submitted', detail: `confirmation seen at ${page.url()}` };
        if (p?.challenge) return { outcome: 'captcha', detail: p.challenge };
        if (p?.rejection) return { outcome: 'rejected', detail: `the site said: "${p.rejection}"` };
        if (p?.codeInput && !opts.ignoreCode) return { outcome: 'code', detail: 'the site asks for a code it emailed you' };
        if (p?.verifyWall && !opts.ignoreCode) return { outcome: 'verify_email', detail: 'the site asks you to verify your email' };
        if (status !== null && status >= 400) return { outcome: 'rejected', detail: `the site refused it (HTTP ${status})` };
        if (!sentAt && p && p.errors.length) return { outcome: 'invalid', detail: `the form shows errors: ${p.errors.slice(0, 4).join('; ')}` };
        if (sentAt && Date.now() - sentAt > confirmMs) return { outcome: 'submit_unconfirmed', detail: `sent${status ? ` (HTTP ${status})` : ''} but no confirmation page appeared` };
        if (!sentAt && Date.now() - started > waitMs) return { outcome: 'nothing', detail: 'the page did nothing after the click' };
        await page.waitForTimeout(250).catch(() => undefined);
      }
    } finally {
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('close', onClose);
    }
  })();
}

// ---------- watching without Playwright (the app's own Chrome after detach) ----------

/**
 * What a watcher needs from a detached page: its URL (null once closed) and value-only evaluation. RawPage provides
 * both without turning CDP Runtime on, so a CAPTCHA you solve in the window isn't refused for an attached debugger.
 */
export type RawSource = { url(): Promise<string | null>; evaluate<T>(expression: string): Promise<T> };

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const CONFIRM_PATH = /\/(confirmation|thanks)\b/i;
const pathOf = (u: string) => {
  try {
    return new URL(u).pathname;
  } catch {
    return '';
  }
};

/** The page-side check for a cleared form, as an expression (the raw client can't pass arguments). */
function wipedExpression(fields: FieldResult[]): string {
  const items = fields
    .filter((f) => f.status === 'filled' && f.readBack && !/\.(pdf|docx?|txt|rtf)$/i.test(f.readBack))
    .map((f) => ({ key: f.key, id: pageIdFor(f.key) }));
  return `((items) => {
    if (items.length < 2) return false;
    let checked = 0, empty = 0;
    for (const { key, id } of items) {
      const el = document.querySelector('[data-quipply-key="' + CSS.escape(key) + '"]') || document.getElementById(id) || document.querySelector('[name="' + CSS.escape(key) + '"]');
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) continue;
      if (['radio', 'checkbox', 'file', 'hidden'].includes(el.type) || el.getAttribute('role') === 'combobox') continue;
      checked++;
      if (!el.value.trim()) empty++;
    }
    return checked >= 2 && empty * 2 >= checked;
  })(${JSON.stringify(items)})`;
}

/**
 * watchTakeover for a detached window: polls the URL and the page (about once a second) instead of listening to
 * network events. "Sent" is inferred when the form leaves the page without a confirmation; closing the window after
 * that is submit_unconfirmed, before it abandoned.
 */
export function watchTakeoverRaw(src: RawSource, opts: WatchOptions & { pollMs?: number; stop?: () => boolean } = {}): Promise<TakeoverOutcome> {
  const poll = opts.pollMs ?? 1000;
  return (async (): Promise<TakeoverOutcome> => {
    let formLeft = false;
    let lastRejected = 0;
    let askedForCode = false;
    const rejected = (why: string) => {
      if (Date.now() - lastRejected < 20_000) return;
      lastRejected = Date.now();
      opts.onRejected?.(why);
    };
    for (;;) {
      if (opts.stop?.()) return { outcome: formLeft ? 'submit_unconfirmed' : 'abandoned', detail: 'closed from the dashboard' };
      const url = await src.url().catch(() => null);
      if (url === null) return formLeft ? { outcome: 'submit_unconfirmed', detail: 'the window closed after the form was sent, with no confirmation seen' } : { outcome: 'abandoned', detail: 'the window was closed without submitting' };
      if (CONFIRM_PATH.test(pathOf(url))) return { outcome: 'submitted', detail: `confirmation page: ${url}` };
      const p = await src.evaluate<Probe>(PROBE).catch(() => null);
      if (p?.confirmed) return { outcome: 'submitted', detail: `confirmation seen at ${url}` };
      if (p && !p.form) formLeft = true;
      if (p?.form && formLeft) formLeft = false; // back on the form: it wasn't sent (or was refused)
      if ((p?.codeInput || p?.verifyWall) && !askedForCode) {
        askedForCode = true;
        opts.onCodeWanted?.(p.codeInput ? 'code' : 'link');
      }
      if (p?.rejection) rejected(`The site said: "${p.rejection}". It may have cleared the form.`);
      else if (p?.form && opts.snapshot && (await src.evaluate<boolean>(wipedExpression(opts.snapshot)).catch(() => false))) rejected('The form was cleared after a submit attempt.');
      await sleepMs(poll);
    }
  })();
}

/**
 * watchSubmit for a detached window, after the app pressed Submit with plain mouse input. Never retries and never
 * touches a CAPTCHA. "Sent" is inferred when the page leaves the form; no confirmation within `confirmMs` after that
 * is submit_unconfirmed.
 */
export function watchSubmitRaw(src: RawSource, opts: { waitMs?: number; confirmMs?: number; pollMs?: number; ignoreCode?: boolean } = {}): Promise<SubmitOutcome> {
  const waitMs = opts.waitMs ?? 25_000;
  const confirmMs = opts.confirmMs ?? CONFIRM_WAIT_MS;
  const poll = opts.pollMs ?? 250;
  const started = Date.now();
  return (async (): Promise<SubmitOutcome> => {
    let sentAt = 0;
    let errorsSince = 0;
    for (;;) {
      const url = await src.url().catch(() => null);
      if (url === null) return sentAt ? { outcome: 'submit_unconfirmed', detail: 'the window closed right after sending' } : { outcome: 'closed', detail: 'the window closed' };
      if (CONFIRM_PATH.test(pathOf(url))) return { outcome: 'submitted', detail: `confirmation page: ${url}` };
      const p = await src.evaluate<Probe>(PROBE).catch(() => null);
      if (p?.confirmed) return { outcome: 'submitted', detail: `confirmation seen at ${url}` };
      if (p?.challenge) return { outcome: 'captcha', detail: p.challenge };
      if (p?.rejection) return { outcome: 'rejected', detail: `the site said: "${p.rejection}"` };
      if (p?.codeInput && !opts.ignoreCode) return { outcome: 'code', detail: 'the site asks for a code it emailed you' };
      if (p?.verifyWall && !opts.ignoreCode) return { outcome: 'verify_email', detail: 'the site asks you to verify your email' };
      if (p && !p.form && !sentAt) sentAt = Date.now();
      if (p?.form && p.errors.length && !sentAt) {
        errorsSince ||= Date.now();
        if (Date.now() - errorsSince > 1500) return { outcome: 'invalid', detail: `the form shows errors: ${p.errors.slice(0, 4).join('; ')}` };
      } else errorsSince = 0;
      if (sentAt && Date.now() - sentAt > confirmMs) return { outcome: 'submit_unconfirmed', detail: 'sent, but no confirmation page appeared' };
      if (!sentAt && Date.now() - started > waitMs) return { outcome: 'nothing', detail: 'the page did nothing after the click' };
      await sleepMs(poll);
    }
  })();
}
