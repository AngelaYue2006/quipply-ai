import { sqliteTable, integer, text, real, uniqueIndex, index } from 'drizzle-orm/sqlite-core';
import type { Profile } from '../shared/profile';
import type { MatchResult } from '../shared/match';
import type { ResumeDraft } from '../profile/resume-draft';
import type { FormatReport } from '../profile/resume-format';
import type { SheetFormat } from '../shared/sheets';
import type { AnswerValue, AtsFormSource, FieldResult, FieldType, FormField, FormOption, PlannedField, PlanStatus, RunMode, RunState, RunStep } from '../shared/apply';

// Every table has id, created_at, updated_at (epoch milliseconds).
const base = {
  id: integer('id').primaryKey({ autoIncrement: true }),
  createdAt: integer('created_at').notNull().$defaultFn(() => Date.now()),
  updatedAt: integer('updated_at')
    .notNull()
    .$defaultFn(() => Date.now())
    .$onUpdateFn(() => Date.now()),
};

export const profile = sqliteTable('profile', {
  ...base,
  data: text('data', { mode: 'json' }).$type<Profile>().notNull(),
  /** Increments on every save; used to know when match scores are stale. */
  version: integer('version').notNull().default(1),
});

export const resumes = sqliteTable('resumes', {
  ...base,
  filePath: text('file_path').notNull(),
  originalName: text('original_name').notNull(),
  label: text('label').notNull().default(''),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  extractedText: text('extracted_text').notNull().default(''),
});

export const resumeImports = sqliteTable('resume_imports', {
  ...base,
  resumeId: integer('resume_id')
    .notNull()
    .references(() => resumes.id, { onDelete: 'cascade' }),
  draft: text('draft', { mode: 'json' }).$type<ResumeDraft>().notNull(),
  status: text('status', { enum: ['pending', 'accepted', 'discarded'] }).notNull().default('pending'),
  llmCallId: integer('llm_call_id').references(() => llmCalls.id),
  /** What the formatting pass changed or rejected; null for imports made before it existed. */
  formatReport: text('format_report', { mode: 'json' }).$type<FormatReport>(),
});

export const jobPulls = sqliteTable('job_pulls', {
  ...base,
  source: text('source').notNull(),
  startedAt: integer('started_at').notNull(),
  finishedAt: integer('finished_at'),
  added: integer('added').notNull().default(0),
  updated: integer('updated').notNull().default(0),
  closed: integer('closed').notNull().default(0),
  malformed: integer('malformed').notNull().default(0),
  notModified: integer('not_modified', { mode: 'boolean' }).notNull().default(false),
  /** Null means "all". */
  windowDays: integer('window_days'),
  error: text('error'),
  etag: text('etag'),
});

export const jobs = sqliteTable(
  'jobs',
  {
    ...base,
    source: text('source').notNull(),
    sourceListingId: text('source_listing_id').notNull(),
    company: text('company').notNull(),
    companyUrl: text('company_url').notNull().default(''),
    title: text('title').notNull(),
    locations: text('locations', { mode: 'json' }).$type<string[]>().notNull(),
    terms: text('terms', { mode: 'json' }).$type<string[]>().notNull(),
    category: text('category').notNull().default(''),
    degrees: text('degrees', { mode: 'json' }).$type<string[]>().notNull(),
    sponsorship: text('sponsorship').notNull().default(''),
    url: text('url').notNull(),
    atsType: text('ats_type').notNull(),
    /** Unix seconds, as in the listings file. */
    datePosted: integer('date_posted').notNull(),
    dateUpdated: integer('date_updated').notNull(),
    active: integer('active', { mode: 'boolean' }).notNull(),
    firstSeenPullId: integer('first_seen_pull_id').references(() => jobPulls.id),
    lastSeenPullId: integer('last_seen_pull_id').references(() => jobPulls.id),
    userStatus: text('user_status', { enum: ['new', 'interested', 'skipped', 'applied'] })
      .notNull()
      .default('new'),
    notes: text('notes').notNull().default(''),
  },
  (t) => [uniqueIndex('jobs_source_listing').on(t.source, t.sourceListingId), index('jobs_active').on(t.active)],
);

export const jobDescriptions = sqliteTable('job_descriptions', {
  ...base,
  jobId: integer('job_id')
    .notNull()
    .unique()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  text: text('text'),
  html: text('html'),
  method: text('method'),
  fetchedAt: integer('fetched_at'),
  error: text('error'),
});

export const jobMatches = sqliteTable('job_matches', {
  ...base,
  jobId: integer('job_id')
    .notNull()
    .unique()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  profileVersion: integer('profile_version').notNull(),
  matcherVersion: text('matcher_version').notNull(),
  status: text('status', { enum: ['not_scored', 'scored', 'error'] }).notNull(),
  result: text('result', { mode: 'json' }).$type<MatchResult>().notNull(),
  computedAt: integer('computed_at').notNull(),
});

