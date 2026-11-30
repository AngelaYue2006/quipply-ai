import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client';
import { applyRuns, jobs, resumes } from '../db/schema';
import { fieldsForYou, outlineFields, watchTakeover } from './takeover';
import { parseGreenhouseUrl, parseLeverUrl } from '../jobs/describe/fetchers';
import type { Page } from 'playwright';
import type { FieldResult, FillStatus, RunState, RunStep, RunSummary, RunView } from '../shared/apply';
import { ACTIVE_RUN_STATES, SUBMITTED_RUN_STATES } from '../shared/apply';
import { UserError } from '../profile/resumes';
import { getProfile } from '../profile/service';
import type { OpenPage, PageSession } from '../browser/session';
import type { LlmClient } from '../llm/client';
import { currentPlan, savedAnswers } from './service';
import { hostedFormUrl, openAndFillGreenhouse } from './greenhouse-fill';
import { agentFormUrl, openAndFillWithAgent, type AgentLlm } from './agent';

/**
 * Background filling runs (A2). One run at a time across the app, at most one active run per job
 * (enforced by a unique index), every state saved before the next step. Nothing here submits.
 */

type RunRow = typeof applyRuns.$inferSelect;
/**
 * openPage: the hidden browser for background runs. openVisible: the window for a takeover.
 * uploadSetupWaitMs: how long to wait for the upload widget's settings request to start (tests with a saved page use 0).
 * agent: the model for the apply agent (Lever so far); without it, questions the rules don't know wait for you.
 * strictWrites: block every write request in background runs, uploads included (live checks).
 * agentWaitMs: how long the agent waits for uploads and suggestion lists (tests use small numbers).
 */
export type RunDeps = {
  openPage: OpenPage;
  openVisible?: OpenPage;
  dataDir: string;
  uploadSetupWaitMs?: number;
  agent?: { client: () => LlmClient; model: () => string };
  strictWrites?: boolean;
  agentWaitMs?: number;
};

