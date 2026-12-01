import { and, desc, eq, gte, inArray, isNotNull, max, ne } from 'drizzle-orm';
import type { AppConfig } from '../config';
import type { Db } from '../db/client';
import { applyRuns, jobDescriptions, jobMatches, jobs, workItems } from '../db/schema';
import type { RenderPage } from '../browser/render';
import { NO_BROWSER_MESSAGE, browserDisabled } from '../browser/kill-switch';
import { fetchAndStoreDescription } from '../jobs/describe';
import type { Fetcher } from '../jobs/describe/fetchers';
import { liveEligibility } from '../jobs/queries';
import type { LlmClient } from '../llm/client';
import { activeMatcher, isStale, scoreJob } from '../match/service';
import { getProfile } from '../profile/service';
import type { Profile } from '../shared/profile';
import { prefFit } from '../shared/rank';
import { getApplication, prepareApplication } from '../apply/service';
import { cancelRun, executeRun, startRun, type RunDeps } from '../apply/runs';
import { SUBMITTED_RUN_STATES, type RunState } from '../shared/apply';
import {
  CONFIRM_FILL_CAP,
  PENDING_WORK,
  REFILL_COOLDOWN_MS,
  WAITING_CAP,
  type QueueBatch,
  type QueueStatus,
  type ReadyJob,
  type ReadyToFill,
  type WorkItemView,
  type WorkKind,
  type WorkState,
} from '../shared/queue';

/**
 * The work queue (SPEC "Work queue"): scores jobs and fills applications on the server, in this process, so it keeps
 * going when you leave a page. Nothing here runs on a timer. Work is added only by your actions (marking a job
 * Interested, Pull jobs, the queue buttons); the worker then runs until the queue is empty, starting the next item
 * whenever one finishes. After a restart, pending items are paused until you press Resume.
 *
 * - Score items: fetch the description if missing (at most one fetch per site at a time), re-check eligibility with
 *   it (an ineligible job stops before any model call), then one model call. Up to `queueConcurrency` at once.
 *   A rate-limited fetch (HTTP 429) is retried once, at the end of the pass.
 * - Fill items: Greenhouse and Lever jobs you marked Interested that pass eligibility and weren't applied to:
 *   prepare the application, then fill it in the background with Settings › Applying. One at a time, never two for
 *   the same company, and at most WAITING_CAP filled forms waiting for you before it stops filling more.
 * - Spam safety (Settings › Applying): with `fillMode: 'confirm'` (the default) marking Interested only scores; the
 *   job waits in the Ready to fill tray until you confirm, at most CONFIRM_FILL_CAP per click. At most `dailyFillCap`
 *   fills start per local day, and each waits `fillSpacingSeconds` after the previous one finished (an awaited,
 *   cancellable wait inside the running item, not a timer). A job filled in the last 24 hours, or whose form is
 *   waiting for you or was sent, never gets another fill item.
 */

export type QueueDeps = {
  db: Db;
  cfg: AppConfig;
  llm: () => LlmClient;
  fetchImpl: Fetcher;
  render: RenderPage | null;
  runDeps: RunDeps;
  /** Tests: the clock (daily cap, spacing), an abortable sleep (spacing), and the run executor. */
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  executeRun?: typeof executeRun;
};

type Row = typeof workItems.$inferSelect;
type JobRow = typeof jobs.$inferSelect;
type FillResult = { state: WorkState; detail: string | null; runId?: number | null };

const FILL_SITES = new Set(['greenhouse', 'lever']);
/** The Swipe look-ahead: this many cards ahead of you get an AI score. */
export const LOOKAHEAD = 5;
/** Run states that mean a filled form is waiting for you. */
const WAITING_STATES: RunState[] = ['needs_input', 'ready_for_review', 'taking_over', 'submitting'];
/** Run states of a form being filled right now. */
const FILLING_STATES: RunState[] = ['queued', 'opening', 'filling'];

const siteOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

/** An awaited wait inside a running item that Cancel (or Undo) can stop. Not a timer that starts anything. */
function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });
}

function priorityOf(job: JobRow, profile: Profile): number {
  if (job.userStatus === 'interested') return 0;
  return prefFit(job, profile) ? 1 : 2;
}

export class WorkQueue {
  private readonly running = new Map<number, Promise<void>>();
  private readonly fetchingSites = new Set<string>();
  /** Fill items waiting out the spacing, by item id: aborting stops the wait. */
  private readonly pacing = new Map<number, AbortController>();
  private pumping = false;
  /** When the current run of each kind began (its first item added while none was pending). For progress only. */
  private readonly batchSince: Partial<Record<WorkKind, number>> = {};
  private again = false;
  private idleWaiters: (() => void)[] = [];