export const llmCalls = sqliteTable('llm_calls', {
  ...base,
  action: text('action').notNull(),
  model: text('model').notNull(),
  promptVersion: text('prompt_version').notNull(),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  costUsd: real('cost_usd').notNull().default(0),
  durationMs: integer('duration_ms').notNull().default(0),
  ok: integer('ok', { mode: 'boolean' }).notNull(),
  error: text('error'),
});

// ---------- auto-apply (milestone A1: forms and answers, no browser) ----------

/** The application form as last read from the ATS, without a browser. One row per job. */
export const applicationForms = sqliteTable('application_forms', {
  ...base,
  jobId: integer('job_id')
    .notNull()
    .unique()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  ats: text('ats').$type<AtsFormSource>().notNull(),
  fields: text('fields', { mode: 'json' }).$type<FormField[]>().notNull(),
  /** Hash of the fields; an unchanged hash means nothing needs re-planning. */
  hash: text('hash').notNull(),
  fetchedAt: integer('fetched_at').notNull(),
  /** Last read failure (the earlier fields are kept). */
  error: text('error'),
  errorCode: text('error_code'),
});

/** Every distinct question label seen on any form, normalized so the same question shares one answer. */
export const applyQuestions = sqliteTable('apply_questions', {
  ...base,
  normalizedLabel: text('normalized_label').notNull().unique(),
  label: text('label').notNull(),
  fieldType: text('field_type').$type<FieldType>().notNull(),
  options: text('options', { mode: 'json' }).$type<FormOption[]>().notNull(),
  sensitive: integer('sensitive', { mode: 'boolean' }).notNull().default(false),
  attestation: integer('attestation', { mode: 'boolean' }).notNull().default(false),
  seenCount: integer('seen_count').notNull().default(0),
});

/** Your saved answers, reused for every form that asks the exact same question. */
export const applyAnswers = sqliteTable('apply_answers', {
  ...base,
  questionId: integer('question_id')
    .notNull()
    .unique()
    .references(() => applyQuestions.id, { onDelete: 'cascade' }),
  value: text('value', { mode: 'json' }).$type<AnswerValue>().notNull(),
});

/** The answer for every field of one job's form. Recomputed only when its inputs change. */
export const applicationPlans = sqliteTable('application_plans', {
  ...base,
  jobId: integer('job_id')
    .notNull()
    .unique()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  /** Form hash + profile version + saved-answers stamp + resume flag + planner version. */
  inputsKey: text('inputs_key').notNull(),
  status: text('status').$type<PlanStatus>().notNull(),
  fields: text('fields', { mode: 'json' }).$type<PlannedField[]>().notNull(),
  computedAt: integer('computed_at').notNull(),
});

/**
 * One attempt at filling a job's form in the background browser (A2). Every state is saved before the next
 * step. `active` is 1 while queued/opening/filling and NULL otherwise, so the unique index allows at most one
 * active run per job (SQLite treats NULLs as distinct).
 */
export const applyRuns = sqliteTable(
  'apply_runs',
  {
    ...base,
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    state: text('state').$type<RunState>().notNull(),
    mode: text('mode').$type<RunMode>().notNull().default('background'),
    active: integer('active'),
    /** The plan inputs this run filled from; a ready run with the same key is reused instead of refilled. */
    planInputsKey: text('plan_inputs_key').notNull(),
    steps: text('steps', { mode: 'json' }).$type<RunStep[]>().notNull(),
    fields: text('fields', { mode: 'json' }).$type<FieldResult[]>().notNull(),
    captcha: text('captcha'),
    screenshotPath: text('screenshot_path'),
    cancelRequested: integer('cancel_requested', { mode: 'boolean' }).notNull().default(false),
    error: text('error'),
    startedAt: integer('started_at').notNull(),
    finishedAt: integer('finished_at'),
  },
  (t) => [uniqueIndex('apply_runs_one_active_per_job').on(t.jobId, t.active), index('apply_runs_job').on(t.jobId)],
);

/**
 * A spreadsheet file connected for editing in the dashboard. `path` is the file on this computer; saves write
 * back to it (after a backup). `managed` marks an uploaded copy kept in the app's data folder.
 */
export const spreadsheets = sqliteTable('spreadsheets', {
  ...base,
  name: text('name').notNull(),
  path: text('path').notNull().unique(),
  format: text('format').$type<SheetFormat>().notNull(),
  managed: integer('managed', { mode: 'boolean' }).notNull().default(false),
  lastSavedAt: integer('last_saved_at'),
});
