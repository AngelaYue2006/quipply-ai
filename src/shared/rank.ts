import type { JobRow } from './job';
import { VERDICT_THRESHOLDS } from './match';
import type { Profile } from './profile';

/**
 * The Recommended order (docs/recommended-jobs.md §1): code only. The model's only part is the fit checklist the score
 * is computed from; the estimate for unscored jobs is never shown as a score and never decides eligibility.
 *
 * Tiers, top to bottom (a job is in the first one it fits):
 * 1. strong: eligible, score >= 80      5. unscored: eligible, no score, not matching your preferences
 * 2. good: eligible, 65-79              6. weak: eligible, score < 50
 * 3. likely: eligible, no score, prefs  7. overridden: a rule blocks it and you marked it eligible anyway
 * 4. stretch: eligible, 50-64           8. ineligible: a rule blocks it
 * An out-of-date score still counts (the board marks it "rescore").
 */
export const RANK_GROUPS = ['strong', 'good', 'likely', 'stretch', 'unscored', 'weak', 'overridden', 'ineligible'] as const;
export type RankGroup = (typeof RANK_GROUPS)[number];

export const RANK_LABEL: Record<RankGroup, string> = {
  strong: 'Strong match',
  good: 'Good match',
  likely: 'Likely fit, not scored',
  stretch: 'Stretch',
  unscored: 'Not scored',
  weak: 'Weak match',
  overridden: 'Eligible by your override',
  ineligible: 'Ineligible',
};

/** Short tier badge text for cards. */
export const RANK_BADGE: Record<RankGroup, string> = {
  strong: 'Strong',
  good: 'Good',
  likely: 'Likely fit',
  stretch: 'Stretch',
  unscored: 'Not scored',
  weak: 'Weak',
  overridden: 'Override',
  ineligible: 'Ineligible',
};

type Rankable = Pick<JobRow, 'match' | 'eligibility' | 'eligibilityOverride' | 'estimate' | 'keyword' | 'datePosted' | 'id'>;

/** The job's score when it counts for ranking: scored (stale or not), with a number. */
export function rankScore(j: Pick<JobRow, 'match'>): number | null {
  const m = j.match;
  return m && m.status === 'scored' && m.verdict !== 'ineligible' && m.score !== null ? m.score : null;
}

/** The job's tier. Thresholds are SCORE_CONFIG.verdicts (VERDICT_THRESHOLDS), so the board and match panel agree. */
export function rankGroup(j: Rankable): RankGroup {
  const t = VERDICT_THRESHOLDS;
  if (j.eligibility.blockers.length) return 'ineligible';
  if (j.eligibilityOverride && (j.eligibility.overridden?.length ?? 0) > 0) return 'overridden';
  const s = rankScore(j);
  if (s === null) return j.estimate?.prefFit ? 'likely' : 'unscored';
  if (s >= t.strong) return 'strong';
  if (s >= t.good) return 'good';
  if (s >= t.stretch) return 'stretch';
  return 'weak';
}

/**
 * Recommended order: tier, then the AI score, then (for jobs without one) the keyword match, then your skills it
 * names, fewer unknown checks, newest. The keyword match only orders jobs inside a tier; tiers come from the AI score.
 */
export function compareRecommended(a: Rankable, b: Rankable): number {
  return (
    RANK_GROUPS.indexOf(rankGroup(a)) - RANK_GROUPS.indexOf(rankGroup(b)) ||
    (rankScore(b) ?? -1) - (rankScore(a) ?? -1) ||
    (b.keyword?.pct ?? -1) - (a.keyword?.pct ?? -1) ||
    (b.estimate?.skillHits ?? 0) - (a.estimate?.skillHits ?? 0) ||
    a.eligibility.unknown - b.eligibility.unknown ||
    b.datePosted - a.datePosted ||
    a.id - b.id
  );
}

/** Why a job sits where it does, for a tooltip: "Strong match (84) · eligible · Summer 2027, Remote". */
export function rankWhy(j: Rankable & Pick<JobRow, 'terms' | 'locations'>): string {
  const g = rankGroup(j);
  const s = rankScore(j);
  const parts = [s !== null && g !== 'ineligible' ? `${RANK_LABEL[g]} (${s}${j.match?.stale ? ', rescore' : ''})` : RANK_LABEL[g]];
  if (g === 'ineligible') parts.push(j.eligibility.blockers.map((b) => b.detail).join('; '));
  else if (g === 'overridden') parts.push(`you overrode: ${(j.eligibility.overridden ?? []).map((b) => b.detail).join('; ')}`);
  else parts.push('eligible');
  if (s === null && j.keyword) parts.push(`keyword match ${j.keyword.pct}%`);
  if (s === null && j.estimate) parts.push(j.estimate.prefFit ? 'matches your preferences' : 'outside your preferences');
  const where = [j.terms.join(', '), j.locations.slice(0, 2).join(', ')].filter(Boolean).join(', ');
  if (where) parts.push(where);
  return parts.join(' · ');
}

/** Your preferences (role, term, location or remote): the same test as the board's "Use my profile preferences". */
export function prefFit(j: { category: string; terms: string[]; locations: string[] }, profile: Profile): boolean {
  const pr = profile.preferences;
  if (pr.targetRoles.length && !pr.targetRoles.includes(j.category)) return false;
  const terms = pr.terms.map((t) => t.toLowerCase());
  if (terms.length && !j.terms.some((t) => terms.includes(t.toLowerCase()) || t === 'N/A')) return false;
  const locs = pr.locations.map((l) => l.toLowerCase());
  if (locs.length || pr.remoteOk) {
    const l = j.locations.join(' | ').toLowerCase();
    if (!(locs.some((p) => l.includes(p)) || (pr.remoteOk && l.includes('remote')))) return false;
  }
  return true;
}

/** An eligible (or overridden), open, undecided-or-interested job whose score is missing or out of date. */
export function needsScore(j: Pick<JobRow, 'active' | 'userStatus' | 'match' | 'eligibility' | 'descriptionError' | 'hasDescription'>): boolean {
  if (!j.active || j.userStatus === 'skipped' || j.userStatus === 'applied') return false;
  if (j.eligibility.blockers.length) return false;
  if (!j.hasDescription && j.descriptionError) return false; // couldn't fetch; "Score eligible" skips it
  // A stored "ineligible" result on a job that's eligible now (you overrode it, or your profile changed) needs a score.
  return !(j.match?.status === 'scored' && !j.match.stale && j.match.verdict !== 'ineligible');
}
