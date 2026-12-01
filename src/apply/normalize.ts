/**
 * Question normalization v2 (brief 05, decision 2). Pure code, no model.
 *
 * `normalizeLabel` (answers.ts) stays the storage key for saved answers and question rows. This pipeline is for
 * recognizing the same question in other words: it drops the company and role names, required marks, boilerplate
 * ("please", "(optional)", "do you", "what is your"), punctuation and stopwords. Polarity cue words ("without", "not",
 * "require", "need", "future") are kept as tokens, so "authorized without sponsorship" and "will you require
 * sponsorship" never collapse into one question.
 */

export type NormalizedQuestion = {
  /** The cleaned question as one string ("legally authorized work united states"). */
  norm: string;
  /** Its content words, for similarity. */
  tokens: Set<string>;
};

/** Parenthetical help that never changes the question. */
const PAREN_BOILERPLATE = /\((?:optional|required|if applicable|if any|select|mark|check|choose|pick|please)[^)]*\)/g;

/** Leading frames, removed repeatedly from the start ("please tell us, do you ..."). */
const LEADING = [
  /^(?:please|kindly)\b(?: (?:select|indicate|enter|provide|confirm|specify|share|list|tell us|let us know|answer|state|describe|include|upload|attach|choose|note))?\b/,
  // "currently" / "now" stay: "do you currently require" and "do you require" can differ (now vs ever).
  /^(?:do|are|have|will|can|could|would|did|were|is|has|does) you\b/,
  /^(?:what|which) (?:is|are|was) (?:your|the)\b/,
  /^what's your\b/,
  /^(?:your|enter your|provide your|list your)\b/,
  /^(?:if so|if yes|yes or no|select one)\b/,
];

/**
 * Words with no meaning for matching. Polarity words (not, no, without, require, need, future, now, currently) are
 * deliberately absent.
 */
const STOPWORDS = new Set(
  'a an the of to in on at for from by with as and or is are be been being am was were do does did you your yours i me my we our us this that these those it its there here if so than then such any all each which who whom what when where how please kindly following below above e g eg ie etc'.split(
    ' ',
  ),
);

/** Spellings that mean the same thing. */
const CANON_WORDS: [RegExp, string][] = [
  [/\be-?mail\b/g, 'email'],
  [/\bu\.?\s?s\.?\s?a\.?\b|\bu\.s\.(?=\s|$)|\bunited states of america\b/g, 'united states'],
  [/\bus\b(?= (?:citizen|person|work|employer|company|based|government|national|resident))/g, 'united states'],
  [/\bu\.s\b/g, 'united states'],
  // "in the US" / "work in the U.S." (not "contact us": only after "the").
  [/\bthe us\b/g, 'the united states'],
  [/\bauthorised\b/g, 'authorized'],
  [/\bauthorisation\b/g, 'authorization'],
  [/\bsponsor(?:ed|ing)?\b/g, 'sponsorship'],
  [/\bh-?1-?b\b/g, 'h1b'],
  [/\bf-?1\b/g, 'f1'],
  [/\bj-?1\b/g, 'j1'],
  [/\bzip(?:\s?code)?\b|\bpost(?:al)?\s?code\b/g, 'postal code'],
  [/\blinked\s?in\b/g, 'linkedin'],
  [/\bgit\s?hub\b/g, 'github'],
  [/\bweb\s?site\b/g, 'website'],
  [/\bphone number\b|\btelephone\b|\bcell(?:phone)?\b|\bmobile(?: number)?\b/g, 'phone'],
  [/\bfirst name\b|\bgiven name\b|\bforename\b/g, 'first name'],
  [/\blast name\b|\bfamily name\b|\bsurname\b/g, 'last name'],
  [/\bgrad\b/g, 'graduation'],
];

/** Lowercase, unify quotes and dashes, drop required marks and the company / role name. Shared with v1. */
export function baseClean(label: string, company = '', role = ''): string {
  let s = label.toLowerCase().replace(/[✱*]/g, ' ').replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―]/g, '-').replace(/\u00a0/g, ' ');
  const c = company.trim().toLowerCase();
  if (c.length >= 2) s = s.split(c).join('{company}');
  const r = role.trim().toLowerCase();
  if (r.length >= 4) s = s.split(r).join('{role}');
  return s.replace(/\s+/g, ' ').trim();
}

const memo = new Map<string, NormalizedQuestion>();

/** The v2 normalization of a question label. Memoized per (label, company, role): it's pure. */
export function normalizeQuestion(label: string, company = '', role = ''): NormalizedQuestion {
  const key = `${company}\u0000${role}\u0000${label}`;
  const hit = memo.get(key);
  if (hit) return hit;
  let s = baseClean(label, company, role);
  s = s.replace(PAREN_BOILERPLATE, ' ');
  // Trademark marks and similar noise.
  s = s.replace(/[®™©]/g, ' ');
  for (const [re, to] of CANON_WORDS) s = s.replace(re, to);
  // Punctuation to spaces, but keep {company} / {role} placeholders and apostrophes inside words (don't -> dont).
  s = s.replace(/(\w)'(\w)/g, '$1$2').replace(/[^a-z0-9{}+ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 4; i++) {
    const before = s;
    for (const re of LEADING) s = s.replace(re, '').trim();
    if (s === before) break;
  }
  const words = s.split(' ').filter(Boolean);
  const tokens = new Set(words.filter((w) => !STOPWORDS.has(w)).map(stem));
  const out = { norm: words.join(' '), tokens };
  if (memo.size > 20_000) memo.clear();
  memo.set(key, out);
  return out;
}

/** A light stemmer: plural and -ing/-ed endings, so "sponsorships" and "requiring" meet their stems. */
export function stem(w: string): string {
  if (w.length <= 4 || w.startsWith('{')) return w;
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.endsWith('ing') && w.length > 6) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length > 5) return w.slice(0, -2);
  if (w.endsWith('es') && /(?:ss|sh|ch|x)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) return w.slice(0, -1);
  return w;
}

/** Jaccard similarity of two token sets. */
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Similarity used for wording variants: Jaccard, raised toward the containment score when one question is a
 * subset of the other (a short form "Willing to relocate?" vs "Are you willing to relocate for this role?"), but
 * never above it. Both questions need at least two content words, so one-word labels never match by similarity.
 */
export function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size < 2 || b.size < 2) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  const j = inter / (a.size + b.size - inter);
  // Containment counts one way only: the question `a` contains every word of the known wording `b` (it adds
  // words). A question missing some of `b`'s words may have dropped the one that matters ("former employee").
  return inter === b.size ? Math.max(j, 0.6 + 0.4 * j) : j;
}

/** Polarity cue words: a candidate whose cues differ from the question's is never a variant of it. */
const POLARITY = ['not', 'no', 'without', 'require', 'need', 'future', 'never', 'except'];
export function polarityOf(tokens: Set<string>): string {
  return POLARITY.filter((p) => tokens.has(p) || tokens.has(stem(p))).join(',');
}
