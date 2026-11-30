import path from 'node:path';
import { readFileSync } from 'node:fs';
import type { Locator, Page } from 'playwright';
import type { AnswerValue, FieldResult, PlannedField } from '../shared/apply';
import { safeClick } from '../browser/safe-click';
import { pressEscape, typeText } from '../browser/keys';
import { parseGreenhouseUrl } from '../jobs/describe/fetchers';

/**
 * Fill a Greenhouse hosted application form from a plan, in a page you never see. Never submits:
 * clicks go through safeClick (field options only), typing never includes Enter, and every POST to a
 * Greenhouse host is blocked while the page is open, so even a bug can't send the application.
 *
 * Page structure (verified live on job-boards.greenhouse.io, 2026-11-29):
 * - form#application-form; text inputs have id = the Job Board API field name (first_name, question_123…).
 * - Single and multi selects are react-select comboboxes: input#<name>[role=combobox]; options render in
 *   #<aria-controls> [role=option]; the choice shows in .select__single-value / .select__multi-value__label
 *   inside the field's .select__container. Demographic questions use the bare question id as the input id.
 * - Location is a geocoding autocomplete (#candidate-location); the phone has a required country combobox (#country).
 * - The resume is input#resume[type=file] (visually hidden). Choosing a file uploads it to Greenhouse's
 *   storage right away and the field then shows .file-upload__filename.
 * - reCAPTCHA Enterprise (invisible) is loaded on every form; it only scores the final submit.
 */

export type FillOptions = {
  resumePath: string | null;
  /** The name the company sees: the file name you uploaded, not the app's stored copy. */
  resumeName?: string;
  /** Your country, for the phone's country picker (a page-only field the API doesn't list). */
  country: string;
  log: (message: string) => void;
  /** Checked between fields; true stops filling early. */
  cancelled: () => boolean;
  /** Called after each field so progress is saved as it happens. */
  progress: (results: FieldResult[]) => void;
  /** Milliseconds to wait for dropdown options (location lookups are slower). */
  optionTimeoutMs?: number;
  /** Milliseconds to wait for the page's scripts to take over the form. */
  hydrationTimeoutMs?: number;
  /** Resolves once the page's upload widget has its settings; awaited before attaching a file. */
  uploadsReady?: () => Promise<void>;
};

/** Greenhouse's upload widget loads its storage settings from here after the form starts working. */
const PRESIGNED = /\/uncacheable_attributes\/presigned_fields/;
const UPLOAD_SETTINGS_TIMEOUT_MS = 15_000;

/**
 * Track the upload widget's settings request. Attaching a file before it's answered makes the widget fail with
 * "Cannot read properties of undefined (reading 'uploadFile')" and drop the file (seen live 2026-11-29).
 * Returns a wait: for the answer if the request started, else up to `startWaitMs` for it to start.
 */
export function trackUploadSettings(page: Page, startWaitMs = 3000): () => Promise<void> {
  const pending: Promise<unknown>[] = [];
  page.on('request', (r) => {
    if (PRESIGNED.test(r.url())) pending.push(r.response().catch(() => null));
  });
  const cap = (p: Promise<unknown>, ms: number) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]);
  return async () => {
    if (!pending.length && startWaitMs > 0) {
      await page.waitForRequest(PRESIGNED, { timeout: startWaitMs }).catch(() => undefined);
    }
    if (pending.length) await cap(Promise.all(pending), UPLOAD_SETTINGS_TIMEOUT_MS);
  };
}

export type FillOutcome = { fields: FieldResult[]; captcha: string | null; blockedPosts: string[]; cancelled: boolean };

export function hostedFormUrl(jobUrl: string): string | null {
  const gh = parseGreenhouseUrl(jobUrl);
  return gh ? `https://job-boards.greenhouse.io/${encodeURIComponent(gh.board)}/jobs/${gh.jobId}` : null;
}

const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
const asList = (v: AnswerValue | null): string[] => (v === null ? [] : Array.isArray(v) ? v : [v]);
const shown = (v: AnswerValue | null) => asList(v).join(', ');

const MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain',
  '.rtf': 'application/rtf',
};
const mimeFor = (name: string) => MIME[path.extname(name).toLowerCase()] ?? 'application/octet-stream';

