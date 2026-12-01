import type { AnswerValue, FieldType, FormField } from '../shared/apply';
import type { Profile } from '../shared/profile';
import { US_STATE_CODES, US_STATE_NAMES } from '../shared/us-states';
import { US_STATES } from './greenhouse-fill';
import { normalizeQuestion, polarityOf, similarity } from './normalize';
import { countryMeaning, degreeMeaning, eeoMeaning, orientationMeaning, transgenderMeaning, type EeoKind, type OptionKind } from './options';

/**
 * The canonical question catalog (brief 05, decision 1): every question the app knows, once, with the profile field
 * or standard answer that answers it, example phrasings and regex families. Pure code: the model never decides which
 * entry a question is, and never answers a sensitive one.
 *
 * Tiered matching (decision 3), first hit wins, cached per normalized label:
 *   1. exact: the v2-normalized label equals one of an entry's phrasings;
 *   2. regex families, in catalog order (specific entries first), with per-entry exclusions (`notIf`);
 *   3. token-set similarity against every phrasing: top score >= SIM_THRESHOLD, margin over the runner-up entry
 *      >= SIM_MARGIN, the entry's `mustHave` tokens present and the same polarity cues ("without", "not", "future");
 *   4. (agent.ts) the model's source mapping, for non-sensitive fields only.
 */

/** jobLocations: the listing's locations, so "the country you are applying in" can be answered for US jobs only. */
export type RuleCtx = { profile: Profile; company: string; hasResume: boolean; jobLocations?: string[] };
/** A rule's answer: a value, or null with a reason the profile can't answer it. `kind` maps it onto options by meaning. */
export type RuleAnswer = { value: AnswerValue | null; note: string; candidates?: string[]; kind?: OptionKind; meaningOf?: string };

/** Where a typed answer is saved in the profile: as text, as a yes/no (tri-state), or as an EEO answer (text). */
export type ProfileTarget = { path: string; as: 'text' | 'tri' | 'eeo' | 'date'; label: string };

export type CanonicalQuestion = {
  /** Stable id; the old rule ids (first_name, sponsorship, ...) are kept for saved mappings and the agent. */
  id: string;
  /** The question in plain words, as the Applying page and Application answers show it. */
  title: string;
  /** sensitive: work authorization, sponsorship, citizenship, EEO. Answered only from your profile or by you. */
  sensitivity: 'none' | 'sensitive';
  types?: FieldType[];
  /** Example phrasings (also the tier-1 exact list and the tier-3 similarity corpus). */
  phrasings: string[];
  /** v1 pattern on normalizeLabel() output (kept from the old PROFILE_RULES). */
  test?: RegExp;
  /** Regex families on the v2-normalized label. */
  patterns?: RegExp[];
  /** Never this entry when the v1 or v2 label matches (ordering bugs: "race if not hispanic"). */
  notIf?: RegExp[];
  /** Tier 3 only: tokens a similar label must contain. */
  mustHave?: string[];
  answer: (ctx: RuleCtx, f: FormField, norm: string) => RuleAnswer;
  /** The profile field a typed answer goes to (Applying › Needs your answers). Without it: Application answers. */
  field?: ProfileTarget;
  /** Profile paths it reads, for the coverage panel. */
  needs: string[];
};

/** Bump when entries, patterns or thresholds change: plans recompute and cached agent mappings are dropped. */
export const CATALOG_VERSION = 'catalog@1';

export const SIM_THRESHOLD = 0.75;
export const SIM_MARGIN = 0.15;

// ---------- answer helpers ----------

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DEGREE_WORDS: Record<string, string[]> = {
  BS: ["Bachelor's", 'Bachelors', 'Bachelor', 'BS', 'B.S.', 'Undergraduate'],
  BA: ["Bachelor's", 'Bachelors', 'Bachelor', 'BA', 'B.A.', 'Undergraduate'],
  MS: ["Master's", 'Masters', 'Master', 'MS', 'M.S.', 'Graduate'],
  PhD: ['Doctorate', 'PhD', 'Ph.D.', 'Doctoral'],
};

export const has = (v: string, note: string): RuleAnswer => (v.trim() ? { value: v.trim(), note } : { value: null, note: `${note} is empty in your profile` });
export const tri = (v: string, note: string): RuleAnswer =>
  v === 'yes' ? { value: 'Yes', note, kind: 'yesno' } : v === 'no' ? { value: 'No', note, kind: 'yesno' } : { value: null, note: `${note} isn't answered in your profile` };
const edu = (ctx: RuleCtx) => ctx.profile.education[0];
const bankOnly = (what: string): RuleAnswer => ({ value: null, note: `${what}: no profile field; answer it once in Application answers and every wording uses it` });

/** Your profile's EEO answer, plus the option on this form that means the same thing (when exactly one does). */
function eeo(kind: EeoKind, value: string, f: FormField, note: string): RuleAnswer {
  const v = value.trim();
  if (!v) return { value: null, note: `${note} is empty in your profile` };
  const meaning = eeoMeaning(kind, v);
  const same = meaning ? f.options.filter((o) => eeoMeaning(kind, o.label) === meaning).map((o) => o.label) : [];
  return { value: v, note, candidates: same.length === 1 ? same : [] };
}

