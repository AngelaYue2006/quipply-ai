import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'drizzle-orm';
import type { AppContext } from '../app';
import { EditableSettings, missingKeys, saveSettings } from '../../config';
import { llmCalls } from '../../db/schema';
import { modelCatalog, refreshTamuModels } from '../../llm/model-catalog';
import { UserError } from '../../profile/resumes';

export const settingsRoutes =
  (ctx: AppContext): FastifyPluginAsync =>
  async (app) => {
    const { db, cfg } = ctx;

    const view = () => {
      const costs = db
        .select({
          action: llmCalls.action,
          calls: sql<number>`count(*)`,
          costUsd: sql<number>`coalesce(sum(${llmCalls.costUsd}), 0)`,
          inputTokens: sql<number>`coalesce(sum(${llmCalls.inputTokens}), 0)`,
          outputTokens: sql<number>`coalesce(sum(${llmCalls.outputTokens}), 0)`,
        })
        .from(llmCalls)
        .groupBy(llmCalls.action)
        .all();
      return {
        settings: {
          matchModel: cfg.matchModel,
          importModel: cfg.importModel,
          listingsUrl: cfg.listingsUrl,
          pullWindowDays: cfg.pullWindowDays,
        },
        dataDir: cfg.dataDir,
        apiKeySet: missingKeys(cfg).length === 0,
        keys: { anthropic: Boolean(cfg.anthropicApiKey), gemini: Boolean(cfg.geminiApiKey), tamu: Boolean(cfg.tamuApiKey) },
        missingKeys: missingKeys(cfg),
        costs,
        totalCostUsd: costs.reduce((sum, c) => sum + c.costUsd, 0),
      };
    };

    app.get('/settings', async () => view());

    app.put('/settings', async (req) => {
      saveSettings(cfg, EditableSettings.parse(req.body));
      return view();
    });

    // Model choices for the Settings dropdowns. Reads only local data; no network call.
    app.get('/settings/models', async () => modelCatalog(cfg));

    // Runs only from the "Load TAMU models" button: one GET to TAMU AI's model list.
    app.post('/settings/models/tamu', async () => {
      try {
        await refreshTamuModels(cfg);
      } catch (err) {
        throw new UserError((err as Error).message, 502);
      }
      return modelCatalog(cfg);
    });
  };
