import { createHash } from 'node:crypto';
import { and, count, desc, eq, inArray, max } from 'drizzle-orm';
import type { Db } from '../db/client';
import { applicationForms, applicationPlans, applyAnswers, applyQuestions, applyRuns, jobs, resumes } from '../db/schema';
import { applyContextAnswers, applyDismissals } from '../db/schema';
import { ACTIVE_RUN_STATES, type AnswerValue, type ApplicationView, type FieldStatus, type FormField, type OpenQuestion, type PlannedField, type RunState } from '../shared/apply';
import type { Profile } from '../shared/profile';
import { DescribeError } from '../jobs/describe/errors';
import { getProfile, writeProfile } from '../profile/service';
import { UserError } from '../profile/resumes';
import { answerField, fieldFlags, normalizeLabel, type ContextChoice } from './answers';
import { bankKeyFor, findBankEntry, upsertBank } from './bank';
import { CATALOG_BY_ID, CATALOG_VERSION, SIM_THRESHOLD, matchCatalog, type ProfileTarget } from './catalog';
import { contextEligible, type ContextItem } from './context';
import { contextKey } from './context-key';
import { readApplicationForm } from './forms';
import { normalizeQuestion, similarity, polarityOf } from './normalize';
import { yesNoMeaning } from './options';

/**
 * Bump when the answer ladder changes, so every stored plan is recomputed (locally, no network).
 * ladder@2 (2026-11-30): more work-eligibility wordings count as sensitive ("right to work", export control, H-1B).
 * ladder@3 (2026-11-30): attestations (certifications, consents, policies) are never answered, not even from a saved
 * answer; criminal history is sensitive; a field's options count too ("Please select one" with sponsorship options).
 */
/*
 * ladder@4 (2026-12-01, brief 05): the canonical question catalog with tiered matching (exact phrasing, regex
 * families, token-set similarity), option matching by meaning, Profile › Application answers (one answer for every
 * wording), and AI-chosen options you asked for (non-sensitive questions with options only, marked for review).
 */
export const PLANNER_VERSION = `ladder@4+${CATALOG_VERSION}`;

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
        .values({ normalizedLabel: norm, label: f.label, fieldType: f.type, options: f.options, ...fieldFlags(f, company), seenCount: 1 })
        .returning({ id: applyQuestions.id })
        .get();
      ids.set(norm, row.id);
    }
  }
  return ids;
}

/** Changes whenever a contextual (AI-chosen) answer is added or replaced. */
function contextStamp(db: Db): string {
  const row = db.select({ n: count(), last: max(applyContextAnswers.updatedAt) }).from(applyContextAnswers).get();
  return `${row?.n ?? 0}:${row?.last ?? 0}`;
}

function inputsKey(db: Db, form: FormRow, profileVersion: number, resume: boolean, profile: Profile) {
  // Application answers change without a profile version bump (they don't affect matching), so they're hashed in.
  const bank = createHash('sha256').update(JSON.stringify(profile.answerBank)).digest('hex').slice(0, 12);
  return createHash('sha256').update([PLANNER_VERSION, form.hash, profileVersion, answersStamp(db), resume, bank, contextStamp(db)].join('|')).digest('hex').slice(0, 16);
}

/** The AI-chosen answers you asked for, for this form's questions (by normalized question + its exact options). */
function contextChoices(db: Db, fields: FormField[], company: string): Map<string, ContextChoice> {
  const keys = fields.filter((f) => f.options.length > 0).map((f) => contextKey(normalizeLabel(f.label, company), f.options));
  if (keys.length === 0) return new Map();
  const rows = db.select().from(applyContextAnswers).where(inArray(applyContextAnswers.contextKey, keys)).all();
  return new Map(rows.map((r) => [r.contextKey, { option: r.option, reason: r.reason, notAFit: r.notAFit }]));
}

