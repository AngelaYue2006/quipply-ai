import path from 'node:path';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { Locator, Page } from 'playwright';
import type { Db } from '../db/client';
import { isPlaceholder, type AnswerValue, type FieldResult, type FieldStatus, type FormField } from '../shared/apply';
import type { Profile } from '../shared/profile';
import type { LlmClient } from '../llm/client';
import { loadPrompt, structured } from '../llm/structured';
import { safeClick } from '../browser/safe-click';
import { pressEscape, typeText } from '../browser/keys';
import { guardWrites, submitAttempt, type WriteGuard } from '../browser/write-guard';
import { fieldKind, type Human } from '../browser/human';
import { parseLeverUrl } from '../jobs/describe/fetchers';
import { answerField, fieldFlags, findRule, fitToField, normalizeLabel, PROFILE_RULES } from './answers';
import { detectCaptcha, US_STATES } from './greenhouse-fill';
import { fieldLocator, formSnapshot, readPageForm } from './page-form';
import { mappingKey, readMappings, storeMapping, type CachedMapping } from './mapping-cache';
import type { SavedAnswers } from './service';

/**
 * The general applier's constrained agent (AG1, Lever first). Code reads the form's fields from the page and answers
 * what it can with the answer ladder (profile rules, then your saved answers). For questions the rules don't
 * recognize, one model call per form page says only where each answer comes from: a profile field, a saved answer,
 * one of the field's own options, or "needs you". The model never sees your profile values, never writes a value
 * and never acts on the page: code resolves every answer, fills it and reads it back.
 *
 * Never submits: there's no submit action, clicks go through safeClick (field options and typed-box suggestions
 * only), typing never includes Enter, and in the background every write request after the form loads is blocked
 * except right after the resume is attached.
 *
 * Work authorization, sponsorship, citizenship, EEO and attestations never go to the model: the rules answer them
 * from your profile, or they wait for you.
 */

/**
 * @2 (2026-11-30): eligibility and acknowledgements are always needs_you (after a live run mapped one to over18).
 * @3 (2026-11-30): everything taken from the page or the listing is fenced as untrusted data, never instructions.
 */
export const AGENT_PROMPT_VERSION = 'apply-map@3';
/** A stop for a stuck loop (not a budget): after this many model calls in one job, whatever is left waits for you. */
export const MAX_AGENT_CALLS = 12;
/** Re-reads of the page, for questions that appear after earlier answers. */
const MAX_ROUNDS = 4;
/** Options listed per field in the model's input. */
const MAX_OPTIONS_SENT = 40;

/** What the model may say about one field: a source, never a value. */
export const AgentMapping = z.object({
  fields: z.array(
    z.object({
      ref: z.string(),
      source: z.enum(['profile', 'saved', 'option', 'needs_you']),
      profileKey: z.string().nullable(),
      savedId: z.number().int().nullable(),
      option: z.string().nullable(),
      why: z.string(),
    }),
  ),
  page: z.enum(['done', 'next']),
});
export type AgentMapping = z.infer<typeof AgentMapping>;

/** The rules the model may point to, with what each holds. Sensitive rules are left out on purpose. */
const RULE_MEANING: Record<string, string> = {
  preferred_name: 'preferred first name',
  first_name: 'legal first name',
  last_name: 'last name / surname',
  full_name: 'full name (first and last)',
  pronouns: 'pronouns',
  email: 'email address',
  phone: 'phone number',
  location: 'current city and state',
  linkedin: 'LinkedIn profile URL',
  github: 'GitHub profile URL',
  portfolio: 'personal website or portfolio URL',
  current_company: 'current employer',
  school: 'college or university attended now',
  degree: 'degree being studied for (e.g. Bachelor of Science)',
  major: 'major / field of study',
  gpa: 'GPA as a number',
  graduation: 'expected graduation date (month and year)',
  earliest_start: 'earliest start date',
  heard_about: 'how the applicant heard about the job',
  middle_name: 'middle name',
  street: 'street address (line 1)',
  city: 'current city',
  state: 'current state or province',
  postal_code: 'postal / ZIP code',
  country: 'country of residence',
  twitter: 'Twitter / X profile URL',
  other_url: 'another link (other URL)',
  internship_dates: 'internship dates the applicant is available (from - to)',
  internship_end: 'internship end date',
  desired_compensation: 'desired compensation, as the applicant wrote it',
};
/**
 * Rules the model may never name. Sensitive ones answer only from your profile. over18 too: a yes/no rule, and the model
 * once mapped "Do you have the unrestricted right to work in the US?" to it (seen live 2026-11-30); its own pattern
 * already catches the age wordings.
 */
