import { z } from 'zod';
import type { Blocker, EligibilityCheck, MatchResult } from './match';
import type { RankGroup } from './rank';

export const USER_STATUSES = ['new', 'interested', 'skipped', 'applied'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const ATS_TYPES = ['workday', 'greenhouse', 'lever', 'ashby', 'oracle', 'icims', 'smartrecruiters', 'other'] as const;
export type AtsType = (typeof ATS_TYPES)[number];

export const DESCRIPTION_METHODS = ['greenhouse_api', 'lever_api', 'ashby_api', 'workday_api', 'oracle_api', 'bamboohr_api', 'json_ld', 'readability', 'browser', 'manual'] as const;
export type DescriptionMethod = (typeof DESCRIPTION_METHODS)[number];

/** One row of the job table, as sent to the dashboard. */
export type JobRow = {
  id: number;
  company: string;
  title: string;
  locations: string[];
  terms: string[];
  category: string;
  degrees: string[];
  sponsorship: string;
  url: string;
  atsType: AtsType;
  datePosted: number;
  active: boolean;
  userStatus: UserStatus;
  notes: string;
  isNew: boolean;
  hasDescription: boolean;
  match: {
    score: number | null;
    verdict: MatchResult['verdict'];
    status: MatchResult['status'];
    stale: boolean;
    basis?: MatchResult['basis'];
  } | null;
  /**
   * The code eligibility rules, run live against your current profile on every load (free, no model).
   * Uses the description when one is saved, otherwise the listing fields only.
   */
  eligibility: {
    blockers: Blocker[];
    unknown: number;
    usedDescription: boolean;
    /** Blockers you overrode with "Mark eligible anyway" (rules only). Missing from older servers. */
    overridden?: Blocker[];
  };
  /** "Mark eligible anyway" is on for this job: your decision, never a model's. Missing from older servers. */
  eligibilityOverride?: boolean;
  /** Why the description is missing, when fetching it failed. */
  descriptionError?: string | null;
  /**
   * What the Swipe card and the board show without fetching the job: pay, the top requirements, and the stack.
   * Computed on the server from the stored description and match result (code only). Null without a description.
   * Undefined from a server older than this field.
   */
  card?: JobCard | null;
  /** The free, code-only estimate used to order unscored jobs (never shown as a score). */
  estimate?: { prefFit: boolean; skillHits: number };
  /**
   * Keyword match: the posting's dictionary terms (stack, degrees, majors) against your resume text and profile, by
   * code. A ranking signal only: it's not the fit score, and never feeds eligibility, the score or the verdict.
   * Null without a description.
   */
  keyword?: KeywordMatch | null;
  /** The Recommended tier (src/shared/rank.ts). */
  rank?: RankGroup;
};

/**
 * The stack on a card. `required` / `preferred` come from the match checklist when the job is scored, otherwise
 * from the description's Requirements / Nice-to-have sections; `mentioned` is used only when neither found any.
 * Each list is trimmed (`total` counts them all). `have` lists the shown skills your profile has.
 */
export type CardSkills = {
  required: string[];
  preferred: string[];
  mentioned: string[];
  have: string[];
  basis: 'match' | 'description';
  total: number;
  haveCount: number;
};

/**
 * pct: weighted share of the posting's terms you have (Requirements x3, Nice to have x1, elsewhere x1).
 * matched / missing: the terms, required first, trimmed for the card.
 */
export type KeywordMatch = {
  pct: number;
  matched: string[];
  missing: string[];
  required: { matched: number; total: number };
  preferred: { matched: number; total: number };
};

export type JobCard = { salary: string | null; requirements: string[]; skills: CardSkills | null };

/** Read from the stored description by code; see src/jobs/details.ts. */
export type JobDetails = { salary: string | null; requirements: string[] };

export type JobDetail = JobRow & {
  /** Every eligibility rule and how it came out, live. */
  eligibilityChecks: EligibilityCheck[];
  companyUrl: string;
  dateUpdated: number;
  description: { text: string | null; method: string | null; fetchedAt: number | null; error: string | null } | null;
  details: JobDetails;
  matchResult: (MatchResult & { stale: boolean; computedAt: number; profileVersion: number; matcherVersion: string }) | null;
};

export type PullSummary = {
  id: number;
  startedAt: number;
  finishedAt: number | null;
  added: number;
  updated: number;
  closed: number;
  malformed: number;
  notModified: boolean;
  windowDays: number | null;
  error: string | null;
};

export const JobPatch = z.object({
  userStatus: z.enum(USER_STATUSES).optional(),
  notes: z.string().max(10_000).optional(),
});