  constructor(private readonly d: QueueDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  // ---------- adding work (always from something you did) ----------

  /**
   * Add work for jobs. A job already pending for that kind isn't added twice (its priority may rise, e.g. once
   * you mark it Interested). A fill is refused for a job filled in the last 24 hours, or whose form is waiting for
   * you, being filled or was sent (the reason is recorded as a skipped item). `confirmedAt`: you confirmed these
   * fills (the tray or a button). Returns how many items were added.
   */
  enqueue(kind: WorkKind, jobIds: number[], opts: { confirmedAt?: number; priority?: number; resumePaused?: boolean } = {}): number {
    const { db } = this.d;
    const { data: profile } = getProfile(db);
    if (kind !== 'fill') {
      const busy = db.select({ id: workItems.id }).from(workItems).where(and(eq(workItems.kind, kind), inArray(workItems.state, ['queued', 'running']))).get();
      if (!busy) this.batchSince[kind] = Date.now();
    }
    let added = 0;
    let resumed = 0;
    for (const jobId of new Set(jobIds)) {
      const job = db.select().from(jobs).where(eq(jobs.id, jobId)).get();
      if (!job) continue;
      const priority = Math.min(opts.priority ?? 99, priorityOf(job, profile));
      const pending = db
        .select()
        .from(workItems)
        .where(and(eq(workItems.jobId, jobId), eq(workItems.kind, kind), inArray(workItems.state, ['queued', 'paused', 'running'])))
        .get();
      if (pending) {
        if (pending.state !== 'running' && priority < pending.priority) db.update(workItems).set({ priority }).where(eq(workItems.id, pending.id)).run();
        // The look-ahead is you reaching these cards: their paused items (after a restart) run again.
        if (opts.resumePaused && pending.state === 'paused') {
          db.update(workItems).set({ state: 'queued', detail: null }).where(eq(workItems.id, pending.id)).run();
          resumed++;
        }
        continue;
      }
      if (kind === 'fill') {
        const refused = this.refillRefusal(jobId);
        if (refused) {
          const now = this.now();
          db.insert(workItems).values({ jobId, kind, state: 'skipped', priority, sortKey: job.datePosted, detail: refused, finishedAt: now }).run();
          continue;
        }
      }
      db.insert(workItems).values({ jobId, kind, state: 'queued', priority, sortKey: job.datePosted, confirmedAt: kind === 'fill' ? (opts.confirmedAt ?? null) : null }).run();
      added++;
    }
    if (added || resumed) this.kick();
    return added;
  }

  /** Why a job must not get a new fill item, or null. */
  private refillRefusal(jobId: number): string | null {
    const { db } = this.d;
    const recent = db
      .select({ id: workItems.id })
      .from(workItems)
      .where(and(eq(workItems.jobId, jobId), eq(workItems.kind, 'fill'), eq(workItems.state, 'done'), gte(workItems.finishedAt, this.now() - REFILL_COOLDOWN_MS)))
      .get();
    const runs = db.select({ state: applyRuns.state }).from(applyRuns).where(eq(applyRuns.jobId, jobId)).orderBy(desc(applyRuns.id)).all();
    if (runs.some((r) => SUBMITTED_RUN_STATES.includes(r.state))) return 'Already applied';
    const latest = runs[0]?.state;
    if (latest && WAITING_STATES.includes(latest)) return 'Its filled form is waiting for you';
    if (latest && FILLING_STATES.includes(latest)) return 'Its form is being filled right now';
    if (recent) return 'Filled in the last 24 hours';
    return null;
  }

  /**
   * Marked Interested: score it (setting). Its fill waits in the Ready to fill tray (`fillMode: 'confirm'`), is
   * queued now (`'immediate'`, still under the caps), or never (`'off'`).
   */
  onInterested(jobIds: number[]) {
    const { cfg } = this.d;
    if (!jobIds.length) return;
    if (cfg.autoScoreInterested) this.enqueue('score', jobIds);
    if (cfg.fillMode === 'immediate') this.enqueue('fill', jobIds);
  }

  /**
   * Undo or Skip: the job's pending items go, and a running fill stops (its spacing wait ends, or its run is
   * cancelled the way the job panel's Cancel does; a form being submitted is never interrupted).
   */
  onNotInterested(jobIds: number[]): number {
    if (!jobIds.length) return 0;
    const { db } = this.d;
    let n = db
      .update(workItems)
      .set({ state: 'cancelled', detail: 'No longer marked Interested', finishedAt: this.now() })
      .where(and(inArray(workItems.jobId, jobIds), inArray(workItems.state, ['queued', 'paused'])))
      .run().changes;
    const runningFills = db.select().from(workItems).where(and(inArray(workItems.jobId, jobIds), eq(workItems.kind, 'fill'), eq(workItems.state, 'running'))).all();
    for (const it of runningFills) if (this.stopRunningFill(it, 'No longer marked Interested')) n++;
    return n;
  }

  /** Stop a running fill item: end its spacing wait, or cancel its run. False when it can't be stopped now. */
  private stopRunningFill(item: Row, reason: string): boolean {
    const ctl = this.pacing.get(item.id);
    if (ctl) {
      ctl.abort(reason);
      return true;
    }
    const run = this.d.db.select({ state: applyRuns.state }).from(applyRuns).where(and(eq(applyRuns.jobId, item.jobId), isNotNull(applyRuns.active))).get();
    if (run && FILLING_STATES.includes(run.state)) {
      cancelRun(this.d.db, item.jobId);
      return true;
    }
    return false;
  }

  /** After Pull jobs: every new active job that passes the eligibility rules on its listing (setting). */
  onPulled(pullId: number): number {
    const { db, cfg } = this.d;
    if (!cfg.describeAfterPull && !cfg.scoreAfterPull) return 0;
    const { data: profile } = getProfile(db);
    const fresh = db.select().from(jobs).where(and(eq(jobs.firstSeenPullId, pullId), eq(jobs.active, true))).all();
    const ids = fresh.filter((j) => j.userStatus !== 'skipped' && liveEligibility(j, profile, null).blockers.length === 0).map((j) => j.id);
    // Settings › "AI-score all new jobs after a pull" (off by default): a model call per job.
    if (cfg.scoreAfterPull) return this.enqueue('score', ids);
    // Otherwise read their descriptions (no model), so the keyword match ranks them; the AI score comes later
    // (the Swipe look-ahead, Interested, or Score eligible).
    return this.enqueue('describe', ids);
  }

  /**
   * "Read descriptions" (the backlog): every open eligible job you haven't skipped or applied to that has no
   * description and whose last fetch didn't fail. No model.
   */
  describeEligible(): number {
    return this.enqueue('describe', this.undescribedEligible());
  }

  undescribedEligible(): number[] {
    const { db } = this.d;
    const { data: profile } = getProfile(db);
    const rows = db.select({ job: jobs, text: jobDescriptions.text, error: jobDescriptions.error }).from(jobs).leftJoin(jobDescriptions, eq(jobDescriptions.jobId, jobs.id)).where(eq(jobs.active, true)).all();
    return rows
      .filter((r) => r.job.userStatus !== 'skipped' && r.job.userStatus !== 'applied' && !r.text && !r.error)
      .filter((r) => liveEligibility(r.job, profile, null).blockers.length === 0)
      .map((r) => r.job.id);
  }

  /**
   * The Swipe look-ahead: you reached a card, so the next LOOKAHEAD cards that need an AI score get one, first in
   * line. `deckIds` is the deck from your current card on, in order; the first LOOKAHEAD of them that are open,
   * not skipped or applied, eligible (or overridden) and without a current score are queued, and nothing else.
   * Returns the job ids queued (or already pending).
   */
  lookahead(deckIds: number[]): number[] {
    const { db, cfg } = this.d;
    const { data: profile, version } = getProfile(db);
    const matcherVersion = activeMatcher(db, cfg, this.lazyLlm()).version;
    const picked: number[] = [];
    for (const id of deckIds) {
      if (picked.length >= LOOKAHEAD) break;
      const r = db.select({ job: jobs, match: jobMatches, text: jobDescriptions.text, error: jobDescriptions.error }).from(jobs).leftJoin(jobMatches, eq(jobMatches.jobId, jobs.id)).leftJoin(jobDescriptions, eq(jobDescriptions.jobId, jobs.id)).where(eq(jobs.id, id)).get();
      if (!r || !r.job.active || r.job.userStatus === 'skipped' || r.job.userStatus === 'applied') continue;
      if (r.match?.status === 'scored' && !isStale(r.match, version, matcherVersion) && r.match.result.verdict !== 'ineligible') continue;
      if (!r.text && r.error) continue; // its description couldn't be fetched; scoring would fail the same way
      if (liveEligibility(r.job, profile, r.text ?? null).blockers.length) continue;
      picked.push(id);
    }
    if (picked.length) this.enqueue('score', picked, { priority: 0, resumePaused: true });
    return picked;
  }

  /**
   * "Score eligible": every open job you haven't skipped or applied to that passes eligibility (or that you marked
   * eligible anyway) and has no current score: unscored, out of date (profile or matcher changed), failed, or
   * recorded as ineligible but eligible now. Jobs whose description couldn't be fetched are left out unless
   * `retryFailed` (they'd fail the same way); they're counted in `couldNotFetch`.
   */
  scoreEligible(opts: { retryFailed?: boolean } = {}): number {
    return this.enqueue('score', this.unscoredEligible(opts).ids);
  }

  /** The jobs "Score eligible" would queue now, and how many it leaves out because their description failed. */
  unscoredEligible(opts: { retryFailed?: boolean } = {}): { ids: number[]; couldNotFetch: number } {
    const { db, cfg } = this.d;
    const { data: profile, version } = getProfile(db);
    const matcherVersion = activeMatcher(db, cfg, this.lazyLlm()).version;
    const rows = db.select({ job: jobs, match: jobMatches, text: jobDescriptions.text, error: jobDescriptions.error }).from(jobs).leftJoin(jobMatches, eq(jobMatches.jobId, jobs.id)).leftJoin(jobDescriptions, eq(jobDescriptions.jobId, jobs.id)).where(eq(jobs.active, true)).all();
    const wanted = rows
      .filter((r) => r.job.userStatus !== 'skipped' && r.job.userStatus !== 'applied')
      .filter((r) => !(r.match?.status === 'scored' && !isStale(r.match, version, matcherVersion) && r.match.result.verdict !== 'ineligible'))
      .filter((r) => liveEligibility(r.job, profile, r.text ?? null).blockers.length === 0);
    const failed = (r: (typeof wanted)[number]) => !r.text && Boolean(r.error);
    const ids = wanted.filter((r) => opts.retryFailed || !failed(r)).map((r) => r.job.id);
    return { ids, couldNotFetch: opts.retryFailed ? 0 : wanted.filter(failed).length };
  }

  /**
   * The Ready to fill tray: Interested, open, eligible Greenhouse or Lever jobs with no fill pending, none finished
   * in the last 24 hours, and no form waiting for you or sent. Best score first. Empty when fills are off.
   */
  readyToFill(): ReadyToFill {
    const { db, cfg } = this.d;
    const base = { fillsToday: this.fillsToday(), dailyFillCap: cfg.dailyFillCap, perClick: CONFIRM_FILL_CAP, fillMode: cfg.fillMode, fillSpacingSeconds: cfg.fillSpacingSeconds };
    if (cfg.fillMode === 'off') return { jobs: [], ...base };
    const { data: profile } = getProfile(db);
    const rows = db
      .select({ job: jobs, text: jobDescriptions.text, match: jobMatches })
      .from(jobs)
      .leftJoin(jobDescriptions, eq(jobDescriptions.jobId, jobs.id))
      .leftJoin(jobMatches, eq(jobMatches.jobId, jobs.id))
      .where(and(eq(jobs.userStatus, 'interested'), eq(jobs.active, true)))
      .all()
      .filter((r) => FILL_SITES.has(r.job.atsType));
    const pending = new Set(
      db.select({ jobId: workItems.jobId }).from(workItems).where(and(eq(workItems.kind, 'fill'), inArray(workItems.state, PENDING_WORK))).all().map((r) => r.jobId),
    );
    const out: (ReadyJob & { posted: number })[] = [];
    for (const r of rows) {
      if (pending.has(r.job.id)) continue;
      if (liveEligibility(r.job, profile, r.text ?? null).blockers.length) continue;
      if (this.refillRefusal(r.job.id)) continue;
      const scored = r.match?.status === 'scored';
      out.push({ jobId: r.job.id, company: r.job.company, title: r.job.title, atsType: r.job.atsType, score: scored ? (r.match!.result.score ?? null) : null, verdict: scored ? (r.match!.result.verdict ?? null) : null, posted: r.job.datePosted });
    }
    out.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.posted - a.posted);
    return { jobs: out.map(({ posted: _posted, ...j }) => j), ...base };
  }

