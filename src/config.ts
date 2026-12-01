import { config as loadDotenv } from 'dotenv';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { DEFAULT_THEME, THEMES, isTheme } from './shared/theme';
import { VERDICT_THRESHOLDS } from './shared/match';

loadDotenv({ quiet: true });

export type LlmProvider = 'anthropic' | 'gemini' | 'tamu';

/** The provider is chosen from the model ID: claude-* goes to Anthropic, gemini-* to Google, protected.* to TAMU AI Chat. */
export function providerFor(model: string): LlmProvider | null {
  if (model.startsWith('claude-')) return 'anthropic';
  if (model.startsWith('gemini-')) return 'gemini';
  if (model.startsWith('protected.')) return 'tamu';
  return null;
}

const ModelId = z
  .string()
  .min(1)
  .refine((m) => providerFor(m) !== null, 'Use a model ID that starts with "claude-", "gemini-" or "protected." (TAMU).');

export const FILL_MODES = ['confirm', 'immediate', 'off'] as const;
export type FillMode = (typeof FILL_MODES)[number];

/** Settings the owner can change on the Settings screen. Saved in <DATA_DIR>/settings.json, overriding .env. */
export const EditableSettings = z.object({
  matchModel: ModelId,
  importModel: ModelId,
  /** Cleans up the formatting of an imported resume draft; code rejects any change to content. */
  formatModel: ModelId,
  /** The constrained apply agent: maps form questions the rules don't recognize to answer sources (never values). */
  applyModel: ModelId,
  listingsUrl: z.url(),
  /** 0 means "all". */
  pullWindowDays: z.number().int().min(0).max(3650),
  /** Marking a job Interested adds it to the work queue to be scored (description fetched if missing): one model call. */
  autoScoreInterested: z.boolean(),
  /**
   * What marking a job Interested does to its application (Greenhouse and Lever), SPEC "Work queue":
   * - confirm (default): it joins the Ready to fill tray; fills start only when you press Start filling (25 per click).
   * - immediate: its fill is queued straight away (still under the daily cap and spacing). Never with submitMode auto.
   * - off: no fills from the queue; use Fill in a job's panel.
   */
  fillMode: z.enum(FILL_MODES),
  /** At most this many fills start per local day (1–100). */
  dailyFillCap: z.number().int().min(1).max(100),
  /** Seconds between one fill finishing and the next opening a browser (0–600). */
  fillSpacingSeconds: z.number().int().min(0).max(600),
  /**
   * "AI-score all new jobs after a pull" (off by default since 2026-12-01): one model call per new eligible job.
   * Off, a pull reads their descriptions instead (`describeAfterPull`) and the keyword match ranks them.
   */
  scoreAfterPull: z.boolean(),
  /** After Pull jobs, read the description of every new eligible job (no model), for the keyword match. */
  describeAfterPull: z.boolean(),
  /** Swipe look-ahead: the next 5 cards in the deck without an AI score get one as you reach them. */
  scoreAhead: z.boolean(),
  /** How many jobs the queue scores at once (1–5); descriptions are fetched one at a time per site. */
  queueConcurrency: z.number().int().min(1).max(5),
  /**
   * Who presses the form's Submit button (SPEC, V2 hard rules):
   * - manual (default): never the app. You submit in the takeover window.
   * - dashboard: the app clicks Submit once, after you approve every answer in the dashboard.
   * - auto: the app submits a finished form by itself when every check passes (allowed sites, all answers verified,
   *   nothing sensitive from a guess, no CAPTCHA, daily cap, one application per company per 30 days).
   */
  submitMode: z.enum(['manual', 'dashboard', 'auto']),
  /** Auto mode: at most this many automatic submits per day (dashboard submits don't count). */
  autoSubmitDailyCap: z.number().int().min(1).max(50),
  /** Type, move the mouse and pace each form like a person (docs/research/anti-bot-detection.md). */
  humanInput: z.boolean(),
  /**
   * AI suggestions (brief 05): a Suggest button may ask the apply model to pick an option for situational multiple-choice
   * questions ("Which of these locations are you in?"), from a whitelist of non-sensitive facts only (city, state,
   * country, relocation, remote preference, graduation and start dates, target terms, student status). Off by default.
   */
  contextualAnswers: z.boolean(),
  /** Automatic submit may send a form with AI-chosen answers you haven't replaced. Off by default: it hands over instead. */
  autoSubmitAiChosen: z.boolean(),
  /** Dashboard look (Settings › Appearance): observe (default, the design system) or classic (the look before 2026-12-01). */
  theme: z.enum(THEMES),
});
export type EditableSettings = z.infer<typeof EditableSettings>;