/** API field names whose input has a different id on the hosted page (verified live 2026-11-29). */
const PAGE_ID_ALIASES: Record<string, string> = { location: 'candidate-location' };

/** The id the page uses for a plan field. */
export function pageIdFor(key: string): string {
  if (key.startsWith('demographic_')) return key.slice('demographic_'.length);
  return PAGE_ID_ALIASES[key] ?? key;
}
const byId = (page: Page, id: string) => page.locator(`#application-form [id="${id.replace(/"/g, '\\"')}"]`);

export const US_STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

/** Which option text counts as the answer. Location suggestions are "City, State, Country", so "Austin, TX" matches "Austin, Texas, …". */
function optionMatches(optionText: string, wanted: string, kind: 'exact' | 'location' | 'country'): boolean {
  const o = norm(optionText);
  const w = norm(wanted);
  if (kind === 'exact') return o === w;
  if (kind === 'country') return o === w || (w === 'usa' || w === 'us' || w === 'united states of america' ? o.startsWith('united states') : o.startsWith(w));
  const [city, state] = wanted.split(',').map((p) => p.trim());
  if (!city) return false;
  const stateName = state ? (US_STATES[state.toUpperCase()] ?? state) : '';
  return o.startsWith(`${norm(city)},`) && (!stateName || o.includes(norm(stateName)));
}

/** What a react-select shows as chosen. */
async function comboReadBack(input: Locator): Promise<string[]> {
  return input.evaluate((el) => {
    const box = el.closest('.select__container') ?? el.closest('.select-shell') ?? el.parentElement?.parentElement?.parentElement;
    if (!box) return [];
    const multi = [...box.querySelectorAll('.select__multi-value__label')].map((e) => (e.textContent ?? '').trim());
    if (multi.length) return multi;
    const single = box.querySelector('.select__single-value');
    return single ? [(single.textContent ?? '').trim()] : [];
  });
}

/** Choose one option in a react-select: type to filter, then click the matching option in its own listbox. */
async function chooseOption(page: Page, input: Locator, wanted: string, kind: 'exact' | 'location' | 'country', timeoutMs: number): Promise<string | null> {
  await input.focus();
  await input.fill('');
  // Type enough to filter long lists (1,790 colleges) without depending on exact punctuation.
  const search = kind === 'location' ? wanted.split(',')[0]! : wanted.replace(/[^\p{L}\p{N} ]+.*$/u, '').slice(0, 30) || wanted.slice(0, 30);
  await typeText(input, search);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const listboxId = await input.getAttribute('aria-controls');
    if (listboxId) {
      const options = page.locator(`[id="${listboxId}"] [role="option"]`);
      const texts = await options.allTextContents();
      const i = texts.findIndex((t) => optionMatches(t, wanted, kind));
      if (i >= 0) {
        await safeClick(options.nth(i));
        return texts[i]!.trim();
      }
    }
    await page.waitForTimeout(150);
  }
  await pressEscape(input).catch(() => undefined);
  return null;
}

type FillAttempt = { readBack: string | null; ok: boolean; note?: string };

