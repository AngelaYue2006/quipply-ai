/**
 * The work queue (SPEC "Work queue", docs/recommended-jobs.md §3): jobs to score and applications to fill, owned by
 * the server and processed in-process, so leaving a page or closing the tab loses nothing. Items are only ever added
 * by something you did: marking a job Interested, pulling jobs, or the queue buttons.
 */

/**
 * describe: fetch a job's description (plain HTTP through the existing retrieval, no model), so its keyword match
 * can be computed. score: the AI fit score (one model call). fill: fill an application.
 */
export const WORK_KINDS = ['score', 'fill', 'describe'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/**
 * queued: waiting its turn. running: being worked on. paused: stopped (the app restarted, or you paused the queue);
 * Resume puts it back. done / skipped / failed / cancelled: finished, with the reason in `detail`.
 */
export const WORK_STATES = ['queued', 'running', 'paused', 'done', 'skipped', 'failed', 'cancelled'] as const;
export type WorkState = (typeof WORK_STATES)[number];
export const PENDING_WORK: WorkState[] = ['queued', 'running', 'paused'];

/** At most this many filled forms wait for you (taking over or submitting) before the queue stops filling more. */
export const WAITING_CAP = 5;

/** One confirmation (Start filling, or a fill button) queues at most this many fills. */
export const CONFIRM_FILL_CAP = 25;

/** A job finished filling this recently isn't filled again. */
export const REFILL_COOLDOWN_MS = 24 * 3_600_000;

/** An Interested job waiting in the Ready to fill tray: nothing has been queued for it yet. */
export type ReadyJob = {
  jobId: number;
  company: string;
  title: string;
  atsType: string;
  score: number | null;
  verdict: string | null;
};

export type ReadyToFill = {
  jobs: ReadyJob[];
  /** Fills started today and the daily cap (Settings › Applying). */
  fillsToday: number;
  dailyFillCap: number;
  /** At most this many per click. */
  perClick: number;
  /** Seconds between fills (Settings › Applying). */
  fillSpacingSeconds: number;
  fillMode: 'confirm' | 'immediate' | 'off';
};

export type WorkItemView = {
  id: number;
  jobId: number;
  company: string;
  title: string;
  kind: WorkKind;
  state: WorkState;
  /** Why it was skipped or failed, what it ended with, or what it's doing now. */
  detail: string | null;
  /** Fill items: the run it started. */
  runId: number | null;
  createdAt: number;
  finishedAt: number | null;
};

/** One run of a kind: items added since it began. ok = done; ineligible = stopped by the rules after reading. */
export type QueueBatch = { total: number; done: number; ok: number; ineligible: number; failed: number; running: number };

export type QueueStatus = {
  /** The AI scoring run in progress ("Scoring 120 of 516"). Null when no score is pending. Missing from older servers. */
  scoreBatch?: QueueBatch | null;
  /** The description run in progress ("Reading descriptions 120 of 516"). */
  describeBatch?: QueueBatch | null;
  items: WorkItemView[];
  counts: {
    scoreQueued: number;
    scoreRunning: number;
    fillQueued: number;
    fillRunning: number;
    paused: number;
    /** Filled forms waiting for you to take over or submit. */
    waitingForYou: number;
    /** Score items finished so far (the board refetches when this changes). */
    scoredDone: number;
    /** Description items (optional: older servers don't send them). */
    describeQueued?: number;
    describeRunning?: number;
    describedDone?: number;
    fillDone: number;
    /** Interested jobs in the Ready to fill tray (0 when Settings › fills is off). */
    readyToFill: number;
    /** Fills started today, against `dailyFillCap`. */
    fillsToday: number;
  };
  dailyFillCap: number;
  /** Why fills aren't starting right now, if they aren't. */
  fillBlocked: string | null;
  cap: number;
  concurrency: number;
};
