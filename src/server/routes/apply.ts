import type { FastifyPluginAsync } from 'fastify';
import { createReadStream, existsSync } from 'node:fs';
import { z } from 'zod';
import type { AppContext } from '../app';
import { AnswerInput } from '../../shared/apply';
import { getApplication, openQuestions, prepareApplication, saveAnswer } from '../../apply/service';
import {
  cancelRun,
  endTakeover,
  executeRun,
  executeTakeover,
  latestRun,
  recentRuns,
  recoverInterruptedRuns,
  screenshotPath,
  startRun,
  startTakeover,
  type RunDeps,
} from '../../apply/runs';
import { ACTIVE_RUN_STATES, type ApplyOverview } from '../../shared/apply';
import { offScreenOpener, visibleOpener } from '../../browser/session';
import { UserError } from '../../profile/resumes';

const Id = z.object({ id: z.coerce.number().int().positive() });

/**
 * Auto-apply. A1: read forms and plan answers. A2: fill one Greenhouse form in a background browser.
 * Nothing here submits an application, and every run starts from a button.
 */
export const applyRoutes =
  (ctx: AppContext, runDeps?: RunDeps): FastifyPluginAsync =>
  async (app) => {
    const { db } = ctx;
    const deps: RunDeps = runDeps ?? {
      openPage: offScreenOpener(ctx.cfg.dataDir),
      openVisible: visibleOpener(ctx.cfg.dataDir),
      dataDir: ctx.cfg.dataDir,
      // Read at run time, so a model changed on the Settings screen applies to the next run.
      agent: { client: ctx.llm, model: () => ctx.cfg.applyModel },
    };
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
      const recent = recentRuns(db);
      return { active: recent.find((r) => ACTIVE_RUN_STATES.includes(r.state)) ?? null, recent, openQuestions: openQuestions(db) };
    });

    app.put('/apply/questions/:id/answer', async (req) => {
      const { value } = AnswerInput.parse(req.body);
      return saveAnswer(db, Id.parse(req.params).id, value);
    });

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

    // ---- Takeover: a visible window that fills, then you finish and submit ----

    app.post('/jobs/:id/application/takeover', async (req) => {
      const { run, started } = startTakeover(db, Id.parse(req.params).id);
      // Started by your click. The window stays open until you submit or close it; the app only watches.
      if (started) void executeTakeover(db, run.id, deps).catch((err) => app.log.error(err));
      return { run, started };
    });

    app.post('/jobs/:id/application/takeover/end', async (req) => ({ run: await endTakeover(db, Id.parse(req.params).id) }));

    app.get('/jobs/:id/application/run/screenshot', async (req, reply) => {
      const p = screenshotPath(db, Id.parse(req.params).id);
      if (!p || !existsSync(p)) throw new UserError('No screenshot yet.', 404);
      return reply.type('image/png').header('Cache-Control', 'no-store').send(createReadStream(p));
    });
  };
