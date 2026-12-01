import type { FormOption } from '../shared/apply';

/**
 * Option matching by meaning (brief 05, decision 6). Each kind sorts an answer and every option into a normalized
 * meaning; the answer picks the single option with the same meaning. Two candidates, or none, is no match: never a
 * guess. Pure code.
 */

export type OptionKind =
  | 'yesno'
  | 'gender'
  | 'hispanic'
  | 'veteran'
  | 'disability'
  | 'transgender'
  | 'orientation'
  | 'degree'
  | 'year'
  | 'gpa'
  | 'country'
  | 'state';

export const low = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();

/** "Decline to answer" in every wording forms use. */
export function isDecline(text: string): boolean {
  const t = low(text);
  return /\b(decline|prefer not|don't wish|do not wish|not wish to|choose not|rather not|not to (?:answer|disclose|say)|not want to answer)\b|self[- ]identify$/.test(t) && !/\bi (?:do|am) not (?:have|a)\b/.test(t);
}

/** Yes / no / decline from "Yes", "Yes, I am", "No, I am not", "Yes - I will require sponsorship", "Y", "True". */
export function yesNoMeaning(text: string): 'yes' | 'no' | 'decline' | null {
  const t = low(text).replace(/^[^a-z]+/, '');
  if (!t) return null;
  if (/^(yes|y|true)\b/.test(t)) return 'yes';
  if (/^(no|n|false)\b/.test(t)) return 'no';
  if (isDecline(t)) return 'decline';
  return null;
}

/** EEO-style meanings beyond gender / hispanic / veteran / disability (answers.ts keeps eeoMeaning for those). */
export function transgenderMeaning(text: string): string | null {
  const t = low(text);
  if (isDecline(t)) return 'decline';
  if (/^(yes|y)\b|^i am transgender|^i identify as transgender/.test(t)) return 'yes';
  if (/^(no|n)\b|^i am not transgender|^i do not identify as transgender|^cisgender/.test(t)) return 'no';
  return null;
}

export function orientationMeaning(text: string): string | null {
  const t = low(text);
  if (isDecline(t)) return 'decline';
  if (/self[- ]describe|not listed|other/.test(t)) return null;
  if (/heterosexual|straight/.test(t)) return 'heterosexual';
  if (/bisexual|pansexual/.test(t)) return 'bisexual';
  if (/\blesbian\b/.test(t)) return 'lesbian';
  if (/\bgay\b/.test(t)) return 'gay';
  if (/\bqueer\b/.test(t)) return 'queer';
  if (/asexual/.test(t)) return 'asexual';
  return null;
}

// ---------- degrees ----------

export type DegreeMeaning = { level: 'high_school' | 'associate' | 'bachelor' | 'master' | 'doctorate' | 'mba'; status: 'in_progress' | 'completed' | null };

export function degreeMeaning(text: string): DegreeMeaning | null {
  const t = low(text);
  let level: DegreeMeaning['level'] | null = null;
  if (/\bmba\b|master of business/.test(t)) level = 'mba';
  else if (/doctor|ph\.? ?d|\bdoctoral\b/.test(t)) level = 'doctorate';
  else if (/master|\bm\.?s\.?c?\b|\bm\.?a\.?\b|\bm\.?eng\b|\bgraduate degree\b|\bpostgraduate\b/.test(t)) level = 'master';
  else if (/bachelor|\bb\.?s\.?c?\b|\bb\.?a\.?\b|\bb\.?eng\b|undergraduate|\bcollege degree\b|\b4[- ]year\b/.test(t)) level = 'bachelor';
  else if (/associate/.test(t)) level = 'associate';
  else if (/high school|ged\b|secondary/.test(t)) level = 'high_school';
  if (!level) return null;
  const status = /in progress|pursuing|currently|enrolled|expected|candidate|student|working toward|in pursuit/.test(t)
    ? 'in_progress'
    : /completed|graduated|earned|received|holder|obtained|conferred/.test(t)
      ? 'completed'
      : null;
  return { level, status };
}

/** Your degree from Education, with "in progress" when graduation is in the future. */
export function pickDegree(want: DegreeMeaning, options: FormOption[]): FormOption | null {
  const same = options.filter((o) => degreeMeaning(o.label)?.level === want.level);
  if (same.length === 1) return same[0]!;
  if (same.length === 0 || !want.status) return null;
  const byStatus = same.filter((o) => degreeMeaning(o.label)?.status === want.status);
  if (byStatus.length === 1) return byStatus[0]!;
  // "Bachelor's" next to "Bachelor's (in progress)": the plain one means completed.
  if (byStatus.length === 0 && want.status === 'completed') {
    const plain = same.filter((o) => degreeMeaning(o.label)?.status === null);
    return plain.length === 1 ? plain[0]! : null;
  }
  return null;
}

// ---------- numbers: years, GPA ----------

type Range = { lo: number; hi: number };

/** "2027", "2026-2027", "Class of 2027", "2027 or later", "Before 2026", "May 2027". Null without a year. */
export function yearRange(text: string): Range | null {
  const t = low(text);
  const ys = [...t.matchAll(/\b(19|20)\d{2}\b/g)].map((m) => Number(m[0]));
  if (ys.length === 0) return null;
  if (ys.length >= 2 && /[-–]|\bto\b|\bthrough\b|\band\b/.test(t)) return { lo: Math.min(...ys), hi: Math.max(...ys) };
  const y = ys[0]!;
  if (/or later|and later|or after|and after|onwards|beyond|\+|after/.test(t)) return { lo: /after/.test(t) && !/or after|and after/.test(t) ? y + 1 : y, hi: Infinity };
  if (/or earlier|and earlier|or before|before|prior/.test(t)) return { lo: -Infinity, hi: /before|prior/.test(t) && !/or before/.test(t) ? y - 1 : y };
  return ys.length === 1 ? { lo: y, hi: y } : null;
}

/** "3.5-4.0", ">= 3.5", "3.0 and above", "Above 3.5", "Below 3.0", "3.5+", "Less than 2.5". */
export function gpaRange(text: string): Range | null {
  const t = low(text);
  const ns = [...t.matchAll(/\b([0-4](?:\.\d{1,2})?)\b/g)].map((m) => Number(m[1])).filter((n) => n <= 4.0 && n >= 0);
  if (ns.length === 0) return null;
  if (ns.length >= 2 && /[-–]|\bto\b/.test(t)) return { lo: Math.min(...ns), hi: Math.max(...ns) };
  const n = ns[0]!;
  if (/>=|≥|and above|or above|or higher|and higher|\+|at least|minimum/.test(t)) return { lo: n, hi: 4.0 };
  if (/>|above|greater|higher than|more than/.test(t)) return { lo: n + 0.0001, hi: 4.0 };
  if (/<=|≤|or below|or lower|and below|at most/.test(t)) return { lo: 0, hi: n };
  if (/<|below|less than|under|lower than/.test(t)) return { lo: 0, hi: n - 0.0001 };
  return ns.length === 1 ? { lo: n, hi: n } : null;
}

function pickRange(value: number, options: FormOption[], parse: (s: string) => Range | null): FormOption | null {
  const hits = options.filter((o) => {
    const r = parse(o.label);
    return r !== null && value >= r.lo && value <= r.hi;
  });
  if (hits.length === 1) return hits[0]!;
  // An exact single value ("2027") beats a range that also contains it ("2026-2027"); otherwise ambiguous.
  const exact = hits.filter((o) => {
    const r = parse(o.label)!;
    return r.lo === r.hi;
  });
  return exact.length === 1 ? exact[0]! : null;
}

// ---------- places ----------

const US_NAMES = /^(united states(?: of america)?|usa|us|u\.s\.?(?:a\.?)?|america|united states \(us\)|us \/ united states)$/;

export function countryMeaning(text: string): string | null {
  const t = low(text).replace(/\s*\(\+?\d+\)\s*$/, '').replace(/^\+1$/, 'united states').trim();
  if (!t) return null;
  if (US_NAMES.test(t) || /^united states\b/.test(t)) return 'us';
  if (/\binternational\b|outside (?:the )?(?:us|united states)|other/.test(t)) return null;
  return t;
}

export function stateMeaning(text: string, states: Record<string, string>): string | null {
  const t = low(text).replace(/\s*\(.*\)$/, '').trim();
  if (!t) return null;
  const code = Object.keys(states).find((c) => c.toLowerCase() === t || states[c]!.toLowerCase() === t);
  return code ?? null;
}

/** The single option that means the same as `value`, or null. */
export function pickByMeaning(kind: OptionKind, value: string, options: FormOption[], extra: { states?: Record<string, string> } = {}): FormOption | null {
  const only = (fn: (s: string) => string | null) => {
    const want = fn(value);
    if (want === null) return null;
    const hits = options.filter((o) => fn(o.label) === want);
    return hits.length === 1 ? hits[0]! : null;
  };
  switch (kind) {
    case 'yesno':
      return only(yesNoMeaning);
    case 'transgender':
      return only(transgenderMeaning);
    case 'orientation':
      return only(orientationMeaning);
    case 'degree': {
      const d = degreeMeaning(value);
      return d ? pickDegree(d, options) : null;
    }
    case 'year': {
      const r = yearRange(value);
      return r && r.lo === r.hi ? pickRange(r.lo, options, yearRange) : null;
    }
    case 'gpa': {
      const n = Number.parseFloat(value);
      return Number.isFinite(n) ? pickRange(n, options, gpaRange) : null;
    }
    case 'country':
      return only(countryMeaning);
    case 'state':
      return extra.states ? only((s) => stateMeaning(s, extra.states!)) : null;
    default:
      return null;
  }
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
  if (isDecline(t) || /self[- ]identify|not want to answer|wish to answer|prefer not/.test(t)) return 'decline';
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