const NOT_OFFERED = new Set([
  'resume',
  'over18',
  'authorized_without_sponsorship',
  'sponsorship',
  'us_citizen',
  'authorized_us',
  'veteran',
  'disability',
  'hispanic',
  'race',
  'gender',
  // brief 05: sensitive catalog questions, and yes/no answers a wrong mapping could misuse.
  'cover_letter',
  'sponsored_status',
  'student_visa',
  'cpt_required',
  'export_control',
  'citizen_or_permanent_resident',
  'authorized_job_country',
  'clearance',
  'transgender',
  'sexual_orientation',
  'lgbtq',
  'previously_employed',
  'relatives_employed',
  'restrictive_covenants',
  'current_student',
  'full_term',
  'relocate',
  'onsite',
  'commute',
]);
if (PROFILE_RULES.some((r) => !RULE_MEANING[r.id] && !NOT_OFFERED.has(r.id))) {
  throw new Error('Every profile rule must be described for the agent or listed as not offered.');
}


export type AgentLlm = { db: Db; client: LlmClient; model: string };

export type AgentOptions = {
  job: { company: string; title: string };
  profile: Profile;
  /** The file and the name the company sees. */
  resume: { path: string; name: string } | null;
  saved: SavedAnswers;
  /** null: no model; questions the rules don't know wait for you. */
  llm: AgentLlm | null;
  /**
   * background: block writes after the form loads, except right after the resume is attached.
   * strict: block every write, uploads included (live checks). off: no block (you submit in a takeover window).
   */
  guard: 'background' | 'strict' | 'off';
  log: (message: string) => void;
  cancelled: () => boolean;
  progress: (results: FieldResult[]) => void;
  maxCalls?: number;
  /** Milliseconds to wait for a page's upload or suggestion list (tests use small numbers). */
  waitMs?: number;
  /** Type, click and pace like a person (setting humanInput); null fills directly (tests). */
  human?: Human | null;
};

export type AgentOutcome = {
  fields: FieldResult[];
  captcha: string | null;
  cancelled: boolean;
  blocked: string[];
  /** A blocked write to the page's own address or form action: the application itself. */
  submitAttempt: string | null;
  modelCalls: number;
  /** Set when the agent stopped early, e.g. the form continues on another page. */
  stoppedFor: string | null;
};

/** The page to open for a job: Lever's form lives at <posting>/apply. */
export function agentFormUrl(jobUrl: string): string | null {
  const lever = parseLeverUrl(jobUrl);
  if (lever) return `https://${lever.eu ? 'jobs.eu.lever.co' : 'jobs.lever.co'}/${encodeURIComponent(lever.company)}/${lever.postingId}/apply`;
  return null;
}

// ---------- planning: ladder first, then the model for what the rules don't know ----------

type Planned = { field: FormField; value: AnswerValue | null; status: FieldStatus; source: FieldResult['source']; note: string; sensitive: boolean; attestation?: boolean; aiChosen?: boolean };

