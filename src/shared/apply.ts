import { z } from 'zod';

/**
 * Auto-apply, milestone A1: an application form read without a browser, and a plan that answers each
 * field from your profile or your saved answers. No model is involved in any of it.
 */

export const FIELD_TYPES = ['text', 'email', 'tel', 'url', 'textarea', 'file', 'select', 'multiselect', 'radio', 'checkbox', 'hidden'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** Which part of the form a field sits in. Demographic and EEO answers come only from your profile or from you. */
export const FIELD_SECTIONS = ['main', 'location', 'demographic'] as const;

export const FormOption = z.object({ label: z.string(), value: z.string() });
export type FormOption = z.infer<typeof FormOption>;

export const FormField = z.object({
  /** Stable key from the ATS (Greenhouse field name, Lever input name). */
  key: z.string(),
  label: z.string(),
  type: z.enum(FIELD_TYPES),
  required: z.boolean(),
  options: z.array(FormOption),
  section: z.enum(FIELD_SECTIONS),
  /** Another field of the same question (Greenhouse lets you upload a resume or paste it). */
  alternativeTo: z.string().optional(),
});
export type FormField = z.infer<typeof FormField>;

export const ATS_FORM_SOURCES = ['greenhouse', 'lever'] as const;
export type AtsFormSource = (typeof ATS_FORM_SOURCES)[number];

/** Where an answer came from. "memory" is an answer you saved for the exact same question. */
export const ANSWER_SOURCES = ['profile', 'memory', 'default', 'none'] as const;
export type AnswerSource = (typeof ANSWER_SOURCES)[number];

/**
 * answered: ready to fill. needs_input: required and nothing answers it, so the run waits for you.
 * blank: optional and unanswered, left empty. auto: filled by the page itself (hidden fields).
 */
export const FIELD_STATUSES = ['answered', 'needs_input', 'blank', 'auto'] as const;
export type FieldStatus = (typeof FIELD_STATUSES)[number];

export type AnswerValue = string | string[];

export type PlannedField = FormField & {
  questionId: number;
  value: AnswerValue | null;
  source: AnswerSource;
  status: FieldStatus;
  /** Why it was answered or not, in plain words ("from Work authorization", "no option matches 'Other'"). */
  note: string;
  /** Work authorization, sponsorship, EEO: never from defaults or a model. */
  sensitive: boolean;
  /** "I certify…", signatures, consent: only answered by an answer you saved for that exact question. */
  attestation: boolean;
};

export const PLAN_STATUSES = ['ready', 'needs_input'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export type ApplicationPlanView = {
  jobId: number;
  ats: AtsFormSource;
  status: PlanStatus;
  counts: Record<FieldStatus, number>;
  fields: PlannedField[];
  formHash: string;
  formFetchedAt: number;
  computedAt: number;
  /** Set when the last re-read failed; the plan uses the form as read before. */
  lastRefreshError?: string;
};

/** What the dashboard gets for one job: a plan, or why the form couldn't be read. */
export type ApplicationView =
  | { state: 'none' }
  | { state: 'error'; error: string; code: string; fetchedAt: number }
  | ({ state: 'planned' } & ApplicationPlanView);

/** One question waiting for your answer, across every prepared job that asks it. */
export type OpenQuestion = {
  questionId: number;
  label: string;
  type: FieldType;
  options: FormOption[];
  sensitive: boolean;
  attestation: boolean;
  jobs: { jobId: number; company: string; title: string }[];
};

export const AnswerInput = z.object({ value: z.union([z.string().max(10_000), z.array(z.string().max(1_000)).max(50)]) });

// ---------- A2: filling in a background browser ----------

/**
 * queued → opening → filling → ready_for_review (everything planned was filled) or needs_input (some
 * required fields wait for you). failed and cancelled end a run. Submitting comes in A4 and isn't here.
 */
/**
 * Background runs end in needs_input / ready_for_review / failed / cancelled. A takeover (a visible window you
 * finish yourself) goes on to taking_over, then submitted, submit_unconfirmed or abandoned.
 */
export const RUN_STATES = [
  'queued',
  'opening',
  'filling',
  'needs_input',
  'ready_for_review',
  'failed',
  'cancelled',
  'taking_over',
  'submitted',
  'submit_unconfirmed',
  'abandoned',
] as const;
export type RunState = (typeof RUN_STATES)[number];
export const ACTIVE_RUN_STATES: RunState[] = ['queued', 'opening', 'filling', 'taking_over'];
/** States after which the job must not be applied to again unless you reset it. */
export const SUBMITTED_RUN_STATES: RunState[] = ['submitted', 'submit_unconfirmed'];
/** background: a hidden browser that fills and stops. takeover: a visible window that fills, then hands over to you. */
export const RUN_MODES = ['background', 'takeover'] as const;
export type RunMode = (typeof RUN_MODES)[number];

/** filled: typed or chosen and read back. failed: couldn't fill or read back after one retry. skipped: nothing to fill. */
export const FILL_STATUSES = ['filled', 'failed', 'skipped'] as const;
export type FillStatus = (typeof FILL_STATUSES)[number];

export type FieldResult = {
  key: string;
  label: string;
  required: boolean;
  /** What the plan said to fill. */
  value: AnswerValue | null;
  /** agent: the apply agent named the source (a profile field, a saved answer or a form option); code filled the value. */
  source: AnswerSource | 'page' | 'agent';
  planned: FieldStatus;
  status: FillStatus;
  /** What the page showed after filling. */
  readBack: string | null;
  note: string;
};

export type RunStep = { at: number; state: RunState | 'info'; message: string };

/** A run with the job it belongs to, for the Applying page. */
export type RunSummary = RunView & { company: string; title: string; url: string };

/** GET /api/apply/overview: what's being filled now, recent runs, and questions waiting for you. */
export type ApplyOverview = { active: RunSummary | null; recent: RunSummary[]; openQuestions: OpenQuestion[] };

export type RunView = {
  id: number;
  jobId: number;
  mode: RunMode;
  state: RunState;
  steps: RunStep[];
  fields: FieldResult[];
  counts: Record<FillStatus, number>;
  /** e.g. "reCAPTCHA Enterprise (invisible)". Recorded only; never touched. */
  captcha: string | null;
  hasScreenshot: boolean;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
  /** True when your plan changed after this run, so filling again would differ. */
  stale: boolean;
  /** This run's window is still open: a takeover in progress, or a background run's filled form kept off-screen for you. */
  windowOpen: boolean;
};
