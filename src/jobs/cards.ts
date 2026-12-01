import type { CardSkills, JobCard, KeywordMatch } from '../shared/job';
import type { MatchResult } from '../shared/match';
import { extractRequirements, extractSalary } from './details';
import { extractSkillMentions, hasSkill, skillsIn, type SkillMention } from './skills';

/**
 * The details on a Swipe card and a board row, computed on the server from the stored description and match result
 * (code only, no model, no network), so the list carries them and no card needs its own request.
 */

/** Shown per list; the rest are counted in `total`. Keeps the list payload small. */
export const CARD_LIMITS = { required: 5, preferred: 4, mentioned: 5, requirements: 3, requirementChars: 110 };

/** Requirement lines the eligibility checks already cover; shown only when nothing else is left. */
const BOILERPLATE = /\b(pursuing|enrolled|enrollment|degree|graduat|gpa|grade point|accredited|authori[sz]ed to work|sponsorship|citizen|clearance|years? of age|18\b|currently a student)/i;

type DescriptionPart = { salary: string | null; requirements: string[]; mentions: SkillMention[] };

/**
 * The description-derived part depends only on the text, so it's kept per job and reused while the text is the same
 * (the board reloads the list every time a score lands). A plain in-memory map; nothing runs on a timer.
 */
const cache = new Map<number, { key: string; part: DescriptionPart }>();
const CACHE_MAX = 5000;

function describePart(jobId: number, text: string, version: string): DescriptionPart {
  const key = `${version}|${text.length}|${text.slice(0, 64)}`;
  const hit = cache.get(jobId);
  if (hit && hit.key === key) return hit.part;
  const reqs = extractRequirements(text, 10).map((r) => (r.length > CARD_LIMITS.requirementChars ? `${r.slice(0, CARD_LIMITS.requirementChars - 1).trimEnd()}…` : r));
  const ordered = [...reqs.filter((r) => !BOILERPLATE.test(r)), ...reqs.filter((r) => BOILERPLATE.test(r))];
  const part = { salary: extractSalary(text), requirements: ordered.slice(0, CARD_LIMITS.requirements), mentions: extractSkillMentions(text) };
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(jobId, { key, part });
  return part;
}

/** Chips from the match checklist: dictionary skills inside each "skill" requirement, or the item itself when short. */
function fromChecklist(skills: MatchResult['skills']): { required: string[]; preferred: string[] } {
  const pick = (list: MatchResult['skills']['required']) =>
    list.flatMap((s) => {
      const named = skillsIn(s.skill);
      return named.length ? named : s.skill.length <= 28 ? [s.skill.trim()] : [];
    });
  return { required: pick(skills.required), preferred: pick(skills.preferred) };
}

