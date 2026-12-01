import type { FastifyPluginAsync } from 'fastify';
import { createReadStream, existsSync } from 'node:fs';
import { z } from 'zod';
import type { AppContext } from '../app';
import { AnswerInput } from '../../shared/apply';
import {
  contextItemsForJob,
  contextItemsInPlay,
  deleteBankEntry,
  dismissQuestion,
  getApplication,
  openQuestions,
  prepareApplication,
  saveAnswer,
} from '../../apply/service';
import { profileCoverage } from '../../apply/coverage';
import { suggestContextAnswers } from '../../apply/context';
import { getProfile } from '../../profile/service';
import {
  cancelRun,
  clearFinishedRuns,
  emailFoundFor,
  endTakeover,
  executeRun,
  executeTakeover,
  latestRun,
  recentRuns,
  recoverInterruptedRuns,
  refillRun,
  removeRun,
  screenshotPath,
  startRun,
  startTakeover,
  submitRun,
  type RunDeps,
} from '../../apply/runs';
import { ACTIVE_RUN_STATES, type ApplyOverview } from '../../shared/apply';
import { UserError } from '../../profile/resumes';

const Id = z.object({ id: z.coerce.number().int().positive() });

/**
 * Auto-apply: read forms and plan answers, fill them in the app's own Chrome, hand them to you. Every run starts from
 * a button. The app presses an application's Submit button only per Settings › Applying (submitMode): never in
 * "manual" (the default), once per approval in "dashboard", or after every check passes in "auto".
 */