/** Used when .env and settings.json don't name a model. TAMU wins when TAMU_CHAT_API_KEY is set, then Gemini. */
export const DEFAULT_MODELS: Record<LlmProvider, { match: string; import: string; format: string; apply: string }> = {
  gemini: { match: 'gemini-3.5-flash-lite', import: 'gemini-3.8-flash', format: 'gemini-3.5-flash-lite', apply: 'gemini-3.8-flash' },
  anthropic: { match: 'claude-haiku-5-5', import: 'claude-opus-5-5', format: 'claude-haiku-5-5', apply: 'claude-sonnet-5-5' },
  // Picked from TAMU's live model list (2026-11-18). The API publishes no prices, so cost is logged as $0.
  // Formatting uses the same model as matching: it's the one whose JSON-schema output was checked live.
  // Apply: protected.Claude-Sonnet-5, still in the live list on 2026-11-30.
  tamu: { match: 'protected.gemini-3.5-flash', import: 'protected.Claude-Sonnet-5', format: 'protected.gemini-3.5-flash', apply: 'protected.Claude-Sonnet-5' },
};

/**
 * USD per million tokens (standard paid tier, prompts up to 200k tokens).
 * Claude: Anthropic model table, verified 2026-11-01.
 * Gemini: ai.google.dev/gemini-api/docs/pricing, verified 2026-11-01. Output includes thinking tokens.
 * gemini-3.8-flash and gemini-3.6-flash are introductory prices through 2026-12-31 ($1.50 / $7.50 from 2027-01-01);
 * gemini-4-argon is $4 / $20 from 2026-12-01. The free tier costs nothing, so the logged cost is an upper bound there.
 */
