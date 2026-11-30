import type { Page, Request } from 'playwright';

/**
 * The network backstop for background filling on sites without a known API (the general applier).
 * The app can't know each site's submit endpoint, so after the form has loaded every request that sends data
 * (anything but GET, HEAD and OPTIONS) is aborted, except for a short window right after a file is attached:
 * attaching the resume is itself an upload on most sites (Lever posts it to /parseResume, seen live 2026-11-30).
 * Nothing is clicked or typed during that window, so it can't carry a submit.
 *
 * `strict` blocks every write from the start, uploads included: the live acceptance check uses it so that
 * nothing at all reaches an employer.
 */
export type WriteGuard = {
  /** "METHOD url" of every request that was aborted. */
  blocked: string[];
  /** "METHOD url" of every write let through (before load, or in an upload window). */
  allowed: string[];
  /** From now on, block writes (call once the form is on screen). */
  markLoaded: () => void;
  /** Let writes through for `ms` after a file is attached. */
  openUploadWindow: (ms?: number) => void;
};

export const UPLOAD_WINDOW_MS = 10_000;
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

export async function guardWrites(page: Page, opts: { strict?: boolean } = {}): Promise<WriteGuard> {
  let loaded = false;
  let uploadUntil = 0;
  const blocked: string[] = [];
  const allowed: string[] = [];
  const label = (r: Request) => `${r.method()} ${r.url()}`;

  await page.route('**/*', async (route) => {
    const req = route.request();
    if (READS.has(req.method())) return route.fallback();
    const inWindow = Date.now() < uploadUntil;
    if (!opts.strict && (!loaded || inWindow)) {
      allowed.push(label(req));
      return route.fallback();
    }
    blocked.push(label(req));
    return route.abort();
  });

  return {
    blocked,
    allowed,
    markLoaded: () => {
      loaded = true;
    },
    openUploadWindow: (ms = UPLOAD_WINDOW_MS) => {
      uploadUntil = Date.now() + ms;
    },
  };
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
