import { z } from 'zod';
import { USER_AGENT, politely, readJson, requestOk } from '../jobs/http';
import type { Fetcher } from '../jobs/describe/fetchers';
import { DECLINE, type Profile } from '../shared/profile';
import type { PlannedAnswer } from '../shared/apply';

/**
 * The answer plan for a Greenhouse application: read the form's questions from Greenhouse's public Job Board API
 * and decide what your profile answers for each, before anything is typed. No model is used: every answer comes
 * from code rules over your profile. src/apply/fill.ts then enters the plan in a browser window.
 *
 * Verified 2026-12-01 against docs.greenhouse.io/job-board.html and a live response (fixtures/apply/greenhouse-form.json):
 * GET https://boards-api.greenhouse.io/v1/boards/<board>/jobs/<id>?questions=true returns questions, location_questions
 * and compliance (EEO), each { label, required, fields: [{ name, type, values: [{ label, value }] }] }.
 * Submitting is a different endpoint that needs the employer's private API key, so this app can't and doesn't submit.
 */

const Field = z.object({
  name: z.string(),
  type: z.string(),
  values: z.array(z.object({ label: z.string(), value: z.union([z.string(), z.number()]) })).nullish(),
});
const Question = z.object({ label: z.string(), required: z.boolean().nullish(), fields: z.array(Field) });
export const GreenhouseForm = z.object({
  title: z.string().nullish(),
  absolute_url: z.string().nullish(),
  questions: z.array(Question).default([]),
  location_questions: z.array(Question).nullish(),
  compliance: z.array(z.object({ type: z.string(), questions: z.array(Question) })).nullish(),
});
export type GreenhouseForm = z.infer<typeof GreenhouseForm>;
type GhQuestion = z.infer<typeof Question>;

