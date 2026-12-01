import type { Profile } from '../shared/profile';
import { BULLET, PREFERRED, REQ_HEADING, isHeading } from './details';
import { SKILLS, type SkillEntry, type SkillGroup } from './skills-dictionary';

/**
 * The tech and skills a posting asks for, read by code from its text with the curated dictionary in
 * skills-dictionary.ts. No model, no network. Matching is whole-word only: the text is split into tokens once
 * ("c++", "c#", ".net" and "node" stay whole), and dictionary spellings of one to four tokens are looked up in a map,
 * so it's linear in the text length and can't backtrack.
 */

export type SkillKind = 'required' | 'preferred' | 'mentioned';
export type SkillMention = { name: string; kind: SkillKind; group: SkillGroup };

const TOKEN = /\.net\b|[A-Za-z0-9][A-Za-z0-9+#]*/gi;
/** What may sit between the tokens of a multi-word spelling: a space, ".", "-" or "/", never a line break. */
const JOINER = /^[ \t.\-/]{1,3}$/;
const MAX_WORDS = 4;

type Tok = { t: string; lower: string; start: number; end: number };
type Target = { entry: SkillEntry; needsContext: boolean };

function tokenize(text: string): Tok[] {
  const out: Tok[] = [];
  for (const m of text.matchAll(TOKEN)) out.push({ t: m[0], lower: m[0].toLowerCase(), start: m.index!, end: m.index! + m[0].length });
  return out;
}

// Lookup tables, built once: lower-cased spellings (any case), and exact spellings that need a skills context.
const ANY_CASE = new Map<string, Target>();
const EXACT = new Map<string, Target>();
const BY_NAME = new Map<string, SkillEntry>();
for (const entry of SKILLS) {
  BY_NAME.set(entry.name.toLowerCase(), entry);
  const ctx = entry.ctx ?? [];
  const spellings = [...(ctx.includes(entry.name) ? [] : [entry.name]), ...(entry.aliases ?? [])];
  for (const s of spellings) {
    const key = tokenize(s).map((k) => k.lower).join(' ');
    if (key && !ANY_CASE.has(key)) ANY_CASE.set(key, { entry, needsContext: false });
  }
  for (const s of ctx) {
    const key = tokenize(s).map((k) => k.t).join(' ');
    if (key && !EXACT.has(key)) EXACT.set(key, { entry, needsContext: true });
  }
}

const CONTEXT = /\b(degree|major|programming|languages?|experience (?:with|in|using)|proficien\w*|knowledge of|familiar\w*|fluen\w*|skills? (?:in|with)|coding|code in|written in|such as|e\.g\.|including|frameworks?|stack|tools?|libraries)\b/i;

type Hit = { entry: SkillEntry; start: number; needsContext: boolean };

/** Every dictionary hit in the text, in order. `lenient`: context-only spellings match in any case, with no context. */
function findHits(text: string, lenient = false): Hit[] {
  const toks = tokenize(text);
  const hits: Hit[] = [];
  for (let i = 0; i < toks.length; ) {
    let matched = 0;
    for (let n = Math.min(MAX_WORDS, toks.length - i); n >= 1 && !matched; n--) {
      let joined = true;
      for (let k = i + 1; k < i + n && joined; k++) joined = JOINER.test(text.slice(toks[k - 1]!.end, toks[k]!.start));
      if (!joined) continue;
      const span = toks.slice(i, i + n);
      const exact = EXACT.get(span.map((k) => k.t).join(' '));
      const any = ANY_CASE.get(span.map((k) => k.lower).join(' '));
      const lenientExact = lenient ? [...EXACT.entries()].find(([k]) => k.toLowerCase() === span.map((s) => s.lower).join(' '))?.[1] : undefined;
      const target = any ?? exact ?? lenientExact;
      if (!target) continue;
      hits.push({ entry: target.entry, start: span[0]!.start, needsContext: target.needsContext && !lenient && !any });
      matched = n;
    }
    i += matched || 1;
  }
  return hits;
}

/** Hits on one line, keeping context-only words only where the line reads like a skills list. */
function lineHits(line: string): SkillEntry[] {
  const hits = findHits(line);
  const plain = hits.some((h) => !h.needsContext);
  const context = plain || CONTEXT.test(line);
  return hits.filter((h) => !h.needsContext || context).map((h) => h.entry);
}

const OTHER_HEADING = /(responsibilit|what you['’]ll do|what you will do|the role|about (the|this|us)|who we are|benefits|perks|compensation|salary|pay range|our team|the team|overview|day to day|day-to-day|equal opportunity|why join)/i;
/** A heading for the nice-to-haves on its own ("Nice to have", "Bonus points", "Preferred"). */
const PREFERRED_HEADING = /^(preferred|nice[- ]to[- ]haves?|bonus|bonus points|pluses|extra credit)\b|nice[- ]to[- ]have|preferred (qualifications|skills|experience|requirements)/i;
const INLINE_PREFERRED = /\b(preferred|nice[- ]to[- ]have|bonus|a plus|is a plus|desired|desirable|ideally)\b/i;

/**
 * The skills in a posting, with required / preferred from the section they sit in ("Requirements", "Nice to have")
 * or an inline "preferred" / "a plus"; anything else is "mentioned". Each skill once, at its strongest kind, in order
 * of first appearance.
 */
export function extractSkillMentions(text: string): SkillMention[] {
  const found = new Map<string, SkillKind>();
  const groups = new Map<string, SkillGroup>();
  const rank: Record<SkillKind, number> = { required: 0, preferred: 1, mentioned: 2 };
  let section: SkillKind = 'mentioned';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (isHeading(line) && !BULLET.test(line)) {
      if (PREFERRED_HEADING.test(line)) section = 'preferred';
      else if (REQ_HEADING.test(line)) section = PREFERRED.test(line) ? 'preferred' : 'required';
      else if (OTHER_HEADING.test(line)) section = 'mentioned';
    }
    const kind: SkillKind = section === 'required' && INLINE_PREFERRED.test(line) ? 'preferred' : section;
    for (const e of lineHits(line)) {
      const prev = found.get(e.name);
      if (prev === undefined || rank[kind] < rank[prev]) found.set(e.name, kind);
      groups.set(e.name, e.group);
    }
  }
  return [...found].map(([name, kind]) => ({ name, kind, group: groups.get(name)! }));
}

/** Dictionary skills named in a short text (a checklist item, a title), any context. */
export function skillsIn(text: string): string[] {
  return [...new Set(lineHits(text).map((e) => e.name))];
}

/** The canonical (dictionary) name for a skill as you wrote it in your profile, lower-cased. */
export function canonicalSkill(name: string): string {
  const hits = findHits(name, true);
  return (hits[0]?.entry.name ?? name.trim()).toLowerCase();
}

/**
 * Every skill in your profile, canonicalized: the Skills section, and the skills on each experience and project.
 * Code only, nothing is sent anywhere.
 */
export function profileSkillSet(profile: Profile): Set<string> {
  const names = [
    ...Object.values(profile.skills).flatMap((list) => list.map((s) => s.name)),
    ...profile.experience.flatMap((e) => e.skills ?? []),
    ...profile.projects.flatMap((p) => p.skills ?? []),
  ];
  const out = new Set<string>();
  for (const n of names) {
    if (!n.trim()) continue;
    out.add(n.trim().toLowerCase());
    out.add(canonicalSkill(n));
  }
  return out;
}

/**
 * What the keyword match compares a posting with: your profile skills (as above), your degrees and majors, and every
 * dictionary term in your resume's text (the default resume's extracted text, stored when you uploaded it). Code only.
 * `key` changes whenever the set does, so cached matches are recomputed.
 */
export function keywordProfile(profile: Profile, resumeText: string): { set: Set<string>; key: string } {
  const set = profileSkillSet(profile);
  for (const ed of profile.education) {
    if (ed.degreeType) set.add(canonicalSkill(ed.degreeType));
    for (const m of ed.majors) if (m.trim()) set.add(canonicalSkill(m));
  }
  if (resumeText.trim()) for (const m of extractSkillMentions(resumeText)) set.add(m.name.toLowerCase());
  return { set, key: [...set].sort().join('|') };
}

/** Does the skill set have this chip? Matches the dictionary name, or any alias of it. */
export function hasSkill(set: Set<string>, name: string): boolean {
  const key = name.toLowerCase();
  if (set.has(key)) return true;
  const entry = BY_NAME.get(key);
  return Boolean(entry?.aliases?.some((a) => set.has(a.toLowerCase())));
}
