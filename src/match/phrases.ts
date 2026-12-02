// Phrase lists for the eligibility rules. Each list has tests for wordings that must and must not trigger it.

export const CITIZENSHIP_REQUIRED: RegExp[] = [
  /\bmust be (?:a )?u\.?\s?s\.? citizens?\b/i,
  /\bu\.?\s?s\.? citizenship (?:is )?required\b/i,
  /\brequires? (?:active )?u\.?\s?s\.? citizenship\b/i,
  /\bunited states citizenship (?:is )?required\b/i,
  /\bmust be (?:a )?(?:citizen of the united states|united states citizen)\b/i,
  /\bonly (?:open to )?u\.?\s?s\.? citizens\b/i,
  /\bcitizenship requirement\b/i,
];

/** "U.S. citizen or permanent resident": permanent residents qualify too. */
export const CITIZEN_OR_PR: RegExp[] = [
  /\b(?:u\.?\s?s\.? )?citizens?(?:hip)?\s*(?:,|or|\/)\s*(?:a |an )?(?:u\.?\s?s\.? )?(?:lawful )?(?:permanent residents?|green card)/i,
  /\b(?:permanent residents?|green card holders?)\s*(?:,|or|\/)\s*(?:a )?(?:u\.?\s?s\.? )?citizens?\b/i,
];

export const CLEARANCE_REQUIRED: RegExp[] = [
  /\b(?:active|current)\s+(?:ts\/sci|top secret|secret|security|dod|government)?\s*(?:security\s+)?clearance\s+(?:is\s+)?required\b/i,
  /\bmust (?:have|possess|hold)\s+(?:an?\s+)?(?:active|current)\s+[\w/ -]{0,30}?clearance\b/i,
  /\brequires?\s+(?:an?\s+)?(?:active|current)\s+[\w/ -]{0,30}?clearance\b/i,
];

/** Any mention of a clearance (e.g. "ability to obtain a clearance"): a warning, never a blocker. */
export const CLEARANCE_MENTION = /\b(?:security clearance|ts\/sci|top secret|secret clearance|clearance)\b/i;

export const NO_SPONSORSHIP: RegExp[] = [
  /\b(?:unable|not able) to (?:provide |offer |support )?(?:visa |immigration |employment )?sponsor/i,
  /\b(?:will|do|does|can|is) not (?:provide|offer|support|be able to provide)\s+(?:any )?(?:visa |immigration |employment |work )?sponsorship/i,
  /\b(?:won't|cannot|can't|don't|doesn't) (?:provide |offer |support )?(?:visa |immigration |employment )?sponsor/i,
  /\bno (?:visa |immigration |employment )?sponsorship (?:is |will be )?(?:available|provided|offered)\b/i,
  /\bsponsorship (?:is |will )?not (?:be )?(?:available|provided|offered)\b/i,
  /\bwithout (?:the )?(?:need for |requiring )?(?:current or future |now or in the future |future )?(?:visa |employer |immigration |employment )?sponsorship\b/i,
  /\bnot eligible for (?:visa |immigration )?sponsorship\b/i,
];

const US = String.raw`u\.?\s?s\.?`;

/**
 * Export control: the posting clearly requires "U.S. person" status (ITAR/EAR). U.S. persons are citizens,
 * permanent residents, and protected individuals such as refugees and asylees.
 */
export const US_PERSON_REQUIRED: RegExp[] = [
  new RegExp(String.raw`\bmust (?:be|qualify as) (?:a |an )?${US} persons?\b`, 'i'),
  new RegExp(String.raw`\b${US} persons? (?:status )?(?:is |are )?required\b`, 'i'),
  new RegExp(String.raw`\brequires? (?:candidates |applicants )?(?:to be )?(?:a )?${US} persons?\b`, 'i'),
  new RegExp(String.raw`\b(?:only|limited to|restricted to|open only to) ${US} persons\b`, 'i'),
];

/** Any export-control mention (ITAR, export-controlled data): a warning, never a blocker on its own. */
export const EXPORT_CONTROL_MENTION = new RegExp(
  String.raw`\bITAR\b|international traffic in arms|export[- ]control|export administration regulations|\b${US} persons?\b`,
  'i',
);

