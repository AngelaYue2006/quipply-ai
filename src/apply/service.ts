import { createHash } from 'node:crypto';
import { count, eq, inArray, max } from 'drizzle-orm';
import type { Db } from '../db/client';
import { applicationForms, applicationPlans, applyAnswers, applyQuestions, jobs, resumes } from '../db/schema';
import type { AnswerValue, ApplicationView, FieldStatus, FormField, OpenQuestion, PlannedField } from '../shared/apply';
import { DescribeError } from '../jobs/describe/errors';
import { getProfile } from '../profile/service';
import { UserError } from '../profile/resumes';
import { answerField, isAttestation, isSensitive, normalizeLabel } from './answers';
import { readApplicationForm } from './forms';

/**
 * Bump when the answer ladder changes, so every stored plan is recomputed (locally, no network).
 * ladder@2 (2026-11-30): more work-eligibility wordings count as sensitive ("right to work", export control, H-1B).
 */
export const PLANNER_VERSION = 'ladder@2';

type FormRow = typeof applicationForms.$inferSelect;
type JobRow = typeof jobs.$inferSelect;

function getJob(db: Db, jobId: number): JobRow {
  const job = db.select().from(jobs).where(eq(jobs.id, jobId)).get();
  if (!job) throw new UserError('Job not found.', 404);
  return job;
}

/** Changes whenever any saved answer is added, edited or removed. */
function answersStamp(db: Db): string {
  const row = db.select({ n: count(), last: max(applyAnswers.updatedAt) }).from(applyAnswers).get();
  return `${row?.n ?? 0}:${row?.last ?? 0}`;
}

function hasDefaultResume(db: Db): boolean {
  return Boolean(db.select({ id: resumes.id }).from(resumes).where(eq(resumes.isDefault, true)).get());
}

/** Record each field's question once per form version, and return label → question id. */
function upsertQuestions(db: Db, fields: FormField[], company: string, countSeen: boolean): Map<string, number> {
  const ids = new Map<string, number>();
  for (const f of fields) {
    const norm = normalizeLabel(f.label, company);
    if (ids.has(norm)) continue;
    const existing = db.select().from(applyQuestions).where(eq(applyQuestions.normalizedLabel, norm)).get();
    if (existing) {
      if (countSeen) db.update(applyQuestions).set({ seenCount: existing.seenCount + 1, options: f.options.length ? f.options : existing.options }).where(eq(applyQuestions.id, existing.id)).run();
      ids.set(norm, existing.id);
    } else {
      const row = db
        .insert(applyQuestions)
        .values({ normalizedLabel: norm, label: f.label, fieldType: f.type, options: f.options, sensitive: isSensitive(norm) || f.section === 'demographic', attestation: isAttestation(norm), seenCount: 1 })
        .returning({ id: applyQuestions.id })
        .get();
      ids.set(norm, row.id);
    }
  }
  return ids;
}

function inputsKey(db: Db, form: FormRow, profileVersion: number, resume: boolean) {
  return createHash('sha256').update([PLANNER_VERSION, form.hash, profileVersion, answersStamp(db), resume].join('|')).digest('hex').slice(0, 16);
}

/** Answer every field of a stored form. Pure local work: no network, no model. */
function computePlan(db: Db, job: JobRow, form: FormRow): { fields: PlannedField[]; status: 'ready' | 'needs_input' } {
  const { data: profile } = getProfile(db);
  const ids = upsertQuestions(db, form.fields, job.company, false);
  const memoryRows = db.select().from(applyAnswers).where(inArray(applyAnswers.questionId, [...ids.values()])).all();
  const memory = new Map(memoryRows.map((r) => [r.questionId, r.value]));
  const hasResume = hasDefaultResume(db);

  const planned: PlannedField[] = form.fields.map((f) => {
    const questionId = ids.get(normalizeLabel(f.label, job.company))!;
    const a = answerField(f, { profile, company: job.company, hasResume, memory: memory.get(questionId) ?? null });
    return { ...f, questionId, ...a };
  });
  // A paste-your-resume box is only needed when the file upload next to it can't be filled.
  for (const p of planned) {
    if (!p.alternativeTo || p.status !== 'needs_input') continue;
    const main = planned.find((q) => q.key === p.alternativeTo);
    if (main?.status === 'answered') Object.assign(p, { status: 'blank', note: 'not needed: the file upload is answered' });
  }
  for (const p of planned) {
    if (p.status !== 'needs_input' || p.alternativeTo) continue;
    const alt = planned.find((q) => q.alternativeTo === p.key && q.status === 'answered');
    if (alt) Object.assign(p, { status: 'blank', note: 'not needed: answered by the text box instead' });
  }
  return { fields: planned, status: planned.some((p) => p.status === 'needs_input') ? 'needs_input' : 'ready' };
}