async function fillOnce(page: Page, f: PlannedField, opts: FillOptions): Promise<FillAttempt> {
  const el = byId(page, pageIdFor(f.key));
  if ((await el.count()) === 0) return { readBack: null, ok: false, note: 'not on the page' };
  const info = await el.first().evaluate((e) => ({ tag: e.tagName.toLowerCase(), type: (e.getAttribute('type') ?? '').toLowerCase(), role: e.getAttribute('role') ?? '' }));
  const optionTimeout = opts.optionTimeoutMs ?? (f.key === 'location' ? 8000 : 4000);

  if (info.role === 'combobox') {
    const wanted = asList(f.value);
    const kind = f.section === 'location' ? 'location' : 'exact';
    // Clear earlier choices on a retry for single selects by choosing again; multi values accumulate, so skip ones already there.
    for (const w of wanted) {
      const current = await comboReadBack(el);
      if (current.some((c) => optionMatches(c, w, kind))) continue;
      const picked = await chooseOption(page, el, w, kind, optionTimeout);
      if (!picked) return { readBack: (await comboReadBack(el)).join(', ') || null, ok: false, note: `no option "${w}" appeared` };
    }
    const back = await comboReadBack(el);
    const ok = wanted.length > 0 && wanted.every((w) => back.some((b) => optionMatches(b, w, kind)));
    return { readBack: back.join(', ') || null, ok };
  }

  if (info.type === 'file') {
    if (!opts.resumePath) return { readBack: null, ok: false, note: 'no resume file' };
    await opts.uploadsReady?.();
    // The input is replaced after upload, so mark its field wrapper first to find the filename afterwards.
    const marker = `quipply-${f.key}`;
    await el.evaluate((e, m) => e.closest('.file-upload')?.setAttribute('data-quipply', m), marker);
    const fileName = opts.resumeName?.trim() || path.basename(opts.resumePath);
    await el.setInputFiles({ name: fileName, mimeType: mimeFor(fileName), buffer: readFileSync(opts.resumePath) });
    const name = page.locator(`[data-quipply="${marker}"] .file-upload__filename`);
    await name.first().waitFor({ timeout: 10_000 }).catch(() => undefined);
    const back = (await name.first().textContent().catch(() => null))?.trim() ?? null;
    // Long names may be shortened on screen, so compare the start.
    const ok = Boolean(back && (back.includes(fileName) || fileName.startsWith(back.replace(/[.…]+$/, '').slice(0, 12))));
    if (ok) return { readBack: back, ok };
    // Say what the page said, so a failed upload can be told apart from a slow one.
    const pageError = (await page.locator(`#${f.key}-error`).first().textContent({ timeout: 500 }).catch(() => null))?.trim();
    return { readBack: back, ok, ...(pageError ? { note: `the page said: ${pageError}` } : {}) };
  }

  if (info.tag === 'input' || info.tag === 'textarea') {
    const value = shown(f.value);
    const single = info.tag === 'input' ? value.replace(/[\r\n]+/g, ' ') : value;
    await el.fill(single);
    const back = await el.inputValue();
    // Phone inputs reformat numbers; compare digits.
    const ok = info.type === 'tel' ? back.replace(/\D/g, '').endsWith(single.replace(/\D/g, '')) : back.trim() === single.trim();
    return { readBack: back, ok };
  }

  return { readBack: null, ok: false, note: `unsupported element <${info.tag}>` };
}

/** Which CAPTCHA the page carries, if any. Detection only: it is never clicked, solved or bypassed. */
export async function detectCaptcha(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const srcs = [...document.querySelectorAll('script[src], iframe[src]')].map((e) => e.getAttribute('src') ?? '');
    const challenge = srcs.some((s) => /recaptcha\/(enterprise\/)?bframe|hcaptcha\.com\/.*challenge/.test(s));
    if (challenge) return 'CAPTCHA challenge shown';
    if (srcs.some((s) => /hcaptcha/.test(s)) || document.querySelector('.h-captcha, [name="h-captcha-response"]')) return 'hCaptcha';
    if (srcs.some((s) => /recaptcha\/enterprise/.test(s))) return 'reCAPTCHA Enterprise (invisible)';
    if (srcs.some((s) => /recaptcha/.test(s)) || document.querySelector('.g-recaptcha, .grecaptcha-badge')) return 'reCAPTCHA';
    if (srcs.some((s) => /challenges\.cloudflare\.com|turnstile/.test(s))) return 'Cloudflare Turnstile';
    return null;
  });
}