/** One GET to Greenhouse's public API, through the same one-at-a-time queue and timeout as description fetches. */
export async function fetchGreenhouseForm(fetchImpl: Fetcher, ref: { board: string; jobId: string }): Promise<GreenhouseForm> {
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(ref.board)}/jobs/${ref.jobId}?questions=true`;
  return politely(async () => {
    const res = await requestOk(fetchImpl, url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
    return GreenhouseForm.parse(await readJson(res, url));
  });
}

type Answer = { value: string; source: string; note?: string } | { yourCall: string } | null;
type Facts = { auth: boolean | null; sponsor: boolean | null; citizen: boolean | null };

const tri = (v: string): boolean | null => (v === 'yes' ? true : v === 'no' ? false : null);
const yesNo = (b: boolean | null) => (b === null ? null : b ? 'Yes' : 'No');

function facts(p: Profile): Facts {
  const w = p.workAuth;
  const sponsor = w.sponsorshipNow === 'yes' || w.sponsorshipFuture === 'yes' ? true : w.sponsorshipNow === 'no' && w.sponsorshipFuture === 'no' ? false : null;
  const citizen = w.citizenship === 'us_citizen' ? true : w.citizenship === '' ? null : false;
  return { auth: tri(w.authorizedUS), sponsor, citizen };
}

/** What a work-authorization option says, as far as wording shows. */
function optionFacts(label: string): Partial<Record<keyof Facts, boolean>> {
  const t = label.toLowerCase();
  const out: Partial<Record<keyof Facts, boolean>> = {};
  if (/\bnot (legally )?authori[sz]ed|\bunable to work|\bnot eligible/.test(t)) out.auth = false;
  else if (/authori[sz]ed|eligible to work/.test(t)) out.auth = true;
  if (/(do not|don't|not) (need|require)[^.]*sponsor/.test(t)) out.sponsor = false;
  else if (/(require|need)[^.]*(sponsor|visa support)/.test(t)) out.sponsor = true;
  if (/nationality|citizen/.test(t)) out.citizen = true;
  else if (/permit|visa/.test(t)) out.citizen = false;
  return out;
}

/** The single option consistent with everything your profile says, or null when none or several fit. */
function pickAuthOption(options: string[], f: Facts): string | null {
  const fits = options.filter((o) => {
    const of = optionFacts(o);
    if (Object.keys(of).length === 0) return false;
    return (Object.keys(of) as (keyof Facts)[]).every((k) => f[k] === null || f[k] === of[k]) && (Object.keys(of) as (keyof Facts)[]).some((k) => f[k] !== null);
  });
  return fits.length === 1 ? fits[0]! : null;
}

/** Match a profile answer to a choice question's options. */
export function matchOption(options: string[], answer: string): string | null {
  const a = answer.trim().toLowerCase();
  if (!a) return null;
  const exact = options.find((o) => o.trim().toLowerCase() === a);
  if (exact) return exact;
  if (a === 'yes' || a === 'no') return options.find((o) => o.trim().toLowerCase().startsWith(a)) ?? null;
  return options.find((o) => o.toLowerCase().includes(a)) ?? options.find((o) => a.includes(o.toLowerCase())) ?? null;
}

const DECLINE_OPTION = /decline|don't wish|do not wish|prefer not|not to (answer|disclose|self)/i;
const current = (p: Profile) => p.experience.find((x) => x.current) ?? null;
const place = (p: Profile) => [p.contact.city, p.contact.state].filter(Boolean).join(', ');

/**
 * The answer rules, in order. Field names Greenhouse fixes (first_name, email, resume…) come first, then the
 * wording of custom questions. Consents and attestations are always your call.
 */
function answerFor(q: GhQuestion, p: Profile, resumeName: string | null): Answer {
  const names = q.fields.map((f) => f.name);
  const label = q.label.toLowerCase();
  const v = (value: string, source: string, note?: string): Answer => (value.trim() ? { value: value.trim(), source, note } : null);

  if (names.includes('first_name')) return v(p.identity.firstName, 'Identity › First name');
  if (names.includes('last_name')) return v(p.identity.lastName, 'Identity › Last name');
  if (names.includes('preferred_name')) return v(p.identity.preferredName, 'Identity › Preferred name');
  if (names.includes('email')) return v(p.contact.email, 'Contact › Email');
  if (names.includes('phone')) return v(p.contact.phone, 'Contact › Phone');
  if (names.includes('resume')) return resumeName ? { value: `Upload: ${resumeName}`, source: 'Resumes › default resume' } : null;
  if (names.includes('cover_letter')) return null;
  if (names.includes('location')) return v(place(p), 'Contact › City and state', 'Greenhouse suggests places as you type; pick the matching one.');

  if (/gdpr|privacy|consent|acknowledg|attest|certify|i agree|terms/.test(label)) return { yourCall: 'Only you can give this consent; it is never filled automatically.' };
  if (/legal first name/.test(label)) return v(p.identity.firstName, 'Identity › First name');
  if (/legal last name/.test(label)) return v(p.identity.lastName, 'Identity › Last name');
  if (/linkedin/.test(label)) return v(p.links.linkedin, 'Links › LinkedIn');
  if (/github/.test(label)) return v(p.links.github, 'Links › GitHub');
  if (/website|portfolio|personal site/.test(label)) return v(p.links.portfolio || p.links.github, p.links.portfolio ? 'Links › Portfolio' : 'Links › GitHub');
  if (/current (company|employer)/.test(label)) return v(current(p)?.company ?? '', 'Experience › current role');
  if (/current (job )?(title|role|position)/.test(label)) return v(current(p)?.title ?? '', 'Experience › current role');
  if (/sponsor/.test(label)) {
    const f = facts(p);
    return f.sponsor === null ? null : v(yesNo(f.sponsor)!, 'Work authorization › Sponsorship');
  }
  if (/authori[sz]|eligib|legally (able|permitted)/.test(label) && /work/.test(label)) {
    const options = q.fields.flatMap((f) => (f.values ?? []).map((o) => o.label));
    const f = facts(p);
    if (options.length > 2) {
      const pick = pickAuthOption(options, f);
      return pick ? { value: pick, source: 'Work authorization', note: 'Sensitive: check that this option describes you.' } : null;
    }
    return f.auth === null ? null : v(yesNo(f.auth)!, 'Work authorization › Authorized to work in the US');
  }
  if (/(reside|located|where do you live|current (city|location)|city, state)/.test(label)) return v(place(p), 'Contact › City and state');
  if (/18 years|eighteen|over 18|at least 18/.test(label)) return v(yesNo(tri(p.standardAnswers.over18)) ?? '', 'Standard answers › Over 18');
  if (/hear about|how did you (hear|find|learn)|referr?al source/.test(label)) return v(p.standardAnswers.heardAbout, 'Standard answers › How you heard');
  if (/start date|available to start|earliest start/.test(label)) return v(p.standardAnswers.earliestStart, 'Standard answers › Earliest start');
  if (/pronoun/.test(label)) return v(p.identity.pronouns, 'Identity › Pronouns');
  if (/(school|university|college)/.test(label)) return v(p.education[0]?.school ?? '', 'Education › current school');
  if (/major|field of study|discipline|area of study/.test(label)) return v(p.education[0]?.majors.join(', ') ?? '', 'Education › majors');
  if (/graduat/.test(label)) return v(p.education[0]?.graduation ?? '', 'Education › graduation');
  if (/\bgpa\b/.test(label)) return v(p.education[0]?.gpa ?? '', 'Education › GPA');
  return null;
}

/** EEO answers come only from Standard answers; blank means "decline". They are always optional. */
function eeoAnswer(q: GhQuestion, p: Profile): Answer {
  const key = /veteran/i.test(q.label) ? 'veteran' : /race|ethnic/i.test(q.label) ? 'race' : /gender|sex/i.test(q.label) ? 'gender' : /disab/i.test(q.label) ? 'disability' : null;
  if (!key) return null;
  const options = q.fields.flatMap((f) => (f.values ?? []).map((o) => o.label));
  const mine = p.standardAnswers[key].trim();
  if (!mine || mine === DECLINE) {
    const decline = options.find((o) => DECLINE_OPTION.test(o));
    return decline ? { value: decline, source: `Standard answers › ${key} (blank, so decline)` } : null;
  }
  const match = matchOption(options, mine);
  return match ? { value: match, source: `Standard answers › ${key}` } : null;
}

const KIND: Record<string, string> = {
  input_text: 'text',
  textarea: 'long text',
  input_file: 'file',
  multi_value_single_select: 'choice',
  multi_value_multi_select: 'multiple choice',
};

function row(q: GhQuestion, answer: Answer, section: PlannedAnswer['section']): PlannedAnswer {
  const visible = q.fields.filter((f) => f.type !== 'input_hidden');
  const main = visible[0];
  const options = visible.flatMap((f) => (f.values ?? []).map((o) => o.label));
  const base = {
    label: q.label,
    required: Boolean(q.required),
    kind: KIND[main?.type ?? ''] ?? main?.type ?? 'text',
    field: main?.name ?? null,
    section,
    ...(options.length ? { options } : {}),
  };
  if (answer && 'yourCall' in answer) return { ...base, answer: null, source: null, status: 'your_call', note: answer.yourCall };
  if (answer) {
    // A choice question must use one of its own options.
    const value = options.length ? matchOption(options, answer.value) ?? (options.includes(answer.value) ? answer.value : null) : answer.value;
    if (value) return { ...base, answer: value, source: answer.source, status: 'filled', note: answer.note ?? null };
    return { ...base, answer: null, source: answer.source, status: base.required ? 'needs_you' : 'optional', note: `Your profile says "${answer.value}", which matches none of the options.` };
  }
  const note = base.required ? 'Your profile has no answer for this yet.' : null;
  return { ...base, answer: null, source: null, status: base.required ? 'needs_you' : 'optional', note };
}

/** Every visible question on the form, with what your profile would answer. */
export function planAnswers(form: GreenhouseForm, p: Profile, resumeName: string | null): PlannedAnswer[] {
  const visible = (q: GhQuestion) => q.fields.some((f) => f.type !== 'input_hidden');
  return [
    ...form.questions.filter(visible).map((q) => row(q, answerFor(q, p, resumeName), 'questions')),
    ...(form.location_questions ?? []).filter(visible).map((q) => row(q, answerFor(q, p, resumeName), 'location')),
    ...(form.compliance ?? []).flatMap((c) => c.questions.filter(visible).map((q) => row({ ...q, required: false }, eeoAnswer(q, p), 'eeo'))),
  ];
}