/** Same as eeo() for the kinds that live in options.ts. */
function byMeaning(fn: (s: string) => string | null, value: string, f: FormField, note: string): RuleAnswer {
  const v = value.trim();
  if (!v) return { value: null, note: `${note} is empty in your profile` };
  const meaning = fn(v);
  const same = meaning ? f.options.filter((o) => fn(o.label) === meaning).map((o) => o.label) : [];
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



/**
 * The country from your profile: what you typed, else "United States" when your state is a US state or territory, or
 * your phone starts with +1. Derived at answer time; your own value is never overwritten.
 */
export function derivedCountry(p: Profile): { value: string; derived: boolean } | null {
  const typed = p.contact.country.trim();
  if (typed) return { value: typed, derived: false };
  const st = p.contact.state.trim();
  if (st && (US_STATE_CODES.has(st.toUpperCase()) || US_STATE_NAMES.has(st.toLowerCase()))) return { value: 'United States', derived: true };
  if (/^\s*\+1(?:[\s\-().]|\d)/.test(p.contact.phone)) return { value: 'United States', derived: true };
  return null;
}

const companyKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(inc|llc|ltd|corp|corporation|co|company|group|holdings|technologies|technology|labs|plc|gmbh)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Whether your Experience lists this company (normalized names, so "Acme, Inc." is "Acme"). */
export function workedAt(p: Profile, company: string): boolean {
  const c = companyKey(company);
  return c.length >= 2 && p.experience.some((e) => {
    const k = companyKey(e.company);
    return k === c || (k.length >= 4 && c.length >= 4 && (k.startsWith(`${c} `) || c.startsWith(`${k} `)));
  });
}

const OPTION_FIELD: FieldType[] = ['select', 'multiselect', 'radio', 'checkbox'];

/** A country other than the US named in the question: the US work-authorization rules must not answer it. */
const FOREIGN = /\b(?:united kingdom|uk|britain|england|scotland|canada|germany|france|netherlands|ireland|india|singapore|australia|japan|europe|european union|eu|switzerland|israel|mexico|spain|italy|poland|sweden|denmark|china|korea|brazil|london|toronto|amsterdam)\b/;
/** "The country you are applying in / where this role is based": its answer depends on the job's country. */
const JOB_COUNTRY = /\b(?:country|location) (?:in which|where|for which|that|of this|of the)\b|\b(?:country|location) (?:you are|you're|you) applying|\bchosen location\b|\bthe (?:country|location) (?:this|the) (?:job|role|position)\b/;

/** Whether every listing location is in the US ("Austin, TX", "Remote in USA"). Unknown or mixed: false. */
export function usJob(locations: string[] | undefined): boolean {
  if (!locations || locations.length === 0) return false;
  return locations.every((l) => {
    const t = l.trim();
    if (/\b(?:usa|u\.s\.a?\.?|united states)\b/i.test(t)) return true;
    const st = /,\s*([A-Z]{2})\b/.exec(t)?.[1];
    return Boolean(st && US_STATE_CODES.has(st));
  });
}

/** For questions about "the country you are applying in": null when the job is in the US, else why it waits. */
function jobCountryWait(c: RuleCtx, norm: string): RuleAnswer | null {
  if (!JOB_COUNTRY.test(norm) || usJob(c.jobLocations)) return null;
  return { value: null, note: "asks about the job's country, and this job isn't (only) in the US" };
}

// ---------- the catalog ----------

/** First match wins in tier 2, so specific entries come before general ones. */
export const CATALOG: CanonicalQuestion[] = [
  // ---- identity ----
  {
    id: 'resume',
    title: 'Resume',
    sensitivity: 'none',
    types: ['file'],
    phrasings: ['resume', 'cv', 'resume cv', 'upload your resume', 'attach resume'],
    test: /^(resume|cv|resume\/cv)$/,
    patterns: [/^(?:upload |attach )?(?:resume|cv)(?: cv| resume)?$/],
    answer: (c) => (c.hasResume ? { value: 'default resume', note: 'your default resume' } : { value: null, note: 'no default resume uploaded' }),
    needs: [],
  },
  {
    id: 'cover_letter',
    title: 'Cover letter (write or upload)',
    sensitivity: 'none',
    types: ['file', 'textarea'],
    phrasings: ['cover letter', 'upload cover letter', 'cover letter optional'],
    patterns: [/^(?:upload |attach )?cover letter(?: text)?$/],
    answer: () => ({ value: null, note: 'Cover letter (write or upload); the app never writes one' }),
    needs: [],
  },
  {
    id: 'preferred_name',
    title: 'Preferred first name',
    sensitivity: 'none',
    phrasings: ['preferred name', 'preferred first name', 'nickname', 'name you prefer to go by'],
    test: /^preferred (first )?name$/,
    patterns: [/^preferred (?:first )?name\b|^(?:nickname|name (?:you )?(?:prefer|like) to (?:go by|be called))$/],
    notIf: [/pronoun/],
    answer: (c) => has(c.profile.identity.preferredName || c.profile.identity.firstName, 'Identity › preferred name'),
    field: { path: 'identity.preferredName', as: 'text', label: 'Identity › preferred name' },
    needs: ['identity.firstName'],
  },
  {
    id: 'first_name',
    title: 'First name',
    sensitivity: 'none',
    phrasings: ['first name', 'legal first name', 'given name'],
    test: /^(legal )?first name$|^given name$/,
    patterns: [/^(?:legal )?first name$/],
    answer: (c) => has(c.profile.identity.firstName, 'Identity › first name'),
    field: { path: 'identity.firstName', as: 'text', label: 'Identity › first name' },
    needs: ['identity.firstName'],
  },
  {
    id: 'middle_name',
    title: 'Middle name',
    sensitivity: 'none',
    phrasings: ['middle name', 'middle initial'],
    patterns: [/^(?:legal )?middle (?:name|initial)$/],
    answer: (c, f) => {
      const m = c.profile.identity.middleName.trim();
      if (!m) return { value: null, note: 'Identity › middle name is empty in your profile' };
      return { value: /initial/i.test(f.label) ? m[0]! : m, note: 'Identity › middle name' };
    },
    field: { path: 'identity.middleName', as: 'text', label: 'Identity › middle name' },
    needs: ['identity.middleName'],
  },
  {
    id: 'last_name',
    title: 'Last name',
    sensitivity: 'none',
    phrasings: ['last name', 'legal last name', 'family name', 'surname'],
    test: /^(legal )?last name$|^(family name|surname)$/,
    patterns: [/^(?:legal )?last name$/],
    answer: (c) => has(c.profile.identity.lastName, 'Identity › last name'),
    field: { path: 'identity.lastName', as: 'text', label: 'Identity › last name' },
    needs: ['identity.lastName'],
  },
  {
    id: 'full_name',
    title: 'Full name',
    sensitivity: 'none',
    phrasings: ['name', 'full name', 'legal name', 'full legal name', 'what is your full legal name', 'name first and last', 'first and last name'],
    test: /^(full |legal )?name$/,
    patterns: [/^(?:full |legal |complete )*name(?: first (?:and|&) last)?$|^first (?:and|&) last name$/],
    answer: (c) => has([c.profile.identity.firstName, c.profile.identity.lastName].filter(Boolean).join(' '), 'Identity › name'),
    needs: ['identity.firstName', 'identity.lastName'],
  },
  {
    id: 'pronouns',
    title: 'Pronouns',
    sensitivity: 'sensitive',
    phrasings: ['pronouns', 'preferred pronouns', 'what are your pronouns'],
    test: /^(your )?pronouns$/,
    patterns: [/^(?:preferred |personal )?pronouns$|^(?:what )?(?:are )?(?:your )?pronouns$/],
    answer: (c) => has(c.profile.identity.pronouns, 'Identity › pronouns'),
    field: { path: 'identity.pronouns', as: 'eeo', label: 'Identity › pronouns' },
    needs: ['identity.pronouns'],
  },
  // ---- contact ----
  {
    id: 'email',
    title: 'Email',
    sensitivity: 'none',
    phrasings: ['email', 'email address', 'personal email'],
    test: /^(e-?mail|email address)$/,
    patterns: [/^(?:personal |preferred |contact )?email(?: address)?$/],
    answer: (c) => has(c.profile.contact.email, 'Contact › email'),
    field: { path: 'contact.email', as: 'text', label: 'Contact › email' },
    needs: ['contact.email'],
  },
  {
    id: 'phone',
    title: 'Phone',
    sensitivity: 'none',
    phrasings: ['phone', 'phone number', 'mobile phone', 'cell phone', 'contact number'],
    test: /^(phone|phone number|mobile|mobile phone|cell phone)$/,
    patterns: [/^(?:mobile |cell |primary |contact |best )?phone(?: number)?$|^contact number$/],
    notIf: [/country|code|type|extension/],
    answer: (c) => has(c.profile.contact.phone, 'Contact › phone'),
    field: { path: 'contact.phone', as: 'text', label: 'Contact › phone' },
    needs: ['contact.phone'],
  },
  {
    id: 'street',
    title: 'Street address',
    sensitivity: 'none',
    types: ['text', 'textarea'],
    phrasings: ['address', 'street address', 'address line 1', 'home address', 'mailing address', 'street'],
    patterns: [/^(?:home |mailing |current |street |permanent |residential |physical )*(?:address|street)(?: line 1| 1)?$/],
    notIf: [/email|web|url|line 2|ip address/],
    answer: (c) => has(c.profile.contact.street, 'Contact › street'),
    field: { path: 'contact.street', as: 'text', label: 'Contact › street' },
    needs: ['contact.street'],
  },
  {
    id: 'city',
    title: 'City',
    sensitivity: 'none',
    phrasings: ['city', 'current city', 'city of residence', 'what city do you live in', 'town city'],
    patterns: [/^(?:current |home )?(?:city|town)(?: (?:or |\/ )?town| of residence)?$|^(?:what |which )?city (?:do )?(?:you )?(?:currently )?(?:live|reside) in$/],
    answer: (c) => has(c.profile.contact.city, 'Contact › city'),
    field: { path: 'contact.city', as: 'text', label: 'Contact › city' },
    needs: ['contact.city'],
  },
  {
    id: 'state',
    title: 'State / province',
    sensitivity: 'none',
    phrasings: ['state', 'state province', 'province', 'state of residence', 'what state do you live in', 'state region'],
    patterns: [/^(?:current |home )?(?:state|province|region)(?: (?:or |\/ )?(?:province|region|state|territory))*(?: of residence)?$|^(?:what |which )?state (?:do )?(?:you )?(?:currently |permanently )?(?:live|reside) in$|^(?:please )?(?:select |list )?(?:the )?state (?:of residence|that you (?:permanently )?reside in)$/],
    notIf: [/status|statement|united states/],
    answer: (c) => {
      const st = c.profile.contact.state.trim();
      const name = US_STATES[st.toUpperCase()];
      return { ...has(st, 'Contact › state'), ...(name ? { candidates: [name] } : {}) };
    },
    field: { path: 'contact.state', as: 'text', label: 'Contact › state' },
    needs: ['contact.state'],
  },
  {
    id: 'postal_code',
    title: 'Postal / ZIP code',
    sensitivity: 'none',
    phrasings: ['postal code', 'zip code', 'zip', 'postcode'],
    patterns: [/^(?:home )?postal code\b/],
    answer: (c) => has(c.profile.contact.postalCode, 'Contact › postal code'),
    field: { path: 'contact.postalCode', as: 'text', label: 'Contact › postal code' },
    needs: ['contact.postalCode'],
  },
  {
    id: 'country',
    title: 'Country',
    sensitivity: 'none',
    phrasings: ['country', 'country of residence', 'what country do you live in', 'which country do you currently reside in', 'current country'],
    patterns: [/^(?:current |home )?country(?: of residence| region)?$|^(?:what |which )?country (?:do )?(?:you )?(?:currently )?(?:live|reside|located|based) in$/],
    notIf: [/citizen|national|phone|code|passport|birth|sanction|embargo/],
    answer: (c) => {
      const d = derivedCountry(c.profile);
      if (!d) return { value: null, note: 'Contact › country is empty in your profile' };
      return { value: d.value, note: d.derived ? 'Contact › country (United States, from your US state or +1 phone)' : 'Contact › country', kind: 'country' };
    },
    field: { path: 'contact.country', as: 'text', label: 'Contact › country' },
    needs: ['contact.country'],
  },
  {
    // Text: "City, State". With options ("United States of America" / "Other (International)"): the option for your
    // country, city or state when exactly one means it.
    id: 'location',
    title: 'Where are you located?',
    sensitivity: 'none',
    phrasings: ['location', 'current location', 'where are you located', 'where are you currently located', 'where are you based', 'location city'],
    test: /^(current )?(location|city)( \(city\))?$|^where are you (currently )?(located|based)$/,
    patterns: [/^(?:current |home )?location(?: city)?$|^where (?:are )?(?:you )?(?:currently |presently )?(?:located|based|living)$|^(?:in )?(?:which|what) (?:of the )?(?:\w+ )?locations? (?:are )?(?:you )?(?:currently )?(?:located|based) in$/],
    answer: (c, f) => {
      const p = c.profile.contact;
      if (!OPTION_FIELD.includes(f.type)) return has([p.city, p.state].filter(Boolean).join(', '), 'Contact › city and state');
      const country = derivedCountry(c.profile);
      const candidates = [p.city, p.state, [p.city, p.state].filter(Boolean).join(', ')].filter(Boolean);
      if (country && countryMeaning(country.value) === 'us') {
        const usOptions = f.options.filter((o) => countryMeaning(o.label) === 'us');
        if (usOptions.length === 1) return { value: usOptions[0]!.label, note: 'Contact › country' };
      }
      if (candidates.length === 0) return { value: null, note: 'Contact › city and state are empty in your profile' };
      return { value: candidates[0]!, note: 'Contact › city and state', candidates: candidates.slice(1) };
    },
    needs: ['contact.city', 'contact.state'],
  },
  // ---- links ----
  {
    id: 'linkedin',
    title: 'LinkedIn profile',
    sensitivity: 'none',
    phrasings: ['linkedin', 'linkedin profile', 'linkedin url', 'linkedin profile url'],
    test: /linkedin/,
    answer: (c) => has(c.profile.links.linkedin, 'Links › LinkedIn'),
    field: { path: 'links.linkedin', as: 'text', label: 'Links › LinkedIn' },
    needs: ['links.linkedin'],
  },
  {
    id: 'github',
    title: 'GitHub',
    sensitivity: 'none',
    phrasings: ['github', 'github url', 'github link', 'github profile'],
    test: /github/,
    answer: (c) => has(c.profile.links.github, 'Links › GitHub'),
    field: { path: 'links.github', as: 'text', label: 'Links › GitHub' },
    needs: ['links.github'],
  },
  {
    id: 'twitter',
    title: 'Twitter / X',
    sensitivity: 'none',
    phrasings: ['twitter', 'twitter url', 'x twitter', 'twitter handle'],
    patterns: [/\btwitter\b|^x(?: profile| url| handle)?$/],
    answer: (c) => has(c.profile.links.twitter, 'Links › Twitter'),
    field: { path: 'links.twitter', as: 'text', label: 'Links › Twitter' },
    needs: ['links.twitter'],
  },
  {
    id: 'portfolio',
    title: 'Website / portfolio',
    sensitivity: 'none',
    phrasings: ['website', 'personal website', 'portfolio', 'portfolio url', 'website portfolio', 'personal site'],
    test: /^(website|personal website|portfolio|portfolio url|portfolio website|personal site)$/,
    patterns: [/^(?:personal |your )?(?:website|portfolio|site|web page|homepage)(?: (?:or |and )?(?:website|portfolio|url|link|site))*$|^(?:personal |online )?(?:website|portfolio) or (?:personal |online )?(?:website|portfolio)\b/],
    notIf: [/work samples|required|upload|attach|github|linkedin/],
    answer: (c) => has(c.profile.links.portfolio, 'Links › portfolio'),
    field: { path: 'links.portfolio', as: 'text', label: 'Links › portfolio' },
    needs: ['links.portfolio'],
  },
  {
    id: 'other_url',
    title: 'Other link',
    sensitivity: 'none',
    phrasings: ['other url', 'other website', 'other link', 'additional link', 'other links'],
    patterns: [/^(?:other|additional|another)(?: relevant)? (?:url|website|link|links|profile)s?$/],
    answer: (c) => has(c.profile.links.other.find((o) => o.url.trim())?.url ?? c.profile.links.portfolio, c.profile.links.other.some((o) => o.url.trim()) ? 'Links › other' : 'Links › portfolio'),
    needs: ['links.other'],
  },
  // ---- employment history ----
  {
    id: 'current_company',
    title: 'Current or most recent employer',
    sensitivity: 'none',
    phrasings: ['current company', 'current employer', 'who is your current or most recent employer', 'most recent employer', 'current or most recent company', 'company'],
    test: /^current (company|employer)$/,
    patterns: [/^(?:who )?(?:is )?(?:your )?(?:current|most recent|present|latest)(?: or (?:most recent|previous|last))? (?:company|employer|organization)$|^(?:current )?(?:company|employer|organization)$/],
    answer: (c) => {
      const cur = c.profile.experience.find((e) => e.current) ?? c.profile.experience[0];
      return cur?.company ? { value: cur.company, note: cur.current ? 'Experience › current job' : 'Experience › most recent job' } : { value: null, note: 'no job in your Experience' };
    },
    needs: ['experience'],
  },
  {
    id: 'previously_employed',
    title: 'Have you worked at this company before?',
    sensitivity: 'none',
    phrasings: ['have you previously worked at {company}', 'have you ever been employed by {company}', 'are you a former employee of {company}', 'have you worked for {company} before', 'previously employed by {company}'],
    patterns: [
      /\b(?:previously|ever|before|formerly|past|prior)\b.*\b(?:work(?:ed)?|employ(?:ed)?|intern(?:ed)?)\b.*(?:\{company\}|this company|us|here)|\b(?:work(?:ed)?|employ(?:ed)?)\b.*(?:\{company\}|this company)\b.*\b(?:before|previously|in the past|prior)\b|\b(?:former|previous|past) (?:employee|intern)\b/,
      /^(?:ever )?(?:worked|been employed|employed|interned) (?:at|for|by|with) \{company\}(?:$| )/,
    ],
    notIf: [/relative|family|friend|refer|know anyone|covenant|non compete/],
    mustHave: ['{company}'],
    answer: (c) =>
      workedAt(c.profile, c.company)
        ? { value: 'Yes', note: `Experience lists ${c.company}`, kind: 'yesno' }
        : c.profile.experience.length
          ? { value: 'No', note: `Experience has no ${c.company || 'such'} entry`, kind: 'yesno' }
          : { value: null, note: 'Experience is empty in your profile' },
    needs: ['experience'],
  },
  {
    id: 'relatives_employed',
    title: 'Do any relatives work at this company?',
    sensitivity: 'none',
    phrasings: ['are any relatives employed by {company}', 'do you have any relatives working at {company}', 'are you related to anyone who works at {company}', 'family members employed by {company}'],
    patterns: [/\b(?:relative|family member|related to)s?\b.*\b(?:work|employ)/, /\b(?:work|employ)\w*\b.*\b(?:relative|family member)s?\b/],
    answer: (c) => tri(c.profile.standardAnswers.relativesEmployed, 'Standard answers › relatives employed'),
    field: { path: 'standardAnswers.relativesEmployed', as: 'tri', label: 'Standard answers › relatives employed' },
    needs: ['standardAnswers.relativesEmployed'],
  },
  {
    id: 'restrictive_covenants',
    title: 'Are you bound by a non-compete or other restrictive covenant?',
    sensitivity: 'none',
    phrasings: ['are you subject to any restrictive covenants', 'are you bound by a non compete agreement', 'do you have a non compete or non solicit agreement'],
    patterns: [/restrictive covenant|non ?compete|non ?solicit|non ?disclosure agreement that would prevent|\b(?:bound by|subject to) (?:any |a )?(?:contract|agreement)s?\b.*\brestrict/],
    answer: (c) => tri(c.profile.standardAnswers.restrictiveCovenants, 'Standard answers › restrictive covenants'),
    field: { path: 'standardAnswers.restrictiveCovenants', as: 'tri', label: 'Standard answers › restrictive covenants' },
    needs: ['standardAnswers.restrictiveCovenants'],
  },
  // ---- education ----
  {
    // Before school and graduation: "Are you a current student ... or have graduated within the past 12 months?"
    id: 'current_student',
    title: 'Are you a current student (or a recent graduate)?',
    sensitivity: 'none',
    phrasings: ['are you a current student', 'are you currently enrolled in a degree program', 'are you currently pursuing a degree', 'are you currently a student'],
    patterns: [/^(?:a )?(?:current(?:ly)? )?(?:a )?(?:student|enrolled)\b|^currently (?:enrolled|pursuing|attending)\b|^(?:a )?current (?:college |university )?student\b/],
    notIf: [/visa|f1|j1|cpt|opt\b|status:|sponsorship|ph ?d|master|doctor|mba|bachelor|major|computer science|related field|\bin a (?:\w+ )?program\b(?! or)/],
    answer: (c, _f, norm) => {
      const g = edu(c)?.graduation ?? '';
      if (!g) return { value: null, note: 'Education › graduation date is empty in your profile' };
      const [y, m] = g.split('-').map(Number);
      const grad = new Date(y!, (m ?? 6) - 1, 28).getTime();
      const now = Date.now();
      if (grad >= now) return { value: 'Yes', note: 'Education (graduation is in the future)', kind: 'yesno' };
      const within = /within (?:the )?(?:past|last) (\d+) months/.exec(norm);
      if (within && now - grad <= Number(within[1]) * 31 * 86_400_000) return { value: 'Yes', note: `Education (graduated within ${within[1]} months)`, kind: 'yesno' };
      return { value: 'No', note: 'Education (graduated)', kind: 'yesno' };
    },
    needs: ['education'],
  },
  {
    id: 'school',
    title: 'School',
    sensitivity: 'none',
    phrasings: ['school', 'university', 'college', 'which college did you attend', 'school name', 'what school do you attend', 'university name'],
    test: /(which )?(college|university|school)( did you attend| are you attending| name)?$|^(school|university|college)$/,
    patterns: [/^(?:which|what) (?:college|university|school)(?: or university)? (?:do |did |are )?(?:you )?(?:currently )?(?:attend|attending|go to|enrolled)/],
    notIf: [/high school|not listed|\bif your\b/],
    answer: (c) => has(edu(c)?.school ?? '', 'Education › school'),
    needs: ['education'],
  },
  {
    id: 'degree',
    title: 'Degree',
    sensitivity: 'none',
    phrasings: ['degree', 'degree level', 'degree type', 'what degree are you pursuing', 'highest level of education', 'level of study'],
    test: /degree( level| type)?( are you (currently )?pursuing|.*pursuing)?|level of (education|study)/,
    notIf: [/major|field|discipline|gpa|graduat/],
    answer: (c) => {
      const e = edu(c);
      const d = e?.degreeType ?? '';
      const words = DEGREE_WORDS[d];
      if (!words) return { value: null, note: 'Education › degree is empty in your profile' };
      return { value: words[0]!, note: 'Education › degree', candidates: words, kind: 'degree', meaningOf: degreeStatus(e?.graduation ?? '', words[0]!) };
    },
    needs: ['education'],
  },
  {
    id: 'major',
    title: 'Major / field of study',
    sensitivity: 'none',
    phrasings: ['major', 'discipline', 'field of study', 'area of study', 'program of study', 'what is your major'],
    test: /^(major|discipline|field of study|area of study|program of study)$|what is your (major|field of study)/,
    patterns: [/^(?:primary |intended )?(?:major|discipline|field of study|area of study|program of study|concentration)(?: s)?$/],
    answer: (c) => has(edu(c)?.majors[0] ?? '', 'Education › major'),
    needs: ['education'],
  },
  {
    id: 'gpa',
    title: 'GPA',
    sensitivity: 'none',
    phrasings: ['gpa', 'cumulative gpa', 'what is your gpa', 'grade point average', 'overall gpa'],
    test: /\bgpa\b|grade point average/,
    answer: (c) => ({ ...has(edu(c)?.gpa ?? '', 'Education › GPA'), kind: 'gpa' }),
    needs: ['education'],
  },
  {
    id: 'graduation',
    title: 'Graduation date',
    sensitivity: 'none',
    phrasings: ['graduation date', 'expected graduation date', 'graduation year', 'when do you graduate', 'anticipated graduation date'],
    test: /graduat/,
    notIf: [/high school|sponsor|visa|enrolled|current student/],
    answer: (c, f, norm) => {
      const g = edu(c)?.graduation ?? '';
      if (!g) return { value: null, note: 'Education › graduation date is empty in your profile' };
      const [y, m] = g.split('-');
      if (/year/.test(norm) || f.options.some((o) => /^\d{4}$/.test(o.label.trim()))) return { value: y!, note: 'Education › graduation year', kind: 'year' };
      const long = `${MONTHS[Number(m) - 1]} ${y}`;
      return { value: long, note: 'Education › graduation date', candidates: [`${m}/${y}`, y!], kind: 'year' };
    },
    needs: ['education'],
  },
  // ---- work authorization (sensitive: profile only, or your own answer) ----
  {
    // Before sponsorship: "one of these sponsored statuses: O-1, TN, H1B" is not the sponsorship question.
    id: 'sponsored_status',
    title: 'Are you currently in a sponsored work status (H-1B, O-1, TN, E-3)?',
    sensitivity: 'sensitive',
    phrasings: ['are you currently in one of these sponsored statuses', 'do you currently hold an h1b visa', 'are you currently on an h1b o1 tn or e3 visa'],
    patterns: [/sponsorship statuse?s?\b|\b(?:in|on|hold) (?:an? )?(?:h1b|o 1|tn|e3)\b.*\b(?:status|visa)/],
    answer: () => bankOnly('Sponsored work status'),
    needs: [],
  },
  {
    id: 'student_visa',
    title: 'Are you in F-1 / J-1 student status, or authorized under CPT / OPT?',
    sensitivity: 'sensitive',
    phrasings: ['are you currently in student f1 or trainee j1 status', 'do you have work authorization under cpt opt or stem opt', 'are you on an f1 visa'],
    patterns: [/\b(?:f1|j1)\b.*\bstatus\b|\bstatus\b.*\b(?:f1|j1)\b|\b(?:cpt|opt|stem opt)\b.*\bauthorization\b|\bauthorization under\b.*\b(?:cpt|opt)\b|\bon an? (?:f1|j1) visa\b|^on (?:an? )?(?:ead|opt|cpt|f1|j1)\b/],
    notIf: [/\b(?:require|need)\b.*\b(?:cpt|curricular)\b|sponsorship/],
    answer: () => bankOnly('F-1 / J-1 / CPT / OPT status'),
    needs: [],
  },
  {
    id: 'cpt_required',
    title: 'Will you need CPT (F-1) authorization for this role?',
    sensitivity: 'sensitive',
    phrasings: ['will you require cpt work authorization under an f1 visa', 'will you need cpt to work in this role', 'do you require curricular practical training'],
    patterns: [/\b(?:require|need)\b.*\b(?:cpt|curricular practical training)\b/],
    answer: () => bankOnly('CPT authorization'),
    needs: [],
  },
  {
    id: 'export_control',
    title: 'Export control: are you a U.S. person (ITAR / EAR)?',
    sensitivity: 'sensitive',
    phrasings: ['are you a united states person under itar', 'are you a us person as defined by export control regulations', 'are you a citizen of a sanctioned country'],
    patterns: [/\bitar\b|\bear\b.*\bexport|export (?:control|compliance|administration)|united states person|\bsanction|embargo|\b(?:cuba|iran|north korea|syria|crimea)\b/],
    answer: () => bankOnly('Export-control status'),
    needs: [],
  },
  {
    // Polarity: "authorized to work without sponsorship" is yes only when you are authorized and need no sponsorship.
    id: 'authorized_without_sponsorship',
    title: 'Are you authorized to work without sponsorship?',
    sensitivity: 'sensitive',
    phrasings: [
      'are you legally authorized to work in the united states without sponsorship',
      'do you have the legal right to work without visa sponsorship',
      'can you work in the united states without employer sponsorship',
    ],
    test: /without (the need for |needing |requiring |requiring the need for )?(any |an employment |employment |visa |company |employer )*sponsorship/,
    patterns: [/without (?:\w+ ){0,4}sponsorship/],
    notIf: [FOREIGN],
    answer: (c, _f, norm) => {
      const wait = jobCountryWait(c, norm);
      if (wait) return wait;
      const w = c.profile.workAuth;
      if (w.sponsorshipNow === 'yes' || w.sponsorshipFuture === 'yes' || w.authorizedUS === 'no') return { value: 'No', note: 'Work authorization (needs sponsorship or not authorized)', kind: 'yesno' };
      if (w.authorizedUS === 'yes' && w.sponsorshipNow === 'no' && w.sponsorshipFuture === 'no') return { value: 'Yes', note: 'Work authorization (authorized, no sponsorship)', kind: 'yesno' };
      return { value: null, note: "Work authorization › authorized / sponsorship isn't fully answered" };
    },
    needs: ['workAuth.authorizedUS', 'workAuth.sponsorshipNow', 'workAuth.sponsorshipFuture'],
  },
  {
    id: 'sponsorship',
    title: 'Will you need visa sponsorship (now or in the future)?',
    sensitivity: 'sensitive',
    phrasings: ['will you now or in the future require sponsorship for employment visa status', 'do you require visa sponsorship', 'will you need sponsorship'],
    test: /sponsor/,
    notIf: [FOREIGN],
    answer: (c, _f, norm) => {
      const wait = jobCountryWait(c, norm);
      if (wait) return wait;
      const w = c.profile.workAuth;
      // "now or in the future" asks about either; "currently" only about now.
      if (/future/.test(norm)) {
        if (w.sponsorshipNow === 'yes' || w.sponsorshipFuture === 'yes') return { value: 'Yes', note: 'Work authorization › sponsorship', kind: 'yesno' };
        if (w.sponsorshipNow === 'no' && w.sponsorshipFuture === 'no') return { value: 'No', note: 'Work authorization › sponsorship', kind: 'yesno' };
        return { value: null, note: "Work authorization › sponsorship (now and future) isn't fully answered" };
      }
      return tri(w.sponsorshipNow, 'Work authorization › sponsorship now');
    },
    needs: ['workAuth.sponsorshipNow', 'workAuth.sponsorshipFuture'],
  },
  {
    id: 'citizen_or_permanent_resident',
    title: 'Are you a U.S. citizen or permanent resident (green card)?',
    sensitivity: 'sensitive',
    phrasings: ['are you a us citizen or green card holder', 'are you a us citizen or permanent resident', 'are you a united states citizen or lawful permanent resident'],
    patterns: [/^(?:an? )?united states citizen (?:or|and \/ or|\/) (?:a )?(?:lawful )?(?:permanent resident|green card)(?: holder)?$/],
    notIf: [FOREIGN],
    answer: (c) => {
      const s = c.profile.workAuth.citizenship;
      if (s === 'us_citizen' || s === 'permanent_resident') return { value: 'Yes', note: 'Work authorization › citizenship', kind: 'yesno' };
      if (s) return { value: 'No', note: 'Work authorization › citizenship', kind: 'yesno' };
      return { value: null, note: "Work authorization › citizenship isn't answered" };
    },
    needs: ['workAuth.citizenship'],
  },
  {
    // Only the plain question; anything compound ("citizen currently residing in…") waits for you.
    id: 'us_citizen',
    title: 'Are you a U.S. citizen?',
    sensitivity: 'sensitive',
    phrasings: ['are you a us citizen', 'are you a united states citizen'],
    test: /^are you an? (u\.?s\.?|united states) citizen$/,
    patterns: [/^(?:an? )?united states citizen$/],
    notIf: [FOREIGN],
    answer: (c) => {
      const s = c.profile.workAuth.citizenship;
      if (s === 'us_citizen') return { value: 'Yes', note: 'Work authorization › citizenship', kind: 'yesno' };
      if (s) return { value: 'No', note: 'Work authorization › citizenship', kind: 'yesno' };
      return { value: null, note: "Work authorization › citizenship isn't answered" };
    },
    needs: ['workAuth.citizenship'],
  },
  {
    id: 'authorized_us',
    title: 'Are you legally authorized to work in the U.S.?',
    sensitivity: 'sensitive',
    phrasings: [
      'are you legally authorized to work in the united states',
      'are you legally eligible to work in the united states',
      'are you legally permitted to work in the united states',
      'do you have the unrestricted right to work in the united states',
      'are you eligible to work in the united states',
    ],
    test: /(legally )?authori[sz]ed to work in the (united states|u\.?s)|eligible to work in the (united states|u\.?s)/,
    patterns: [
      /^(?:legally |currently |presently )?(?:authorized|eligible|permitted|able)(?: under [a-z ]+? laws?)? (?:to )?(?:work|be employed)(?: legally| lawfully)? (?:in )?(?:the )?united states(?: for \{company\})?(?: on a full ?time basis)?\b/,
      /^(?:the )?(?:unrestricted |legal )?right to work (?:in )?(?:the )?united states$/,
      /\bconfirm (?:that )?you are authorized to work in the united states$/,
    ],
    notIf: [/citizen|green card|permanent resident|f1|cpt|opt\b/, FOREIGN],
    answer: (c) => tri(c.profile.workAuth.authorizedUS, 'Work authorization › authorized in the US'),
    needs: ['workAuth.authorizedUS'],
  },
  {
    // "Authorized to work in the country where you are applying": your US answer, for US jobs only.
    id: 'authorized_job_country',
    title: "Are you authorized to work in the job's country?",
    sensitivity: 'sensitive',
    phrasings: ['are you legally authorized to work in the country in which you are applying', 'are you legally eligible to work in the country where this role is located', 'are you authorized to work in the location of this job'],
    patterns: [/\b(?:authorized|eligible|permitted|right) (?:to )?(?:work|be employed)\b.*\b(?:country|location)\b.*\b(?:applying|located|based|this job|this role|the job|the role)\b/],
    notIf: [/sponsorship|citizen|f1|cpt|opt\b/, FOREIGN],
    answer: (c) => (usJob(c.jobLocations) ? tri(c.profile.workAuth.authorizedUS, 'Work authorization › authorized in the US (a US job)') : { value: null, note: "asks about the job's country, and this job isn't (only) in the US" }),
    needs: ['workAuth.authorizedUS'],
  },
  {
    id: 'clearance',
    title: 'Do you hold an active security clearance?',
    sensitivity: 'sensitive',
    phrasings: ['do you have an active security clearance', 'do you currently hold a security clearance', 'active security clearance'],
    patterns: [/^(?:an? )?(?:active |current )?(?:us |united states )?(?:government )?security clearance$|\b(?:have|hold|possess)\b.*\bclearance\b|\bactive (?:\w+ )?clearance\b/],
    notIf: [/obtain|eligible|willing|able to/],
    answer: (c) => {
      const s = c.profile.workAuth.clearance;
      if (s === 'active') return { value: 'Yes', note: 'Work authorization › clearance', kind: 'yesno' };
      if (s === 'none') return { value: 'No', note: 'Work authorization › clearance', kind: 'yesno' };
      return { value: null, note: "Work authorization › clearance isn't answered" };
    },
    needs: ['workAuth.clearance'],
  },
  {
    id: 'over18',
    title: 'Are you at least 18?',
    sensitivity: 'none',
    phrasings: ['are you 18 years of age or older', 'are you over the age of 18', 'are you at least 18 years old'],
    test: /(18|eighteen) years|over the age of 18|at least 18/,
    answer: (c) => tri(c.profile.standardAnswers.over18, 'Standard answers › over 18'),
    field: { path: 'standardAnswers.over18', as: 'tri', label: 'Standard answers › over 18' },
    needs: ['standardAnswers.over18'],
  },
  // ---- logistics ----
  {
    id: 'internship_dates',
    title: 'Internship dates you are available',
    sensitivity: 'none',
    types: ['text', 'textarea'],
    phrasings: ['what is your availability for the internship', 'what dates are you available for the internship', 'internship availability dates'],
    patterns: [/\bavailability\b.*\b(?:summer|internship|co ?op|fall|spring|winter)\b|\b(?:internship|co ?op) (?:dates|availability)\b|\bdates (?:are |would )?(?:you )?(?:be )?available\b/],
    answer: (c) => {
      const s = c.profile.standardAnswers;
      if (!s.internshipStart || !s.internshipEnd) return { value: null, note: 'Standard answers › internship dates are empty in your profile' };
      return { value: `Available from ${s.internshipStart} to ${s.internshipEnd}`, note: 'Standard answers › internship dates' };
    },
    needs: ['standardAnswers.internshipStart', 'standardAnswers.internshipEnd'],
  },
  {
    id: 'internship_end',
    title: 'Internship end date',
    sensitivity: 'none',
    types: ['text'],
    phrasings: ['internship end date', 'available until', 'last day available'],
    patterns: [/^(?:internship |co ?op )?end date$|^(?:latest |last )(?:possible )?(?:end )?date$|^available until$/],
    answer: (c) => has(c.profile.standardAnswers.internshipEnd, 'Standard answers › internship end'),
    field: { path: 'standardAnswers.internshipEnd', as: 'date', label: 'Standard answers › internship end' },
    needs: ['standardAnswers.internshipEnd'],
  },
  {
    id: 'earliest_start',
    title: 'Earliest start date',
    sensitivity: 'none',
    types: ['text', 'textarea', 'select', 'radio'],
    phrasings: ['earliest start date', 'when can you start', 'what is your target start date', 'available start date', 'when are you available to start', 'start date'],
    test: /earliest (start|available)|when can you start|start date/,
    patterns: [/\b(?:target|desired|preferred|available|possible|earliest|ideal) start(?: date)?\b|\b(?:available|availability) to (?:start|begin)\b|^start date$|\bdate (?:are )?(?:you )?available\b|\bhow soon\b.*\b(?:start|available)\b|\btimeline for starting\b/],
    answer: (c) => has(c.profile.standardAnswers.earliestStart || c.profile.standardAnswers.internshipStart, 'Standard answers › earliest start'),
    field: { path: 'standardAnswers.earliestStart', as: 'date', label: 'Standard answers › earliest start' },
    needs: ['standardAnswers.earliestStart'],
  },
  {
    id: 'full_term',
    title: 'Are you available for the full internship term?',
    sensitivity: 'none',
    phrasings: ['are you available for the full duration of the internship', 'can you commit to the full internship term', 'are you able to work the entire summer'],
    patterns: [/\b(?:full|entire|whole) (?:duration|term|length|program|internship|summer|period|\d+ weeks?)\b|\bavailable for at least (?:a )?\d+ ?weeks?\b/],
    notIf: [/full ?time (?:job|position|role|employment)|relocat|on ?site|in person|right to work|authori[sz]|sponsor|visa/],
    answer: (c) => tri(c.profile.standardAnswers.fullTerm, 'Standard answers › full term'),
    field: { path: 'standardAnswers.fullTerm', as: 'tri', label: 'Standard answers › full term' },
    needs: ['standardAnswers.fullTerm'],
  },
  {
    id: 'relocate',
    title: 'Are you willing to relocate?',
    sensitivity: 'none',
    phrasings: ['are you willing to relocate', 'are you open to relocation', 'would you relocate for this role'],
    patterns: [/\brelocat/],
    notIf: [/\baddress\b|assistance will not|stipend/],
    answer: (c) => tri(c.profile.standardAnswers.relocate, 'Standard answers › relocate'),
    field: { path: 'standardAnswers.relocate', as: 'tri', label: 'Standard answers › relocate' },
    needs: ['standardAnswers.relocate'],
  },
  {
    id: 'onsite',
    title: 'Can you work on-site / in the office as required?',
    sensitivity: 'none',
    phrasings: ['are you able to work onsite', 'are you able to work in the office', 'can you work in person', 'are you comfortable with a hybrid schedule'],
    patterns: [/\b(?:on ?site|in office|in the office|in person|hybrid)\b/],
    // "...on-site? (a relocation stipend won't be provided)" is still the on-site question; "or willing to relocate" isn't.
    notIf: [/(?:willing|open|able|plan) to relocat|or relocat|commut/],
    answer: (c) => tri(c.profile.standardAnswers.onsite, 'Standard answers › on-site'),
    field: { path: 'standardAnswers.onsite', as: 'tri', label: 'Standard answers › on-site' },
    needs: ['standardAnswers.onsite'],
  },
  {
    id: 'commute',
    title: 'Can you commute to the office?',
    sensitivity: 'none',
    phrasings: ['are you able to commute to the office', 'can you reliably commute to our office'],
    patterns: [/\bcommut/],
    answer: (c) => tri(c.profile.standardAnswers.commute, 'Standard answers › commute'),
    field: { path: 'standardAnswers.commute', as: 'tri', label: 'Standard answers › commute' },
    needs: ['standardAnswers.commute'],
  },
  {
    id: 'desired_compensation',
    title: 'Desired compensation',
    sensitivity: 'none',
    types: ['text', 'textarea'],
    phrasings: ['desired compensation', 'what are your salary expectations', 'what is your base pay expectation', 'expected salary', 'desired hourly rate'],
    patterns: [/\b(?:salary|compensation|pay|wage|hourly rate|rate) (?:expectations?|requirements?|range)\b|\b(?:desired|expected|target) (?:salary|compensation|pay|hourly rate|wage)\b|\bexpected (?:base )?pay\b|\b(?:wage|salary|pay|compensation)\b.*\b(?:seeking|looking for)\b/],
    answer: (c) => has(c.profile.standardAnswers.desiredCompensation, 'Standard answers › desired compensation'),
    field: { path: 'standardAnswers.desiredCompensation', as: 'text', label: 'Standard answers › desired compensation' },
    needs: ['standardAnswers.desiredCompensation'],
  },
  {
    id: 'heard_about',
    title: 'How did you hear about us?',
    sensitivity: 'none',
    phrasings: ['how did you hear about us', 'how did you hear about this job', 'where did you find this position', 'referral source', 'how did you learn about {company}'],
    test: /how did you (hear|find out|learn) about|where did you (hear|find)|referral source|source of (application|referral)/,
    patterns: [/^how (?:did )?(?:you )?(?:hear|find out|learn|find) (?:about )?/],
    answer: (c) => has(c.profile.standardAnswers.heardAbout, 'Standard answers › how you heard'),
    field: { path: 'standardAnswers.heardAbout', as: 'text', label: 'Standard answers › how you heard' },
    needs: ['standardAnswers.heardAbout'],
  },
  // ---- EEO (sensitive: profile only) ----
  {
    id: 'veteran',
    title: 'Veteran status',
    sensitivity: 'sensitive',
    phrasings: ['veteran status', 'are you a protected veteran', 'are you a veteran or active member of the united states armed forces'],
    test: /veteran|armed forces|military/,
    answer: (c, f) => eeo('veteran', c.profile.standardAnswers.veteran, f, 'Standard answers › veteran status'),
    field: { path: 'standardAnswers.veteran', as: 'eeo', label: 'Standard answers › veteran status' },
    needs: ['standardAnswers.veteran'],
  },
  {
    id: 'disability',
    title: 'Disability',
    sensitivity: 'sensitive',
    phrasings: ['disability status', 'do you have a disability'],
    test: /disab/,
    answer: (c, f) => eeo('disability', c.profile.standardAnswers.disability, f, 'Standard answers › disability'),
    field: { path: 'standardAnswers.disability', as: 'eeo', label: 'Standard answers › disability' },
    needs: ['standardAnswers.disability'],
  },
  {
    // Before gender: "Do you identify as transgender?" must never get a gender answer.
    id: 'transgender',
    title: 'Do you identify as transgender?',
    sensitivity: 'sensitive',
    phrasings: ['do you identify as transgender', 'are you transgender', 'transgender'],
    patterns: [/\btrans ?gender\b|\btrans\b/],
    notIf: [/\blgbt|queer/],
    answer: (c, f) => byMeaning(transgenderMeaning, c.profile.standardAnswers.transgender, f, 'Standard answers › transgender'),
    field: { path: 'standardAnswers.transgender', as: 'eeo', label: 'Standard answers › transgender' },
    needs: ['standardAnswers.transgender'],
  },
  {
    id: 'sexual_orientation',
    title: 'Sexual orientation',
    sensitivity: 'sensitive',
    phrasings: ['sexual orientation', 'how would you describe your sexual orientation'],
    patterns: [/sexual orientation|\bsexuality\b/],
    notIf: [/\blgbt|community/],
    answer: (c, f) => byMeaning(orientationMeaning, c.profile.standardAnswers.sexualOrientation, f, 'Standard answers › sexual orientation'),
    field: { path: 'standardAnswers.sexualOrientation', as: 'eeo', label: 'Standard answers › sexual orientation' },
    needs: ['standardAnswers.sexualOrientation'],
  },
  {
    // From your orientation and transgender answers, only when they settle it; otherwise it waits for you.
    id: 'lgbtq',
    title: 'Do you identify as LGBTQ+?',
    sensitivity: 'sensitive',
    phrasings: ['do you identify as lgbtq', 'are you a member of the lgbtq community', 'do you identify as a member of the lgbtqia+ community'],
    patterns: [/\blgbt\w*|\bqueer\b/],
    answer: (c) => {
      const s = c.profile.standardAnswers;
      const o = orientationMeaning(s.sexualOrientation);
      const t = transgenderMeaning(s.transgender);
      const note = 'Standard answers › sexual orientation and transgender';
      if (o === 'decline' || t === 'decline') return { value: 'Decline to answer', note, kind: 'yesno' };
      if ((o && ['gay', 'lesbian', 'bisexual', 'queer'].includes(o)) || t === 'yes') return { value: 'Yes', note, kind: 'yesno' };
      if (o === 'heterosexual' && t === 'no') return { value: 'No', note, kind: 'yesno' };
      return { value: null, note: `${note} don't settle this` };
    },
    needs: ['standardAnswers.sexualOrientation', 'standardAnswers.transgender'],
  },
  {
    // "Race (if not Hispanic or Latino)" is the race question; "Are you Hispanic/Latino?" is this one.
    id: 'hispanic',
    title: 'Are you Hispanic or Latino?',
    sensitivity: 'sensitive',
    phrasings: ['are you hispanic latino', 'hispanic latino', 'hispanic or latino ethnicity'],
    test: /hispanic|latin[oax]/,
    notIf: [/\brace\b.*\bif (?:you are )?not\b|\bif (?:you are )?not hispanic|\bnot hispanic\b|\bracial\b/],
    answer: (c, f) => hispanicAnswer(c, f),
    field: { path: 'standardAnswers.hispanic', as: 'eeo', label: 'Standard answers › Hispanic/Latino' },
    needs: ['standardAnswers.hispanic'],
  },
  {
    id: 'race',
    title: 'Race / ethnicity',
    sensitivity: 'sensitive',
    phrasings: ['race', 'race ethnicity', 'how would you describe your racial ethnic background', 'please identify your race'],
    test: /\brace\b|racial|ethnic/,
    answer: (c, f) => eeo('race', c.profile.standardAnswers.race, f, 'Standard answers › race / ethnicity'),
    field: { path: 'standardAnswers.race', as: 'eeo', label: 'Standard answers › race / ethnicity' },
    needs: ['standardAnswers.race'],
  },
  {
    id: 'gender',
    title: 'Gender',
    sensitivity: 'sensitive',
    phrasings: ['gender', 'gender identity', 'how would you describe your gender identity', 'sex'],
    test: /gender/,
    patterns: [/^(?:sex|gender)$/],
    notIf: [/trans ?gender|\btrans\b|sexual orientation|lgbt/],
    answer: (c, f) => eeo('gender', c.profile.standardAnswers.gender, f, 'Standard answers › gender'),
    field: { path: 'standardAnswers.gender', as: 'eeo', label: 'Standard answers › gender' },
    needs: ['standardAnswers.gender'],
  },
];

/** Your degree with its status (in progress when graduation is in the future, completed when past), for options. */
function degreeStatus(graduation: string, value: string): string {
  if (!graduation || !degreeMeaning(value)) return value;
  const [y, m] = graduation.split('-').map(Number);
  const future = new Date(y!, (m ?? 6) - 1, 28).getTime() >= Date.now();
  return `${value} (${future ? 'in progress' : 'completed'})`;
}

export const CATALOG_BY_ID = new Map(CATALOG.map((e) => [e.id, e]));

// ---------- tiered matching ----------

export type CatalogMatch = { entry: CanonicalQuestion; tier: 1 | 2 | 3; score?: number };

type Compiled = { entry: CanonicalQuestion; mustHave?: string[]; phrasings: { norm: string; tokens: Set<string> }[] };
const COMPILED: Compiled[] = CATALOG.map((entry) => ({ entry, mustHave: entry.mustHave, phrasings: entry.phrasings.map((p) => normalizeQuestion(p)) }));
const EXACT = new Map<string, CanonicalQuestion>();
for (const c of COMPILED) for (const p of c.phrasings) if (!EXACT.has(p.norm)) EXACT.set(p.norm, c.entry);

const typeOk = (e: CanonicalQuestion, t: FieldType) => !e.types || e.types.includes(t);
const excluded = (e: CanonicalQuestion, v1: string, v2: string) => (e.notIf ?? []).some((re) => re.test(v1) || re.test(v2));

const cache = new Map<string, CatalogMatch | null>();

/**
 * Which catalog question a label is, from its v1-normalized form (company already swapped for {company}). Tiers 1-3;
 * pure and cached per (field type, normalized label).
 */
export function matchCatalog(v1norm: string, type: FieldType): CatalogMatch | null {
  const key = `${type}\u0000${v1norm}`;
  if (cache.has(key)) return cache.get(key)!;
  const out = computeMatch(v1norm, type);
  if (cache.size > 20_000) cache.clear();
  cache.set(key, out);
  return out;
}

function computeMatch(v1: string, type: FieldType): CatalogMatch | null {
  const q = normalizeQuestion(v1);
  // 1. exact canonical phrasing
  const exact = EXACT.get(q.norm);
  if (exact && typeOk(exact, type) && !excluded(exact, v1, q.norm)) return { entry: exact, tier: 1 };
  // 2. regex families, in order
  for (const e of CATALOG) {
    if (!typeOk(e, type) || excluded(e, v1, q.norm)) continue;
    if (e.test?.test(v1) || e.patterns?.some((p) => p.test(q.norm))) return { entry: e, tier: 2 };
  }
  // 3. token-set similarity, with a margin over the next-best entry. Never for sensitive entries: a work-authorization
  //    or EEO wording the patterns don't know waits for you ("authorized in the United Kingdom" is not the US question).
  const sim = bestSimilar(q.tokens, COMPILED.filter((c) => c.entry.sensitivity === 'none' && typeOk(c.entry, type) && !excluded(c.entry, v1, q.norm)));
  if (sim) return { entry: sim.item.entry, tier: 3, score: sim.score };
  return null;
}

/** The best-scoring item over threshold with the margin rule, or null. Shared by the catalog and the answer bank. */
export function bestSimilar<T extends { phrasings: { tokens: Set<string> }[]; mustHave?: string[] }>(
  tokens: Set<string>,
  items: T[],
  threshold = SIM_THRESHOLD,
  margin = SIM_MARGIN,
): { item: T; score: number } | null {
  const pol = polarityOf(tokens);
  let best: { item: T; score: number } | null = null;
  let second = 0;
  for (const item of items) {
    const must = item.mustHave ?? [];
    if (must.some((m) => !tokens.has(m))) continue;
    let top = 0;
    for (const p of item.phrasings) {
      if (polarityOf(p.tokens) !== pol) continue;
      top = Math.max(top, similarity(tokens, p.tokens));
    }
    if (!best || top > best.score) {
      second = best?.score ?? second;
      best = { item, score: top };
    } else if (top > second) second = top;
  }
  if (!best || best.score < threshold || best.score - second < margin) return null;
  return best;
}
