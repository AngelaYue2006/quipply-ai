import type { Page } from 'playwright';
import type { FieldResult } from '../shared/apply';
import { pageIdFor } from './greenhouse-fill';

/**
 * Manual takeover (docs/manual-takeover.md): after the app fills the form in a visible window, it outlines what's
 * left for you and then only watches. It never types, clicks or submits after handing over.
 */

/** Fields you still need to do: anything that failed, needed your answer, or is required and still empty. */
export function fieldsForYou(fields: FieldResult[]): FieldResult[] {
  return fields.filter(
    (f) => f.status === 'failed' || f.planned === 'needs_input' || (f.required && f.status === 'skipped' && f.planned !== 'auto'),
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

/** How long to look for a confirmation after the application request succeeds. */
const CONFIRM_WAIT_MS = 15_000;

/** True on a confirmation: Greenhouse's /confirmation or Lever's /thanks URL, thank-you text, or the form gone after a successful submit. */
function looksConfirmed(): boolean {
  const text = document.body?.innerText ?? '';
  return (
    /confirmation|\/thanks\b/i.test(location.pathname) ||
    /thank you for (applying|your application|your interest)|application (has been |was )?(received|submitted)|we('|’)ve received your application/i.test(text) ||
    !document.querySelector('#application-form')
  );
}

/**
 * Watch a takeover window until it ends. Resolves once:
 * - submitted: the application request succeeded and a confirmation showed;
 * - submit_unconfirmed: it was sent (or the window closed right after sending) but no confirmation was seen;
 * - abandoned: the window closed without a successful submit.
 * A failed submit (missing field, CAPTCHA refused) keeps watching: it's still your turn.
 */
export function watchTakeover(page: Page, site: { host: RegExp; jobId: string }): Promise<TakeoverOutcome> {
  const { host, jobId } = site;
  return new Promise((resolve) => {
    let sent = false;
    let settled = false;
    const finish = (o: TakeoverOutcome) => {
      if (settled) return;
      settled = true;
      resolve(o);
    };
    page.on('response', (res) => {
      const req = res.request();
      if (req.method() !== 'POST') return;
      let u: URL;
      try {
        u = new URL(req.url());
      } catch {
        return;
      }
      // The application itself goes to the site's host under this job's id; uploads and analytics don't.
      if (!host.test(u.hostname) || !jobId || !u.pathname.includes(jobId) || /presigned|uncacheable|parseResume/i.test(u.pathname)) return;
      if (res.status() >= 400) return;
      sent = true;
      void page
        .waitForFunction(looksConfirmed, undefined, { timeout: CONFIRM_WAIT_MS })
        .then(() => finish({ outcome: 'submitted', detail: `confirmation seen at ${page.url()}` }))
        .catch(() => finish({ outcome: 'submit_unconfirmed', detail: `sent (HTTP ${res.status()}) but no confirmation page appeared` }));
    });
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame() && /\/(confirmation|thanks)\b/i.test(new URL(frame.url()).pathname)) {
        finish({ outcome: 'submitted', detail: `confirmation page: ${frame.url()}` });
      }
    });
    page.on('close', () =>
      finish(sent ? { outcome: 'submit_unconfirmed', detail: 'the window closed right after sending' } : { outcome: 'abandoned', detail: 'the window was closed without submitting' }),
    );
  });
}