function plainLadder(f: FormField, o: AgentOptions): Planned & { askModel: boolean } {
  const a = answerField(f, { profile: o.profile, company: o.job.company, hasResume: Boolean(o.resume), memory: o.saved.forLabel(f.label) });
  const norm = normalizeLabel(f.label, o.job.company);
  const askModel =
    a.status !== 'answered' &&
    a.status !== 'auto' &&
    !a.sensitive &&
    !a.attestation &&
    f.type !== 'file' &&
    f.type !== 'hidden' &&
    !a.note.startsWith('follow-up') &&
    !findRule(norm, f);
  return { field: f, value: a.value, status: a.status, source: a.source, note: a.note, sensitive: a.sensitive, attestation: a.attestation, askModel };
}

const OPTION_TYPES = new Set(['select', 'multiselect', 'radio', 'checkbox']);

/** Turn the model's answer for one field into a value, or a reason it waits for you. Pure: code decides. */
export function resolveMapping(f: FormField, m: AgentMapping['fields'][number] | undefined, o: Pick<AgentOptions, 'profile' | 'job' | 'resume' | 'saved'>): Planned {
  const norm = normalizeLabel(f.label, o.job.company);
  const wait = (note: string): Planned => ({ field: f, value: null, status: f.required ? 'needs_input' : 'blank', source: 'none', note, sensitive: false });
  if (!m) return wait('the agent gave no answer for this field');
  const flags = fieldFlags(f, o.job.company);
  if (flags.sensitive || flags.attestation) return { ...wait('sensitive or attestation; never from the model'), ...flags };
  const why = m.why.trim().slice(0, 160);
  if (m.source === 'needs_you' || (m.source === 'profile' && !m.profileKey) || (m.source === 'saved' && m.savedId === null) || (m.source === 'option' && !m.option)) {
    return wait(`the agent found no answer: ${why || 'no source fits'}`);
  }
  if (m.source === 'profile') {
    const rule = PROFILE_RULES.find((r) => r.id === m.profileKey);
    if (!rule || !RULE_MEANING[rule.id]) return wait(`the agent named an unknown profile field "${m.profileKey ?? ''}"`);
    if (rule.types && !rule.types.includes(f.type)) return wait(`profile field "${rule.id}" doesn't fit a ${f.type} field`);
    const r = rule.answer({ profile: o.profile, company: o.job.company, hasResume: Boolean(o.resume) }, f, norm);
    if (r.value === null) return wait(r.note);
    const fit = fitToField(r.value, f, r.candidates);
    if (fit.value === null) return wait(`${r.note}: ${fit.note ?? 'no option fits'}`);
    return { field: f, value: fit.value, status: 'answered', source: 'agent', note: `from ${r.note} (matched by the agent: ${why})`, sensitive: false };
  }
  if (m.source === 'saved') {
    const v = m.savedId === null ? null : o.saved.byId(m.savedId);
    if (v === null || !o.saved.catalog.some((c) => c.id === m.savedId)) return wait(`the agent named an unknown saved answer #${m.savedId ?? ''}`);
    const fit = fitToField(v, f);
    if (fit.value === null) return wait(`saved answer #${m.savedId}: ${fit.note ?? 'no option fits'}`);
    return { field: f, value: fit.value, status: 'answered', source: 'agent', note: `your saved answer #${m.savedId} (matched by the agent: ${why})`, sensitive: false };
  }
  // option: must be one of this field's own options, word for word, and never an acknowledgement.
  if (!OPTION_TYPES.has(f.type)) return wait('the agent picked an option for a field without options');
  const want = (m.option ?? '').trim().toLowerCase();
  const opt = f.options.find((x) => x.label.trim().toLowerCase() === want);
  if (!opt) return wait(`the agent picked "${m.option ?? ''}", which isn't one of the options`);
  return { field: f, value: f.type === 'multiselect' ? [opt.label] : opt.label, status: 'answered', source: 'agent', note: `AI-chosen, review: ${why}`, sensitive: false, aiChosen: true };
}

/**
 * Text from the job site or the listing, fenced so the model treats it as data. A page could try to write
 * instructions into a label or option; the fence markers are removed from inside it so it can't close the fence.
 */