export const MODEL_PRICES: Record<string, { input: number; output: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-fable-5-1': { input: 10, output: 50 },
  'gemini-3.1-flash-lite': { input: 0.25, output: 1.5 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  'gemini-3.6-flash': { input: 0.75, output: 3.75 },
  'gemini-3.8-flash': { input: 0.75, output: 3.75 },
  'gemini-4-argon': { input: 2, output: 10 },
};

/** Weights and thresholds for turning a fit checklist into a score (SPEC: Matching, step 3). */
export const SCORE_CONFIG = {
  weights: { required: 3, preferred: 1 },
  values: { yes: 1, partial: 0.5, no: 0 },
  requiredNoCapCount: 2,
  requiredNoCap: 59,
  lowConfidenceBelow: 3,
  verdicts: VERDICT_THRESHOLDS,
  descriptionCharLimit: 15_000,
} as const;

export type AppConfig = EditableSettings & {
  port: number;
  devWebPort: number;
  dataDir: string;
  dbPath: string;
  resumesDir: string;
  token: string;
  anthropicApiKey: string;
  geminiApiKey: string;
  tamuChatApiKey: string;
  /** Gmail for verification codes (src/email/). Secrets: never logged, never shown, never sent to a model. */
  gmailAddress: string;
  gmailAppPassword: string;
  /** ATS sender domains a verification email may come from (EMAIL_SENDER_DOMAINS, comma-separated, replaces the default list). */
  emailSenderDomains: string[];
};

function envDefaults(keys: { gemini: string; tamu: string }): EditableSettings {
  const models = DEFAULT_MODELS[keys.tamu ? 'tamu' : keys.gemini ? 'gemini' : 'anthropic'];
  return {
    matchModel: process.env.MATCH_MODEL || models.match,
    importModel: process.env.IMPORT_MODEL || models.import,
    formatModel: process.env.FORMAT_MODEL || models.format,
    applyModel: process.env.APPLY_MODEL || models.apply,
    listingsUrl:
      process.env.LISTINGS_URL ||
      'https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json',
    pullWindowDays: Number(process.env.PULL_WINDOW_DAYS ?? 7),
    autoScoreInterested: true,
    fillMode: 'confirm',
    dailyFillCap: 25,
    fillSpacingSeconds: 45,
    scoreAfterPull: false,
    describeAfterPull: true,
    scoreAhead: true,
    queueConcurrency: 3,
    submitMode: 'manual',
    autoSubmitDailyCap: 15,
    humanInput: true,
    contextualAnswers: false,
    autoSubmitAiChosen: false,
    theme: DEFAULT_THEME,
  };
}

/**
 * Older settings files: `fillInterested` (a boolean, until 2026-12-01) becomes `fillMode`. On was "fill as soon as
 * you mark Interested"; it now means the safer "confirm" (fills wait in the Ready to fill tray). Off stays off.
 */
export function migrateSettings(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const { fillInterested, ...rest } = raw as Record<string, unknown>;
  if (typeof fillInterested === 'boolean' && rest.fillMode === undefined) rest.fillMode = fillInterested ? 'confirm' : 'off';
  // An unknown theme (hand-edited file, or a theme removed later) loads as the default without discarding other settings.
  if ('theme' in rest && !isTheme(rest.theme)) delete rest.theme;
  return rest;
}

/** Why a combination of settings is refused, or null. */
export function settingsConflict(s: Pick<EditableSettings, 'fillMode' | 'submitMode'>): string | null {
  if (s.fillMode === 'immediate' && s.submitMode === 'auto') {
    return 'Automatic submit needs every fill confirmed by you. Pick "Ask me first" for fills, or another submit mode.';
  }
  return null;
}

function settingsPath(dataDir: string) {
  return path.join(dataDir, 'settings.json');
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dataDir = path.resolve(overrides.dataDir ?? process.env.DATA_DIR ?? './data');
  let saved: Partial<EditableSettings> = {};
  const file = settingsPath(dataDir);
  if (existsSync(file)) {
    const parsed = EditableSettings.partial().safeParse(migrateSettings(JSON.parse(readFileSync(file, 'utf8'))));
    if (parsed.success) saved = parsed.data;
  }
  const geminiApiKey = overrides.geminiApiKey ?? (process.env.GEMINI_API_KEY ?? '').trim();
  const tamuChatApiKey = overrides.tamuChatApiKey ?? (process.env.TAMU_CHAT_API_KEY ?? '').trim();
  return {
    ...envDefaults({ gemini: geminiApiKey, tamu: tamuChatApiKey }),
    ...saved,
    port: Number(process.env.PORT ?? 4317),
    devWebPort: Number(process.env.DEV_WEB_PORT ?? 5173),
    dataDir,
    dbPath: path.join(dataDir, 'quipply.db'),
    resumesDir: path.join(dataDir, 'resumes'),
    token: process.env.QUIPPLY_TOKEN ?? '',
    anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? '',
    geminiApiKey,
    tamuChatApiKey,
    gmailAddress: (process.env.GMAIL_ADDRESS ?? '').trim(),
    // Google shows app passwords in groups of four; the spaces aren't part of it.
    gmailAppPassword: (process.env.GMAIL_APP_PASSWORD ?? '').replace(/\s+/g, ''),
    emailSenderDomains: (process.env.EMAIL_SENDER_DOMAINS ?? '')
      .split(',')
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean),
    ...overrides,
  };
}

const KEY_NAME: Record<LlmProvider, string> = { anthropic: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY', tamu: 'TAMU_CHAT_API_KEY' };

/** One message per configured model whose provider has no API key in .env. */
export function missingKeys(cfg: AppConfig): string[] {
  const out: string[] = [];
  for (const [label, model] of [
    ['Score match', cfg.matchModel],
    ['Resume import', cfg.importModel],
    ['Resume formatting', cfg.formatModel],
    ['Apply agent', cfg.applyModel],
  ] as const) {
    const provider = providerFor(model);
    if (!provider) continue;
    const key = { anthropic: cfg.anthropicApiKey, gemini: cfg.geminiApiKey, tamu: cfg.tamuChatApiKey }[provider];
    if (!key) out.push(`${label} uses ${model}, but ${KEY_NAME[provider]} is empty in .env.`);
  }
  return out;
}

export function saveSettings(cfg: AppConfig, next: EditableSettings): AppConfig {
  mkdirSync(cfg.dataDir, { recursive: true });
  writeFileSync(settingsPath(cfg.dataDir), JSON.stringify(next, null, 2));
  Object.assign(cfg, next);
  return cfg;
}