/** Fill every answered field, read each back, retry once, and report all fields. Assumes the form is loaded. */
export async function fillGreenhouseForm(page: Page, plan: PlannedField[], opts: FillOptions): Promise<Omit<FillOutcome, 'blockedPosts'>> {
  const results: FieldResult[] = [];
  const base = (f: PlannedField) => ({ key: f.key, label: f.label, required: f.required, value: f.value, source: f.source, planned: f.status });

  for (const f of plan) {
    if (opts.cancelled()) return { fields: results, captcha: await detectCaptcha(page), cancelled: true };
    if (f.status !== 'answered') {
      const note = f.status === 'needs_input' ? 'needs you; left empty' : f.status === 'auto' ? 'set by the page' : 'left blank';
      results.push({ ...base(f), status: 'skipped', readBack: null, note });
      opts.progress(results);
      continue;
    }
    let attempt: FillAttempt;
    try {
      attempt = await fillOnce(page, f, opts);
      if (!attempt.ok && attempt.note !== 'not on the page') {
        opts.log(`retrying ${f.label}`);
        attempt = await fillOnce(page, f, opts);
      }
    } catch (err) {
      attempt = { readBack: null, ok: false, note: err instanceof Error ? err.message.split('\n')[0] : String(err) };
    }
    // Optional questions the page hides until another answer reveals them (race after "Hispanic/Latino: No").
    if (!attempt.ok && attempt.note === 'not on the page' && !f.required) {
      results.push({ ...base(f), status: 'skipped', readBack: null, note: 'not shown on the page' });
      opts.progress(results);
      continue;
    }
    results.push({
      ...base(f),
      status: attempt.ok ? 'filled' : 'failed',
      readBack: attempt.readBack,
      note: attempt.ok ? 'read back' : (attempt.note ?? `page shows "${attempt.readBack ?? ''}"`),
    });
    opts.progress(results);
  }

  // The phone's country picker is required but isn't in the Job Board API, so it's filled from your profile here.
  const country = byId(page, 'country');
  if ((await country.count()) === 1 && (await country.getAttribute('role')) === 'combobox') {
    const already = await comboReadBack(country);
    const row = { key: 'country', label: 'Phone country', required: (await country.getAttribute('aria-required')) === 'true', value: opts.country || null, source: 'page' as const, planned: 'answered' as const };
    if (already.length) results.push({ ...row, status: 'skipped', readBack: already.join(', '), note: 'already set by the page' });
    else if (!opts.country) results.push({ ...row, planned: 'needs_input', status: 'skipped', readBack: null, note: 'set Contact › country in your profile' });
    else {
      const picked = await chooseOption(page, country, opts.country, 'country', 4000).catch(() => null);
      results.push({ ...row, status: picked ? 'filled' : 'failed', readBack: picked, note: picked ? 'read back' : `no country option "${opts.country}"` });
    }
    opts.progress(results);
  }

  return { fields: results, captcha: await detectCaptcha(page), cancelled: false };
}

/**
 * Open the hosted form and fill it. Blocks every POST/PUT/PATCH/DELETE to Greenhouse's own job-board hosts
 * (where an application would be sent), while letting the resume upload go to its storage host.
 */
export async function openAndFillGreenhouse(
  page: Page,
  jobUrl: string,
  plan: PlannedField[],
  opts: FillOptions & { uploadSetupWaitMs?: number; blockSubmits?: boolean },
): Promise<FillOutcome> {
  const url = hostedFormUrl(jobUrl);
  if (!url) throw new Error('Not a Greenhouse job link.');
  const uploadsReady = trackUploadSettings(page, opts.uploadSetupWaitMs);
  const blockedPosts: string[] = [];
  if (opts.blockSubmits !== false) await page.route('**/*', async (route) => {
    const req = route.request();
    const host = new URL(req.url()).hostname;
    if (req.method() !== 'GET' && req.method() !== 'HEAD' && /(^|\.)greenhouse\.io$/.test(host)) {
      blockedPosts.push(`${req.method()} ${req.url()}`);
      return route.abort();
    }
    return route.fallback();
  });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await page.locator('#application-form').waitFor({ timeout: 30_000 });
  // The fields are in the HTML before the page's scripts run, but dropdowns and uploads only work once
  // React has attached to the form. Filling earlier silently does nothing, so wait for it (seen live 2026-11-29).
  const hydrated = await page
    .waitForFunction(() => {
      const form = document.querySelector('#application-form');
      return Boolean(form && Object.keys(form).some((k) => k.startsWith('__react')));
    }, undefined, { timeout: opts.hydrationTimeoutMs ?? 30_000 })
    .then(() => true)
    .catch(() => false);
  if (!hydrated) throw new Error("The form's scripts didn't finish loading, so it can't be filled reliably. Try again.");
  opts.log('form loaded');
  const filled = await fillGreenhouseForm(page, plan, { ...opts, uploadsReady });
  return { ...filled, blockedPosts };
}
