import { createHash } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { AtsFormSource, FieldType, FormField, FormOption } from '../shared/apply';
import { USER_AGENT, politely, readJson, readText, requestOk } from '../jobs/http';
import { DescribeError } from '../jobs/describe/errors';
import { parseGreenhouseUrl, parseLeverUrl, parseAshbyUrl } from '../jobs/describe/fetchers';

export type ReadForm = { ats: AtsFormSource; fields: FormField[]; hash: string };

/** Same fields, labels, flags and options give the same hash, so an unchanged form is never re-planned. */
export function formHash(fields: FormField[]): string {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 16);
}

const clean = (s: string) => s.replace(/[✱*]+/g, ' ').replace(/\s+/g, ' ').trim();

// ---------- Greenhouse: boards-api.greenhouse.io/v1/boards/<board>/jobs/<id>?questions=true (verified live 2026-11-29) ----------

type GhField = { name: string; type: string; values?: { label: string; value: string | number }[] };
type GhQuestion = { label: string; required: boolean; fields: GhField[] };
type GhDemographic = {
  id: number;
  label: string;
  required: boolean;
  type: string;
  answer_options?: { id: number; label: string; free_form?: boolean }[];
};
type GhJob = {
  questions?: GhQuestion[];
  location_questions?: GhQuestion[];
  demographic_questions?: { questions?: GhDemographic[] } | null;
  /** The classic EEOC block (verified live 2026-11-29: 13 of 15 postings had it): gender, race, veteran_status, disability_status. */
  compliance?: { type: string; questions?: GhQuestion[] }[] | null;
};

/**
 * The hosted page asks "Are you Hispanic/Latino?" (#hispanic_ethnicity) before race, and shows race only after "No".
 * The API doesn't list it, so it's added here with the page's options (verified live 2026-11-29).
 */
const GH_HISPANIC: FormField = {
  key: 'hispanic_ethnicity',
  label: 'Are you Hispanic/Latino?',
  type: 'select',
  required: false,
  options: ['Yes', 'No', 'Decline To Self Identify'].map((l) => ({ label: l, value: l })),
  section: 'demographic',
};

const GH_TYPES: Record<string, FieldType> = {
  input_text: 'text',
  input_file: 'file',
  input_hidden: 'hidden',
  textarea: 'textarea',
  multi_value_single_select: 'select',
  multi_value_multi_select: 'multiselect',
};

function ghFieldType(name: string, type: string): FieldType {
  const t = GH_TYPES[type] ?? 'text';
  if (t !== 'text') return t;
  if (name === 'email') return 'email';
  if (name === 'phone') return 'tel';
  return t;
}

export function parseGreenhouseForm(job: unknown): FormField[] {
  const j = job as GhJob;
  const out: FormField[] = [];
  const add = (q: GhQuestion, section: FormField['section']) => {
    q.fields.forEach((f, i) => {
      out.push({
        key: f.name,
        label: clean(q.label),
        type: ghFieldType(f.name, f.type),
        required: q.required,
        options: (f.values ?? []).map((v) => ({ label: clean(v.label), value: String(v.value) })),
        section,
        // "Resume/CV" is one question with two fields: upload a file or paste text. Either satisfies it.
        ...(i > 0 ? { alternativeTo: q.fields[0]!.name } : {}),
      });
    });
  };
  for (const q of j.questions ?? []) add(q, 'main');
  for (const q of j.location_questions ?? []) add(q, 'location');
  for (const c of j.compliance ?? []) {
    for (const q of c.questions ?? []) {
      // Labels come as "VeteranStatus" / "DisabilityStatus".
      const label = q.label.replace(/([a-z])([A-Z])/g, '$1 $2');
      if (q.fields.some((f) => f.name === 'race') && !out.some((f) => f.key === GH_HISPANIC.key)) out.push(GH_HISPANIC);
      add({ ...q, label }, 'demographic');
    }
  }
  for (const q of j.demographic_questions?.questions ?? []) {
    out.push({
      key: `demographic_${q.id}`,
      label: clean(q.label),
      type: q.type === 'multi_value_multi_select' ? 'multiselect' : 'select',
      required: q.required,
      // Free-form "self-describe" options need typed text; they're never chosen automatically.
      options: (q.answer_options ?? []).filter((a) => !a.free_form).map((a) => ({ label: clean(a.label), value: String(a.id) })),
      section: 'demographic',
    });
  }
  return out;
}