/**
 * Bring a job's plan up to date. Idempotent: when the form, profile, saved answers and planner haven't
 * changed, the stored plan is returned untouched.
 */
function refreshPlan(db: Db, job: JobRow, form: FormRow): typeof applicationPlans.$inferSelect {
  const { version } = getProfile(db);
  const key = inputsKey(db, form, version, hasDefaultResume(db));
  const stored = db.select().from(applicationPlans).where(eq(applicationPlans.jobId, job.id)).get();
  if (stored && stored.inputsKey === key) return stored;
  const plan = computePlan(db, job, form);
  const values = { jobId: job.id, inputsKey: key, status: plan.status, fields: plan.fields, computedAt: Date.now() };
  return db.insert(applicationPlans).values(values).onConflictDoUpdate({ target: applicationPlans.jobId, set: values }).returning().get();
}

function toView(form: FormRow | undefined, plan: typeof applicationPlans.$inferSelect | undefined): ApplicationView {
  if (!form) return { state: 'none' };
  if (!plan || form.fields.length === 0) return { state: 'error', error: form.error ?? 'No form yet.', code: form.errorCode ?? 'http_error', fetchedAt: form.fetchedAt };
  const counts: Record<FieldStatus, number> = { answered: 0, needs_input: 0, blank: 0, auto: 0 };
  for (const f of plan.fields) counts[f.status]++;
  return {
    state: 'planned',
    jobId: plan.jobId,
    ats: form.ats,
    status: plan.status,
    counts,
    fields: plan.fields,
    formHash: form.hash,
    formFetchedAt: form.fetchedAt,
    computedAt: plan.computedAt,
    ...(form.error ? { lastRefreshError: form.error } : {}),
  };
}

/** The up-to-date plan row for a job (for filling), or null when its form hasn't been read. Local only. */
export function currentPlan(db: Db, jobId: number) {
  const job = getJob(db, jobId);
  const form = db.select().from(applicationForms).where(eq(applicationForms.jobId, jobId)).get();
  if (!form || form.fields.length === 0) return null;
  return { job, form, plan: refreshPlan(db, job, form) };
}

/** The job's current plan, recomputed locally if your profile or answers changed since. Never touches the network. */
export function getApplication(db: Db, jobId: number): ApplicationView {
  const job = getJob(db, jobId);
  const form = db.select().from(applicationForms).where(eq(applicationForms.jobId, jobId)).get();
  if (!form || form.fields.length === 0) return toView(form, undefined);
  return toView(form, refreshPlan(db, job, form));
}

/**
 * Read the job's application form (one polite request) unless it's already stored, then plan it.
 * `refresh` re-reads the form; if it comes back the same, nothing is re-planned.
 */