export function fence(text: string): string {
  return `<<<PAGE_DATA\n${text.replace(/<<<|>>>/g, '"')}\nPAGE_DATA>>>`;
}

/** The model's input: the fields to map, the sources it may name, and the form outline. Never a profile value. */
export function buildAgentRequest(fields: FormField[], o: Pick<AgentOptions, 'job' | 'saved'>, snapshot: string | null): string {
  const lines = [
    'Job (from the listing):',
    fence(`${o.job.title} at ${o.job.company}`),
    '',
    'Fields to map (ref, question, type, required, options), as read from the page:',
    fence(JSON.stringify(
      fields.map((f) => ({
        ref: f.key,
        question: f.label,
        type: f.type,
        required: f.required,
        // Long lists (countries, schools) are cut: an option pick never needs all 250.
        options: f.options.slice(0, MAX_OPTIONS_SENT).map((x) => x.label).concat(f.options.length > MAX_OPTIONS_SENT ? [`(${f.options.length - MAX_OPTIONS_SENT} more not shown)`] : []),
      })),
    )),
    '',
    'Profile fields you can name (key: what it holds):',
    ...Object.entries(RULE_MEANING).map(([k, v]) => `- ${k}: ${v}`),
    '',
    'Saved answers you can name (id: the question it answered, as worded on earlier forms):',
    o.saved.catalog.length ? fence(o.saved.catalog.map((c) => `- ${c.id}: ${c.question}`).join('\n')) : '(none)',
  ];
  if (snapshot) lines.push('', 'Form outline (accessibility tree, values removed):', fence(snapshot));
  return lines.join('\n');
}

// ---------- filling ----------

/** unread: filling raised no error, but reading the value back did, so the field is "unverified". */
type Attempt = { ok: boolean; readBack: string | null; note?: string; unread?: boolean };
const UNREAD: Attempt = { ok: false, readBack: null, unread: true };
const asList = (v: AnswerValue | null): string[] => (v === null ? [] : Array.isArray(v) ? v : [v]);
const squash = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

const MIME: Record<string, string> = { '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.txt': 'text/plain' };

/** Elements that show suggestions for a typed box (Lever's location list is plain divs, seen live 2026-11-30). */
const SUGGESTIONS = '[role="option"], .dropdown-location, .pac-item, [class*="suggestion" i] li, [class*="autocomplete" i] li';

/** Type a place, then pick the suggestion for the same city (and state, when given). */
async function typeLocation(page: Page, el: Locator, wanted: string, waitMs: number, human: Human | null): Promise<Attempt> {
  if (human) await human.typeInto(el, wanted, 'data', { verify: () => true });
  else {
    await el.fill('');
    await typeText(el, wanted);
  }
  const [city, state] = wanted.split(',').map((p) => p.trim());
  const stateName = state ? (US_STATES[state.toUpperCase()] ?? state) : '';
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && city) {
    const list = page.locator(SUGGESTIONS).filter({ visible: true });
    const texts = await list.allInnerTexts().catch(() => [] as string[]);
    const i = texts.findIndex((t) => {
      const s = squash(t);
      if (!s.startsWith(`${squash(city)},`)) return false;
      if (!state) return true;
      return new RegExp(`\\b${state.toLowerCase()}\\b`).test(s) || (stateName ? s.includes(stateName.toLowerCase()) : false);
    });
    if (i >= 0) {
      await safeClick(list.nth(i), 5000, { suggestion: true, human });
      const back = await el.inputValue();
      return { ok: squash(back).startsWith(squash(city)), readBack: back, note: `picked the suggestion "${texts[i]!.trim()}"` };
    }
    await page.waitForTimeout(150);
  }
  await pressEscape(el).catch(() => undefined);
  const back = await el.inputValue();
  return { ok: back.trim() === wanted.trim(), readBack: back, note: 'typed; no matching suggestion, so pick one when you take over if the form asks' };
}

