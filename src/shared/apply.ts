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

/**
 * Where an answer came from. "memory" is an answer you saved (Profile › Application answers, or before that for the
 * exact same question). "agent" is an option a model chose from non-sensitive facts when you asked it to (aiChosen).
 */
export const ANSWER_SOURCES = ['profile', 'memory', 'default', 'none', 'agent'] as const;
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
  /** The catalog question it is (src/apply/catalog.ts), when the code recognized it. Missing from older plans. */
  canonicalId?: string;
  /** What counts as "the same question" across forms: the catalog id, the Application answers key, or the wording. */
  groupKey?: string;
  /** A model chose this option (contextual answers): shown as "AI-chosen, review", and never auto-submitted unless allowed. */
  aiChosen?: boolean;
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

/**
 * One unique question waiting for your answer, across every job in play that asks it in any wording. One answer is
 * saved to your profile (a profile field, or Profile › Application answers) and used for every wording.
 */
export type OpenQuestion = {
  questionId: number;
  label: string;
  type: FieldType;
  options: FormOption[];
  sensitive: boolean;
  attestation: boolean;
  jobs: { jobId: number; company: string; title: string; questionId?: number; label?: string; dismissed?: boolean }[];
  /** The unique question: a catalog id or an Application answers key ("q:..."). Missing from older servers. */
  key?: string;
  /** The catalog's plain wording of the question, when the code recognized it. */
  canonical?: string;
  /** Every wording seen on your forms. */
  wordings?: string[];
  /** Where your answer is saved ("Contact › city"), or Application answers. */
  savesTo?: string;
  /** You dismissed it ("not needed"): hidden unless you show dismissed questions. It still waits on the form. */
  dismissed?: boolean;
  /** The model may suggest an option for it (non-sensitive, with options, Settings › Applying › AI suggestions). */
  canSuggest?: boolean;
};

export const AnswerInput = z.object({
  value: z.union([z.string().max(10_000), z.array(z.string().max(1_000)).max(50)]),
  /** Other wordings of the same question, saved with the answer so they match exactly next time. */
  wordings: z.array(z.string().max(1_000)).max(100).optional(),
});

// ---------- A2: filling in a background browser ----------

/**
 * queued → opening → filling → ready_for_review (everything planned was filled) or needs_input (some
 * required fields wait for you). failed and cancelled end a run. Submitting comes in A4 and isn't here.
 */
/**
 * Background runs end in needs_input / ready_for_review / failed / cancelled. A takeover (a visible window you
 * finish yourself) goes on to taking_over, then submitted, submit_unconfirmed or abandoned.
 * submitting: the app is about to press the form's Submit button, either because you approved it in the dashboard
 * (setting submitMode "dashboard") or because automatic mode's checks all passed (submitMode "auto"). It's saved
 * before every answer is checked once more and before the press, so a crash can never lead to a second submit.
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
  'submitting',
  'submitted',
  'submit_unconfirmed',
  'abandoned',
] as const;
export type RunState = (typeof RUN_STATES)[number];
export const ACTIVE_RUN_STATES: RunState[] = ['queued', 'opening', 'filling', 'taking_over', 'submitting'];
/** States after which the job must not be applied to again unless you reset it. */
export const SUBMITTED_RUN_STATES: RunState[] = ['submitted', 'submit_unconfirmed'];
/** background: a hidden browser that fills and stops. takeover: a visible window that fills, then hands over to you. */
export const RUN_MODES = ['background', 'takeover'] as const;
export type RunMode = (typeof RUN_MODES)[number];

/**
 * filled: typed or chosen and read back. failed: the page shows something else (or nothing) after one retry.
 * unverified: filled without an error, but the page gave nothing to read back, so you check it. skipped: nothing to fill.
 */
export const FILL_STATUSES = ['filled', 'failed', 'unverified', 'skipped'] as const;
export type FillStatus = (typeof FILL_STATUSES)[number];

/** A dropdown still showing its prompt ("-None-", "Select…", "Please select") is unanswered. */
export function isPlaceholder(shown: string | null | undefined): boolean {
  const s = (shown ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  // Whole-text matches only: an answer like "Choose not to disclose" is a real choice.
  return !s || /^-+\s*(none|select( one)?|choose( one)?)?\s*-*$/.test(s) || /^(please )?(select|choose)( one| an? option| an? answer)?\s*(\.{3}|…)?$/.test(s);
}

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
  /** Work authorization, sponsorship, citizenship, EEO: highlighted before you approve a submit. */
  sensitive?: boolean;
  /** "I certify…", consent, policies: never answered by the app; highlighted for you. */
  attestation?: boolean;
  /** A model chose this option: review it. Automatic submit refuses it unless Settings › Applying allows it. */
  aiChosen?: boolean;
};

export type RunStep = { at: number; state: RunState | 'info'; message: string };

/** A run with the job it belongs to, for the Applying page. */
export type RunSummary = RunView & { company: string; title: string; url: string };

/** GET /api/apply/overview: what's being filled now, recent runs, and questions waiting for you. */
export type ApplyOverview = {
  active: RunSummary | null;
  recent: RunSummary[];
  openQuestions: OpenQuestion[];
  /** Settings › Applying › AI suggestions is on (the Suggest buttons show). Missing from older servers. */
  suggestions?: boolean;
};

/** GET /api/profile/coverage: empty profile fields ranked by how many questions on your board need them. */
export type ProfileCoverage = {
  fields: { path: string; label: string; questions: number; jobs: number; examples: string[] }[];
  answered: number;
  total: number;
};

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
  /**
   * The site rejected a submit and cleared the form (Lever: "There was an error verifying your application").
   * Refill puts the answers from this run back into the same window.
   */
  wiped: boolean;
  /** Filled, ready for review, window still open, nothing failed or unverified: the app may submit it on approval. */
  submitReady: boolean;
  /** The app pressed Submit by itself (automatic mode). */
  autoSubmitted: boolean;
};

/** Who presses Submit (Settings › Applying). manual: never the app. dashboard: after your approval. auto: by itself when every check passes. */
export const SUBMIT_MODES = ['manual', 'dashboard', 'auto'] as const;
export type SubmitMode = (typeof SUBMIT_MODES)[number];
/** Sites automatic mode may submit to (docs/research/anti-bot-detection.md §1): the rest are fill-and-hand-over only. */
export const AUTO_SUBMIT_SITES = ['greenhouse', 'lever'] as const;
/** Automatic mode: one application per company in this many days (counting unconfirmed and in-flight ones). */
export const COMPANY_COOLDOWN_DAYS = 30;

/** The Applying page shows one row per job: its newest run, with older runs folded under it. */
export type RunGroup<R extends Pick<RunView, 'id' | 'jobId'>> = { latest: R; earlier: R[] };

/** Group runs (newest first) by job, keeping the order of each job's newest run. */
export function groupRunsByJob<R extends Pick<RunView, 'id' | 'jobId'>>(runs: R[]): RunGroup<R>[] {
  const byJob = new Map<number, RunGroup<R>>();
  for (const r of runs) {
    const g = byJob.get(r.jobId);
    if (g) g.earlier.push(r);
    else byJob.set(r.jobId, { latest: r, earlier: [] });
  }
  return [...byJob.values()];
}

/** Whether a run can be removed: finished and not sent (sent runs stop the app from applying twice). */
export function canRemoveRun(r: Pick<RunView, 'state'>): boolean {
  return !ACTIVE_RUN_STATES.includes(r.state) && !SUBMITTED_RUN_STATES.includes(r.state);
}
