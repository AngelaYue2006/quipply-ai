import type { Blocker, CheckStatus, EligibilityCheck } from '../shared/match';
import type { MatchInput } from './types';
import {
  CITIZENSHIP_REQUIRED,
  CITIZEN_OR_PR,
  CLEARANCE_MENTION,
  CLEARANCE_REQUIRED,
  EXPORT_CONTROL_MENTION,
  GRAD_BY,
  GRAD_RANGE,
  NO_SPONSORSHIP,
  RETURNING_TO_SCHOOL,
  US_PERSON_REQUIRED,
  matchesAny,
  parseMonthYear,
  parseTerm,
} from './phrases';

export type HardKind = 'citizenship' | 'export_control' | 'clearance' | 'sponsorship' | 'grad_window' | 'student_status' | 'location';

export type Eligibility = {
  eligible: boolean;
  blockers: Blocker[];
  warnings: string[];
  /** One row per rule, in display order, including rules that passed or weren't mentioned. */
  checks: EligibilityCheck[];
  /** Requirement kinds a rule here already looked at, so the model's hardRequirements don't repeat them. */
  handled: Set<HardKind>;
};

const DEGREE_LABEL: Record<string, string> = { BS: "Bachelor's", BA: "Bachelor's", MS: "Master's", PhD: 'PhD' };

export const RULE_LABELS: Record<string, string> = {
  term: 'Term',
  degree: 'Degree level',
  student_status: 'Still a student',
  grad_window: 'Graduation window',
  citizenship: 'Citizenship',
  export_control: 'Export control (U.S. person)',
  clearance: 'Security clearance',
  sponsorship: 'Visa sponsorship',
  location: 'Location',
  field_of_study: 'Field of study',
};

const monthLabel = (months: number) => `${Math.floor(months / 12)}-${String((months % 12) + 1).padStart(2, '0')}`;

/**
 * Hard eligibility rules, no model. A rule blocks only when the listing or posting clearly states the
 * requirement and the profile clearly conflicts; anything uncertain becomes a warning instead.
 * Works without a description too (listing fields only), so the board can check every job for free.
 */
