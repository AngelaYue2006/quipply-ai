import { inArray } from 'drizzle-orm';
import type { Db } from '../db/client';
import { applicationForms, jobs } from '../db/schema';
import type { ProfileCoverage } from '../shared/apply';
import type { Profile } from '../shared/profile';
import { getProfile } from '../profile/service';
import { CATALOG_BY_ID, derivedCountry } from './catalog';
import { currentPlan } from './service';

/**
 * "What your profile can answer" (brief 05, decision 9): for each EMPTY profile field, how many distinct questions
 * (and jobs) on your board it would answer, from the stored plans of active, not skipped or applied jobs. Code only,
 * local, no network.
 */

const PATH_LABELS: Record<string, string> = {
  'identity.firstName': 'Identity › first name',
  'identity.lastName': 'Identity › last name',
  'contact.city': 'Contact › city',
  'contact.state': 'Contact › state',
  'links.other': 'Links › other links',
  education: 'Education',
  experience: 'Experience',
  'workAuth.authorizedUS': 'Work authorization › authorized in the US',
  'workAuth.sponsorshipNow': 'Work authorization › sponsorship now',
  'workAuth.sponsorshipFuture': 'Work authorization › sponsorship in the future',
  'workAuth.citizenship': 'Work authorization › citizenship',
  'workAuth.clearance': 'Work authorization › clearance',
  'standardAnswers.internshipStart': 'Standard answers › internship start',
  'standardAnswers.internshipEnd': 'Standard answers › internship end',
  'standardAnswers.sexualOrientation': 'Standard answers › sexual orientation',
  'standardAnswers.transgender': 'Standard answers › transgender',
};

/** Whether a profile path has no value (country counts as filled when it can be derived). */
export function isEmptyPath(p: Profile, path: string): boolean {
  if (path === 'contact.country') return derivedCountry(p) === null;
  if (path === 'links.other') return !p.links.other.some((o) => o.url.trim());
  const [section, key] = path.split('.') as [keyof Profile, string | undefined];
  const sec = p[section] as unknown;
  if (key === undefined) return Array.isArray(sec) ? sec.length === 0 : !sec;
  const v = (sec as Record<string, unknown>)[key];
  return typeof v === 'string' ? v.trim() === '' : v === undefined || v === null;
}

export function profileCoverage(db: Db): ProfileCoverage {
  const { data: profile } = getProfile(db);
  const ids = db
    .select({ jobId: applicationForms.jobId })
    .from(applicationForms)
    .all()
    .map((r) => r.jobId);
  const live = ids.length
    ? db
        .select({ id: jobs.id, active: jobs.active, userStatus: jobs.userStatus })
        .from(jobs)
        .where(inArray(jobs.id, ids))
        .all()
        .filter((j) => j.active && j.userStatus !== 'skipped' && j.userStatus !== 'applied')
    : [];
  const byPath = new Map<string, { label: string; questions: number; jobs: Set<number>; examples: string[] }>();
  let answered = 0;
  let total = 0;
  for (const j of live) {
    const cur = currentPlan(db, j.id);
    if (!cur) continue;
    for (const f of cur.plan.fields) {
      if (f.status === 'auto' || f.attestation) continue;
      total++;
      if (f.status === 'answered') {
        answered++;
        continue;
      }
      const entry = f.canonicalId ? CATALOG_BY_ID.get(f.canonicalId) : undefined;
      if (!entry) continue;
      for (const path of entry.needs) {
        if (!isEmptyPath(profile, path)) continue;
        const label = entry.field?.path === path ? entry.field.label : (PATH_LABELS[path] ?? path);
        const row = byPath.get(path) ?? { label, questions: 0, jobs: new Set<number>(), examples: [] };
        row.questions++;
        if (row.examples.length < 3 && !row.examples.includes(f.label)) row.examples.push(f.label);
        row.jobs.add(j.id);
        byPath.set(path, row);
      }
    }
  }
  const fields = [...byPath.entries()]
    .map(([path, r]) => ({ path, label: r.label, questions: r.questions, jobs: r.jobs.size, examples: r.examples }))
    .sort((a, b) => b.jobs - a.jobs || a.label.localeCompare(b.label));
  return { fields, answered, total };
}