  /**
   * You confirmed filling these jobs (the tray's Start filling, or a fill button): queue at most CONFIRM_FILL_CAP of
   * them that are in the tray, marked confirmed, each scored first when it isn't. Returns how many fills were queued.
   */
  confirmFill(jobIds: number[]): number {
    const { db } = this.d;
    const ready = new Set(this.readyToFill().jobs.map((j) => j.jobId));
    const ids = [...new Set(jobIds)].filter((id) => ready.has(id)).slice(0, CONFIRM_FILL_CAP);
    if (!ids.length) return 0;
    const scored = new Set(db.select({ jobId: jobMatches.jobId }).from(jobMatches).where(and(eq(jobMatches.status, 'scored'), inArray(jobMatches.jobId, ids))).all().map((r) => r.jobId));
    this.enqueue('score', ids.filter((id) => !scored.has(id)));
    return this.enqueue('fill', ids, { confirmedAt: this.now() });
  }

  // ---------- controls ----------

  /** Cancel a queued or paused item, or stop a running fill (its spacing wait, or its run before it's submitted). */
  cancel(itemId: number): boolean {
    const { db } = this.d;
    const r = db.update(workItems).set({ state: 'cancelled', detail: 'Cancelled by you', finishedAt: this.now() }).where(and(eq(workItems.id, itemId), inArray(workItems.state, ['queued', 'paused']))).run();
    if (r.changes > 0) return true;
    const item = db.select().from(workItems).where(eq(workItems.id, itemId)).get();
    return item?.state === 'running' && item.kind === 'fill' ? this.stopRunningFill(item, 'Cancelled by you') : false;
  }