export async function prepareApplication(db: Db, jobId: number, opts: { refresh?: boolean; fetchImpl?: typeof fetch } = {}): Promise<ApplicationView> {
  const job = getJob(db, jobId);
  const stored = db.select().from(applicationForms).where(eq(applicationForms.jobId, jobId)).get();
  if (stored && stored.fields.length > 0 && !opts.refresh) return toView(stored, refreshPlan(db, job, stored));

  let form: FormRow;
  try {
    const read = await readApplicationForm(job.url, opts.fetchImpl ?? fetch);
    const changed = !stored || stored.hash !== read.hash;
    if (changed) upsertQuestions(db, read.fields, job.company, true);
    const values = { jobId, ats: read.ats, fields: read.fields, hash: read.hash, fetchedAt: Date.now(), error: null, errorCode: null };
    form = db.insert(applicationForms).values(values).onConflictDoUpdate({ target: applicationForms.jobId, set: values }).returning().get();
  } catch (err) {
    const code = err instanceof DescribeError ? err.code : 'http_error';
    const message = err instanceof Error ? err.message : String(err);
    // Keep earlier fields; record only the failure.
    if (stored) {
      form = db.update(applicationForms).set({ error: message, errorCode: code }).where(eq(applicationForms.id, stored.id)).returning().get();
    } else {
      form = db
        .insert(applicationForms)
        .values({ jobId, ats: 'greenhouse', fields: [], hash: '', fetchedAt: Date.now(), error: message, errorCode: code })
        .returning()
        .get();
    }
    if (form.fields.length === 0) return toView(form, undefined);
  }
  return toView(form, refreshPlan(db, job, form));
}

/**
 * Your saved answers, for the apply agent: the exact-question lookup the ladder uses, and a catalog the model can
 * point to by id. The catalog holds questions only (never your answers), and never sensitive or attestation ones.
 */
export type SavedAnswers = {
  forLabel: (label: string) => AnswerValue | null;
  byId: (id: number) => AnswerValue | null;
  catalog: { id: number; question: string }[];
};

export function savedAnswers(db: Db, company: string): SavedAnswers {
  const rows = db
    .select({ id: applyQuestions.id, norm: applyQuestions.normalizedLabel, label: applyQuestions.label, sensitive: applyQuestions.sensitive, attestation: applyQuestions.attestation, value: applyAnswers.value })
    .from(applyAnswers)
    .innerJoin(applyQuestions, eq(applyQuestions.id, applyAnswers.questionId))
    .all();
  const byNorm = new Map(rows.map((r) => [r.norm, r.value]));
  const byId = new Map(rows.map((r) => [r.id, r.value]));
  return {
    forLabel: (label) => byNorm.get(normalizeLabel(label, company)) ?? null,
    byId: (id) => byId.get(id) ?? null,
    catalog: rows.filter((r) => !r.sensitive && !r.attestation).slice(0, 200).map((r) => ({ id: r.id, question: r.label })),
  };
}

/** Save your answer to one question. Every stored plan that asks it picks it up on its next read. */
export function saveAnswer(db: Db, questionId: number, value: AnswerValue) {
  const q = db.select().from(applyQuestions).where(eq(applyQuestions.id, questionId)).get();
  if (!q) throw new UserError('Question not found.', 404);
  const clean = Array.isArray(value) ? value.map((v) => v.trim()).filter(Boolean) : value.trim();
  if ((Array.isArray(clean) && clean.length === 0) || clean === '') {
    db.delete(applyAnswers).where(eq(applyAnswers.questionId, questionId)).run();
    return { removed: true };
  }
  db.insert(applyAnswers).values({ questionId, value: clean }).onConflictDoUpdate({ target: applyAnswers.questionId, set: { value: clean, updatedAt: Date.now() } }).run();
  return { removed: false };
}

/** Questions waiting for you across every prepared job, most-asked first. Re-plans locally first. */
export function openQuestions(db: Db): OpenQuestion[] {
  const forms = db.select().from(applicationForms).all().filter((f) => f.fields.length > 0);
  const byQuestion = new Map<number, OpenQuestion>();
  for (const form of forms) {
    const job = getJob(db, form.jobId);
    if (!job.active) continue;
    const plan = refreshPlan(db, job, form);
    for (const f of plan.fields) {
      if (f.status !== 'needs_input') continue;
      const entry = byQuestion.get(f.questionId) ?? {
        questionId: f.questionId,
        label: f.label,
        type: f.type,
        options: f.options,
        sensitive: f.sensitive,
        attestation: f.attestation,
        jobs: [],
      };
      if (!entry.jobs.some((j) => j.jobId === job.id)) entry.jobs.push({ jobId: job.id, company: job.company, title: job.title });
      byQuestion.set(f.questionId, entry);
    }
  }
  return [...byQuestion.values()].sort((a, b) => b.jobs.length - a.jobs.length || a.label.localeCompare(b.label));
}