// ---------- Lever: jobs.lever.co/<company>/<id>/apply, server-rendered HTML (verified live 2026-11-29) ----------

const LEVER_DEMOGRAPHIC = /^surveysResponses\[/;

/** Lever renders the whole form in the page, so it can be read without a browser. */
export function parseLeverForm(html: string): FormField[] {
  const doc = new JSDOM(html, { virtualConsole: new VirtualConsole() }).window.document;
  const form = doc.querySelector('form');
  if (!form) throw new DescribeError('The Lever page has no application form.', 'no_description');
  const out: FormField[] = [];
  for (const q of form.querySelectorAll('.application-question')) {
    const labelEl = q.querySelector('.application-label .text') ?? q.querySelector('.application-label');
    if (!labelEl) continue;
    const required = Boolean(q.querySelector('.required')) || Boolean(q.querySelector('[required]'));
    const label = clean(labelEl.textContent ?? '');
    const inputs = [...q.querySelectorAll('input, select, textarea')].filter((el) => {
      const type = (el.getAttribute('type') ?? '').toLowerCase();
      return type !== 'hidden' && (el.getAttribute('name') || el.tagName === 'SELECT');
    });
    if (inputs.length === 0) continue;
    const first = inputs[0]!;
    const name = first.getAttribute('name') ?? (first.getAttribute('class') || first.getAttribute('data-qa') || label);
    const section: FormField['section'] = LEVER_DEMOGRAPHIC.test(name) ? 'demographic' : 'main';
    const tag = first.tagName.toLowerCase();
    const inputType = (first.getAttribute('type') ?? '').toLowerCase();
    let type: FieldType;
    let options: FormOption[] = [];
    if (tag === 'select') {
      type = 'select';
      options = [...first.querySelectorAll('option')]
        .filter((o) => o.getAttribute('value'))
        .map((o) => ({ label: clean(o.textContent ?? ''), value: o.getAttribute('value')! }));
    } else if (inputType === 'radio' || inputType === 'checkbox') {
      type = inputType === 'radio' ? 'radio' : inputs.length > 1 ? 'multiselect' : 'checkbox';
      options = inputs.map((el) => ({
        label: clean(el.closest('label')?.textContent ?? el.getAttribute('value') ?? ''),
        value: el.getAttribute('value') ?? '',
      }));
    } else if (tag === 'textarea') type = 'textarea';
    else if (inputType === 'file') type = 'file';
    else if (inputType === 'email') type = 'email';
    else if (inputType === 'tel') type = 'tel';
    else if (/^urls\[/.test(name)) type = 'url';
    else type = 'text';
    // Lever labels its "Other" link field with the company name; say what it is.
    const urlLabel = /^urls\[(.+)\]$/.exec(name)?.[1];
    out.push({ key: name, label: urlLabel && urlLabel !== label ? `${urlLabel} URL` : label, type, required, options, section });
  }
  return out;
}

// ---------- dispatch ----------

/** Read a job's application form without a browser. One polite request. */
export async function readApplicationForm(url: string, fetchImpl: typeof fetch = fetch): Promise<ReadForm> {
  const gh = parseGreenhouseUrl(url);
  if (gh) {
    const api = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(gh.board)}/jobs/${gh.jobId}?questions=true`;
    const json = await politely(async () =>
      readJson(await requestOk(fetchImpl, api, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } }), api),
    );
    const fields = parseGreenhouseForm(json);
    if (fields.length === 0) throw new DescribeError('Greenhouse returned no application questions for this job.', 'no_description');
    return { ats: 'greenhouse', fields, hash: formHash(fields) };
  }
  const lever = parseLeverUrl(url);
  if (lever) {
    const page = `https://${lever.eu ? 'jobs.eu.lever.co' : 'jobs.lever.co'}/${encodeURIComponent(lever.company)}/${lever.postingId}/apply`;
    const html = await politely(async () => readText(await requestOk(fetchImpl, page, { headers: { 'User-Agent': USER_AGENT } }), page));
    const fields = parseLeverForm(html);
    if (fields.length === 0) throw new DescribeError('The Lever application form has no fields.', 'no_description');
    return { ats: 'lever', fields, hash: formHash(fields) };
  }
  if (parseAshbyUrl(url)) {
    throw new DescribeError("Ashby loads its form with JavaScript, so it's read in the browser step (milestone A3).", 'needs_browser');
  }
  throw new DescribeError('Auto-apply supports Greenhouse and Lever forms so far.', 'unsupported');
}