const dedupe = (xs: string[]) => {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = x.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

/**
 * Build one card. `fetchedAt` versions the cache (a refetched description replaces it). `profileSkills` comes from
 * profileSkillSet(); a chip is "have" when your profile names it (or an alias of it).
 */
export function buildCard(input: {
  jobId: number;
  text: string | null;
  fetchedAt: number | null;
  match: MatchResult | null;
  profileSkills: Set<string>;
}): { card: JobCard | null; skillHits: number } {
  const { text, match, profileSkills } = input;
  if (!text) return { card: null, skillHits: 0 };
  const part = describePart(input.jobId, text, String(input.fetchedAt ?? 0));
  const stack = part.mentions.filter((m) => m.group !== 'education');
  const descReq = stack.filter((m) => m.kind === 'required').map((m) => m.name);
  const descPref = stack.filter((m) => m.kind === 'preferred').map((m) => m.name);
  const scored = match?.status === 'scored' && match.verdict !== 'ineligible';
  const fromMatch = scored ? fromChecklist(match.skills) : { required: [], preferred: [] };
  const basis: CardSkills['basis'] = fromMatch.required.length + fromMatch.preferred.length ? 'match' : 'description';
  // The checklist first (what the score rests on), then what the description's sections add.
  const required = dedupe([...fromMatch.required, ...descReq]);
  const reqKeys = new Set(required.map((r) => r.toLowerCase()));
  const preferred = dedupe([...fromMatch.preferred, ...descPref]).filter((p) => !reqKeys.has(p.toLowerCase()));
  const mentioned = required.length + preferred.length ? [] : stack.map((m) => m.name);
  const all = [...required, ...preferred, ...mentioned];
  const skillHits = new Set(stack.map((m) => m.name).filter((n) => hasSkill(profileSkills, n))).size;
  // The stack chips go with the AI score; a job without one shows its keyword match instead (keeps the list small).
  if (!all.length || !scored) return { card: { salary: part.salary, requirements: part.requirements, skills: null }, skillHits };
  // Posting order (checklist first); the rest are counted in `total`.
  const shown = { required: required.slice(0, CARD_LIMITS.required), preferred: preferred.slice(0, CARD_LIMITS.preferred), mentioned: mentioned.slice(0, CARD_LIMITS.mentioned) };
  const shownAll = [...shown.required, ...shown.preferred, ...shown.mentioned];
  return {
    card: {
      salary: part.salary,
      requirements: part.requirements,
      skills: {
        ...shown,
        have: shownAll.filter((n) => hasSkill(profileSkills, n)),
        basis,
        total: all.length,
        haveCount: all.filter((n) => hasSkill(profileSkills, n)).length,
      },
    },
    skillHits,
  };
}

/** Keyword match weights: a term under Requirements counts three times one under Nice to have or elsewhere. */
export const KEYWORD_WEIGHTS = { required: 3, preferred: 1, mentioned: 1 } as const;
const KEYWORD_SHOWN = 6;
/** Degree levels: "BS or MS" is met by either, so with one of them the others aren't counted as missing. */
const DEGREE_LEVELS = new Set(["bachelor's", "master's", 'phd']);

/** Keyword matches by job, recomputed only when the description or your keyword set changes. */
const keywordCache = new Map<number, { key: string; match: KeywordMatch | null }>();
export const keywordCacheStats = { hits: 0, misses: 0 };

/**
 * Keyword match (code only): how many of the posting's dictionary terms (stack, degrees, majors) your resume and
 * profile have, weighted by section. A ranking signal; it never touches the fit score, verdict or eligibility.
 */
export function keywordMatch(input: { jobId: number; text: string | null; fetchedAt: number | null; profile: { set: Set<string>; key: string } }): KeywordMatch | null {
  const { text, profile } = input;
  if (!text) return null;
  const key = `${input.fetchedAt ?? 0}|${text.length}|${text.slice(0, 64)}|${profile.key}`;
  const hit = keywordCache.get(input.jobId);
  if (hit && hit.key === key) {
    keywordCacheStats.hits++;
    return hit.match;
  }
  keywordCacheStats.misses++;
  const has = (n: string) => hasSkill(profile.set, n);
  const all0 = describePart(input.jobId, text, String(input.fetchedAt ?? 0)).mentions;
  const haveDegree = all0.some((m) => DEGREE_LEVELS.has(m.name.toLowerCase()) && has(m.name));
  const mentions = haveDegree ? all0.filter((m) => !DEGREE_LEVELS.has(m.name.toLowerCase()) || has(m.name)) : all0;
  let match: KeywordMatch | null = null;
  if (mentions.length) {
    const order = { required: 0, preferred: 1, mentioned: 2 };
    const sorted = [...mentions].sort((a, b) => order[a.kind] - order[b.kind]);
    let got = 0;
    let all = 0;
    for (const m of mentions) {
      all += KEYWORD_WEIGHTS[m.kind];
      if (has(m.name)) got += KEYWORD_WEIGHTS[m.kind];
    }
    const count = (kind: 'required' | 'preferred') => {
      const of = mentions.filter((m) => m.kind === kind);
      return { matched: of.filter((m) => has(m.name)).length, total: of.length };
    };
    match = {
      pct: Math.round((100 * got) / all),
      matched: sorted.filter((m) => has(m.name)).map((m) => m.name).slice(0, KEYWORD_SHOWN),
      missing: sorted.filter((m) => !has(m.name)).map((m) => m.name).slice(0, KEYWORD_SHOWN),
      required: count('required'),
      preferred: count('preferred'),
    };
  }
  if (keywordCache.size >= CACHE_MAX) keywordCache.delete(keywordCache.keys().next().value!);
  keywordCache.set(input.jobId, { key, match });
  return match;
}

/** Free estimate for a job with no description: your skills named in its title. */
export function titleSkillHits(title: string, profileSkills: Set<string>): number {
  return skillsIn(title).filter((n) => hasSkill(profileSkills, n)).length;
}