async function fillOne(page: Page, p: Planned, o: AgentOptions, guard: WriteGuard | null): Promise<Attempt> {
  const f = p.field;
  const els = fieldLocator(page, f.key);
  const n = await els.count();
  if (n === 0) return { ok: false, readBack: null, note: 'not on the page' };
  const el = els.first();
  const waitMs = o.waitMs ?? 4000;

  if (f.type === 'file') {
    if (!o.resume) return { ok: false, readBack: null, note: 'no resume file' };
    // Attaching uploads the file on most sites, and Lever then fills fields from it: wait for that to finish
    // before filling anything else, so your answers aren't overwritten.
    const pending: Promise<unknown>[] = [];
    const onRequest = (r: { method: () => string; response: () => Promise<unknown> }) => {
      if (!READS.has(r.method())) pending.push(r.response().catch(() => null));
    };
    page.on('request', onRequest);
    if (o.human) {
      // Point at the upload control and pause as if the file dialog were open; the file itself is set directly
      // (no trusted way exists: a residual signal, research §4.10).
      await o.human.hover(el.locator('xpath=ancestor::*[self::label or self::div][1]'));
      await o.human.wait(o.human.rng.uniform(1500, 4000));
    }
    guard?.openUploadWindow();
    try {
      await el.setInputFiles({ name: o.resume.name, mimeType: MIME[path.extname(o.resume.name).toLowerCase()] ?? 'application/octet-stream', buffer: readFileSync(o.resume.path) });
      await page.waitForTimeout(Math.min(1500, waitMs));
      await Promise.race([Promise.all(pending), new Promise((r) => setTimeout(r, waitMs * 2.5))]);
    } finally {
      page.off('request', onRequest);
    }
    const back = await el.evaluate((e) => (e as HTMLInputElement).files?.[0]?.name ?? null).catch(() => undefined);
    if (back === undefined) return UNREAD;
    return { ok: back === o.resume.name, readBack: back };
  }

  if (f.type === 'select' || f.type === 'multiselect') {
    if ((await el.evaluate((e) => e.tagName)) === 'SELECT') {
      const values = asList(p.value).map((label) => f.options.find((x) => x.label === label)?.value ?? label);
      // A single native select: click, type the first letters, Tab (trusted events); several values: set directly.
      if (o.human && f.type === 'select' && values.length === 1) await o.human.selectNative(el, asList(p.value)[0]!, values[0]!);
      else await el.selectOption(values);
      const shown = await el.evaluate((e) => [...(e as HTMLSelectElement).selectedOptions].map((x) => (x.textContent ?? '').trim()).join(', ')).catch(() => undefined);
      if (shown === undefined) return UNREAD;
      // Still on "-None-" / "Select…" counts as unanswered.
      if (isPlaceholder(shown)) return { ok: false, readBack: null, note: 'the dropdown still shows its placeholder' };
      return { ok: squash(shown) === squash(asList(p.value).join(', ')), readBack: shown };
    }
  }

  if (f.type === 'radio' || f.type === 'checkbox' || f.type === 'multiselect') {
    for (const want of asList(p.value)) {
      const i = f.options.findIndex((x) => x.label === want);
      if (i < 0 || i >= n) return { ok: false, readBack: null, note: `no option "${want}" on the page` };
      const box = els.nth(i);
      if (await box.isChecked()) continue;
      // Styled forms hide the real input behind its label; click the label then.
      await safeClick((await box.isVisible()) ? box : box.locator('xpath=ancestor::label[1]'), 5000, { human: o.human });
    }
    const checked: string[] = [];
    try {
      for (let i = 0; i < n; i++) if (await els.nth(i).isChecked()) checked.push(f.options[i]?.label ?? '');
    } catch {
      return UNREAD;
    }
    const want = asList(p.value);
    const ok = f.type === 'radio' ? checked.length === 1 && checked[0] === want[0] : want.every((w) => checked.includes(w));
    return { ok, readBack: checked.join(', ') || null };
  }

  const value = asList(p.value).join(', ');
  const tag = await el.evaluate((e) => e.tagName.toLowerCase());
  const single = tag === 'textarea' ? value : value.replace(/[\r\n]+/g, ' ');
  if (/\b(location|city)\b/i.test(f.label) && tag === 'input') return typeLocation(page, el, single, waitMs, o.human ?? null);
  const isPhoneField = f.type === 'tel' || /phone|mobile/i.test(f.label);
  if (o.human) {
    const digits = (s: string) => s.replace(/\D/g, '');
    await o.human.typeInto(el, single, fieldKind(f.label, tag === 'textarea' ? 'textarea' : f.type, single), {
      verify: isPhoneField ? (v) => digits(v).endsWith(digits(single)) : undefined,
    });
  } else await el.fill(single);
  const back = await el.inputValue().catch(() => null);
  if (back === null) return UNREAD;
  const isPhone = f.type === 'tel' || /phone|mobile/i.test(f.label);
  const ok = isPhone ? back.replace(/\D/g, '').endsWith(single.replace(/\D/g, '')) : back.trim() === single.trim();
  return { ok, readBack: back };
}

