import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import type { Db } from '../db/client';
import { jobDescriptions, jobMatches, jobs, resumes } from '../db/schema';
import type { AtsType, JobDetail, JobRow, KeywordMatch, UserStatus } from '../shared/job';
import type { Profile } from '../shared/profile';
import { getProfile } from '../profile/service';
import { checkEligibility, type Eligibility } from '../match/eligibility';
import { ACTIVE_MATCHER_VERSION } from '../match/matcher';
import { isStale, overrideRules } from '../match/service';
import { latestContentPullId } from './pull';
import { extractDetails } from './details';
import { buildCard, keywordMatch, titleSkillHits } from './cards';
import { keywordProfile, profileSkillSet } from './skills';
import { prefFit, rankGroup } from '../shared/rank';

type JobSelect = typeof jobs.$inferSelect;

/** With the AI score's stack chips on the card, the keyword match only needs its numbers (keeps the list small). */
function compactKeyword(k: KeywordMatch | null, hasStack: boolean): KeywordMatch | null {
  return k && hasStack ? { ...k, matched: [], missing: [] } : k;
}

/** The default resume's text (extracted when it was uploaded), for the keyword match. Empty without one. */
function defaultResumeText(db: Db): string {
  return db.select({ t: resumes.extractedText }).from(resumes).where(eq(resumes.isDefault, true)).get()?.t ?? '';
}

/**
 * Run the code eligibility rules for one job against the current profile. No model, no network. Blockers you
 * overrode on this job ("Mark eligible anyway") come back in `overridden`, not `blockers`.
 */
export function liveEligibility(j: JobSelect, profile: Profile, description: string | null): Eligibility {
  return checkEligibility({ profile, profileVersion: 0, job: j, description, override: overrideRules(j) });
}

function toRow(
  j: JobSelect,
  extra: {
    newPullId: number | null;
    hasDescription: boolean;
    match: typeof jobMatches.$inferSelect | null;
    profileVersion: number;
    elig: Eligibility;
    profile: Profile;
    profileSkills: Set<string>;
    keywords: { set: Set<string>; key: string };
    description: { text: string | null; fetchedAt: number | null; error: string | null } | null;
  },
): JobRow {
  const d = extra.description;
  const { card, skillHits } = buildCard({ jobId: j.id, text: d?.text ?? null, fetchedAt: d?.fetchedAt ?? null, match: extra.match?.result ?? null, profileSkills: extra.profileSkills });
  const row: JobRow = {
    id: j.id,
    company: j.company,
    title: j.title,
    locations: j.locations,
    terms: j.terms,
    category: j.category,
    degrees: j.degrees,
    sponsorship: j.sponsorship,
    url: j.url,
    atsType: j.atsType as AtsType,
    datePosted: j.datePosted,
    active: j.active,
    userStatus: j.userStatus as UserStatus,
    notes: j.notes,
    isNew: extra.newPullId !== null && j.firstSeenPullId === extra.newPullId,
    hasDescription: extra.hasDescription,
    match: extra.match
      ? {
          score: extra.match.result.score,
          verdict: extra.match.result.verdict,
          status: extra.match.status,
          stale: isStale(extra.match, extra.profileVersion, ACTIVE_MATCHER_VERSION),
          basis: extra.match.result.basis,
        }
      : null,
    eligibility: {
      blockers: extra.elig.blockers,
      unknown: extra.elig.checks.filter((c) => c.status === 'unknown').length,
      usedDescription: extra.hasDescription,
      ...(extra.elig.overridden.length ? { overridden: extra.elig.overridden } : {}),
    },
    eligibilityOverride: j.eligibilityOverride,
    ...(!d?.text && d?.error ? { descriptionError: d.error } : {}),
    card,
    keyword: compactKeyword(keywordMatch({ jobId: j.id, text: d?.text ?? null, fetchedAt: d?.fetchedAt ?? null, profile: extra.keywords }), Boolean(card?.skills)),
    estimate: { prefFit: prefFit(j, extra.profile), skillHits: d?.text ? skillHits : titleSkillHits(j.title, extra.profileSkills) },
  };
  row.rank = rankGroup(row);
  return row;
}