  pauseAll(): number {
    return this.d.db.update(workItems).set({ state: 'paused', detail: 'Paused by you' }).where(eq(workItems.state, 'queued')).run().changes;
  }

  resumeAll(): number {
    const n = this.d.db.update(workItems).set({ state: 'queued', detail: null }).where(eq(workItems.state, 'paused')).run().changes;
    if (n) this.kick();
    return n;
  }

  clearFinished(): number {
    return this.d.db.delete(workItems).where(inArray(workItems.state, ['done', 'skipped', 'failed', 'cancelled'])).run().changes;
  }

  /** After a restart nothing resumes by itself: queued and running items become paused (Resume restarts them). */
  pauseAfterRestart(): number {
    return this.d.db
      .update(workItems)
      .set({ state: 'paused', detail: 'The app restarted; press Resume queue to continue' })
      .where(inArray(workItems.state, ['queued', 'running']))
      .run().changes;
  }

  // ---------- status ----------

  /** Filled forms waiting for you: each job's latest run, if it's filled and not yet sent or closed. */
  waitingForYou(): number {
    const latest = this.d.db
      .select({ jobId: applyRuns.jobId, id: applyRuns.id, state: applyRuns.state })
      .from(applyRuns)
      .orderBy(desc(applyRuns.id))
      .all();
    const seen = new Set<number>();
    let n = 0;
    for (const r of latest) {
      if (seen.has(r.jobId)) continue;
      seen.add(r.jobId);
      if (WAITING_STATES.includes(r.state)) n++;
    }
    return n;
  }

