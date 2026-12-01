import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app';
import { CONFIRM_FILL_CAP, WORK_KINDS } from '../../shared/queue';
import { UserError } from '../../profile/resumes';

/**
 * The work queue (src/queue/). Every route here is something you pressed; the queue then runs on the server. The
 * dashboard reads GET /queue (this computer only) while items are pending; it never polls a job site.
 */
export const queueRoutes =
  (ctx: AppContext): FastifyPluginAsync =>
  async (app) => {
    const q = ctx.queue;
    app.get('/queue', async () => q.status());

    app.post('/queue/enqueue', async (req) => {
      const { kind, jobIds } = z.object({ kind: z.enum(WORK_KINDS), jobIds: z.array(z.number().int().positive()).min(1).max(5000) }).parse(req.body);
      if (kind === 'score' || kind === 'describe') return { added: q.enqueue(kind, jobIds), status: q.status() };
      // A fill button is a confirmation, for at most CONFIRM_FILL_CAP jobs (and only ones in the Ready to fill tray).
      if (jobIds.length > CONFIRM_FILL_CAP) throw new UserError(`At most ${CONFIRM_FILL_CAP} fills per click.`, 400);
      return { added: q.confirmFill(jobIds), status: q.status() };
    });
    app.post('/queue/score-eligible', async (req) => {
      const { retryFailed } = z.object({ retryFailed: z.boolean().optional() }).parse(req.body ?? {});
      return { added: q.scoreEligible({ retryFailed }), status: q.status() };
    });
    // How many jobs "Score eligible" and "Read descriptions" would queue now (read-only; no model, no network).
    app.get('/queue/score-eligible', async () => {
      const r = q.unscoredEligible();
      return { count: r.ids.length, couldNotFetch: r.couldNotFetch, undescribed: q.undescribedEligible().length };
    });
    // "Read descriptions": the backlog's descriptions, no model; the keyword match follows on the next load.
    app.post('/queue/describe-eligible', async () => ({ added: q.describeEligible(), status: q.status() }));
    // The Swipe look-ahead: you reached a card; the next 5 without an AI score get one first (Settings › scoreAhead).
    app.post('/queue/lookahead', async (req) => {
      const { jobIds } = z.object({ jobIds: z.array(z.number().int().positive()).max(50) }).parse(req.body);
      if (!ctx.cfg.scoreAhead) return { queued: [], off: true };
      return { queued: q.lookahead(jobIds) };
    });

    // The Ready to fill tray: Interested jobs nothing has been queued for. Fills start only from confirm-fill.
    app.get('/queue/ready', async () => q.readyToFill());
    app.post('/queue/confirm-fill', async (req) => {
      const { jobIds } = z.object({ jobIds: z.array(z.number().int().positive()).min(1).max(2000) }).parse(req.body);
      const added = q.confirmFill(jobIds);
      return { added, capped: new Set(jobIds).size > CONFIRM_FILL_CAP, status: q.status(), ready: q.readyToFill() };
    });
    // "Fill all Interested": the whole tray, only with the count you saw (409 when it changed, so the page asks again).
    app.post('/queue/fill-interested', async (req) => {
      const { expected } = z.object({ confirm: z.literal(true), expected: z.number().int().min(0) }).parse(req.body ?? {});
      const ready = q.readyToFill();
      if (ready.jobs.length !== expected) throw new UserError(`The list changed: ${ready.jobs.length} job(s) are ready to fill now. Check them and confirm again.`, 409);
      const added = q.confirmFill(ready.jobs.map((j) => j.jobId));
      return { added, capped: ready.jobs.length > CONFIRM_FILL_CAP, status: q.status(), ready: q.readyToFill() };
    });

    app.post('/queue/items/:id/cancel', async (req) => {
      const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
      if (!q.cancel(id)) throw new UserError("That item is already finished, or its form is being submitted or is open in a window, so it can't be cancelled here.", 409);
      return q.status();
    });
    app.post('/queue/pause', async () => (q.pauseAll(), q.status()));
    app.post('/queue/resume', async () => (q.resumeAll(), q.status()));
    app.post('/queue/clear-finished', async () => (q.clearFinished(), q.status()));
  };
