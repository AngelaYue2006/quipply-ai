import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../app';
import { JobPatch, USER_STATUSES } from '../../shared/job';
import { latestPull, pullJobs } from '../../jobs/pull';
import { bulkSetStatus, getJobDetail, listJobs, patchJob, setEligibilityOverride } from '../../jobs/queries';
import { fetchAndStoreDescription, saveManualDescription } from '../../jobs/describe';
import { activeMatcher, scoreJob } from '../../match/service';
import { statusChanged } from '../../queue';
import { UserError } from '../../profile/resumes';

const Id = z.object({ id: z.coerce.number().int().positive() });
/** Bulk status changes: at most this many ids per request, and Interested for more than 25 needs `confirm: true`. */
const BULK_MAX_IDS = 2000;
const BULK_INTERESTED_UNCONFIRMED = 25;

export const jobRoutes =
  (ctx: AppContext): FastifyPluginAsync =>
  async (app) => {
    const { db, cfg } = ctx;
    let pulling = false;

    app.get('/jobs', async (req) => {
      const { includeClosed } = z.object({ includeClosed: z.enum(['0', '1']).optional() }).parse(req.query);
      return { jobs: listJobs(db, { includeClosed: includeClosed === '1' }), lastPull: latestPull(db) };
    });

    app.post('/jobs/pull', async (req) => {
      const body = z.object({ windowDays: z.number().int().min(0).max(3650).optional() }).parse(req.body ?? {});
      if (pulling) throw new UserError('A pull is already running.', 409);
      pulling = true;
      try {
        const summary = await pullJobs(db, ctx.source(), { windowDays: body.windowDays ?? cfg.pullWindowDays });
        // Settings › "Score new jobs after a pull": every new job that passes the eligibility rules joins the queue.
        const queued = summary.error ? 0 : ctx.queue.onPulled(summary.id);
        // Older eligible jobs still without a description: the board offers "Read descriptions" for them.
        const undescribed = summary.error ? 0 : ctx.queue.undescribedEligible().length;
        return { ...summary, queued, undescribed, aiScored: cfg.scoreAfterPull };
      } finally {
        pulling = false;
      }
    });

    app.get('/jobs/pulls/latest', async () => latestPull(db));

    app.get('/jobs/:id', async (req) => {
      const detail = getJobDetail(db, Id.parse(req.params).id);
      if (!detail) throw new UserError('Job not found.', 404);
      return detail;
    });

    app.patch('/jobs/:id', async (req) => {
      const { id } = Id.parse(req.params);
      const patch = JobPatch.parse(req.body);
      const r = patchJob(db, id, patch);
      if (!r.found) throw new UserError('Job not found.', 404);
      // Interested scores the job (its fill waits in Ready to fill); undo or skip takes its items out and stops a
      // running fill. Re-sending the same status changes nothing, so it adds nothing to the queue.
      if (patch.userStatus && r.statusChanged) statusChanged(ctx.queue, [id], patch.userStatus);
      return { ...getJobDetail(db, id), statusChanged: r.statusChanged };
    });

    app.post('/jobs/bulk-status', async (req) => {
      const body = z.object({ ids: z.array(z.number().int().positive()).max(BULK_MAX_IDS), userStatus: z.enum(USER_STATUSES), confirm: z.boolean().optional() }).parse(req.body);
      // Marking many jobs Interested at once must be confirmed (the board asks first; this guards other callers).
      const n = new Set(body.ids).size;
      if (body.userStatus === 'interested' && n > BULK_INTERESTED_UNCONFIRMED && body.confirm !== true) throw new UserError(`Confirm marking ${n} jobs Interested.`, 400);
      const changedIds = bulkSetStatus(db, body.ids, body.userStatus);
      // Only jobs whose status really changed reach the queue.
      statusChanged(ctx.queue, changedIds, body.userStatus);
      return { changed: changedIds.length, changedIds };
    });

    // "Mark eligible anyway": your decision for this one job, never a model's. It lets scoring and filling go ahead
    // and ranks the job near the bottom; the blockers stay listed. It queues nothing by itself.
    app.post('/jobs/:id/eligibility-override', async (req) => {
      const { id } = Id.parse(req.params);
      const { on } = z.object({ on: z.boolean() }).parse(req.body);
      if (!setEligibilityOverride(db, id, on)) throw new UserError('Job not found.', 404);
      return getJobDetail(db, id)!;
    });

    app.post('/jobs/:id/description/fetch', async (req) => {
      const { id } = Id.parse(req.params);
      const result = await fetchAndStoreDescription(db, id, ctx.fetchImpl, ctx.renderPage);
      return { result, job: getJobDetail(db, id) };
    });

    app.put('/jobs/:id/description', async (req) => {
      const { id } = Id.parse(req.params);
      const { text } = z.object({ text: z.string().max(100_000) }).parse(req.body);
      if (!getJobDetail(db, id)) throw new UserError('Job not found.', 404);
      saveManualDescription(db, id, text);
      return getJobDetail(db, id);
    });

    app.post('/jobs/:id/match', async (req) => {
      const { id } = Id.parse(req.params);
      if (!getJobDetail(db, id)) throw new UserError('Job not found.', 404);
      await scoreJob(db, activeMatcher(db, cfg, ctx.llm()), id);
      return getJobDetail(db, id);
    });

  };