  /**
   * Fills started since local midnight (the daily cap counts these): running, done or failed ones, and cancelled ones
   * that had opened a form. Skipped ones (closed, applied, ineligible) and ones cancelled while waiting don't count.
   */
  fillsToday(): number {
    const dayStart = new Date(this.now());
    dayStart.setHours(0, 0, 0, 0);
    return this.d.db
      .select({ state: workItems.state, runId: workItems.runId })
      .from(workItems)
      .where(and(eq(workItems.kind, 'fill'), gte(workItems.startedAt, dayStart.getTime()), inArray(workItems.state, ['running', 'done', 'failed', 'cancelled'])))
      .all()
      .filter((r) => r.state !== 'cancelled' || r.runId !== null).length;
  }

  private fillBlockedReason(): string | null {
    const { cfg } = this.d;
    const active = this.d.db.select({ id: applyRuns.id, state: applyRuns.state }).from(applyRuns).where(isNotNull(applyRuns.active)).get();
    if (active && !this.isQueueRun(active.id)) return active.state === 'taking_over' ? 'You have a form open in a window; filling continues when you finish or close it.' : 'Another application is being filled or submitted.';
    const waiting = this.waitingForYou();
    if (waiting >= WAITING_CAP) return `${waiting} filled forms are waiting for you; filling continues when you submit, remove or close one.`;
    if (this.fillsToday() >= cfg.dailyFillCap) return `Daily fill cap reached (${cfg.dailyFillCap}). Raise it in Settings, or continue tomorrow.`;
    return null;
  }

  private isQueueRun(runId: number): boolean {
    return Boolean(this.d.db.select({ id: workItems.id }).from(workItems).where(and(eq(workItems.runId, runId), eq(workItems.state, 'running'))).get());
  }

  status(limit = 60): QueueStatus {
    const { db, cfg } = this.d;
    const rows = db
      .select({ item: workItems, company: jobs.company, title: jobs.title })
      .from(workItems)
      .innerJoin(jobs, eq(jobs.id, workItems.jobId))
      .orderBy(desc(workItems.id))
      .all();
    const count = (kind: WorkKind, state: WorkState) => rows.filter((r) => r.item.kind === kind && r.item.state === state).length;
    const pending = rows.filter((r) => PENDING_WORK.includes(r.item.state));
    const finished = rows.filter((r) => !PENDING_WORK.includes(r.item.state)).slice(0, limit);
    const view = (r: (typeof rows)[number]): WorkItemView => ({ id: r.item.id, jobId: r.item.jobId, company: r.company, title: r.title, kind: r.item.kind, state: r.item.state, detail: r.item.detail, runId: r.item.runId, createdAt: r.item.createdAt, finishedAt: r.item.finishedAt });
    const hasQueuedFill = rows.some((r) => r.item.kind === 'fill' && r.item.state === 'queued');
    // This scoring run: every score item added since the oldest one still pending ("Scoring 120 of 516").
    // The run of each kind in progress ("Scoring 120 of 516"): items added since the oldest one still pending.
    const batchOf = (kind: WorkKind): QueueBatch | null => {
      const open = pending.filter((r) => r.item.kind === kind && r.item.state !== 'paused');
      if (!open.length) return null;
      const since = Math.min(this.batchSince[kind] ?? Infinity, ...open.map((r) => r.item.createdAt));
      const batch = rows.filter((r) => r.item.kind === kind && r.item.createdAt >= since && r.item.state !== 'paused');
      const ended = batch.filter((r) => !PENDING_WORK.includes(r.item.state));
      return {
        total: batch.length,
        done: ended.length,
        ok: ended.filter((r) => r.item.state === 'done').length,
        ineligible: ended.filter((r) => r.item.state === 'skipped' && r.item.detail?.startsWith('Ineligible')).length,
        failed: ended.filter((r) => r.item.state === 'failed').length,
        running: batch.filter((r) => r.item.state === 'running').length,
      };
    };
    return {
      scoreBatch: batchOf('score'),
      describeBatch: batchOf('describe'),
      items: [...pending.sort((a, b) => a.item.priority - b.item.priority || b.item.sortKey - a.item.sortKey || a.item.id - b.item.id), ...finished].map(view),
      counts: {
        scoreQueued: count('score', 'queued'),
        scoreRunning: count('score', 'running'),
        fillQueued: count('fill', 'queued'),
        fillRunning: count('fill', 'running'),
        paused: rows.filter((r) => r.item.state === 'paused').length,
        waitingForYou: this.waitingForYou(),
        scoredDone: rows.filter((r) => r.item.kind === 'score' && !PENDING_WORK.includes(r.item.state)).length,
        describeQueued: count('describe', 'queued'),
        describeRunning: count('describe', 'running'),
        describedDone: rows.filter((r) => r.item.kind === 'describe' && !PENDING_WORK.includes(r.item.state)).length,
        fillDone: rows.filter((r) => r.item.kind === 'fill' && !PENDING_WORK.includes(r.item.state)).length,
        readyToFill: this.readyToFill().jobs.length,
        fillsToday: this.fillsToday(),
      },
      dailyFillCap: cfg.dailyFillCap,
      fillBlocked: hasQueuedFill ? this.fillBlockedReason() : null,
      cap: WAITING_CAP,
      concurrency: cfg.queueConcurrency,
    };
  }