/** Which filler handles a job: Greenhouse's scripted filler, or the apply agent (Lever so far). */
export function fillerFor(jobUrl: string): 'greenhouse' | 'agent' | null {
  if (hostedFormUrl(jobUrl)) return 'greenhouse';
  if (agentFormUrl(jobUrl)) return 'agent';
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

/**
 * A background run that ended needing you keeps its off-screen window, with the form filled, so a takeover can
 * show that same window instead of refilling. Only one: it holds the browser profile, so any new run closes it.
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
  session.page.on('close', () => {
    if (parked?.runId === runId) parked = null;
  });
}

function toView(row: RunRow, currentKey: string | null): RunView {
  const counts: Record<FillStatus, number> = { filled: 0, failed: 0, skipped: 0 };
  for (const f of row.fields) counts[f.status]++;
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
    stale: currentKey !== null && currentKey !== row.planInputsKey,
    windowOpen: openWindows.has(row.id) || parked?.runId === row.id,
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
 * After a restart, runs that were mid-way can't continue (the browser page is gone): mark them failed with a
 * clear message so you can start again. Called once when the routes load.
 */
export function recoverInterruptedRuns(db: Db): number {
  const stuck = db.select().from(applyRuns).where(isNotNull(applyRuns.active)).all();
  for (const r of stuck) {
    // A takeover window closes with the app. The app never submits, so nothing was sent by it.
    if (r.mode === 'takeover' && r.state === 'taking_over') step(db, r.id, 'abandoned', 'The app restarted while the window was open, so the window closed. Your answers are kept; open it again.');
    else step(db, r.id, 'failed', 'Interrupted: the app stopped while this run was in progress. Start it again.', { error: 'interrupted' });
  }
  return stuck.length;
}

/** Refuse a second application to a job that was already sent, unless you reset it. */
function assertNotSubmitted(db: Db, jobId: number) {
  const sent = db.select({ state: applyRuns.state }).from(applyRuns).where(eq(applyRuns.jobId, jobId)).all().find((r) => SUBMITTED_RUN_STATES.includes(r.state));
  if (sent) {
    throw new UserError(
      sent.state === 'submitted'
        ? 'This application was already submitted.'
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
 * the same plan, it's returned instead of filling again. Refuses when another run is active anywhere.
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
  const lastFailed = last?.fields.some((f) => f.status === 'failed') ?? false;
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
 * window's outcome is known. After the handover the app only watches: it never types, clicks or submits.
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
    const reuse = parked && parked.jobId === run.jobId && parked.inputsKey === key && parked.session.show && !parked.session.page.isClosed() ? parked : null;
    if (reuse) {
      parked = null;
      session = reuse.session;
      const from = db.select({ fields: applyRuns.fields, captcha: applyRuns.captcha }).from(applyRuns).where(eq(applyRuns.id, reuse.runId)).get()!;
      fields = from.fields;
      captcha = from.captcha;
      // The background run blocked submits; you're the one submitting now.
      await session.page.unrouteAll({ behavior: 'ignoreErrors' });
      await session.show!();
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
    const s = session;

    const left = fieldsForYou(fields);
    await outlineFields(s.page, left).catch(() => 0);
    const what = left.length ? `${left.length} field(s) outlined for you: ${left.map((f) => f.label).join(', ')}` : 'everything is filled; review it';
    const captchaNote = captcha ? ` A CAPTCHA may appear (${captcha}); solve it yourself.` : '';
    openWindows.set(runId, () => s.close());
    const view = toView(step(db, runId, 'taking_over', `Your turn in the window: ${what}. Then click Submit there.${captchaNote}`), key);

    const finished = watchTakeover(s.page, siteOf(cur.job.url)).then(async ({ outcome: o, detail }) => {
      openWindows.delete(runId);
      if (o === 'submitted') {
        db.update(jobs).set({ userStatus: 'applied' }).where(eq(jobs.id, run.jobId)).run();
        const dir = path.join(deps.dataDir, 'runs');
        mkdirSync(dir, { recursive: true });
        const shot = path.join(dir, `run-${runId}.png`);
        const saved = await s.page.screenshot({ path: shot, fullPage: true }).then(() => true).catch(() => false);
        if (saved) save(db, runId, { screenshotPath: shot });
      }
      const message =
        o === 'submitted'
          ? `Submitted by you (${detail}). The job is marked Applied.`
          : o === 'submit_unconfirmed'
            ? `Sent, but not confirmed: ${detail}. Check your email before trying again.`
            : 'Window closed without submitting. Your answers are kept; open it again any time.';
      await s.close().catch(() => undefined);
      return toView(step(db, runId, o, message), key);
    });
    return { run: view, finished };
  } catch (err) {
    const message = err instanceof Error ? err.message.split('\n')[0]! : String(err);
    await session?.close().catch(() => undefined);
    return done(toView(step(db, runId, 'failed', message, { error: message }), key));
  }
}

/** "Close window" from the dashboard: closes the takeover window; the watcher then records the outcome. */
export async function endTakeover(db: Db, jobId: number): Promise<RunView | null> {
  const row = db.select().from(applyRuns).where(and(eq(applyRuns.jobId, jobId), isNotNull(applyRuns.active))).get();
  if (!row || row.mode !== 'takeover') {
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
  /** Other blocked write requests (analytics, CAPTCHA checks). */
  blockedOther: string[];
  /** Added to the run's summary, e.g. how many model calls the agent made. */
  extra: string;
};

/**
 * Open a job's form in `page` and fill it with the right filler. Background runs block writes; a takeover window
 * doesn't, since you submit there. It takes its page as an argument and keeps no state of its own, so several
 * forms can later be filled one after another while earlier ones wait in their own windows.
 */
async function fillJob(db: Db, runId: number, deps: RunDeps, page: Page, cur: NonNullable<ReturnType<typeof currentPlan>>, mode: 'background' | 'takeover'): Promise<Filled> {
  const { data: profile } = getProfile(db);
  const resume = defaultResume(db);
  const common = {
    log: (m: string) => void step(db, runId, 'info', m),
    cancelled: () => Boolean(db.select({ c: applyRuns.cancelRequested }).from(applyRuns).where(eq(applyRuns.id, runId)).get()?.c),
    progress: (fields: FieldResult[]) => void save(db, runId, { fields: [...fields] }),
  };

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

/** Do the work of a queued run: open the page, fill, read back, screenshot. Each state is saved as it happens. */
export async function executeRun(db: Db, runId: number, deps: RunDeps): Promise<RunView> {
  const run = db.select().from(applyRuns).where(eq(applyRuns.id, runId)).get();
  if (!run || run.state !== 'queued') throw new Error(`Run ${runId} is not queued.`);
  const cur = currentPlan(db, run.jobId)!;

  await closeParked();
  step(db, runId, 'opening', 'opening the form in a background browser');
  let session: Awaited<ReturnType<OpenPage>> | null = null;
  let keepOpen = false;
  try {
    session = await deps.openPage();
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

    const waiting = outcome.fields.some((f) => f.required && (f.status === 'failed' || f.planned === 'needs_input'));
    const failed = outcome.fields.filter((f) => f.status === 'failed').length;
    const end: RunState = waiting ? 'needs_input' : 'ready_for_review';
    // Keep the filled form for a takeover (only an off-screen window can be shown later).
    if (session.show) {
      park(runId, run.jobId, cur.plan.inputsKey, session);
      keepOpen = true;
    }
    const summary = `${outcome.fields.filter((f) => f.status === 'filled').length} filled, ${failed} failed${outcome.extra}${outcome.captcha ? `; CAPTCHA on page: ${outcome.captcha} (not touched)` : ''}. Not submitted.`;
    return toView(step(db, runId, end, summary), cur.plan.inputsKey);
  } catch (err) {
    const message = err instanceof Error ? err.message.split('\n')[0]! : String(err);
    return toView(step(db, runId, 'failed', message, { error: message }), cur.plan.inputsKey);
  } finally {
    if (!keepOpen) await session?.close().catch(() => undefined);
  }
}