export function checkEligibility(input: MatchInput): Eligibility {
  const { profile, job } = input;
  const text = input.description ?? '';
  const blockers: Blocker[] = [];
  const warnings: string[] = [];
  const checks: EligibilityCheck[] = [];
  const handled = new Set<HardKind>();
  const wa = profile.workAuth;

  /** Record one rule's outcome. fail also adds a blocker; warn and unknown also add a warning. */
  const check = (rule: string, status: CheckStatus, detail: string, quote: string | null = null) => {
    checks.push({ rule, label: RULE_LABELS[rule] ?? rule, status, detail, quote, source: 'rule' });
    if (status === 'fail') blockers.push({ rule, detail });
    if (status === 'warn' || status === 'unknown') warnings.push(detail);
  };

  // term: the listing's terms must overlap your preferred terms (ignored when the listing says N/A).
  const listingTerms = job.terms.filter((t) => t.trim() && t.trim().toUpperCase() !== 'N/A');
  const wanted = profile.preferences.terms.map((t) => t.trim().toLowerCase()).filter(Boolean);
  const overlap = listingTerms.filter((t) => wanted.includes(t.toLowerCase()));
  if (!listingTerms.length) check('term', 'not_mentioned', 'The listing gives no term.');
  else if (!wanted.length) check('term', 'unknown', `Listing is for ${listingTerms.join(', ')}; set your preferred terms in Preferences.`);
  else if (overlap.length) check('term', 'pass', `Listing is for ${listingTerms.join(', ')}, which you want.`);
  else check('term', 'fail', `Listing is for ${listingTerms.join(', ')}; you want ${profile.preferences.terms.join(', ')}.`);

  // degree: your current degree level must be in the listing's degrees list.
  const current = profile.education[0];
  const level = current ? DEGREE_LABEL[current.degreeType] : undefined;
  if (!job.degrees.length) check('degree', 'not_mentioned', 'The listing names no degree level.');
  else if (!level) check('degree', 'unknown', `Listing is for ${job.degrees.join(', ')} students; set your degree type in Education.`);
  else if (job.degrees.includes(level)) check('degree', 'pass', `Listing is for ${job.degrees.join(', ')} students; you're in a ${level}.`);
  else check('degree', 'fail', `Listing is for ${job.degrees.join(', ')} students; your current degree is ${level}.`);

  // student_status: an internship needs you to still be a student. Blocks only when the posting says you
  // must be returning to school; otherwise graduating before the term ends is a warning.
  const grad = current?.graduation ? Number(current.graduation.slice(0, 4)) * 12 + Number(current.graduation.slice(5, 7)) - 1 : null;
  const returning = matchesAny(text, RETURNING_TO_SCHOOL);
  const parsedTerms = (overlap.length ? overlap : listingTerms)
    .map((t) => ({ label: t, range: parseTerm(t) }))
    .filter((t): t is { label: string; range: { start: number; end: number } } => t.range !== null)
    .sort((a, b) => a.range.end - b.range.end);
  const term = parsedTerms[0];
  if (returning) handled.add('student_status');
  if (!term && !returning) check('student_status', 'not_mentioned', 'No term to compare with your graduation date.');
  else if (grad === null)
    check('student_status', returning ? 'unknown' : 'not_mentioned', returning ? 'Posting says you must be returning to school; add your expected graduation date.' : 'Add your expected graduation date to check this.', returning);
  else if (!term) check('student_status', 'warn', `Posting says you must be returning to school, and there's no term to compare with your graduation (${current!.graduation}).`, returning);
  else if (grad > term.range.end)
    check('student_status', 'pass', `You graduate ${current!.graduation}, after the ${term.label} term ends.`, returning);
  else if (returning)
    check('student_status', 'fail', `Posting requires you to be returning to school; you graduate ${current!.graduation}, before the ${term.label} term ends (${monthLabel(term.range.end)}).`, returning);
  else
    check('student_status', 'warn', `You graduate ${current!.graduation}, before the ${term.label} term ends; most internships expect you to still be enrolled.`);

  // grad_window: a range ("graduating between May 2026 and June 2027") or a deadline ("graduating by August 2027")
  const range = GRAD_RANGE.exec(text);
  const deadline = range ? null : GRAD_BY.exec(text);
  if (range) {
    handled.add('grad_window');
    const from = parseMonthYear(range[1]!);
    const to = parseMonthYear(range[2]!);
    if (grad === null) check('grad_window', 'unknown', `Posting wants graduation between ${range[1]} and ${range[2]}; add your expected graduation date.`, range[0]);
    else if (from === null || to === null) check('grad_window', 'warn', `Posting gives a graduation range that couldn't be read: "${range[0]}".`, range[0]);
    else if (grad < Math.min(from, to) || grad > Math.max(from, to))
      check('grad_window', 'fail', `Posting wants graduation between ${range[1]} and ${range[2]}; yours is ${current!.graduation}.`, range[0]);
    else check('grad_window', 'pass', `Posting wants graduation between ${range[1]} and ${range[2]}; yours is ${current!.graduation}.`, range[0]);
  } else if (deadline) {
    handled.add('grad_window');
    const [quote, word, date] = [deadline[0], deadline[1]!, deadline[2]!];
    const by = parseMonthYear(date);
    // "completed in 2026, or graduating by August 2027": one option among others, so missing it only warns.
    const alternative = /\bor\b/i.test(text.slice(Math.max(0, deadline.index - 80), deadline.index));
    const wants = `Posting wants graduation ${word.toLowerCase()} ${date}`;
    if (grad === null) check('grad_window', 'unknown', `${wants}; add your expected graduation date.`, quote);
    else if (by === null) check('grad_window', 'warn', `Posting gives a graduation deadline that couldn't be read: "${quote}".`, quote);
    else if (/before|prior/i.test(word) ? grad < by : grad <= by) check('grad_window', 'pass', `${wants}; yours is ${current!.graduation}.`, quote);
    else if (alternative)
      check('grad_window', 'warn', `${wants}; yours is ${current!.graduation}, later. The posting offers other options, so read it to see whether one fits you.`, quote);
    else check('grad_window', 'fail', `${wants}; yours is ${current!.graduation}, later.`, quote);
  } else check('grad_window', 'not_mentioned', 'No graduation range or deadline in the posting.');

  // citizenship
  const listingRequiresCitizen = /citizenship is required/i.test(job.sponsorship);
  const orPr = matchesAny(text, CITIZEN_OR_PR);
  const strict = listingRequiresCitizen ? 'the listing says U.S. citizenship is required' : !orPr && matchesAny(text, CITIZENSHIP_REQUIRED);
  const strictQuote = listingRequiresCitizen ? job.sponsorship : strict || null;
  if (strict) {
    handled.add('citizenship');
    if (wa.citizenship === '') check('citizenship', 'unknown', 'Posting requires U.S. citizenship; set your citizenship status in Work authorization.', strictQuote);
    else if (wa.citizenship === 'us_citizen') check('citizenship', 'pass', "Posting requires U.S. citizenship; you're a U.S. citizen.", strictQuote);
    else check('citizenship', 'fail', `U.S. citizenship required ("${strict}").`, strictQuote);
  } else if (orPr) {
    handled.add('citizenship');
    if (wa.citizenship === '') check('citizenship', 'unknown', 'Posting requires U.S. citizenship or permanent residency; set your citizenship status.', orPr);
    else if (wa.citizenship === 'visa' || wa.citizenship === 'other') check('citizenship', 'fail', `U.S. citizenship or permanent residency required ("${orPr}").`, orPr);
    else check('citizenship', 'pass', 'Posting requires U.S. citizenship or permanent residency; you have it.', orPr);
  } else check('citizenship', 'not_mentioned', 'No citizenship requirement found.');

  // export_control: "U.S. person" (citizen, permanent resident, refugee or asylee).
  const usPerson = matchesAny(text, US_PERSON_REQUIRED);
  const exportMention = EXPORT_CONTROL_MENTION.exec(text)?.[0] ?? null;
  const isUsPerson = wa.citizenship === 'us_citizen' || wa.citizenship === 'permanent_resident';
  if (usPerson || exportMention) handled.add('export_control');
  if (usPerson) {
    if (isUsPerson) check('export_control', 'pass', "Posting requires U.S. person status (export control); citizens and permanent residents qualify.", usPerson);
    else if (wa.citizenship === '') check('export_control', 'unknown', 'Posting requires U.S. person status (export control); set your citizenship status.', usPerson);
    else if (wa.citizenship === 'visa') check('export_control', 'fail', `U.S. person status required for export control ("${usPerson}"); visa holders don't qualify.`, usPerson);
    else check('export_control', 'warn', 'Posting requires U.S. person status. Refugees and asylees qualify; check whether your status does.', usPerson);
  } else if (exportMention) {
    if (isUsPerson) check('export_control', 'pass', "Posting mentions export control; you're a U.S. person.", exportMention);
    else if (wa.citizenship === '') check('export_control', 'unknown', 'Posting mentions export control, which may require U.S. person status; set your citizenship status.', exportMention);
    else check('export_control', 'warn', `Posting mentions export control ("${exportMention}"); the role may require U.S. person status.`, exportMention);
  } else check('export_control', 'not_mentioned', 'No export-control requirement found.');

  // clearance
  const clearance = matchesAny(text, CLEARANCE_REQUIRED);
  const clearanceMention = CLEARANCE_MENTION.exec(text)?.[0] ?? null;
  if (clearance) {
    handled.add('clearance');
    if (wa.clearance === 'active') check('clearance', 'pass', "Posting requires an active clearance; you have one.", clearance);
    else if (wa.clearance === 'none') check('clearance', 'fail', `Active security clearance required ("${clearance}").`, clearance);
    else check('clearance', 'unknown', 'Posting requires an active security clearance; set your clearance in Work authorization.', clearance);
  } else if (clearanceMention) {
    handled.add('clearance');
    if (wa.clearance === 'active') check('clearance', 'pass', 'Posting mentions a clearance; you have one.', clearanceMention);
    else check('clearance', 'warn', 'Posting mentions a clearance requirement (for example, being able to obtain one).', clearanceMention);
  } else check('clearance', 'not_mentioned', 'No clearance requirement found.');

  // sponsorship
  const listingNoSponsor = /does not offer sponsorship/i.test(job.sponsorship);
  const noSponsor = listingNoSponsor ? 'the listing says it does not offer sponsorship' : matchesAny(text, NO_SPONSORSHIP);
  const sponsorQuote = listingNoSponsor ? job.sponsorship : noSponsor || null;
  if (noSponsor) {
    handled.add('sponsorship');
    const needs = wa.sponsorshipNow === 'yes' || wa.sponsorshipFuture === 'yes';
    const unknown = wa.sponsorshipNow === '' && wa.sponsorshipFuture === '';
    if (needs) check('sponsorship', 'fail', `The company won't sponsor ("${noSponsor}") and you need sponsorship.`, sponsorQuote);
    else if (unknown) check('sponsorship', 'unknown', "Posting says it won't sponsor; answer the sponsorship questions in Work authorization.", sponsorQuote);
    else check('sponsorship', 'pass', "The company won't sponsor; you don't need sponsorship.", sponsorQuote);
  } else check('sponsorship', 'not_mentioned', 'No statement that the company won’t sponsor.');

  // location: a warning only, never a blocker.
  const prefs = profile.preferences.locations.map((l) => l.trim().toLowerCase()).filter(Boolean);
  if (prefs.length && job.locations.length) {
    handled.add('location');
    const ok = job.locations.some((loc) => {
      const l = loc.toLowerCase();
      return prefs.some((p) => l.includes(p) || p.includes(l)) || (profile.preferences.remoteOk && l.includes('remote'));
    });
    if (ok) check('location', 'pass', `One of the posting's locations matches your preferences.`, job.locations.join('; '));
    else check('location', 'warn', `None of the posting's locations (${job.locations.join('; ')}) match your preferred locations.`, job.locations.join('; '));
  } else check('location', 'not_mentioned', job.locations.length ? 'You have no preferred locations set.' : 'The listing gives no location.');

  return { eligible: blockers.length === 0, blockers, warnings, checks, handled };
}

/** Which rule a model-found hard requirement belongs to. */
export function hardKind(text: string): HardKind | null {
  const t = text.toLowerCase();
  if (/itar|export|u\.?\s?s\.? person/.test(t)) return 'export_control';
  if (/citizen/.test(t)) return 'citizenship';
  if (/clearance/.test(t)) return 'clearance';
  if (/sponsor|visa|work authori/.test(t)) return 'sponsorship';
  if (/graduat/.test(t)) return 'grad_window';
  if (/returning|enrolled|enrollment|semester|student/.test(t)) return 'student_status';
  if (/locat|relocat|on-?site|in-?office|hybrid|remote/.test(t)) return 'location';
  return null;
}
