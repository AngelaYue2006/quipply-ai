import path from 'node:path';
import { mkdirSync, rmSync } from 'node:fs';
import { and, desc, eq, gte, inArray, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client';
import { applyRuns, jobs, resumes, workItems } from '../db/schema';
import { fieldsForYou, outlineFields, watchSubmit, watchSubmitRaw, watchTakeover, watchTakeoverRaw, type SubmitOutcome, type TakeoverOutcome } from './takeover';
import { parseGreenhouseUrl, parseLeverUrl } from '../jobs/describe/fetchers';
import type { Page } from 'playwright';
import type { FieldResult, FillStatus, RunState, RunStep, RunSummary, RunView, SubmitMode } from '../shared/apply';
import { ACTIVE_RUN_STATES, AUTO_SUBMIT_SITES, COMPANY_COOLDOWN_DAYS, SUBMITTED_RUN_STATES } from '../shared/apply';
import { UserError } from '../profile/resumes';
import { getProfile } from '../profile/service';
import type { OpenPage, PageSession } from '../browser/session';
import type { LlmClient } from '../llm/client';
import { Human } from '../browser/human';
import { createRng } from '../browser/human/rng';
import { releaseGuards } from '../browser/write-guard';
import { clickCodeSubmit, clickSubmitButton, submitButton, SUBMIT_BUTTONS } from '../browser/safe-click';
import { CODE_INPUT_BOX, MARK_CODE_SUBMIT, pressSubmitRaw, typeRaw } from '../browser/submit';
import { waitForVerification, type EmailFind, type MailSource } from '../email';
import { hostMatches } from '../email/extract';
import type { Box } from '../browser/human/pointer';
import { currentPlan, savedAnswers } from './service';
import { hostedFormUrl, openAndFillGreenhouse } from './greenhouse-fill';
import { agentFormUrl, openAndFillWithAgent, type AgentLlm } from './agent';
import { verifyFilled } from './verify';

/**
 * Filling runs. One run at a time across the app, at most one active run per job (enforced by a unique index), every
 * state saved before the next step.
 *
 * Who presses Submit is the setting submitMode (SPEC, V2 hard rules):
 * - manual: never the app. You submit in the takeover window.
 * - dashboard: the app presses it once, after you approve every answer in the dashboard (submitRun).
 * - auto: the app presses it by itself after a background fill, only when every check in autoSubmitBlocker passes.
 * Before any press: `submitting` is saved, every answer is read back again, Playwright disconnects (no CDP Runtime
 * for the CAPTCHA to see), and the press is plain mouse input. A CAPTCHA, an error on the page or a refusal hands the
 * window to you; nothing is ever retried.
 */

type RunRow = typeof applyRuns.$inferSelect;
/** allowAiChosen: automatic submit may send AI-chosen answers (Settings › Applying, off by default). */
export type RunSettings = { submitMode: SubmitMode; autoSubmitDailyCap: number; humanInput: boolean; allowAiChosen?: boolean };
/**
 * openPage: the hidden browser for background runs. openVisible: the window for a takeover. openOnScreen: background
 * runs that may submit by themselves (an off-screen window is itself a bot signal, research S6).
 * uploadSetupWaitMs: how long to wait for the upload widget's settings request to start (tests with a saved page use 0).
 * agent: the model for the apply agent (Lever so far); without it, questions the rules don't know wait for you.
 * strictWrites: block every write request in background runs, uploads included (live checks).
 * agentWaitMs: how long the agent waits for uploads and suggestion lists (tests use small numbers).
 * settings: read at run time (Settings › Applying); without it: manual submits and direct (non-human) input.
 * humanSpeed: delay multiplier for human-like input (1 real time; tests use 0).
 * pollMs / confirmMs: how often a detached window is checked, and how long to wait for a confirmation (tests).
 */
export type RunDeps = {
  openPage: OpenPage;
  openVisible?: OpenPage;
  openOnScreen?: OpenPage;
  dataDir: string;
  uploadSetupWaitMs?: number;
  agent?: { client: () => LlmClient; model: () => string };
  strictWrites?: boolean;
  agentWaitMs?: number;
  settings?: () => RunSettings;
  humanSpeed?: number;
  pollMs?: number;
  confirmMs?: number;
  /**
   * Verification emails (Settings › Email, src/email/). Read only while a run is waiting for a code or link, for at
   * most waitMs (10 minutes). Without it, a code request hands the window to you.
   */
  email?: { source: () => MailSource | null; senderDomains: () => string[]; waitMs?: number };
  /** Called when a run's outcome is settled (a takeover ended, a submit finished, a run was removed): the queue may continue. */
  onRunSettled?: () => void;
};

const settingsOf = (deps: RunDeps): RunSettings => deps.settings?.() ?? { submitMode: 'manual', autoSubmitDailyCap: 15, humanInput: false };

/** Which filler handles a job: Greenhouse's scripted filler, or the apply agent (Lever so far). */
export function fillerFor(jobUrl: string): 'greenhouse' | 'agent' | null {
  if (hostedFormUrl(jobUrl)) return 'greenhouse';
  if (agentFormUrl(jobUrl)) return 'agent';
  return null;
}

/** The site, for the submit-button checks and automatic mode's allowed list. */
function siteName(jobUrl: string): 'greenhouse' | 'lever' | null {
  if (parseGreenhouseUrl(jobUrl)) return 'greenhouse';
  if (parseLeverUrl(jobUrl)) return 'lever';
  return null;
}

/** Where the application is sent, for the takeover watcher. */
function siteOf(jobUrl: string): { host: RegExp; jobId: string } {
  const gh = parseGreenhouseUrl(jobUrl);
  if (gh) return { host: /(^|\.)greenhouse\.io$/, jobId: gh.jobId };
  return { host: /(^|\.)lever\.co$/, jobId: parseLeverUrl(jobUrl)?.postingId ?? '' };
}

/** Open takeover windows, so "Close window" in the dashboard can close them. In memory: a restart closes them anyway. */
const openWindows = new Map<number, () => Promise<void>>();
/** The session behind each open takeover window, for Refill. */
const takeoverSessions = new Map<number, PageSession>();
/** Runs whose window shows a form the site cleared after a rejected submit; Refill puts the answers back. */
const wipedRuns = new Set<number>();
/** An emailed code or link found for a run you're finishing yourself (manual mode), for the job panel's copy button. */
const runEmail = new Map<number, EmailFind>();
/** Stops a run's email wait when its window closes. */
const emailWaits = new Map<number, AbortController>();

/** Allowed clock skew between Gmail's Date header and this computer when reading "since the run started waiting". */
const EMAIL_SKEW_MS = 2 * 60_000;

/**
 * Read Gmail (read-only) for this run's code or link, logging each step without any email content: sender domain,
 * what was found, the masked code. Only while the run waits; never in the background.
 */
async function readEmail(db: Db, runId: number, deps: RunDeps, cur: Current, want: 'code' | 'link', since: number, signal?: AbortSignal): Promise<{ find: EmailFind | null; why: string }> {
  const source = deps.email?.source() ?? null;
  if (!source) return { find: null, why: "Email isn't connected (Settings › Email), so the app can't read the code" };
  step(db, runId, 'info', `The site sent you an email (${want === 'code' ? 'a code' : 'a verification link'}). Reading Gmail for up to 10 minutes: read-only, only allowlisted senders, only mail about ${cur.job.company}.`);
  try {
    const find = await waitForVerification(source, {
      since: new Date(since - EMAIL_SKEW_MS),
      job: { company: cur.job.company, site: siteName(cur.job.url) },
      want,
      senderDomains: deps.email!.senderDomains(),
      timeoutMs: deps.email!.waitMs,
      signal,
      audit: (a) =>
        void step(db, runId, 'info', a.kind === 'ignored' ? `Email from ${a.senderDomain} ignored: ${a.detail}` : `Email from ${a.senderDomain}: ${a.detail}`),
    });
    return { find, why: find ? '' : signal?.aborted ? 'Stopped waiting for the email' : 'No code arrived within 10 minutes' };
  } catch {
    return { find: null, why: "Couldn't read Gmail (check Settings › Email › Test connection)" };
  } finally {
    await source.close().catch(() => undefined);
  }
}

/** Manual mode: the page asks for a code while you finish it; find it so the job panel can show it with a copy button. */
function emailForTakeover(db: Db, runId: number, deps: RunDeps, cur: Current, what: 'code' | 'link') {
  if (!deps.email || emailWaits.has(runId)) return;
  const ctl = new AbortController();
  emailWaits.set(runId, ctl);
  void readEmail(db, runId, deps, cur, what, Date.now(), ctl.signal).then(({ find, why }) => {
    emailWaits.delete(runId);
    if (find) {
      runEmail.set(runId, find);
      step(db, runId, 'info', find.kind === 'code' ? `Code received: ${find.masked} (from ${find.senderDomain}). Copy it from the job panel into the window.` : `Verification link received from ${find.senderDomain}. Open it from the job panel.`);
    } else if (!ctl.signal.aborted) step(db, runId, 'info', `${why}. Check your inbox yourself.`);
  });
}

/** The code or link found for a job's open window (manual mode), for the copy button. */
export function emailFoundFor(db: Db, jobId: number): EmailFind | null {
  const row = db.select({ id: applyRuns.id }).from(applyRuns).where(and(eq(applyRuns.jobId, jobId), isNotNull(applyRuns.active))).get();
  return row ? (runEmail.get(row.id) ?? null) : null;
}

/**
 * A background run that ended needing you keeps its off-screen window, with the form filled, so a takeover (or an
 * approved submit) can use that same window instead of refilling. Only one: it holds the browser profile, so any
 * new run closes it.
 */
type Parked = { runId: number; jobId: number; inputsKey: string; session: PageSession };
let parked: Parked | null = null;

async function closeParked(): Promise<void> {
  const p = parked;
  parked = null;
  if (p) await p.session.close().catch(() => undefined);
}

function park(runId: number, jobId: number, inputsKey: string, session: PageSession) {
  parked = { runId, jobId, inputsKey, session };
  try {
    session.page.on('close', () => {
      if (parked?.runId === runId) parked = null;
    });
  } catch {
    /* detached: nothing to listen to */
  }
}

const AUTO_PREFIX = 'Auto-submit';
/** At least this long between two automatic submits (docs/research/anti-bot-detection.md 4.9 suggests 30–120 s). */
export const AUTO_SUBMIT_GAP_MS = 60_000;

function toView(row: RunRow, currentKey: string | null): RunView {
  const counts: Record<FillStatus, number> = { filled: 0, failed: 0, unverified: 0, skipped: 0 };
  for (const f of row.fields) counts[f.status]++;
  const windowOpen = openWindows.has(row.id) || parked?.runId === row.id;
  const stale = currentKey !== null && currentKey !== row.planInputsKey;
  return {
    id: row.id,
    jobId: row.jobId,
    mode: row.mode,
    state: row.state,
    steps: row.steps,
    fields: row.fields,
    counts,
    captcha: row.captcha,
    hasScreenshot: Boolean(row.screenshotPath),
    error: row.error,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    stale,
    windowOpen,
    wiped: wipedRuns.has(row.id),
    submitReady: row.state === 'ready_for_review' && parked?.runId === row.id && !stale && counts.failed === 0 && counts.unverified === 0,
    autoSubmitted: row.steps.some((s) => s.message.startsWith(AUTO_PREFIX)) && SUBMITTED_RUN_STATES.includes(row.state),
  };
}

function save(db: Db, id: number, patch: Partial<typeof applyRuns.$inferInsert>) {
  return db.update(applyRuns).set(patch).where(eq(applyRuns.id, id)).returning().get();
}

function step(db: Db, id: number, state: RunStep['state'], message: string, extra: Partial<typeof applyRuns.$inferInsert> = {}) {
  const row = db.select({ steps: applyRuns.steps }).from(applyRuns).where(eq(applyRuns.id, id)).get()!;
  const steps = [...row.steps, { at: Date.now(), state, message }];
  const finished = state === 'info' || ACTIVE_RUN_STATES.includes(state) ? {} : { finishedAt: Date.now(), active: null };
  return save(db, id, { ...(state === 'info' ? {} : { state }), ...finished, ...extra, steps });
}

export function latestRun(db: Db, jobId: number): RunView | null {
  const row = db.select().from(applyRuns).where(eq(applyRuns.jobId, jobId)).orderBy(desc(applyRuns.id)).limit(1).get();
  if (!row) return null;
  return toView(row, currentPlan(db, jobId)?.plan.inputsKey ?? null);
}

/** The most recent runs across all jobs, newest first, each with its job's company, title and link. */
export function recentRuns(db: Db, limit = 20): RunSummary[] {
  return db
    .select({ run: applyRuns, company: jobs.company, title: jobs.title, url: jobs.url })
    .from(applyRuns)
    .innerJoin(jobs, eq(jobs.id, applyRuns.jobId))
    .orderBy(desc(applyRuns.id))
    .limit(limit)
    .all()
    .map((r) => ({ ...toView(r.run, currentPlan(db, r.run.jobId)?.plan.inputsKey ?? null), company: r.company, title: r.title, url: r.url }));
}

export function screenshotPath(db: Db, jobId: number): string | null {
  return db.select({ p: applyRuns.screenshotPath }).from(applyRuns).where(and(eq(applyRuns.jobId, jobId), isNotNull(applyRuns.screenshotPath))).orderBy(desc(applyRuns.id)).limit(1).get()?.p ?? null;
}

/**
 * After a restart, runs that were mid-way can't continue (the browser page is gone). Called once when the routes load.
 * A submit that was in progress may or may not have been sent, so it's recorded as unconfirmed: never sent twice.
 */
export function recoverInterruptedRuns(db: Db): number {
  const stuck = db.select().from(applyRuns).where(isNotNull(applyRuns.active)).all();
  for (const r of stuck) {
    if (r.state === 'taking_over') step(db, r.id, 'abandoned', 'The app restarted while the window was open, so the window closed. Your answers are kept; open it again.');
    else if (r.state === 'submitting') step(db, r.id, 'submit_unconfirmed', 'The app stopped while submitting, so it may or may not have been sent. Check your email before trying again.');
    else step(db, r.id, 'failed', 'Interrupted: the app stopped while this run was in progress. Start it again.', { error: 'interrupted' });
  }
  return stuck.length;
}

/** Refuse a second application to a job that was already sent, unless you reset it. */
function assertNotSubmitted(db: Db, jobId: number) {
  const sent = db.select({ state: applyRuns.state }).from(applyRuns).where(eq(applyRuns.jobId, jobId)).all().find((r) => SUBMITTED_RUN_STATES.includes(r.state) || r.state === 'submitting');
  if (sent) {
    throw new UserError(
      sent.state === 'submitted'
        ? 'This application was already submitted.'
        : sent.state === 'submitting'
          ? 'This application is being submitted right now.'
          : 'An application for this job was already sent but not confirmed. Check your email before trying again.',
      409,
    );
  }
}

/** The default resume's file and the name the company should see. */
function defaultResume(db: Db) {
  return db.select({ filePath: resumes.filePath, originalName: resumes.originalName }).from(resumes).where(eq(resumes.isDefault, true)).get() ?? null;
}

/**
 * Start filling a job's form in the background. Idempotent: if the last run finished ready for review from
 * the same plan and its window is still open, it's returned instead of filling again. Refuses when another run is
 * active anywhere.
 */
export function startRun(db: Db, jobId: number, opts: { allowIncomplete?: boolean } = {}): { run: RunView; started: boolean } {
  const cur = currentPlan(db, jobId);
  if (!cur) throw new UserError('Prepare the application first.', 409);
  const { job, plan } = cur;
  const filler = fillerFor(job.url);
  if (!filler) throw new UserError('Background filling supports Greenhouse and Lever forms so far.', 409);
  // The agent may answer questions the plan couldn't, so only the scripted filler needs a complete plan.
  if (filler === 'greenhouse' && plan.status === 'needs_input' && !opts.allowIncomplete) {
    throw new UserError('Some required fields need you first. Answer them, or choose to fill anyway and leave them empty.', 409);
  }
  assertNotSubmitted(db, jobId);

  const last = db.select().from(applyRuns).where(eq(applyRuns.jobId, jobId)).orderBy(desc(applyRuns.id)).limit(1).get();
  // Reuse a finished run only if nothing in it failed: a failed field (an upload, a dropdown) is worth retrying.
  const lastFailed = last?.fields.some((f) => f.status === 'failed' || f.status === 'unverified') ?? false;
  if (last && !lastFailed && (last.state === 'ready_for_review' || last.state === 'needs_input') && last.planInputsKey === plan.inputsKey) {
    return { run: toView(last, plan.inputsKey), started: false };
  }
  const busy = db.select({ id: applyRuns.id, jobId: applyRuns.jobId }).from(applyRuns).where(isNotNull(applyRuns.active)).get();
  if (busy) {
    if (busy.jobId === jobId) return { run: latestRun(db, jobId)!, started: false };
    throw new UserError('Another application is being filled. One at a time for now.', 409);
  }
  const now = Date.now();
  const row = db
    .insert(applyRuns)
    .values({ jobId, state: 'queued', active: 1, planInputsKey: plan.inputsKey, steps: [{ at: now, state: 'queued', message: 'queued' }], fields: [], startedAt: now })
    .returning()
    .get();
  return { run: toView(row, plan.inputsKey), started: true };
}

// ---------- handing a window to you ----------

type Current = NonNullable<ReturnType<typeof currentPlan>>;

/**
 * Outline what's left, put the window on the screen, disconnect Playwright (so a CAPTCHA you solve isn't refused
 * for an attached debugger), and watch until the window's outcome is known. From here the app never types or clicks,
 * except when you press Refill.
 */
async function handOver(db: Db, runId: number, deps: RunDeps, session: PageSession, cur: Current, fields: FieldResult[], message: string): Promise<{ run: RunView; finished: Promise<RunView> }> {
  const key = cur.plan.inputsKey;
  const left = fieldsForYou(fields);
  if (!session.attached || session.attached()) await outlineFields(session.page, left).catch(() => 0);
  openWindows.set(runId, () => session.close());
  takeoverSessions.set(runId, session);
  if (session.show) await session.show().catch(() => undefined);
  const view = toView(step(db, runId, 'taking_over', message), key);

  let watching: Promise<TakeoverOutcome>;
  const onCodeWanted = (what: 'code' | 'link') => emailForTakeover(db, runId, deps, cur, what);
  const onRejected = (why: string) => {
    wipedRuns.add(runId);
    step(db, runId, 'info', `${why} Nothing is retried. Press Refill to put your answers back, then submit again yourself (solve any CAPTCHA in the window).`);
  };
  if (session.detach && session.raw) {
    if (session.attached?.()) await releaseGuards(session.page);
    await session.detach();
    const raw = await session.raw();
    await raw.bringToFront().catch(() => undefined);
    watching = watchTakeoverRaw(raw, { snapshot: fields, onRejected, onCodeWanted, pollMs: deps.pollMs }).finally(() => raw.close());
  } else {
    await releaseGuards(session.page);
    watching = watchTakeover(session.page, siteOf(cur.job.url), { snapshot: fields, onRejected, onCodeWanted, confirmWaitMs: deps.confirmMs });
  }

  const finished = watching.then(async ({ outcome: o, detail }) => {
    openWindows.delete(runId);
    takeoverSessions.delete(runId);
    wipedRuns.delete(runId);
    emailWaits.get(runId)?.abort();
    runEmail.delete(runId);
    if (o === 'submitted') await recordApplied(db, runId, deps, session, cur.job.id);
    const text =
      o === 'submitted'
        ? `Submitted by you (${detail}). The job is marked Applied.`
        : o === 'submit_unconfirmed'
          ? `Sent, but not confirmed: ${detail}. Check your email before trying again.`
          : 'Window closed without submitting. Your answers are kept; open it again any time.';
    await session.close().catch(() => undefined);
    const settled = toView(step(db, runId, o, text), key);
    deps.onRunSettled?.();
    return settled;
  });
  return { run: view, finished };
}

/** Mark the job Applied and keep a screenshot of the confirmation (reconnecting briefly if detached). */
async function recordApplied(db: Db, runId: number, deps: RunDeps, session: PageSession, jobId: number) {
  db.update(jobs).set({ userStatus: 'applied' }).where(eq(jobs.id, jobId)).run();
  const dir = path.join(deps.dataDir, 'runs');
  mkdirSync(dir, { recursive: true });
  const shot = path.join(dir, `run-${runId}.png`);
  let page: Page | null;
  try {
    page = session.attach ? await session.attach() : session.page;
  } catch {
    page = null;
  }
  const saved = page && !page.isClosed() ? await page.screenshot({ path: shot, fullPage: true }).then(() => true).catch(() => false) : false;
  if (saved) save(db, runId, { screenshotPath: shot });
}

// ---------- takeover: a visible window that fills, then hands over to you ----------

/**
 * Start a takeover for a job. Unlike a background run, unanswered fields don't block it: you fill them in the window.
 * One window at a time, and never for a job that was already sent.
 */
export function startTakeover(db: Db, jobId: number): { run: RunView; started: boolean } {
  const cur = currentPlan(db, jobId);
  if (!cur) throw new UserError('Prepare the application first.', 409);
  if (!fillerFor(cur.job.url)) throw new UserError('Filling in a window supports Greenhouse and Lever forms so far.', 409);
  assertNotSubmitted(db, jobId);
  const busy = db.select({ id: applyRuns.id, jobId: applyRuns.jobId }).from(applyRuns).where(isNotNull(applyRuns.active)).get();
  if (busy) {
    if (busy.jobId === jobId) return { run: latestRun(db, jobId)!, started: false };
    throw new UserError('Another application is being filled. One at a time for now.', 409);
  }
  const now = Date.now();
  const row = db
    .insert(applyRuns)
    .values({ jobId, mode: 'takeover', state: 'queued', active: 1, planInputsKey: cur.plan.inputsKey, steps: [{ at: now, state: 'queued', message: 'queued' }], fields: [], startedAt: now })
    .returning()
    .get();
  return { run: toView(row, cur.plan.inputsKey), started: true };
}

/**
 * Hand a job's form over to you in a visible window. If the last background run left its window open with this same
 * plan filled, that window is moved onto the screen and nothing is refilled. Otherwise a window opens and fills from
 * the plan while you watch. Resolves at the handover (state taking_over) or on failure; `finished` resolves when the
 * window's outcome is known.
 */
export async function executeTakeover(db: Db, runId: number, deps: RunDeps): Promise<{ run: RunView; finished: Promise<RunView> }> {
  const run = db.select().from(applyRuns).where(eq(applyRuns.id, runId)).get();
  if (!run || run.state !== 'queued' || run.mode !== 'takeover') throw new Error(`Run ${runId} is not a queued takeover.`);
  const cur = currentPlan(db, run.jobId)!;
  const key = cur.plan.inputsKey;
  const done = (view: RunView) => ({ run: view, finished: Promise.resolve(view) });

  let session: PageSession | null = null;
  try {
    let fields: FieldResult[];
    let captcha: string | null;
    const reuse = parked && parked.jobId === run.jobId && parked.inputsKey === key && parked.session.show ? parked : null;
    if (reuse) {
      parked = null;
      session = reuse.session;
      const from = db.select({ fields: applyRuns.fields, captcha: applyRuns.captcha }).from(applyRuns).where(eq(applyRuns.id, reuse.runId)).get()!;
      fields = from.fields;
      captcha = from.captcha;
      step(db, runId, 'filling', 'showing the window the background fill left open (nothing refilled)');
      save(db, runId, { fields, captcha });
    } else {
      await closeParked();
      step(db, runId, 'opening', 'opening a Chrome window');
      session = await (deps.openVisible ?? deps.openPage)();
      step(db, runId, 'filling', 'filling the form while you watch');
      const outcome = await fillJob(db, runId, deps, session.page, cur, 'takeover');
      save(db, runId, { fields: outcome.fields, captcha: outcome.captcha });
      if (outcome.cancelled) {
        await session.close().catch(() => undefined);
        return done(toView(step(db, runId, 'cancelled', 'cancelled by you'), key));
      }
      fields = outcome.fields;
      captcha = outcome.captcha;
    }
    const left = fieldsForYou(fields);
    const what = left.length ? `${left.length} field(s) outlined for you: ${left.map((f) => (f.aiChosen && f.status === 'filled' ? `${f.label} (AI-chosen, review)` : f.label)).join(', ')}` : 'everything is filled; review it';
    const captchaNote = captcha ? ` A CAPTCHA may appear (${captcha}); solve it yourself.` : '';
    return await handOver(db, runId, deps, session, cur, fields, `Your turn in the window: ${what}. Then click Submit there.${captchaNote}`);
  } catch (err) {
    const message = err instanceof Error ? err.message.split('\n')[0]! : String(err);
    await session?.close().catch(() => undefined);
    return done(toView(step(db, runId, 'failed', message, { error: message }), key));
  }
}

/** "Close window" from the dashboard: closes the window; the watcher then records the outcome. */
export async function endTakeover(db: Db, jobId: number): Promise<RunView | null> {
  const row = db.select().from(applyRuns).where(and(eq(applyRuns.jobId, jobId), isNotNull(applyRuns.active))).get();
  if (!row || (row.mode !== 'takeover' && row.state !== 'taking_over')) {
    // A background run's form kept off-screen: close it on request.
    if (parked?.jobId === jobId) await closeParked();
    return latestRun(db, jobId);
  }
  const close = openWindows.get(row.id);
  if (close) await close().catch(() => undefined);
  // Not open any more (or never opened): record it so the job isn't stuck.
  else step(db, row.id, row.state === 'taking_over' ? 'abandoned' : 'cancelled', 'Closed from the dashboard.');
  return latestRun(db, jobId);
}

/**
 * Refill: the site cleared the form after a refused submit (Lever's "error verifying your application"). The app
 * reconnects, opens the form again in the same window and fills it from the plan, outlines what's left, and
 * disconnects again. Only on your click; the submit itself is never retried by the app.
 */
export async function refillRun(db: Db, jobId: number, deps: RunDeps): Promise<RunView | null> {
  const row = db.select().from(applyRuns).where(and(eq(applyRuns.jobId, jobId), isNotNull(applyRuns.active))).get();
  const session = row ? takeoverSessions.get(row.id) : undefined;
  if (!row || row.state !== 'taking_over' || !session) throw new UserError('There is no open window to refill.', 409);
  const cur = currentPlan(db, jobId);
  if (!cur) throw new UserError('Prepare the application first.', 409);
  step(db, row.id, 'info', 'Refilling the form in the same window, as you asked');
  const page = session.attach ? await session.attach() : session.page;
  const outcome = await fillJob(db, row.id, deps, page, cur, 'takeover');
  save(db, row.id, { fields: outcome.fields });
  await outlineFields(page, fieldsForYou(outcome.fields)).catch(() => 0);
  if (session.detach) await session.detach();
  wipedRuns.delete(row.id);
  step(db, row.id, 'info', 'Refilled. Check the outlined fields, solve any CAPTCHA, then click Submit in the window.');
  return latestRun(db, jobId);
}

export function cancelRun(db: Db, jobId: number): RunView | null {
  const row = db.select().from(applyRuns).where(and(eq(applyRuns.jobId, jobId), isNotNull(applyRuns.active))).get();
  if (row) save(db, row.id, { cancelRequested: true });
  return latestRun(db, jobId);
}

type Filled = {
  fields: FieldResult[];
  captcha: string | null;
  cancelled: boolean;
  /** A blocked request that would have sent the application. */
  submitAttempt: string | null;
  /** Other blocked write requests (analytics, uploads in strict mode). */
  blockedOther: string[];
  /** Added to the run's summary, e.g. how many model calls the agent made. */
  extra: string;
};

/**
 * Open a job's form in `page` and fill it with the right filler. Background runs block writes; a takeover window
 * doesn't, since you submit there. It takes its page as an argument and keeps no state of its own, so several
 * forms can later be filled one after another while earlier ones wait in their own windows.
 */
async function fillJob(db: Db, runId: number, deps: RunDeps, page: Page, cur: Current, mode: 'background' | 'takeover'): Promise<Filled> {
  const { data: profile } = getProfile(db);
  const resume = defaultResume(db);
  const settings = settingsOf(deps);
  const common = {
    log: (m: string) => void step(db, runId, 'info', m),
    cancelled: () => Boolean(db.select({ c: applyRuns.cancelRequested }).from(applyRuns).where(eq(applyRuns.id, runId)).get()?.c),
    progress: (fields: FieldResult[]) => void save(db, runId, { fields: [...fields] }),
  };
  const human = settings.humanInput ? new Human(page, { speed: deps.humanSpeed ?? 1, log: common.log }) : null;
  if (human) common.log(`typing like a person at about ${Math.round(human.wpm)} WPM (seed ${human.rng.seed})`);

  if (fillerFor(cur.job.url) === 'agent') {
    let llm: AgentLlm | null = null;
    if (deps.agent) {
      try {
        llm = { db, client: deps.agent.client(), model: deps.agent.model() };
      } catch (err) {
        common.log(`no agent model (${err instanceof Error ? err.message : String(err)}); questions the rules don't know wait for you`);
      }
    }
    const out = await openAndFillWithAgent(page, agentFormUrl(cur.job.url)!, {
      job: { company: cur.job.company, title: cur.job.title },
      profile,
      resume: resume ? { path: resume.filePath, name: resume.originalName } : null,
      saved: savedAnswers(db, cur.job.company),
      llm,
      guard: mode === 'takeover' ? 'off' : deps.strictWrites ? 'strict' : 'background',
      waitMs: deps.agentWaitMs,
      human,
      ...common,
    });
    if (out.stoppedFor) common.log(`stopped: ${out.stoppedFor}`);
    const byAgent = out.fields.filter((f) => f.source === 'agent' && f.status === 'filled').length;
    return {
      fields: out.fields,
      captcha: out.captcha,
      cancelled: out.cancelled,
      submitAttempt: out.submitAttempt,
      blockedOther: out.blocked.filter((b) => b !== out.submitAttempt),
      extra: `; agent: ${out.modelCalls} model call(s), ${byAgent} answer(s) it matched`,
    };
  }

  const outcome = await openAndFillGreenhouse(page, cur.job.url, cur.plan.fields, {
    resumePath: resume?.filePath ?? null,
    resumeName: resume?.originalName,
    country: profile.contact.country,
    uploadSetupWaitMs: deps.uploadSetupWaitMs,
    blockSubmits: mode === 'background', // in a takeover window you submit
    strictWrites: deps.strictWrites,
    human,
    ...common,
  });
  const formPath = new URL(hostedFormUrl(cur.job.url)!).pathname;
  const attempt = outcome.blockedPosts.find((p) => new URL(p.split(' ')[1]!).pathname.startsWith(formPath)) ?? null;
  return {
    fields: outcome.fields,
    captcha: outcome.captcha,
    cancelled: outcome.cancelled,
    submitAttempt: attempt,
    blockedOther: outcome.blockedPosts.filter((p) => p !== attempt),
    extra: '',
  };
}

/**
 * Why automatic mode may not submit this run, or null when every check passes:
 * an allowed site; every answered field filled and read back; no required field left; sensitive and attestation
 * answers only from your profile or your own saved answers; the daily cap; one application per company in
 * COMPANY_COOLDOWN_DAYS (counting unconfirmed and in-flight ones); at least AUTO_SUBMIT_GAP_MS since the last
 * automatic submit; and, for a run the work queue started (`runId`), a fill you confirmed (`work_items.confirmed_at`).
 * A visible CAPTCHA is checked at submit time.
 */
export function autoSubmitBlocker(db: Db, jobId: number, fields: FieldResult[], settings: RunSettings, now = Date.now(), runId?: number): string | null {
  const cur = currentPlan(db, jobId);
  if (!cur) return 'no prepared application';
  if (runId !== undefined) {
    const item = db.select({ confirmedAt: workItems.confirmedAt }).from(workItems).where(and(eq(workItems.runId, runId), eq(workItems.kind, 'fill'))).get();
    if (item && item.confirmedAt === null) return 'this fill was queued without your confirmation (Ready to fill)';
  }
  const site = siteName(cur.job.url);
  if (!site || !(AUTO_SUBMIT_SITES as readonly string[]).includes(site)) return 'automatic submit covers Greenhouse and Lever only';
  const notFilled = fields.filter((f) => f.status === 'failed' || f.status === 'unverified');
  if (notFilled.length) return `not every answer could be verified (${notFilled.map((f) => f.label).join(', ')})`;
  // Required questions the plan left for you (follow-ups and the paste-your-resume alternative don't count).
  const missing = fields.filter((f) => f.required && f.planned === 'needs_input' && f.status !== 'filled');
  if (missing.length) return `required fields are empty (${missing.map((f) => f.label).join(', ')})`;
  const guessed = fields.filter((f) => (f.sensitive || f.attestation) && f.status === 'filled' && f.source !== 'profile' && f.source !== 'memory');
  if (guessed.length) return `sensitive answers must come from your profile (${guessed.map((f) => f.label).join(', ')})`;
  // brief 05: an option a model chose waits for your review unless Settings › Applying allows sending it.
  const aiChosen = fields.filter((f) => f.aiChosen && f.status === 'filled');
  if (aiChosen.length && !settings.allowAiChosen) return `AI-chosen answers need your review (${aiChosen.map((f) => f.label).join(', ')})`;
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const todays = db
    .select({ steps: applyRuns.steps })
    .from(applyRuns)
    .where(and(gte(applyRuns.startedAt, dayStart.getTime() - 86_400_000), inArray(applyRuns.state, [...SUBMITTED_RUN_STATES, 'submitting'])))
    .all();
  const today = todays.filter((r) => r.steps.some((s) => s.message.startsWith(AUTO_PREFIX) && s.at >= dayStart.getTime())).length;
  if (today >= settings.autoSubmitDailyCap) return `the daily cap of ${settings.autoSubmitDailyCap} automatic submits is reached`;
  const since = now - COMPANY_COOLDOWN_DAYS * 86_400_000;
  const sameCompany = db
    .select({ jobId: applyRuns.jobId })
    .from(applyRuns)
    .innerJoin(jobs, eq(jobs.id, applyRuns.jobId))
    .where(and(eq(jobs.company, cur.job.company), inArray(applyRuns.state, [...SUBMITTED_RUN_STATES, 'submitting']), gte(applyRuns.startedAt, since)))
    .all()
    .filter((r) => r.jobId !== jobId);
  if (sameCompany.length) return `you applied to ${cur.job.company} in the last ${COMPANY_COOLDOWN_DAYS} days (one application per company at a time)`;
  const lastAuto = Math.max(0, ...todays.flatMap((r) => r.steps.filter((s) => s.message.startsWith(AUTO_PREFIX)).map((s) => s.at)));
  if (now - lastAuto < AUTO_SUBMIT_GAP_MS) return `another application was submitted automatically less than ${AUTO_SUBMIT_GAP_MS / 1000} seconds ago`;
  return null;
}

/** Do the work of a queued run: open the page, fill, read back, screenshot. Each state is saved as it happens. */
export async function executeRun(db: Db, runId: number, deps: RunDeps): Promise<RunView> {
  const run = db.select().from(applyRuns).where(eq(applyRuns.id, runId)).get();
  if (!run || run.state !== 'queued') throw new Error(`Run ${runId} is not queued.`);
  const cur = currentPlan(db, run.jobId)!;
  const settings = settingsOf(deps);
  const site = siteName(cur.job.url);
  const mayAutoSubmit = settings.submitMode === 'auto' && site !== null && (AUTO_SUBMIT_SITES as readonly string[]).includes(site);

  await closeParked();
  step(db, runId, 'opening', mayAutoSubmit ? 'opening the form in a browser window (automatic submit is on)' : 'opening the form in a background browser');
  let session: PageSession | null = null;
  let keepOpen = false;
  let result: RunView;
  let autoNext = false;
  try {
    session = await ((mayAutoSubmit && deps.openOnScreen) || deps.openPage)();
    step(db, runId, 'filling', 'filling fields');
    const outcome = await fillJob(db, runId, deps, session.page, cur, 'background');
    save(db, runId, { fields: outcome.fields, captcha: outcome.captcha });

    if (outcome.submitAttempt) {
      return toView(step(db, runId, 'failed', `Blocked a request that could have sent the application: ${outcome.submitAttempt}`, { error: 'submit_blocked' }), cur.plan.inputsKey);
    }
    if (outcome.blockedOther.length) {
      const list = [
        ...new Set(
          outcome.blockedOther.map((p) => {
            const [method, raw] = p.split(' ');
            const u = new URL(raw!);
            return `${method} ${u.host}${u.pathname}`;
          }),
        ),
      ];
      step(db, runId, 'info', `blocked ${outcome.blockedOther.length} other write request(s) while the page was open: ${list.join(', ')}`);
    }
    if (outcome.cancelled) return toView(step(db, runId, 'cancelled', 'cancelled by you'), cur.plan.inputsKey);

    const dir = path.join(deps.dataDir, 'runs');
    mkdirSync(dir, { recursive: true });
    const shot = path.join(dir, `run-${runId}.png`);
    await session.page.screenshot({ path: shot, fullPage: true });
    save(db, runId, { screenshotPath: shot });

    const waiting = outcome.fields.some((f) => f.required && (f.status === 'failed' || f.status === 'unverified' || f.planned === 'needs_input'));
    const failed = outcome.fields.filter((f) => f.status === 'failed').length;
    const unverified = outcome.fields.filter((f) => f.status === 'unverified').length;
    const end: RunState = waiting ? 'needs_input' : 'ready_for_review';
    // Keep the filled form for a takeover or an approved submit (only a window that can be shown later).
    if (session.show) {
      park(runId, run.jobId, cur.plan.inputsKey, session);
      keepOpen = true;
    }
    const summary = `${outcome.fields.filter((f) => f.status === 'filled').length} filled, ${failed} failed${unverified ? `, ${unverified} unverified` : ''}${outcome.extra}${outcome.captcha ? `; CAPTCHA on page: ${outcome.captcha} (not touched)` : ''}. Not submitted.`;
    result = toView(step(db, runId, end, summary), cur.plan.inputsKey);
    if (mayAutoSubmit && end === 'ready_for_review') {
      const why = keepOpen ? autoSubmitBlocker(db, run.jobId, outcome.fields, settings, Date.now(), runId) : 'the window could not be kept open';
      if (why) result = toView(step(db, runId, 'info', `Not submitted automatically: ${why}. Review it and submit yourself.`), cur.plan.inputsKey);
      else autoNext = true;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message.split('\n')[0]! : String(err);
    return toView(step(db, runId, 'failed', message, { error: message }), cur.plan.inputsKey);
  } finally {
    if (!keepOpen) await session?.close().catch(() => undefined);
  }
  return autoNext ? submitRun(db, run.jobId, deps, { auto: true }) : result;
}

// ---------- submitting (dashboard approval or automatic mode) ----------

/**
 * Press Submit on a filled form whose window is still open: after you approve it in the dashboard (submitMode
 * "dashboard" or "auto"), or by itself in automatic mode. Saves `submitting` first, reads every answer back again,
 * disconnects Playwright, presses the form's own Submit button with plain mouse input, and watches for a
 * confirmation. A CAPTCHA, the page's errors, a refusal or no reaction hand the window to you. Never retried.
 */
export async function submitRun(db: Db, jobId: number, deps: RunDeps, opts: { auto?: boolean } = {}): Promise<RunView> {
  const settings = settingsOf(deps);
  if (!opts.auto && settings.submitMode === 'manual') {
    throw new UserError('Submitting from the dashboard is off. Turn it on in Settings › Applying, or take over and submit in the window yourself.', 409);
  }
  assertNotSubmitted(db, jobId);
  const cur = currentPlan(db, jobId);
  if (!cur) throw new UserError('Prepare the application first.', 409);
  const row = db.select().from(applyRuns).where(eq(applyRuns.jobId, jobId)).orderBy(desc(applyRuns.id)).limit(1).get();
  if (!row || row.state !== 'ready_for_review') throw new UserError('Only a form that is filled and ready for review can be submitted.', 409);
  if (!parked || parked.runId !== row.id) throw new UserError('The filled form is no longer open. Fill it again first.', 409);
  if (row.planInputsKey !== cur.plan.inputsKey) throw new UserError('Your answers changed since this form was filled. Fill it again first.', 409);
  const bad = row.fields.filter((f) => f.status === 'failed' || f.status === 'unverified');
  if (bad.length) throw new UserError(`These fields aren't verified: ${bad.map((f) => f.label).join(', ')}. Take over and finish them yourself.`, 409);
  const site = siteName(cur.job.url);
  if (!site) throw new UserError('Submitting supports Greenhouse and Lever forms only.', 409);
  const spec = SUBMIT_BUTTONS[site];

  const session = parked.session;
  parked = null;
  const key = cur.plan.inputsKey;
  const who = opts.auto ? `${AUTO_PREFIX}: every check passed` : 'Approved in the dashboard';
  save(db, row.id, { active: 1, finishedAt: null });
  step(db, row.id, 'submitting', `${who}; checking every answer once more before pressing Submit`);
  openWindows.set(row.id, () => session.close());

  const handTo = async (message: string, wiped = false) => {
    openWindows.delete(row.id);
    if (wiped) wipedRuns.add(row.id);
    const { run, finished } = await handOver(db, row.id, deps, session, cur, row.fields, message);
    void finished.catch(() => undefined);
    return run;
  };

  let pressed = false;
  let pressedAt: number | undefined;
  let outcome: SubmitOutcome;
  try {
    const page = session.attach ? await session.attach() : session.page;
    const check = await verifyFilled(page, row.fields);
    if (!check.ok) return await handTo(`Not submitted: an answer changed on the page (${check.problems.slice(0, 3).join('; ')}). Check it in the window and submit yourself.`);
    const human = settings.humanInput ? new Human(page, { speed: deps.humanSpeed ?? 1 }) : null;
    if (human) await human.review();
    const button = await submitButton(page, spec);
    let box = human ? await human.ensureInView(button) : null;
    if (!box) {
      await button.scrollIntoViewIfNeeded();
      box = await button.boundingBox();
    }
    if (!box) throw new Error('The Submit button has no position on the page.');
    if (session.detach && session.raw) {
      await releaseGuards(page);
      const from = human?.position ?? null;
      await session.detach();
      // The page's Runtime probe reads clean about a second after disconnecting (research §6.1 T2).
      await new Promise((r) => setTimeout(r, Math.max(50, 1200 * (deps.humanSpeed ?? 1))));
      const raw = await session.raw();
      try {
        pressed = true;
        pressedAt = Date.now();
        await pressSubmitRaw(raw, { from, box, selector: `${spec.form} ${spec.button}`, rng: human?.rng ?? createRng(), speed: deps.humanSpeed ?? 1 });
        outcome = await watchSubmitRaw(raw, { pollMs: deps.pollMs, confirmMs: deps.confirmMs });
      } finally {
        raw.close();
      }
    } else {
      await releaseGuards(page);
      const watching = watchSubmit(page, siteOf(cur.job.url), { confirmMs: deps.confirmMs });
      pressed = true;
      pressedAt = Date.now();
      await clickSubmitButton(page, spec);
      outcome = await watching;
    }
    if (outcome.outcome === 'code' || outcome.outcome === 'verify_email') {
      const next = await finishEmailStep(db, row.id, deps, session, cur, outcome.outcome, pressedAt ?? Date.now(), settings);
      if (typeof next === 'string') return await handTo(next);
      outcome = next;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message.split('\n')[0]! : String(err);
    if (!pressed) return handTo(`Not submitted: ${message}. Check the window and submit yourself.`);
    openWindows.delete(row.id);
    await session.close().catch(() => undefined);
    return toView(step(db, row.id, 'submit_unconfirmed', `Submit was pressed, then something failed (${message}). It may have been sent: check your email before trying again.`), key);
  }

  const by = opts.auto ? `${AUTO_PREFIX}ted` : 'Submitted after your approval';
  switch (outcome.outcome) {
    case 'submitted':
      openWindows.delete(row.id);
      await recordApplied(db, row.id, deps, session, jobId);
      await session.close().catch(() => undefined);
      return toView(step(db, row.id, 'submitted', `${by} (${outcome.detail}). The job is marked Applied.`), key);
    case 'submit_unconfirmed':
      openWindows.delete(row.id);
      await session.close().catch(() => undefined);
      return toView(step(db, row.id, 'submit_unconfirmed', `${by}, but not confirmed (${outcome.detail}). Check your email before trying again.`), key);
    case 'closed':
      openWindows.delete(row.id);
      return toView(step(db, row.id, 'abandoned', 'The window closed before anything was sent.'), key);
    case 'captcha':
      return handTo(`Not submitted: a ${outcome.detail} appeared. Solve it in the window, then click Submit yourself. The app never solves CAPTCHAs.`);
    case 'rejected':
      return handTo(`Not submitted: ${outcome.detail}. Nothing is retried. Press Refill if the form was cleared, then submit yourself.`, true);
    case 'invalid':
      return handTo(`Not submitted: ${outcome.detail}. Fix it in the window, then click Submit yourself.`);
    case 'nothing':
      return handTo('Not submitted: the page did nothing after Submit was pressed. Check the window and submit yourself.');
    case 'code':
    case 'verify_email':
      return handTo(`Not finished: ${outcome.detail} again after the emailed step. Finish it in the window.`);
  }
}

/**
 * The site asked for a code it emailed you, or to verify your email (after an approved or automatic submit).
 * Read Gmail for it (read-only, allowlisted senders, this company only, up to 10 minutes); type the code with
 * person-like keys and press the code step's own button once, or open the verification link with GET in the app's
 * own profile (never following it to another host). Returns the next outcome, or a message to hand over with.
 */
async function finishEmailStep(db: Db, runId: number, deps: RunDeps, session: PageSession, cur: Current, kind: 'code' | 'verify_email', since: number, settings: RunSettings): Promise<SubmitOutcome | string> {
  const want = kind === 'code' ? 'code' : 'link';
  const { find, why } = await readEmail(db, runId, deps, cur, want, since);
  const asked = kind === 'code' ? 'the site asks for a code it emailed you' : 'the site asks you to verify your email';
  if (!find) return `Not submitted yet: ${asked}. ${why}. Finish it in the window.`;
  const speed = deps.humanSpeed ?? 1;
  const rng = createRng();

  if (find.kind === 'code') {
    step(db, runId, 'info', `Typing the emailed code ${find.masked} (from ${find.senderDomain}), then pressing the code step's button once.`);
    if (session.raw && session.attached && !session.attached()) {
      const raw = await session.raw();
      try {
        const box = await raw.evaluate<Box | null>(CODE_INPUT_BOX);
        if (!box) return `Not submitted yet: ${asked}, but the code box disappeared. The code is ${find.masked}; finish it in the window.`;
        await pressSubmitRaw(raw, { from: null, box, selector: '[data-quipply-code-input="1"]', rng, speed });
        await typeRaw(raw, find.code, rng, speed);
        const btn = await raw.evaluate<Box | null>(MARK_CODE_SUBMIT);
        if (!btn) return `The code ${find.masked} is typed in, but there isn't exactly one Submit / Verify button to press. Press it in the window.`;
        await pressSubmitRaw(raw, { from: null, box: btn, selector: '[data-quipply-code-submit="1"]', rng, speed });
        // The code box stays on screen until the page moves on: don't read it as a new request.
        return await watchSubmitRaw(raw, { pollMs: deps.pollMs, confirmMs: deps.confirmMs, ignoreCode: true });
      } finally {
        raw.close();
      }
    }
    const page = session.page;
    const input = page.locator('[data-quipply-code-input="1"]');
    if ((await input.count()) !== 1) return `Not submitted yet: ${asked}, but the code box disappeared. The code is ${find.masked}; finish it in the window.`;
    if (settings.humanInput) await new Human(page, { speed }).typeInto(input, find.code, 'data');
    else await input.fill(find.code);
    if (!(await page.evaluate(MARK_CODE_SUBMIT))) return `The code ${find.masked} is typed in, but there isn't exactly one Submit / Verify button to press. Press it in the window.`;
    const watching = watchSubmit(page, siteOf(cur.job.url), { confirmMs: deps.confirmMs, ignoreCode: true });
    await clickCodeSubmit(page);
    return await watching;
  }

  // A verification link: GET only, in a new tab of the app's own profile, never to a host off the allowlist.
  const allow = deps.email!.senderDomains();
  const page = session.attach ? await session.attach() : session.page;
  const tab = await page.context().newPage();
  try {
    await tab.route('**/*', (route) => {
      const req = route.request();
      if (!req.isNavigationRequest()) return route.fallback();
      let host = '';
      try {
        host = new URL(req.url()).hostname;
      } catch {
        /* blocked below */
      }
      return req.method() === 'GET' && allow.some((d) => hostMatches(host, d)) ? route.fallback() : route.abort();
    });
    await tab.goto(find.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    step(db, runId, 'info', `Opened the verification link from ${find.senderDomain} (${new URL(find.url).hostname}) in the app's browser.`);
  } catch {
    return `Not submitted yet: ${asked}. The verification link from ${find.senderDomain} didn't open; finish it in the window.`;
  } finally {
    await tab.close().catch(() => undefined);
  }
  if (session.detach) await session.detach();
  if (session.raw && session.attached && !session.attached()) {
    const raw = await session.raw();
    try {
      return await watchSubmitRaw(raw, { pollMs: deps.pollMs, confirmMs: deps.confirmMs, waitMs: 15_000, ignoreCode: true });
    } finally {
      raw.close();
    }
  }
  return watchSubmit(session.page, siteOf(cur.job.url), { confirmMs: deps.confirmMs, waitMs: 15_000, ignoreCode: true });
}

// ---------- removing old runs (the Applying page) ----------

/** Runs that may be deleted: finished and not sent. Submitted and unconfirmed runs are the never-apply-twice guard. */
function removable(row: Pick<RunRow, 'state' | 'active'>): boolean {
  return row.active === null && !ACTIVE_RUN_STATES.includes(row.state) && !SUBMITTED_RUN_STATES.includes(row.state);
}

async function deleteRunRow(db: Db, row: RunRow) {
  if (parked?.runId === row.id) await closeParked();
  openWindows.delete(row.id);
  takeoverSessions.delete(row.id);
  wipedRuns.delete(row.id);
  if (row.screenshotPath) rmSync(row.screenshotPath, { force: true });
  db.delete(applyRuns).where(eq(applyRuns.id, row.id)).run();
}

/** Remove one finished run (and its screenshot and any window it kept open). Refuses sent and active runs. */
export async function removeRun(db: Db, jobId: number, runId: number): Promise<void> {
  const row = db.select().from(applyRuns).where(and(eq(applyRuns.id, runId), eq(applyRuns.jobId, jobId))).get();
  if (!row) throw new UserError('That run no longer exists.', 404);
  if (SUBMITTED_RUN_STATES.includes(row.state)) {
    throw new UserError("A sent application can't be removed: it's what stops the app from applying to this job twice.", 409);
  }
  if (!removable(row)) throw new UserError('This run is still in progress. Cancel it or close its window first.', 409);
  await deleteRunRow(db, row);
}

/**
 * "Clear finished": remove every failed, cancelled or abandoned run, and filled runs whose window is no longer open.
 * Never touches active, submitted or unconfirmed runs, or a filled form still open for you. Returns how many went.
 */
export async function clearFinishedRuns(db: Db): Promise<number> {
  const rows = db.select().from(applyRuns).all();
  let n = 0;
  for (const row of rows) {
    if (!removable(row)) continue;
    const kept = (row.state === 'needs_input' || row.state === 'ready_for_review') && (parked?.runId === row.id || openWindows.has(row.id));
    if (kept) continue;
    await deleteRunRow(db, row);
    n++;
  }
  return n;
}