/** All jobs for the board, newest first. Closed jobs are included only when asked for. */
export function listJobs(db: Db, opts: { includeClosed?: boolean } = {}): JobRow[] {
  const newPullId = latestContentPullId(db);
  const { data: profile, version: profileVersion } = getProfile(db);
  const profileSkills = profileSkillSet(profile);
  const keywords = keywordProfile(profile, defaultResumeText(db));
  const rows = db
    .select({
      job: jobs,
      description: jobDescriptions.text,
      fetchedAt: jobDescriptions.fetchedAt,
      descriptionError: jobDescriptions.error,
      match: jobMatches,
    })
    .from(jobs)
    .leftJoin(jobDescriptions, eq(jobDescriptions.jobId, jobs.id))
    .leftJoin(jobMatches, eq(jobMatches.jobId, jobs.id))
    .where(opts.includeClosed ? undefined : eq(jobs.active, true))
    .orderBy(desc(jobs.datePosted))
    .all();
  return rows.map((r) =>
    toRow(r.job, {
      newPullId,
      hasDescription: Boolean(r.description),
      match: r.match,
      profileVersion,
      elig: liveEligibility(r.job, profile, r.description ?? null),
      profile,
      profileSkills,
      keywords,
      description: r.description !== null || r.descriptionError !== null ? { text: r.description, fetchedAt: r.fetchedAt, error: r.descriptionError } : null,
    }),
  );
}

export function getJobDetail(db: Db, id: number): JobDetail | null {
  const j = db.select().from(jobs).where(eq(jobs.id, id)).get();
  if (!j) return null;
  const d = db.select().from(jobDescriptions).where(eq(jobDescriptions.jobId, id)).get() ?? null;
  const m = db.select().from(jobMatches).where(eq(jobMatches.jobId, id)).get() ?? null;
  const { data: profile, version: profileVersion } = getProfile(db);
  const elig = liveEligibility(j, profile, d?.text ?? null);
  const row = toRow(j, { newPullId: latestContentPullId(db), hasDescription: Boolean(d?.text), match: m, profileVersion, elig, profile, profileSkills: profileSkillSet(profile), keywords: keywordProfile(profile, defaultResumeText(db)), description: d });
  return {
    ...row,
    eligibilityChecks: elig.checks,
    companyUrl: j.companyUrl,
    dateUpdated: j.dateUpdated,
    description: d ? { text: d.text, method: d.method, fetchedAt: d.fetchedAt, error: d.error } : null,
    details: extractDetails(d?.text ?? null),
    matchResult: m
      ? {
          ...m.result,
          stale: isStale(m, profileVersion, ACTIVE_MATCHER_VERSION),
          computedAt: m.computedAt,
          profileVersion: m.profileVersion,
          matcherVersion: m.matcherVersion,
        }
      : null,
  };
}

/**
 * Update a job. `found` is false when there's no such job; `statusChanged` is true only when its status really
 * changed (re-sending the same status is a no-op, so the queue adds nothing).
 */
export function patchJob(db: Db, id: number, patch: { userStatus?: UserStatus; notes?: string }): { found: boolean; statusChanged: boolean } {
  const before = db.select({ s: jobs.userStatus }).from(jobs).where(eq(jobs.id, id)).get();
  if (!before) return { found: false, statusChanged: false };
  db.update(jobs).set(patch).where(eq(jobs.id, id)).run();
  return { found: true, statusChanged: patch.userStatus !== undefined && patch.userStatus !== before.s };
}

/**
 * "Mark eligible anyway" on or off: your decision, stored per job. On records the blocker rules blocking it now (with
 * the saved description, if any); a different blocker appearing later isn't covered. No model or rule ever calls this.
 * Returns false when there's no such job.
 */
export function setEligibilityOverride(db: Db, id: number, on: boolean): boolean {
  const j = db.select().from(jobs).where(eq(jobs.id, id)).get();
  if (!j) return false;
  if (!on) {
    db.update(jobs).set({ eligibilityOverride: false, eligibilityOverrideAt: null, eligibilityOverrideRules: [] }).where(eq(jobs.id, id)).run();
    return true;
  }
  const { data: profile } = getProfile(db);
  const text = db.select({ t: jobDescriptions.text }).from(jobDescriptions).where(eq(jobDescriptions.jobId, id)).get()?.t ?? null;
  // The rules blocking it before any override, plus any already covered, so pressing it again keeps them.
  const raw = checkEligibility({ profile, profileVersion: 0, job: j, description: text });
  const rules = [...new Set([...raw.blockers.map((b) => b.rule), ...(j.eligibilityOverride ? j.eligibilityOverrideRules : [])])];
  db.update(jobs).set({ eligibilityOverride: true, eligibilityOverrideAt: Date.now(), eligibilityOverrideRules: rules }).where(eq(jobs.id, id)).run();
  return true;
}

/** Set many jobs' status. Returns the ids whose status really changed (the others already had it). */
export function bulkSetStatus(db: Db, ids: number[], userStatus: UserStatus): number[] {
  if (ids.length === 0) return [];
  const changed = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(inArray(jobs.id, ids), ne(jobs.userStatus, userStatus)))
    .all()
    .map((r) => r.id);
  if (changed.length) db.update(jobs).set({ userStatus }).where(inArray(jobs.id, changed)).run();
  return changed;
}