/** Answer every field of a stored form. Pure local work: no network, no model. */
function computePlan(db: Db, job: JobRow, form: FormRow): { fields: PlannedField[]; status: 'ready' | 'needs_input' } {
  const { data: profile } = getProfile(db);
  const ids = upsertQuestions(db, form.fields, job.company, false);
  const memoryRows = db.select().from(applyAnswers).where(inArray(applyAnswers.questionId, [...ids.values()])).all();
  const memory = new Map(memoryRows.map((r) => [r.questionId, r.value]));
  const hasResume = hasDefaultResume(db);
  const context = contextChoices(db, form.fields, job.company);

  const planned: PlannedField[] = form.fields.map((f) => {
    const norm = normalizeLabel(f.label, job.company);
    const questionId = ids.get(norm)!;
    const choice = f.options.length ? (context.get(contextKey(norm, f.options)) ?? null) : null;
    const a = answerField(f, { profile, company: job.company, hasResume, memory: memory.get(questionId) ?? null, context: choice, jobLocations: job.locations });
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
  const { version, data } = getProfile(db);
  const key = inputsKey(db, form, version, hasDefaultResume(db), data);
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

// ---------- your answers: saved to the profile, once per unique question ----------

/** Set one profile path ("contact.city") on a copy of the profile. Two levels only, both known to the catalog. */
function setPath(p: Profile, path: string, value: string): Profile {
  const [section, key] = path.split('.') as [keyof Profile, string];
  const sec = p[section] as unknown as Record<string, unknown>;
  return { ...p, [section]: { ...sec, [key]: value } };
}

/** Your typed answer as a profile value, or null when it doesn't fit the field (then it goes to Application answers). */
function profileValue(target: ProfileTarget, value: AnswerValue): string | null {
  const v = Array.isArray(value) ? value.join(', ') : value;
  switch (target.as) {
    case 'tri': {
      const m = yesNoMeaning(v);
      return m === 'yes' || m === 'no' ? m : null;
    }
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : null;
    default:
      return v.trim() || null;
  }
}

/**
 * Save your answer to one question, in the profile: the profile field the catalog maps it to (Contact › city,
 * Standard answers › relocate, an EEO answer), otherwise Profile › Application answers, keyed by the unique question
 * so every wording of it uses the answer. An empty value removes it. Plans pick it up on their next read.
 */
export function saveAnswer(db: Db, questionId: number, value: AnswerValue, wordings: string[] = []): { removed: boolean; savedTo?: string } {
  const q = db.select().from(applyQuestions).where(eq(applyQuestions.id, questionId)).get();
  if (!q) throw new UserError('Question not found.', 404);
  if (q.attestation) throw new UserError('This is a statement or consent: you answer it on the form itself, so it is not saved.', 400);
  const { data: profile } = getProfile(db);
  const match = matchCatalog(q.normalizedLabel, q.fieldType);
  const sensitive = q.sensitive || match?.entry.sensitivity === 'sensitive';
  const key = match?.entry.id ?? findBankEntry(profile, q.normalizedLabel, null, sensitive)?.entry.key ?? bankKeyFor(q.normalizedLabel);
  const clean = Array.isArray(value) ? value.map((v) => v.trim()).filter(Boolean) : value.trim();
  // An answer saved before Application answers existed (exact question only) gives way to the new one.
  db.delete(applyAnswers).where(eq(applyAnswers.questionId, questionId)).run();

  if ((Array.isArray(clean) && clean.length === 0) || clean === '') {
    if (profile.answerBank.some((b) => b.key === key)) writeProfile(db, { ...profile, answerBank: profile.answerBank.filter((b) => b.key !== key) });
    return { removed: true };
  }
  const target = match?.entry.field;
  const asProfile = target ? profileValue(target, clean) : null;
  if (target && asProfile !== null) {
    writeProfile(db, setPath(profile, target.path, asProfile));
    return { removed: false, savedTo: target.label };
  }
  const labels = [q.normalizedLabel, ...wordings.map((w) => w.trim()).filter(Boolean)];
  const question = match?.entry.title ?? q.label;
  writeProfile(db, { ...profile, answerBank: upsertBank(profile.answerBank, { key, question, answer: clean, wordings: labels, sensitive }) });
  return { removed: false, savedTo: 'Application answers' };
}

/** Delete one Application answers entry (Profile › Application answers). */
export function deleteBankEntry(db: Db, key: string): { removed: boolean } {
  const { data: profile } = getProfile(db);
  if (!profile.answerBank.some((b) => b.key === key)) return { removed: false };
  writeProfile(db, { ...profile, answerBank: profile.answerBank.filter((b) => b.key !== key) });
  return { removed: true };
}

// ---------- questions waiting for you ----------

/** Latest run states that keep a job "in play" even when it isn't marked Interested. */
const IN_PLAY_RUN_STATES: RunState[] = [...ACTIVE_RUN_STATES, 'needs_input', 'ready_for_review'];

/**
 * Jobs whose questions matter now: Interested (that includes the Ready to fill tray), or with an active, needs-input
 * or waiting run. Skipped, applied, new-without-a-run and closed jobs are left out.
 */
export function jobsInPlay(db: Db): Set<number> {
  const out = new Set<number>();
  const ids = db
    .select({ jobId: applicationForms.jobId })
    .from(applicationForms)
    .all()
    .map((f) => f.jobId);
  if (ids.length === 0) return out;
  const latest = new Map<number, RunState>();
  for (const r of db.select({ jobId: applyRuns.jobId, state: applyRuns.state }).from(applyRuns).where(inArray(applyRuns.jobId, ids)).orderBy(desc(applyRuns.startedAt), desc(applyRuns.id)).all()) {
    if (!latest.has(r.jobId)) latest.set(r.jobId, r.state);
  }
  for (const j of db.select({ id: jobs.id, active: jobs.active, userStatus: jobs.userStatus }).from(jobs).where(inArray(jobs.id, ids)).all()) {
    if (!j.active || j.userStatus === 'skipped' || j.userStatus === 'applied') continue;
    const run = latest.get(j.id);
    if (j.userStatus === 'interested' || (run && IN_PLAY_RUN_STATES.includes(run))) out.add(j.id);
  }
  return out;
}

/** Up-to-date plans of every job in play, with the job. Local only. */
export function plansInPlay(db: Db): { job: JobRow; plan: typeof applicationPlans.$inferSelect }[] {
  const ids = jobsInPlay(db);
  if (ids.size === 0) return [];
  const forms = db.select().from(applicationForms).where(inArray(applicationForms.jobId, [...ids])).all();
  return forms
    .filter((f) => f.fields.length > 0)
    .map((form) => {
      const job = getJob(db, form.jobId);
      return { job, plan: refreshPlan(db, job, form) };
    });
}

type Dismissed = { all: Set<string>; perJob: Set<string> };
function dismissedKeys(db: Db): Dismissed {
  const rows = db.select().from(applyDismissals).all();
  return { all: new Set(rows.filter((r) => r.jobId === 0).map((r) => r.groupKey)), perJob: new Set(rows.filter((r) => r.jobId !== 0).map((r) => `${r.groupKey}\u0000${r.jobId}`)) };
}

/** Hide a question everywhere (no jobId) or for one job; `undo` shows it again. It still waits on the form itself. */
export function dismissQuestion(db: Db, key: string, opts: { jobId?: number; undo?: boolean } = {}) {
  const jobId = opts.jobId ?? 0;
  const where = and(eq(applyDismissals.groupKey, key), eq(applyDismissals.jobId, jobId));
  if (opts.undo) db.delete(applyDismissals).where(where).run();
  else if (!db.select().from(applyDismissals).where(where).get()) db.insert(applyDismissals).values({ groupKey: key, jobId }).run();
  return { ok: true };
}

const OPTION_TYPES = new Set(['select', 'multiselect', 'radio', 'checkbox']);

/**
 * Unique questions waiting for you across the jobs in play, most-asked first. Wordings of one question are one row:
 * by catalog id, by Application answers entry, or (questions neither knows) by close similarity of the wording.
 * Re-plans locally first. Dismissed questions and job chips are flagged, not dropped.
 */
export function openQuestions(db: Db): OpenQuestion[] {
  const dis = dismissedKeys(db);
  type Group = OpenQuestion & { tokens: Set<string>; wordSet: Set<string> };
  const groups = new Map<string, Group>();
  for (const { job, plan } of plansInPlay(db)) {
    for (const f of plan.fields) {
      // Attestations are ticked by you on the form itself, so there's nothing to answer here.
      if (f.status !== 'needs_input' || f.attestation) continue;
      const norm = normalizeLabel(f.label, job.company);
      let key = f.groupKey ?? bankKeyFor(norm);
      const tokens = normalizeQuestion(norm).tokens;
      // A wording neither the catalog nor your answers know: join a close variant already listed (never sensitive).
      if (key.startsWith('q:') && !groups.has(key) && !f.sensitive) {
        let best: { k: string; s: number } | null = null;
        for (const [k, g] of groups) {
          if (!k.startsWith('q:') || g.sensitive || g.type !== f.type || polarityOf(g.tokens) !== polarityOf(tokens)) continue;
          const s = similarity(tokens, g.tokens);
          if (s >= SIM_THRESHOLD && (!best || s > best.s)) best = { k, s };
        }
        if (best) key = best.k;
      }
      const entry = CATALOG_BY_ID.get(key);
      const g: Group = groups.get(key) ?? {
        questionId: f.questionId,
        label: f.label,
        type: f.type,
        options: f.options,
        sensitive: f.sensitive,
        attestation: f.attestation,
        jobs: [],
        key,
        canonical: entry?.title,
        wordings: [],
        savesTo: entry?.field?.label ?? 'Application answers',
        dismissed: dis.all.has(key),
        canSuggest: false,
        tokens,
        wordSet: new Set<string>(),
      };
      const label = f.label.trim();
      if (!g.wordSet.has(label)) {
        g.wordSet.add(label);
        g.wordings!.push(label);
      }
      g.sensitive ||= f.sensitive;
      if (!g.jobs.some((j) => j.jobId === job.id)) {
        g.jobs.push({ jobId: job.id, company: job.company, title: job.title, questionId: f.questionId, label: f.label, dismissed: dis.perJob.has(`${key}\u0000${job.id}`) });
      }
      groups.set(key, g);
    }
  }
  return [...groups.values()]
    .map(({ tokens: _tokens, wordSet: _wordSet, ...q }) => ({
      ...q,
      // Suggest (contextual answers): non-sensitive questions with options.
      canSuggest: !q.sensitive && OPTION_TYPES.has(q.type) && q.options.length > 0,
      // Dismissed everywhere, or for every job that asks it.
      dismissed: Boolean(q.dismissed) || q.jobs.every((j) => j.dismissed),
    }))
    .sort((a, b) => b.jobs.length - a.jobs.length || a.label.localeCompare(b.label));
}

// ---------- contextual (AI-chosen) answers: what may be asked ----------

/** The questions on this job's form a contextual answer may cover (non-sensitive, with options, unanswered). Local. */
export function contextItemsForJob(db: Db, jobId: number): ContextItem[] {
  const cur = currentPlan(db, jobId);
  if (!cur) return [];
  return cur.plan.fields.filter(contextEligible).map((f) => ({ ref: f.key, label: f.label, norm: normalizeLabel(f.label, cur.job.company), options: f.options }));
}

/** The same across every job in play, optionally only for some unique questions (Applying › Needs your answers). */
export function contextItemsInPlay(db: Db, keys?: string[]): ContextItem[] {
  const want = keys ? new Set(keys) : null;
  return plansInPlay(db).flatMap(({ job, plan }) =>
    plan.fields
      .filter((f) => contextEligible(f) && (!want || (f.groupKey !== undefined && want.has(f.groupKey))))
      .map((f) => ({ ref: f.key, label: f.label, norm: normalizeLabel(f.label, job.company), options: f.options })),
  );
}