  /** Resolves when nothing is running and nothing runnable is queued (tests, and a clean shutdown). */
  idle(): Promise<void> {
    if (this.running.size === 0 && !this.pumping) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  // ---------- the worker ----------

  private lazyLlm(): LlmClient {
    return { complete: (req) => this.d.llm().complete(req) };
  }

  /** Start whatever can start now. Called when work is added or resumed and whenever an item finishes. */
  kick(): void {
    if (this.pumping) {
      this.again = true;
      return;
    }
    this.pumping = true;
    queueMicrotask(() => {
      try {
        do {
          this.again = false;
          this.pump();
        } while (this.again);
      } finally {
        this.pumping = false;
        if (this.running.size === 0) for (const r of this.idleWaiters.splice(0)) r();
      }
    });
  }

  private pump() {
    const { db, cfg } = this.d;
    const queued = db.select({ item: workItems, url: jobs.url, company: jobs.company }).from(workItems).innerJoin(jobs, eq(jobs.id, workItems.jobId)).where(eq(workItems.state, 'queued')).all();
    queued.sort((a, b) => a.item.priority - b.item.priority || b.item.sortKey - a.item.sortKey || a.item.id - b.item.id);
    const runningRows = db.select().from(workItems).where(eq(workItems.state, 'running')).all();
    let scoring = runningRows.filter((r) => r.kind === 'score').length;
    let describing = runningRows.filter((r) => r.kind === 'describe').length;
    let filling = runningRows.filter((r) => r.kind === 'fill').length;
    let fillBlocked: string | false | undefined;

    for (const { item, url, company } of queued) {
      if (item.kind === 'score') {
        if (scoring >= cfg.queueConcurrency) continue;
        const site = siteOf(url);
        const hasText = Boolean(db.select({ t: jobDescriptions.text }).from(jobDescriptions).where(eq(jobDescriptions.jobId, item.jobId)).get()?.t);
        if (!hasText && this.fetchingSites.has(site)) continue; // one description fetch per site at a time
        if (!hasText) this.fetchingSites.add(site);
        scoring++;
        this.start(item, () => this.runScore(item, hasText ? null : site));
      } else if (item.kind === 'describe') {
        if (describing >= cfg.queueConcurrency) continue;
        const site = siteOf(url);
        const hasText = Boolean(db.select({ t: jobDescriptions.text }).from(jobDescriptions).where(eq(jobDescriptions.jobId, item.jobId)).get()?.t);
        if (!hasText && this.fetchingSites.has(site)) continue; // one description fetch per site at a time
        if (!hasText) this.fetchingSites.add(site);
        describing++;
        this.start(item, () => this.runDescribe(item, hasText ? null : site));
      } else {
        if (filling >= 1) continue;
        // Its score first, when one is pending.
        const scorePending = db.select({ id: workItems.id }).from(workItems).where(and(eq(workItems.jobId, item.jobId), eq(workItems.kind, 'score'), inArray(workItems.state, ['queued', 'running']))).get();
        if (scorePending) continue;
        fillBlocked ??= this.fillBlockedReason() ?? false;
        if (fillBlocked) continue;
        if (this.companyBusy(company, item.jobId)) continue;
        filling++;
        this.start(item, () => this.runFill(item));
      }
    }
  }

  /** Another job at the same company is being filled, waiting for you, or being submitted. */
  private companyBusy(company: string, jobId: number): boolean {
    const { db } = this.d;
    const others = db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.company, company), ne(jobs.id, jobId))).all().map((r) => r.id);
    if (!others.length) return false;
    const runningFill = db.select({ id: workItems.id }).from(workItems).where(and(inArray(workItems.jobId, others), eq(workItems.kind, 'fill'), eq(workItems.state, 'running'))).get();
    if (runningFill) return true;
    const runs = db.select({ jobId: applyRuns.jobId, state: applyRuns.state }).from(applyRuns).where(inArray(applyRuns.jobId, others)).orderBy(desc(applyRuns.id)).all();
    const seen = new Set<number>();
    for (const r of runs) {
      if (seen.has(r.jobId)) continue;
      seen.add(r.jobId);
      if (WAITING_STATES.includes(r.state) || FILLING_STATES.includes(r.state)) return true;
    }
    return false;
  }

  private start(item: Row, work: () => Promise<FillResult | 'requeued'>) {
    const { db } = this.d;
    db.update(workItems).set({ state: 'running', startedAt: this.now(), detail: item.kind === 'score' ? 'scoring' : 'preparing the application' }).where(eq(workItems.id, item.id)).run();
    const p = work()
      .catch((err): FillResult => ({ state: 'failed', detail: err instanceof Error ? err.message.split('\n')[0]! : String(err) }))
      .then((r) => {
        if (r === 'requeued') return;
        db.update(workItems).set({ state: r.state, detail: r.detail, finishedAt: this.now(), ...(r.runId ? { runId: r.runId } : {}) }).where(eq(workItems.id, item.id)).run();
      })
      .finally(() => {
        this.running.delete(item.id);
        this.kick();
      });
    this.running.set(item.id, p);
  }

  private async runScore(item: Row, fetchingSite: string | null): Promise<{ state: WorkState; detail: string | null } | 'requeued'> {
    const { db, cfg, fetchImpl, render } = this.d;
    try {
      const job = db.select().from(jobs).where(eq(jobs.id, item.jobId)).get();
      if (!job || !job.active) return { state: 'skipped', detail: 'The posting is closed' };
      if (job.userStatus === 'skipped') return { state: 'skipped', detail: 'You skipped this job' };
      const matcher = activeMatcher(db, cfg, this.lazyLlm());
      const { data: profile, version } = getProfile(db);
      const existing = db.select().from(jobMatches).where(eq(jobMatches.jobId, item.jobId)).get();
      if (existing?.status === 'scored' && !isStale(existing, version, matcher.version) && existing.result.verdict !== 'ineligible') return { state: 'skipped', detail: 'Already scored' };

      let text = db.select({ t: jobDescriptions.text }).from(jobDescriptions).where(eq(jobDescriptions.jobId, item.jobId)).get()?.t ?? null;
      let fetchError: string | null = null;
      if (!text) {
        const got = await fetchAndStoreDescription(db, item.jobId, fetchImpl, render);
        if (!got.ok) {
          // Rate-limited: try once more at the end of this pass (never a tight retry).
          if (/HTTP 429/.test(got.message) && item.attempts === 0) {
            db.update(workItems).set({ state: 'queued', priority: 9, attempts: 1, detail: 'The site asked to slow down; trying again at the end', startedAt: null }).where(eq(workItems.id, item.id)).run();
            return 'requeued';
          }
          fetchError = got.message;
        }
        text = db.select({ t: jobDescriptions.text }).from(jobDescriptions).where(eq(jobDescriptions.jobId, item.jobId)).get()?.t ?? null;
      }
      if (fetchingSite) {
        this.fetchingSites.delete(fetchingSite);
        fetchingSite = null;
        this.kick();
      }
      if (!text) return { state: 'failed', detail: `No description: ${fetchError ?? 'none found'}` };
      // Eligibility again, now with the description: an ineligible job never reaches the model.
      const blockers = liveEligibility(job, profile, text).blockers;
      if (blockers.length) {
        await scoreJob(db, matcher, item.jobId); // records "ineligible" with the rules' reasons; no model call
        return { state: 'skipped', detail: `Ineligible: ${blockers.map((b) => b.detail).join('; ').slice(0, 200)}` };
      }
      const result = await scoreJob(db, matcher, item.jobId);
      if (result.status !== 'scored') return { state: 'failed', detail: result.warnings[0] ?? 'Scoring failed' };
      return { state: 'done', detail: `Scored ${result.score ?? ''}${result.verdict ? ` (${result.verdict})` : ''}`.trim() };
    } finally {
      if (fetchingSite) this.fetchingSites.delete(fetchingSite);
    }
  }

  /** Fetch one description (no model), then check eligibility with it. The keyword match is computed on load. */
  private async runDescribe(item: Row, fetchingSite: string | null): Promise<FillResult | 'requeued'> {
    const { db, fetchImpl, render } = this.d;
    try {
      const job = db.select().from(jobs).where(eq(jobs.id, item.jobId)).get();
      if (!job || !job.active) return { state: 'skipped', detail: 'The posting is closed' };
      if (job.userStatus === 'skipped') return { state: 'skipped', detail: 'You skipped this job' };
      if (!fetchingSite) return { state: 'skipped', detail: 'Already has a description' };
      const got = await fetchAndStoreDescription(db, item.jobId, fetchImpl, render);
      if (!got.ok) {
        if (/HTTP 429/.test(got.message) && item.attempts === 0) {
          db.update(workItems).set({ state: 'queued', priority: 9, attempts: 1, detail: 'The site asked to slow down; trying again at the end', startedAt: null }).where(eq(workItems.id, item.id)).run();
          return 'requeued';
        }
        return { state: 'failed', detail: `No description: ${got.message}` };
      }
      const text = db.select({ t: jobDescriptions.text }).from(jobDescriptions).where(eq(jobDescriptions.jobId, item.jobId)).get()?.t ?? null;
      const blockers = liveEligibility(job, getProfile(db).data, text).blockers;
      if (blockers.length) return { state: 'skipped', detail: `Ineligible: ${blockers.map((b) => b.detail).join('; ').slice(0, 200)}` };
      return { state: 'done', detail: 'Description read' };
    } finally {
      if (fetchingSite) this.fetchingSites.delete(fetchingSite);
    }
  }

  /** The checks a fill repeats before each step that touches a job site: still wanted, open, allowed, not sent, eligible. */
  private fillCheck(jobId: number): FillResult | null {
    const { db } = this.d;
    const job = db.select().from(jobs).where(eq(jobs.id, jobId)).get();
    if (!job || !job.active) return { state: 'skipped', detail: 'The posting is closed' };
    if (job.userStatus !== 'interested') return { state: 'skipped', detail: 'No longer marked Interested' };
    if (!FILL_SITES.has(job.atsType)) return { state: 'skipped', detail: 'Filling covers Greenhouse and Lever so far' };
    const sent = db.select({ state: applyRuns.state }).from(applyRuns).where(eq(applyRuns.jobId, jobId)).all().some((r) => SUBMITTED_RUN_STATES.includes(r.state));
    if (sent) return { state: 'skipped', detail: 'Already applied' };
    const { data: profile } = getProfile(db);
    const text = db.select({ t: jobDescriptions.text }).from(jobDescriptions).where(eq(jobDescriptions.jobId, jobId)).get()?.t ?? null;
    const blockers = liveEligibility(job, profile, text).blockers;
    if (blockers.length) return { state: 'skipped', detail: `Ineligible: ${blockers.map((b) => b.detail).join('; ').slice(0, 200)}` };
    return null;
  }

  /** How long this fill must still wait after the previous fill that opened a browser finished (Settings spacing). */
  private spacingLeft(itemId: number): number {
    const spacing = this.d.cfg.fillSpacingSeconds * 1000;
    if (spacing <= 0) return 0;
    const last = this.d.db
      .select({ at: max(workItems.finishedAt) })
      .from(workItems)
      .where(and(eq(workItems.kind, 'fill'), isNotNull(workItems.runId), ne(workItems.id, itemId)))
      .get()?.at;
    return last ? Math.max(0, last + spacing - this.now()) : 0;
  }

  private async runFill(item: Row): Promise<FillResult> {
    const { db, fetchImpl } = this.d;
    const first = this.fillCheck(item.jobId);
    if (first) return first;
    // QUIPPLY_NO_BROWSER=1 (scratch and QA servers): stop before reading the form or opening anything.
    if (browserDisabled()) return { state: 'failed', detail: NO_BROWSER_MESSAGE };

    // Spacing between fills: wait here, inside the running item (Cancel or Undo ends the wait).
    const waitMs = this.spacingLeft(item.id);
    if (waitMs > 0) {
      const ctl = new AbortController();
      this.pacing.set(item.id, ctl);
      db.update(workItems).set({ detail: `pacing: waiting ${Math.ceil(waitMs / 1000)}s` }).where(eq(workItems.id, item.id)).run();
      try {
        await (this.d.sleep ?? abortableSleep)(waitMs, ctl.signal);
      } catch (err) {
        if (!ctl.signal.aborted) throw err;
      } finally {
        this.pacing.delete(item.id);
      }
      if (ctl.signal.aborted) return { state: 'cancelled', detail: String(ctl.signal.reason ?? 'Cancelled by you') };
      const again = this.fillCheck(item.jobId);
      if (again) return again;
      db.update(workItems).set({ detail: 'preparing the application' }).where(eq(workItems.id, item.id)).run();
    }

    await prepareApplication(db, item.jobId, { fetchImpl });
    const app = getApplication(db, item.jobId);
    if (app.state !== 'planned') return { state: 'failed', detail: app.state === 'error' ? app.error : 'The form could not be read' };
    // Undo may have arrived while the form was being read.
    const beforeRun = this.fillCheck(item.jobId);
    if (beforeRun) return beforeRun;
    db.update(workItems).set({ detail: 'filling the form' }).where(eq(workItems.id, item.id)).run();
    const { run, started } = startRun(db, item.jobId, { allowIncomplete: true });
    db.update(workItems).set({ runId: run.id }).where(eq(workItems.id, item.id)).run();
    const done = started ? await (this.d.executeRun ?? executeRun)(db, run.id, this.d.runDeps) : run;
    const label: Partial<Record<RunState, string>> = {
      ready_for_review: 'Filled: ready for your review',
      needs_input: 'Filled: some fields need you',
      submitted: 'Filled and submitted',
      taking_over: 'Filled; handed to you',
      submit_unconfirmed: 'Sent, not confirmed',
      cancelled: 'Cancelled while filling',
    };
    const state: WorkState = done.state === 'cancelled' ? 'cancelled' : done.state === 'failed' ? 'failed' : 'done';
    return { state, detail: label[done.state] ?? done.error ?? done.state, runId: run.id };
  }
}

/** Mark Interested / undo / skip, as one call for the job routes. Pass only the jobs whose status really changed. */
export function statusChanged(queue: WorkQueue, jobIds: number[], status: string) {
  if (!jobIds.length) return;
  if (status === 'interested') queue.onInterested(jobIds);
  else queue.onNotInterested(jobIds);
}

export { PENDING_WORK };