export const applyRoutes =
  (ctx: AppContext, runDeps?: RunDeps): FastifyPluginAsync =>
  async (app) => {
    const { db } = ctx;
    const deps: RunDeps = runDeps ?? ctx.runDeps;
    const recovered = recoverInterruptedRuns(db);
    if (recovered) app.log.info({ recovered }, 'marked interrupted apply runs as failed');

    app.get('/jobs/:id/application', async (req) => getApplication(db, Id.parse(req.params).id));

    app.post('/jobs/:id/application/prepare', async (req) => {
      const { refresh } = z.object({ refresh: z.boolean().optional() }).parse(req.body ?? {});
      return prepareApplication(db, Id.parse(req.params).id, { refresh, fetchImpl: ctx.fetchImpl });
    });

    app.get('/apply/questions/open', async () => openQuestions(db));

    // The Applying page: the run in progress (there's at most one), recent runs, and questions waiting for you.
    app.get('/apply/overview', async (): Promise<ApplyOverview> => {
      const recent = recentRuns(db, 100);
      return { active: recent.find((r) => ACTIVE_RUN_STATES.includes(r.state)) ?? null, recent, openQuestions: openQuestions(db), suggestions: ctx.cfg.contextualAnswers };
    });

    // Your answer goes to the profile: the field the catalog maps it to, else Profile › Application answers.
    app.put('/apply/questions/:id/answer', async (req) => {
      const { value, wordings } = AnswerInput.parse(req.body);
      return saveAnswer(db, Id.parse(req.params).id, value, wordings);
    });

    // Not needed: hide a question everywhere, or for one job. It still waits on the form (outlined at takeover).
    app.post('/apply/questions/dismiss', async (req) => {
      const { key, jobId, undo } = z.object({ key: z.string().min(1).max(300), jobId: z.number().int().positive().optional(), undo: z.boolean().optional() }).parse(req.body);
      return dismissQuestion(db, key, { jobId, undo });
    });

    // Profile › Application answers: remove one.
    app.post('/apply/answers/delete', async (req) => {
      const { key } = z.object({ key: z.string().min(1).max(300) }).parse(req.body);
      return deleteBankEntry(db, key);
    });

    // Profile › What your profile can answer: empty fields ranked by how many questions on your board need them. Local.
    app.get('/profile/coverage', async () => profileCoverage(db));

    // Contextual answers (Settings › Applying › AI suggestions): one model call, started by your click.
    const suggest = async (items: ReturnType<typeof contextItemsInPlay>) => {
      if (!ctx.cfg.contextualAnswers) throw new UserError('AI suggestions are off (Settings › Applying).', 400);
      if (items.length === 0) return { asked: 0, chosen: 0, notApplicable: 0, rejected: 0, notAFit: 0 };
      return suggestContextAnswers(db, { client: ctx.llm(), model: ctx.cfg.applyModel }, getProfile(db).data, items);
    };
    app.post('/apply/questions/suggest', async (req) => {
      const { keys } = z.object({ keys: z.array(z.string().max(300)).max(100).optional() }).parse(req.body ?? {});
      return suggest(contextItemsInPlay(db, keys));
    });
    app.post('/jobs/:id/application/suggest', async (req) => suggest(contextItemsForJob(db, Id.parse(req.params).id)));

    // ---- A2: background filling ----

    app.get('/jobs/:id/application/run', async (req) => ({ run: latestRun(db, Id.parse(req.params).id) }));

    app.post('/jobs/:id/application/run', async (req) => {
      const { id } = Id.parse(req.params);
      const { allowIncomplete } = z.object({ allowIncomplete: z.boolean().optional() }).parse(req.body ?? {});
      const { run, started } = startRun(db, id, { allowIncomplete });
      // Started by your click; the fill continues after this response and saves every step as it goes.
      if (started) void executeRun(db, run.id, deps).catch((err) => app.log.error(err));
      return { run, started };
    });

    app.post('/jobs/:id/application/run/cancel', async (req) => ({ run: cancelRun(db, Id.parse(req.params).id) }));

    // Old runs: remove one, or clear every finished one. Sent runs (submitted, unconfirmed) are never removed.
    app.delete('/jobs/:id/application/runs/:runId', async (req) => {
      const { id, runId } = z.object({ id: z.coerce.number().int().positive(), runId: z.coerce.number().int().positive() }).parse(req.params);
      await removeRun(db, id, runId);
      ctx.queue.kick(); // a slot under the waiting-for-you cap may be free now
      return { ok: true };
    });
    app.post('/apply/runs/clear-finished', async () => {
      const removed = await clearFinishedRuns(db);
      ctx.queue.kick();
      return { removed };
    });

    // ---- Takeover: a visible window that fills, then you finish and submit ----

    app.post('/jobs/:id/application/takeover', async (req) => {
      const { run, started } = startTakeover(db, Id.parse(req.params).id);
      // Started by your click. The window stays open until you submit or close it; the app only watches.
      if (started) void executeTakeover(db, run.id, deps).catch((err) => app.log.error(err));
      return { run, started };
    });

    app.post('/jobs/:id/application/takeover/end', async (req) => ({ run: await endTakeover(db, Id.parse(req.params).id) }));

    // A code or verification link the app found in Gmail for the window you're finishing (manual mode). Local only.
    app.get('/jobs/:id/application/email-code', async (req) => {
      const f = emailFoundFor(db, Id.parse(req.params).id);
      return { found: f ? (f.kind === 'code' ? { kind: 'code', code: f.code, masked: f.masked, senderDomain: f.senderDomain } : { kind: 'link', url: f.url, senderDomain: f.senderDomain }) : null };
    });

    // The site cleared the form after a refused submit: fill it again in the same window (your click only).
    app.post('/jobs/:id/application/refill', async (req) => ({ run: await refillRun(db, Id.parse(req.params).id, deps) }));

    // ---- Submit you approved in the dashboard (Settings › Applying: "dashboard" or "auto") ----

    app.post('/jobs/:id/application/submit', async (req) => {
      const { confirm } = z.object({ confirm: z.literal(true) }).parse(req.body ?? {});
      void confirm;
      const run = await submitRun(db, Id.parse(req.params).id, deps);
      ctx.queue.kick();
      return { run };
    });

    app.get('/jobs/:id/application/run/screenshot', async (req, reply) => {
      const p = screenshotPath(db, Id.parse(req.params).id);
      if (!p || !existsSync(p)) throw new UserError('No screenshot yet.', 404);
      return reply.type('image/png').header('Cache-Control', 'no-store').send(createReadStream(p));
    });
  };