/** The posting says you must still be a student after the internship. */
export const RETURNING_TO_SCHOOL: RegExp[] = [
  /\breturning to (?:school|campus|your (?:studies|program|university|school)|(?:a |an |your )?(?:degree|academic|university) program)\b/i,
  /\b(?:continue|continuing|resume|resuming) (?:your |their )?(?:education|studies|degree|enrollment)\b[^.\n]{0,40}?\b(?:after|following|upon completion of) (?:the |this |your )?(?:internship|co-?op)/i,
  /\benrolled\b[^.\n]{0,60}?\b(?:after|following|upon completion of|at the conclusion of|at the end of) (?:the |this |your )?(?:internship|co-?op)/i,
  /\bat least one (?:more )?(?:semester|quarter|term|academic term)s? (?:of (?:school|study|coursework) )?(?:remaining|left)\b/i,
  /\b(?:semester|quarter|term)s? (?:of (?:school|study|coursework) )?remaining (?:after|following|upon)\b/i,
];

/** "Summer 2027" → the first and last month of the term (months since year 0), or null. */
const TERM_MONTHS: Record<string, [number, number]> = { spring: [0, 4], summer: [4, 7], fall: [8, 11], autumn: [8, 11], winter: [0, 2] };
export function parseTerm(s: string): { start: number; end: number } | null {
  const m = /\b(spring|summer|fall|autumn|winter)\s+(20\d\d)\b/i.exec(s);
  if (!m) return null;
  const [from, to] = TERM_MONTHS[m[1]!.toLowerCase()]!;
  const year = Number(m[2]);
  return { start: year * 12 + from, end: year * 12 + to };
}

const MONTHS = [
  ['jan', 'january'],
  ['feb', 'february'],
  ['mar', 'march'],
  ['apr', 'april'],
  ['may'],
  ['jun', 'june'],
  ['jul', 'july'],
  ['aug', 'august'],
  ['sep', 'sept', 'september'],
  ['oct', 'october'],
  ['nov', 'november'],
  ['dec', 'december'],
];
const SEASONS: Record<string, number> = { spring: 5, summer: 8, fall: 12, autumn: 12, winter: 12 };

const MONTH_WORD = MONTHS.flat().join('|');
const DATE = `(?:(?:${MONTH_WORD}|${Object.keys(SEASONS).join('|')})\\.?,?\\s+20\\d\\d|\\d{1,2}\\/20\\d\\d)`;
export const GRAD_RANGE = new RegExp(
  `graduat\\w*[^.\\n]{0,60}?(?:between|from)\\s+(${DATE})\\s+(?:and|to|through|until|-|–)\\s+(${DATE})`,
  'i',
);

/** A graduation deadline: "graduating by August 2027", "graduate no later than 6/2027", "graduation before Spring 2028". */
export const GRAD_BY = new RegExp(`graduat\\w*[^.\\n]{0,40}?\\b(by|before|no later than|prior to)\\s+(${DATE})`, 'i');

/** "June 2027" / "Spring 2027" / "6/2027" → months since year 0, or null. */
export function parseMonthYear(s: string): number | null {
  const t = s.toLowerCase().replace(/[.,]/g, ' ').trim();
  const numeric = /^(\d{1,2})\/(20\d\d)$/.exec(t);
  if (numeric) return Number(numeric[2]) * 12 + Number(numeric[1]) - 1;
  const m = /^([a-z]+)\s+(20\d\d)$/.exec(t);
  if (!m) return null;
  const word = m[1]!;
  const year = Number(m[2]);
  const monthIndex = MONTHS.findIndex((names) => names.includes(word));
  if (monthIndex >= 0) return year * 12 + monthIndex;
  if (word in SEASONS) return year * 12 + SEASONS[word]! - 1;
  return null;
}

export function matchesAny(text: string, patterns: RegExp[]): string | null {
  for (const p of patterns) {
    const m = p.exec(text);
    if (m) return m[0];
  }
  return null;
}
