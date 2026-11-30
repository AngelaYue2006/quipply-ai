import type { AnswerSource, AnswerValue, FieldStatus, FormField, FormOption } from '../shared/apply';
import { DECLINE, type Profile } from '../shared/profile';

/**
 * The answer ladder (no model): profile rules, then an answer you saved for the exact same question,
 * then option matching; anything left is blank (optional) or waits for you (required).
 * Work authorization, sponsorship and EEO answers come only from your profile or from you.
 */

/** Lowercase, collapse spaces, drop required marks and trailing punctuation, and swap the company name for {company}. */
export function normalizeLabel(label: string, company = ''): string {
  let s = label.toLowerCase().replace(/[✱*]/g, ' ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  const c = company.trim().toLowerCase();
  if (c.length >= 2) s = s.split(c).join('{company}');
  return s.replace(/\s+/g, ' ').replace(/[\s:?.!]+$/g, '').trim();
}

const SENSITIVE =
  /authori[sz]ed to work|work authori[sz]ation|legally (?:eligible|authori[sz]ed|able)|right to work|eligib\w* (?:to|for) (?:work|employment)|employment eligibility|work permit|sponsor|visa|citizen|green card|permanent resident|asylee|refugee|\bcpt\b|\bopt\b|\bead\b|h-?1b|clearance|export control|embargo|national of|u\.?s\.? person|gender|race|racial|ethnic|hispanic|latin|veteran|disab|transgender|sexual orientation|lgbt|pronoun/;
const ATTESTATION =
  /\bi (?:certify|attest|acknowledge|agree|consent|understand|confirm|affirm)\b|signature|\bsign(?:ed)? (?:here|below)|electronic(?:ally)? sign|privacy (?:policy|notice)|terms (?:and|&) conditions|did you use (?:ai|artificial)|\bai tools?\b.*(?:application|resume)/;

export const isSensitive = (norm: string) => SENSITIVE.test(norm);
export const isAttestation = (norm: string) => ATTESTATION.test(norm);

// ---------- option matching ----------

const DECLINE_GROUP = [
  DECLINE.toLowerCase(),
  'decline to self-identify',
  'decline to self identify',
  "i don't wish to answer",
  'i do not wish to answer',
  'prefer not to say',
  'prefer not to answer',
  'i prefer not to answer',
  'i prefer not to say',
  'decline',
];
const SYNONYMS: string[][] = [
  ['yes', 'y', 'true'],
  ['no', 'n', 'false'],
  ['male', 'man'],
  ['female', 'woman'],
  DECLINE_GROUP,
];

const low = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isDeclineWord = (s: string) => DECLINE_GROUP.includes(low(s)) || /\b(decline|prefer not|don't wish|do not wish)\b/.test(low(s));

/**
 * Map a stored value onto a field's options: exact, case-insensitive, synonyms, then whole-word
 * "starts with" / "contains". More than one candidate, or none, is no match: never a guess.
 */
export function matchOption(value: string, options: FormOption[]): FormOption | null {
  const v = low(value);
  if (!v) return null;
  const exact = options.filter((o) => o.label === value);
  if (exact.length === 1) return exact[0]!;
  const ci = options.filter((o) => low(o.label) === v);
  if (ci.length === 1) return ci[0]!;
  const group = SYNONYMS.find((g) => g.includes(v)) ?? (isDeclineWord(v) ? DECLINE_GROUP : undefined);
  if (group) {
    const syn = options.filter((o) => group.includes(low(o.label)) || (group === DECLINE_GROUP && isDeclineWord(o.label)));
    if (syn.length === 1) return syn[0]!;
    if (syn.length > 1) return null;
  }
  const word = new RegExp(`(^|[^a-z0-9])${escapeRe(v)}($|[^a-z0-9])`);
  const starts = options.filter((o) => low(o.label).startsWith(v) && word.test(low(o.label)));
  if (starts.length === 1) return starts[0]!;
  if (starts.length > 1) return null;
  const contains = options.filter((o) => word.test(low(o.label)));
  return contains.length === 1 ? contains[0]! : null;
}

// ---------- EEO: match by meaning, since every form words these options differently ----------

export type EeoKind = 'gender' | 'hispanic' | 'veteran' | 'disability' | 'race';

/**
 * Sort an EEO answer or option into a meaning: "decline", or a kind-specific yes / no / male / female / non-binary.
 * Race has only "decline"; other race values are matched as text. Unknown wording returns null (never a guess).
 */
export function eeoMeaning(kind: EeoKind, text: string): string | null {
  const t = low(text);
  if (!t) return null;
  if (isDeclineWord(t) || /self[- ]identify|not want to answer|wish to answer|prefer not/.test(t)) return 'decline';
  switch (kind) {
    case 'gender':
      if (/^(male|man)$/.test(t)) return 'male';
      if (/^(female|woman)$/.test(t)) return 'female';
      if (/non[- ]?binary/.test(t)) return 'nonbinary';
      return null;
    case 'hispanic':
      if (/^(yes|y)\b/.test(t) || /^hispanic|^latin[oax]/.test(t)) return 'yes';
      if (/^(no|n)\b|not hispanic/.test(t)) return 'no';
      return null;
    case 'veteran':
      if (/\bnot\b.*\bveteran|^no\b|non[- ]?veteran/.test(t)) return 'no';
      if (/(identify|am|i'm).*\bveteran|protected veteran|^yes\b/.test(t)) return 'yes';
      return null;
    case 'disability':
      if (/^no\b|do not have a disability|don't have a disability|not have a disability/.test(t)) return 'no';
      if (/^yes\b|i have (a disability|had one)/.test(t)) return 'yes';
      return null;
    case 'race':
      return null;
  }
}

/** Your profile's EEO answer, plus the option on this form that means the same thing (when exactly one does). */
function eeo(kind: EeoKind, value: string, f: FormField, note: string): RuleAnswer {
  const v = value.trim();
  if (!v) return { value: null, note: `${note} is empty in your profile` };
  const meaning = eeoMeaning(kind, v);
  const same = meaning ? f.options.filter((o) => eeoMeaning(kind, o.label) === meaning).map((o) => o.label) : [];
  return { value: v, note, candidates: same.length === 1 ? same : [] };
}

/** Hispanic/Latino: your explicit answer, or "Yes" when your race answer already says Hispanic or Latino. */
function hispanicAnswer(c: RuleCtx, f: FormField): RuleAnswer {
  const note = 'Standard answers › Hispanic/Latino';
  const explicit = c.profile.standardAnswers.hispanic.trim();
  if (explicit) return eeo('hispanic', explicit, f, note);
  if (/hispanic|latin[oax]/i.test(c.profile.standardAnswers.race)) return eeo('hispanic', 'Yes', f, `${note} (from your race answer)`);
  return { value: null, note: `${note} is empty in your profile` };
}

// ---------- profile rules ----------

type RuleCtx = { profile: Profile; company: string; hasResume: boolean };
/** A rule's answer: a value, or null with a reason the profile can't answer it. */
type RuleAnswer = { value: AnswerValue | null; note: string; candidates?: string[] };
type Rule = { id: string; test: RegExp; types?: FormField['type'][]; answer: (ctx: RuleCtx, f: FormField, norm: string) => RuleAnswer };

const DEGREE_WORDS: Record<string, string[]> = {
  BS: ["Bachelor's", 'Bachelors', 'Bachelor', 'BS', 'B.S.', 'Undergraduate'],
  BA: ["Bachelor's", 'Bachelors', 'Bachelor', 'BA', 'B.A.', 'Undergraduate'],
  MS: ["Master's", 'Masters', 'Master', 'MS', 'M.S.', 'Graduate'],
  PhD: ['Doctorate', 'PhD', 'Ph.D.', 'Doctoral'],
};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const has = (v: string, note: string): RuleAnswer => (v.trim() ? { value: v.trim(), note } : { value: null, note: `${note} is empty in your profile` });
const tri = (v: string, note: string): RuleAnswer =>
  v === 'yes' ? { value: 'Yes', note } : v === 'no' ? { value: 'No', note } : { value: null, note: `${note} isn't answered in your profile` };
const edu = (ctx: RuleCtx) => ctx.profile.education[0];

/** First matching rule wins, so specific patterns come before general ones. */
export const PROFILE_RULES: Rule[] = [
  { id: 'resume', test: /^(resume|cv|resume\/cv)$/, types: ['file'], answer: (c) => (c.hasResume ? { value: 'default resume', note: 'your default resume' } : { value: null, note: 'no default resume uploaded' }) },
  { id: 'preferred_name', test: /^preferred (first )?name$/, answer: (c) => has(c.profile.identity.preferredName || c.profile.identity.firstName, 'Identity › preferred name') },
  { id: 'first_name', test: /^(legal )?first name$|^given name$/, answer: (c) => has(c.profile.identity.firstName, 'Identity › first name') },
  { id: 'last_name', test: /^(legal )?last name$|^(family name|surname)$/, answer: (c) => has(c.profile.identity.lastName, 'Identity › last name') },
  { id: 'full_name', test: /^(full |legal )?name$/, answer: (c) => has([c.profile.identity.firstName, c.profile.identity.lastName].filter(Boolean).join(' '), 'Identity › name') },
  { id: 'pronouns', test: /^(your )?pronouns$/, answer: (c) => has(c.profile.identity.pronouns, 'Identity › pronouns') },
  { id: 'email', test: /^(e-?mail|email address)$/, answer: (c) => has(c.profile.contact.email, 'Contact › email') },
  { id: 'phone', test: /^(phone|phone number|mobile|mobile phone|cell phone)$/, answer: (c) => has(c.profile.contact.phone, 'Contact › phone') },
  {
    id: 'location',
    test: /^(current )?(location|city)( \(city\))?$|^where are you (currently )?(located|based)$/,
    types: ['text'],
    answer: (c) => has([c.profile.contact.city, c.profile.contact.state].filter(Boolean).join(', '), 'Contact › city and state'),
  },
  { id: 'linkedin', test: /linkedin/, answer: (c) => has(c.profile.links.linkedin, 'Links › LinkedIn') },
  { id: 'github', test: /github/, answer: (c) => has(c.profile.links.github, 'Links › GitHub') },
  { id: 'portfolio', test: /^(website|personal website|portfolio|portfolio url|portfolio website|personal site)$/, answer: (c) => has(c.profile.links.portfolio, 'Links › portfolio') },
  {
    id: 'current_company',
    test: /^current (company|employer)$/,
    answer: (c) => {
      const cur = c.profile.experience.find((e) => e.current);
      return cur ? { value: cur.company, note: 'Experience › current job' } : { value: null, note: 'no current job in your profile' };
    },
  },
  // ---- education ----
  {
    id: 'school',
    test: /(which )?(college|university|school)( did you attend| are you attending| name)?$|^(school|university|college)$/,
    answer: (c) => has(edu(c)?.school ?? '', 'Education › school'),
  },
  {
    id: 'degree',
    test: /degree( level| type)?( are you (currently )?pursuing|.*pursuing)?|level of (education|study)/,
    answer: (c) => {
      const d = edu(c)?.degreeType ?? '';
      const words = DEGREE_WORDS[d];
      return words ? { value: words[0]!, note: 'Education › degree', candidates: words } : { value: null, note: 'Education › degree is empty in your profile' };
    },
  },
  { id: 'major', test: /^(major|discipline|field of study|area of study|program of study)$|what is your (major|field of study)/, answer: (c) => has(edu(c)?.majors[0] ?? '', 'Education › major') },
  { id: 'gpa', test: /\bgpa\b|grade point average/, answer: (c) => has(edu(c)?.gpa ?? '', 'Education › GPA') },
  {
    id: 'graduation',
    test: /graduat/,
    answer: (c, f, norm) => {
      const g = edu(c)?.graduation ?? '';
      if (!g) return { value: null, note: 'Education › graduation date is empty in your profile' };
      const [y, m] = g.split('-');
      if (/year/.test(norm) || f.options.some((o) => /^\d{4}$/.test(o.label))) return { value: y!, note: 'Education › graduation year' };
      return { value: `${MONTHS[Number(m) - 1]} ${y}`, note: 'Education › graduation date', candidates: [`${MONTHS[Number(m) - 1]} ${y}`, `${m}/${y}`, y!] };
    },
  },
  // ---- work authorization (sensitive: profile only) ----
  // Polarity: "authorized to work without sponsorship" is yes only when you are authorized and need no
  // sponsorship. It must come before the plain sponsorship rule, which asks the opposite question.
  {
    id: 'authorized_without_sponsorship',
    test: /without (the need for |needing |requiring |requiring the need for )?(any |an employment |employment |visa |company |employer )*sponsorship/,
    answer: (c) => {
      const w = c.profile.workAuth;
      if (w.sponsorshipNow === 'yes' || w.sponsorshipFuture === 'yes' || w.authorizedUS === 'no') return { value: 'No', note: 'Work authorization (needs sponsorship or not authorized)' };
      if (w.authorizedUS === 'yes' && w.sponsorshipNow === 'no' && w.sponsorshipFuture === 'no') return { value: 'Yes', note: 'Work authorization (authorized, no sponsorship)' };
      return { value: null, note: "Work authorization › authorized / sponsorship isn't fully answered" };
    },
  },
  {
    id: 'sponsorship',
    test: /sponsor/,
    answer: (c, _f, norm) => {
      const w = c.profile.workAuth;
      // "now or in the future" asks about either; "currently" only about now.
      if (/future/.test(norm)) {
        if (w.sponsorshipNow === 'yes' || w.sponsorshipFuture === 'yes') return { value: 'Yes', note: 'Work authorization › sponsorship' };
        if (w.sponsorshipNow === 'no' && w.sponsorshipFuture === 'no') return { value: 'No', note: 'Work authorization › sponsorship' };
        return { value: null, note: "Work authorization › sponsorship (now and future) isn't fully answered" };
      }
      return tri(w.sponsorshipNow, 'Work authorization › sponsorship now');
    },
  },
  {
    // Only the plain question; anything compound ("citizen currently residing in…") waits for you.
    id: 'us_citizen',
    test: /^are you an? (u\.?s\.?|united states) citizen$/,
    answer: (c) => {
      const s = c.profile.workAuth.citizenship;
      if (s === 'us_citizen') return { value: 'Yes', note: 'Work authorization › citizenship' };
      if (s) return { value: 'No', note: 'Work authorization › citizenship' };
      return { value: null, note: "Work authorization › citizenship isn't answered" };
    },
  },
  { id: 'authorized_us', test: /(legally )?authori[sz]ed to work in the (united states|u\.?s)|eligible to work in the (united states|u\.?s)/, answer: (c) => tri(c.profile.workAuth.authorizedUS, 'Work authorization › authorized in the US') },
  { id: 'over18', test: /(18|eighteen) years|over the age of 18|at least 18/, answer: (c) => tri(c.profile.standardAnswers.over18, 'Standard answers › over 18') },
  { id: 'earliest_start', test: /earliest (start|available)|when can you start|start date/, types: ['text'], answer: (c) => has(c.profile.standardAnswers.earliestStart, 'Standard answers › earliest start') },
  { id: 'heard_about', test: /how did you (hear|find out|learn) about|where did you (hear|find)|referral source|source of (application|referral)/, answer: (c) => has(c.profile.standardAnswers.heardAbout, 'Standard answers › how you heard') },
  // ---- EEO (sensitive: profile only) ----
  { id: 'veteran', test: /veteran|armed forces|military/, answer: (c, f) => eeo('veteran', c.profile.standardAnswers.veteran, f, 'Standard answers › veteran status') },
  { id: 'disability', test: /disab/, answer: (c, f) => eeo('disability', c.profile.standardAnswers.disability, f, 'Standard answers › disability') },
  // Before race: "Hispanic/Latino ethnicity" would otherwise match the race rule's "ethnic".
  { id: 'hispanic', test: /hispanic|latin[oax]/, answer: (c, f) => hispanicAnswer(c, f) },
  { id: 'race', test: /\brace\b|racial|ethnic/, answer: (c, f) => eeo('race', c.profile.standardAnswers.race, f, 'Standard answers › race / ethnicity') },
  { id: 'gender', test: /gender/, answer: (c, f) => eeo('gender', c.profile.standardAnswers.gender, f, 'Standard answers › gender') },
];

export function findRule(norm: string, f: FormField): Rule | null {
  return PROFILE_RULES.find((r) => r.test.test(norm) && (!r.types || r.types.includes(f.type))) ?? null;
}

// ---------- the ladder ----------

export type FieldAnswer = { value: AnswerValue | null; source: AnswerSource; status: FieldStatus; note: string };

const OPTION_TYPES = new Set(['select', 'multiselect', 'radio', 'checkbox']);
/** "If you selected other, please specify" — only shown by the page when needed. */
const FOLLOW_UP = /^if (you )?(selected|chose|answered|picked) ['"]?(other|yes)|please specify$|^if (other|yes)\b/;

export function fitToField(value: AnswerValue, f: FormField, candidates: string[] = []): { value: AnswerValue | null; note?: string } {
  if (!OPTION_TYPES.has(f.type) || f.options.length === 0) return { value: Array.isArray(value) ? value.join(', ') : value };
  const wanted = Array.isArray(value) ? value : [value, ...candidates];
  if (Array.isArray(value)) {
    const picked = value.map((v) => matchOption(v, f.options));
    if (picked.some((p) => !p)) return { value: null, note: `no option matches "${value[picked.findIndex((p) => !p)]}"` };
    return { value: picked.map((p) => p!.label) };
  }
  for (const w of wanted) {
    const m = matchOption(w, f.options);
    if (m) return { value: f.type === 'multiselect' ? [m.label] : m.label };
  }
  return { value: null, note: `no option matches "${value}"` };
}

export type LadderCtx = RuleCtx & { memory: AnswerValue | null };

export function answerField(f: FormField, ctx: LadderCtx): FieldAnswer & { sensitive: boolean; attestation: boolean } {
  const norm = normalizeLabel(f.label, ctx.company);
  const sensitive = isSensitive(norm) || f.section === 'demographic';
  const attestation = isAttestation(norm);
  const unanswered = (note: string): FieldAnswer => ({ value: null, source: 'none', status: f.required ? 'needs_input' : 'blank', note });
  const done = (a: FieldAnswer) => ({ ...a, sensitive, attestation });

  if (f.type === 'hidden') return done({ value: null, source: 'none', status: 'auto', note: 'set by the page' });
  if (FOLLOW_UP.test(norm)) return done({ value: null, source: 'none', status: 'blank', note: 'follow-up; filled only if the page shows it' });

  // 1. Profile rules. Attestations are never answered from the profile.
  let ruleNote = '';
  const rule = attestation ? null : findRule(norm, f);
  if (rule) {
    const r = rule.answer(ctx, f, norm);
    if (r.value !== null) {
      const fit = fitToField(r.value, f, r.candidates);
      if (fit.value !== null) return done({ value: fit.value, source: 'profile', status: 'answered', note: `from ${r.note}` });
      ruleNote = fit.note ?? '';
    } else ruleNote = r.note;
  }

  // 2. An answer you saved for this exact question.
  if (ctx.memory !== null) {
    const fit = fitToField(ctx.memory, f);
    if (fit.value !== null) return done({ value: fit.value, source: 'memory', status: 'answered', note: 'your saved answer' });
    ruleNote = fit.note ? `saved answer: ${fit.note}` : ruleNote;
  }

  // 3. Nothing answers it. Long answers and attestations always wait for you (no model writes them in A1).
  if (f.type === 'textarea' && !rule) return done(unanswered('written answer; needs you'));
  if (attestation) return done(unanswered('attestation; needs your answer once'));
  return done(unanswered(ruleNote || 'no profile field or saved answer for this question'));
}
