import type { JobRow } from '../../../../src/shared/job';
import type { Profile } from '../../../../src/shared/profile';
import { matchesEligibility } from '../../../../src/shared/swipe';
import { prefFit } from '../../../../src/shared/rank';

export type Filters = {
  q: string;
  category: string;
  term: string;
  location: string;
  remote: boolean;
  ats: string;
  postedDays: number;
  degree: string;
  status: string;
  minScore: number | ''; 
  prefs: boolean;
  /** Hide jobs a code eligibility rule blocks for your current profile (jobs you overrode stay). */
  hideIneligible: boolean;
  /** '' all; eligible: no blocker (overridden ones count); overridden: marked eligible anyway; ineligible: blocked. */
  eligibility: '' | 'eligible' | 'overridden' | 'ineligible';
};
/**
 * Temporary (2026-11-29): the board opens on Greenhouse and Lever only, the platforms auto-apply can read today.
 * "Show all platforms" (or the platform filter) lifts it. Set this to '' to make "all platforms" the default again.
 */
export const DEFAULT_ATS = 'gh_lever';
export const NO_FILTERS: Filters = { q: '', category: '', term: '', location: '', remote: false, ats: DEFAULT_ATS, postedDays: 0, degree: '', status: 'not_skipped', minScore: '', prefs: false, hideIneligible: false, eligibility: '' };
const SUPPORTED_ATS = ['greenhouse', 'lever', 'ashby', 'workday'];
const ATS_GROUPS: Record<string, string[]> = { supported: SUPPORTED_ATS, gh_lever: ['greenhouse', 'lever'] };

export function matchesEligibilityFilter(j: JobRow, e: Filters['eligibility']): boolean {
  if (e === 'ineligible') return j.eligibility.blockers.length > 0;
  if (e === 'eligible') return j.eligibility.blockers.length === 0;
  if (e === 'overridden') return matchesEligibility(j, 'overridden');
  return true;
}

export function applyFilters(jobs: JobRow[], f: Filters, profile: Profile | undefined): JobRow[] {
  const q = f.q.trim().toLowerCase();
  const loc = f.location.trim().toLowerCase();
  const cutoff = f.postedDays ? Date.now() / 1000 - f.postedDays * 86400 : 0;
  const excluded = profile?.preferences.companyExclusions.map((c) => c.toLowerCase()) ?? [];
  return jobs.filter((j) => {
    if (q && !`${j.company} ${j.title}`.toLowerCase().includes(q)) return false;
    if (f.category && j.category !== f.category) return false;
    if (f.term && !j.terms.includes(f.term)) return false;
    if (loc || f.remote) {
      const l = j.locations.join(' | ').toLowerCase();
      if (!((loc && l.includes(loc)) || (f.remote && l.includes('remote')))) return false;
    }
    const group = ATS_GROUPS[f.ats];
    if (group ? !group.includes(j.atsType) : f.ats && j.atsType !== f.ats) return false;
    if (cutoff && j.datePosted < cutoff) return false;
    if (f.degree && !j.degrees.includes(f.degree)) return false;
    if (f.status === 'not_skipped' ? j.userStatus === 'skipped' : f.status && j.userStatus !== f.status) return false;
    if (f.hideIneligible && j.eligibility.blockers.length > 0) return false;
    if (f.eligibility && !matchesEligibilityFilter(j, f.eligibility)) return false;
    if (f.minScore !== '' &&(j.match?.status !== 'scored' || j.match.score === null || j.match.score < f.minScore)) return false;
    if (f.prefs && profile) {
      // The same preference test the Recommended order uses (src/shared/rank.ts), plus your company exclusions.
      if (!prefFit(j, profile)) return false;
      if (excluded.includes(j.company.toLowerCase())) return false;
    }
    return true;
  });
}