/** True when the form has a Next/Continue button and no submit button (read only; nothing is clicked). */
async function continuesOnAnotherPage(page: Page): Promise<boolean> {
  const texts = await page
    .locator('form button, form input[type="submit"], form [role="button"]')
    .evaluateAll((els) => els.map((e) => ((e as HTMLInputElement).value || e.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()))
    .catch(() => [] as string[]);
  const submit = texts.some((t) => /\b(submit|apply|send)\b/.test(t));
  const next = texts.some((t) => /\b(next|continue)\b/.test(t));
  return next && !submit;
}

// ---------- the loop ----------

/**
 * Open the form and fill it: read the page, answer with the ladder, ask the model about the rest (one call per
 * page read), fill, read back, and re-read for questions that appeared. Stops at a page that continues elsewhere.
 */
export async function openAndFillWithAgent(page: Page, url: string, o: AgentOptions): Promise<AgentOutcome> {
  const guard = o.guard === 'off' ? null : await guardWrites(page, { strict: o.guard === 'strict' });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await page.locator('form').first().waitFor({ timeout: 30_000 });
  await page.waitForLoadState('load', { timeout: 15_000 }).catch(() => undefined);
  guard?.markLoaded();
  o.log('form loaded');

  const results: FieldResult[] = [];
  const seen = new Set<string>();
  const maxCalls = o.maxCalls ?? MAX_AGENT_CALLS;
  let calls = 0;
  let stoppedFor: string | null = null;
  let cancelled = false;

  for (let round = 0; round < MAX_ROUNDS && !cancelled; round++) {
    // The outline is taken before anything is filled, so no answer of yours can be in it.
    const snapshot = round === 0 && o.llm ? await formSnapshot(page) : null;
    const fresh = (await readPageForm(page)).filter((f) => !seen.has(f.key));
    if (fresh.length === 0) break;
    for (const f of fresh) seen.add(f.key);
    o.log(`read ${fresh.length} field(s) from the page`);

    const planned = fresh.map((f) => plainLadder(f, o));
    // AG4: questions the agent mapped before are resolved from the cache, with no model call.
    const keyOf = (f: FormField) => mappingKey(normalizeLabel(f.label, o.job.company), f);
    const cached = o.llm ? readMappings(o.llm.db, planned.filter((p) => p.askModel).map((p) => keyOf(p.field))) : new Map<string, CachedMapping>();
    const ask = planned.filter((p) => p.askModel && !cached.has(keyOf(p.field))).map((p) => p.field);
    if (cached.size) o.log(`${cached.size} question(s) mapped from the agent's cache, without a model call`);
    let mapping: AgentMapping | null = null;
    if (ask.length && o.llm && calls < maxCalls) {
      calls++;
      try {
        const res = await structured({
          db: o.llm.db,
          client: o.llm.client,
          action: 'apply_agent',
          model: o.llm.model,
          promptVersion: AGENT_PROMPT_VERSION,
          system: loadPrompt(AGENT_PROMPT_VERSION),
          userText: buildAgentRequest(ask, o, snapshot),
          schema: AgentMapping,
          maxTokens: 4000,
        });
        mapping = res.data;
        o.log(`the agent mapped ${ask.length} question(s) the rules don't know`);
        // Cache real sources for the questions asked (non-sensitive only: those are the only ones ever asked).
        for (const f of ask) {
          const m = mapping.fields.find((x) => x.ref === f.key);
          const flags = fieldFlags(f, o.job.company);
          if (!m || m.source === 'needs_you' || flags.sensitive || flags.attestation) continue;
          storeMapping(o.llm.db, keyOf(f), f.label, { source: m.source, profileKey: m.profileKey, savedId: m.savedId, option: m.option, why: m.why });
        }
      } catch (err) {
        o.log(`the agent couldn't run (${err instanceof Error ? err.message.split('\n')[0] : String(err)}); those questions wait for you`);
      }
    }
    const finalPlan: Planned[] = planned.map((p) => {
      if (!p.askModel) return p;
      const hit = cached.get(keyOf(p.field));
      if (hit) return resolveMapping(p.field, { ref: p.field.key, ...hit }, o);
      if (!o.llm) return { ...p, note: `${p.note} (no agent model set)` };
      if (!mapping) return { ...p, note: calls >= maxCalls ? `${p.note} (agent call limit reached)` : p.note };
      return resolveMapping(p.field, mapping.fields.find((m) => m.ref === p.field.key), o);
    });

    // The resume first: sites fill fields from it, and your answers should win.
    const ordered = [...finalPlan.filter((p) => p.field.type === 'file'), ...finalPlan.filter((p) => p.field.type !== 'file')];
    for (const p of ordered) {
      if (o.cancelled()) {
        cancelled = true;
        break;
      }
      const f = p.field;
      const base = { key: f.key, label: f.label, required: f.required, value: p.value, source: p.source, planned: p.status, sensitive: p.sensitive, attestation: Boolean(p.attestation), ...(p.aiChosen ? { aiChosen: true } : {}) };
      if (p.status !== 'answered') {
        results.push({ ...base, status: 'skipped', readBack: null, note: p.status === 'needs_input' ? `needs you; ${p.note}` : p.note });
        o.progress(results);
        continue;
      }
      if (o.human) await o.human.read(f.label);
      let a: Attempt;
      try {
        a = await fillOne(page, p, o, guard);
        if (!a.ok && a.note !== 'not on the page') a = await fillOne(page, p, o, guard);
      } catch (err) {
        a = { ok: false, readBack: null, note: err instanceof Error ? err.message.split('\n')[0] : String(err) };
      }
      results.push({
        ...base,
        status: a.ok ? 'filled' : a.unread ? 'unverified' : 'failed',
        readBack: a.readBack,
        note: a.ok ? [p.note, a.note].filter(Boolean).join('; ') : a.unread ? 'filled, but the page gave nothing to read back; check it' : (a.note ?? `page shows "${a.readBack ?? ''}"`),
      });
      o.progress(results);
      if (o.human) await o.human.betweenFields();
    }
    // Only believe "next" when the page agrees: a Next/Continue button and no submit button.
    if (mapping?.page === 'next' && (await continuesOnAnotherPage(page))) {
      stoppedFor = 'the form continues on another page; multi-page forms come in AG3, so finish it in a takeover';
      break;
    }
  }

  const formAction = await page.locator('form').first().getAttribute('action').catch(() => null);
  return {
    fields: results,
    captcha: await detectCaptcha(page).catch(() => null),
    cancelled,
    blocked: guard?.blocked ?? [],
    submitAttempt: guard ? submitAttempt(guard.blocked, url, formAction) : null,
    modelCalls: calls,
    stoppedFor,
  };
}
