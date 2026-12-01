import type { FastifyPluginAsync } from 'fastify';
import { sql } from 'drizzle-orm';
import type { AppContext } from '../app';
import { EditableSettings, migrateSettings, missingKeys, saveSettings, settingsConflict } from '../../config';
import { UserError } from '../../profile/resumes';
import { browserDisabled } from '../../browser/kill-switch';
import { llmCalls } from '../../db/schema';
import { emailConfigured, maskAddress, senderDomainsOf, testEmailConnection } from '../../email';
import { isTheme } from '../../shared/theme';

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
          formatModel: cfg.formatModel,
          applyModel: cfg.applyModel,
          listingsUrl: cfg.listingsUrl,
          pullWindowDays: cfg.pullWindowDays,
          autoScoreInterested: cfg.autoScoreInterested,
          fillMode: cfg.fillMode,
          dailyFillCap: cfg.dailyFillCap,
          fillSpacingSeconds: cfg.fillSpacingSeconds,
          scoreAfterPull: cfg.scoreAfterPull,
          describeAfterPull: cfg.describeAfterPull,
          scoreAhead: cfg.scoreAhead,
          queueConcurrency: cfg.queueConcurrency,
          submitMode: cfg.submitMode,
          autoSubmitDailyCap: cfg.autoSubmitDailyCap,
          humanInput: cfg.humanInput,
          contextualAnswers: cfg.contextualAnswers,
          autoSubmitAiChosen: cfg.autoSubmitAiChosen,
          theme: cfg.theme,
        },
        dataDir: cfg.dataDir,
        // QUIPPLY_NO_BROWSER=1: this server never opens a browser (scratch and QA servers; the UI check requires it).
        noBrowser: browserDisabled(),
        apiKeySet: missingKeys(cfg).length === 0,
        keys: { anthropic: Boolean(cfg.anthropicApiKey), gemini: Boolean(cfg.geminiApiKey), tamu: Boolean(cfg.tamuChatApiKey) },
        missingKeys: missingKeys(cfg),
        // Never the app password; the address only masked.
        email: { configured: emailConfigured(cfg), address: maskAddress(cfg.gmailAddress), senderDomains: senderDomainsOf(cfg) },
        costs,
        totalCostUsd: costs.reduce((sum, c) => sum + c.costUsd, 0),
      };
    };

    app.get('/settings', async () => view());

    // Settings › Email › Test connection: log in read-only and count allowlisted messages from the last 7 days.
    app.post('/settings/email/test', async () => {
      const source = ctx.mailSource();
      if (!source) return { ok: false, error: 'Not connected: add GMAIL_ADDRESS and GMAIL_APP_PASSWORD to .env, then restart the app.' };
      return testEmailConnection(source, senderDomainsOf(cfg));
    });

    /** The editable settings as they are now (what PUT keeps when the body leaves a key out, and PATCH merges into). */
    const current = (): EditableSettings =>
      Object.fromEntries(Object.keys(EditableSettings.shape).map((k) => [k, cfg[k as keyof EditableSettings]])) as EditableSettings;

    const save = (next: EditableSettings) => {
      const conflict = settingsConflict(next);
      if (conflict) throw new UserError(conflict, 400);
      saveSettings(cfg, next);
      return view();
    };

    app.put('/settings', async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      // The theme is saved on its own (PATCH from Settings › Appearance); a full save that leaves it out keeps it.
      if ('theme' in body && !isTheme(body.theme)) throw new UserError(`Unknown theme "${String(body.theme)}".`, 400);
      // Settings added later (brief 05) are kept too when an older client leaves them out.
      return save(EditableSettings.parse({ theme: cfg.theme, contextualAnswers: cfg.contextualAnswers, autoSubmitAiChosen: cfg.autoSubmitAiChosen, ...(migrateSettings(body) as object) }));
    });

    // Change some settings and keep the rest (Settings › Appearance saves only `theme`).
    app.patch('/settings', async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      if ('theme' in body && !isTheme(body.theme)) throw new UserError(`Unknown theme "${String(body.theme)}".`, 400);
      const change = EditableSettings.partial().strict().parse(migrateSettings(body));
      return save(EditableSettings.parse({ ...current(), ...change }));
    });
  };
