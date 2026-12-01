import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { Badge, Button, Card, Input, Label } from '../components/ui';
import { PageTitle } from '../components/PageTitle';
import { useToast } from '../components/toast';
import { usd } from '../format';
import { EmailConnection } from './settings/EmailConnection';
import { Appearance } from './settings/Appearance';
import { Icon } from '../components/Icon';
import { useTheme } from '../theme';

export type SubmitMode = 'manual' | 'dashboard' | 'auto';
export type FillMode = 'confirm' | 'immediate' | 'off';

/** What marking a job Interested does to its application. */
export const FILL_MODES: { value: FillMode; label: string; help: string }[] = [
  { value: 'confirm', label: 'Ask me first (recommended)', help: 'Interested jobs wait in Ready to fill on the Applying page. Nothing is filled until you press Start filling there, at most 25 per click.' },
  { value: 'immediate', label: 'Fill as soon as I mark Interested', help: 'Every Interested swipe queues a fill straight away (still under the daily cap and spacing). A fast run of swipes can queue many fills. Not allowed with automatic submit.' },
  { value: 'off', label: 'Off', help: 'The queue never fills applications. Fill one job at a time from its panel.' },
];
type Settings = {
  matchModel: string;
  importModel: string;
  formatModel: string;
  applyModel: string;
  listingsUrl: string;
  pullWindowDays: number;
  autoScoreInterested: boolean;
  fillMode: FillMode;
  dailyFillCap: number;
  fillSpacingSeconds: number;
  scoreAfterPull: boolean;
  describeAfterPull: boolean;
  scoreAhead: boolean;
  queueConcurrency: number;
  submitMode: SubmitMode;
  autoSubmitDailyCap: number;
  humanInput: boolean;
  contextualAnswers: boolean;
  autoSubmitAiChosen: boolean;
};

/** The three submit modes, strictest first. */
export const SUBMIT_MODES: { value: SubmitMode; label: string; help: string }[] = [
  { value: 'manual', label: 'I submit in the window (strictest)', help: 'The app never clicks Submit. It fills the form, then you take over and submit it yourself.' },
  { value: 'dashboard', label: 'Submit from the dashboard', help: 'After a form is filled, a Submit button shows every answer for you to approve; the app then clicks the form’s Submit once.' },
  { value: 'auto', label: 'Submit automatically (least strict)', help: 'A finished form is submitted by itself only when every answer was verified, nothing sensitive came from a guess, no CAPTCHA shows, and the daily cap and one-per-company rule allow it. Greenhouse and Lever only.' },
];
type SettingsView = {
  settings: Settings;
  dataDir: string;
  apiKeySet: boolean;
  keys: { anthropic: boolean; gemini: boolean; tamu: boolean };
  missingKeys: string[];
  costs: { action: string; calls: number; costUsd: number; inputTokens: number; outputTokens: number }[];
  totalCostUsd: number;
};

export const WINDOW_OPTIONS = [
  [3, '3 days'],
  [7, '7 days'],
  [14, '14 days'],
  [30, '30 days'],
  [0, 'All'],
] as const;

export function SettingsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<SettingsView>('/settings') });
  const form = useForm<Settings>();
  useEffect(() => {
    if (q.data) form.reset(q.data.settings);
  }, [q.data, form]);
  const save = useMutation({
    mutationFn: ({ theme: _theme, ...s }: Settings & { theme?: string }) =>
      api<SettingsView>('/settings', {
        method: 'PUT',
        // The theme is saved by Appearance on its own; leaving it out keeps the saved one (never a stale form copy).
        body: { ...s, pullWindowDays: Number(s.pullWindowDays), autoSubmitDailyCap: Number(s.autoSubmitDailyCap), queueConcurrency: Number(s.queueConcurrency), dailyFillCap: Number(s.dailyFillCap), fillSpacingSeconds: Number(s.fillSpacingSeconds) },
      }),
    onSuccess: (v) => {
      qc.setQueryData(['settings'], v);
      toast('Settings saved.', 'success');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const theme = useTheme();
  const submitMode = form.watch('submitMode');
  const fillMode = form.watch('fillMode');
  // Automatic submit never follows a fill you didn't confirm (the server refuses this pair too).
  const conflict = fillMode === 'immediate' && submitMode === 'auto';
  if (!q.data) return <div className="p-6 text-sm text-slate-400">{q.error ? (q.error as Error).message : 'Loading…'}</div>;
  const v = q.data;

  return (
    <div className="content-page">
      <div className="content-container max-w-4xl space-y-6">
        <div className="page-heading"><div><p className="eyebrow">MAKE YOURSELF AT HOME</p><PageTitle em="settings">Workspace settings.</PageTitle><p className="page-description">Manage your job source, model preferences, and usage in one place.</p></div></div>
        {/* Observe on phones: the bottom tab bar has five places, so Spreadsheets is reached from here. */}
        {theme === 'observe' && <a href="#/sheets" className="mobile-more"><Icon name="sheets" size={18} /><span>Spreadsheets<small>Export and edit your tracker sheets</small></span><Icon name="arrow" size={16} /></a>}
        <form onSubmit={form.handleSubmit((s) => save.mutate(s))}>
          <Card
            title="Search & model preferences"
            description="Changes apply to your next pull or model request."
            actions={
              <Button type="submit" size="sm" variant="primary" loading={save.isPending} disabled={!form.formState.isDirty}>
                Save changes
              </Button>
            }
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="match-model">Match model</Label>
                <Input id="match-model" {...form.register('matchModel', { required: true })} />
              </div>
              <div>
                <Label htmlFor="import-model">Resume import model</Label>
                <Input id="import-model" {...form.register('importModel', { required: true })} />
              </div>
              <div>
                <Label htmlFor="format-model">Resume formatting model</Label>
                <Input id="format-model" {...form.register('formatModel', { required: true })} />
              </div>
              <div>
                <Label htmlFor="apply-model" hint="maps unfamiliar form questions to your answers">Apply agent model</Label>
                <Input id="apply-model" {...form.register('applyModel', { required: true })} />
              </div>
              <p className="text-xs text-slate-400 sm:col-span-2">
                Models starting with <code>gemini-</code> use Google; <code>claude-</code> uses Anthropic; <code>protected.</code> uses TAMU AI Chat. Examples: gemini-3.5-flash-lite, claude-haiku-5-5, protected.gemini-3.5-flash, protected.Claude-Sonnet-5.
              </p>
              <div className="sm:col-span-2">
                <Label htmlFor="listings-url" hint="the repo name changes each recruiting season">Listings source URL</Label>
                <Input id="listings-url" type="url" {...form.register('listingsUrl', { required: true })} />
              </div>
              <div>
                <Label htmlFor="pull-window">Default pull window</Label>
                <Input id="pull-window" type="number" min={0} max={3650} step={1} {...form.register('pullWindowDays', { required: true, min: 0, max: 3650 })} />
                <p className="mt-2 text-xs text-slate-400">Number of days to pull. Enter 0 for all dates.</p>
              </div>
              <div className="sm:col-span-2">
                <label className="flex items-center gap-2 text-sm text-slate-200">
                  <input type="checkbox" {...form.register('autoScoreInterested')} /> Score jobs when I mark them Interested
                </label>
                <p className="mt-1 text-xs text-slate-400">Adds the job to the work queue: it fetches the description if it's missing, then scores the match (one model call). It keeps going if you leave the page.</p>
              </div>
              <div className="sm:col-span-2">
                <label className="flex items-center gap-2 text-sm text-slate-200">
                  <input type="checkbox" {...form.register('describeAfterPull')} /> Read descriptions of new jobs after a pull
                </label>
                <p className="mt-1 text-xs text-slate-400">No model: each new eligible job's description is fetched (one request at a time per site) so its keyword match against your resume and skills can rank the deck.</p>
              </div>
              <div className="sm:col-span-2">
                <label className="flex items-center gap-2 text-sm text-slate-200">
                  <input type="checkbox" {...form.register('scoreAhead')} /> AI-score the next 5 cards while I swipe
                </label>
                <p className="mt-1 text-xs text-slate-400">As you reach a card, the next 5 without an AI fit score are scored first in line (one model call each), so scores are ready when you get there.</p>
              </div>
              <div className="sm:col-span-2">
                <label className="flex items-center gap-2 text-sm text-slate-200">
                  <input type="checkbox" {...form.register('scoreAfterPull')} /> AI-score all new jobs after a pull
                </label>
                <p className="mt-1 text-xs text-slate-400">Off by default: one model call for every new eligible job. Ineligible ones never reach the model. "Score eligible" on Swipe and the board does the same on demand.</p>
              </div>
              <div>
                <Label htmlFor="queue-concurrency" hint="1–5">Jobs scored at once</Label>
                <Input id="queue-concurrency" type="number" min={1} max={5} step={1} {...form.register('queueConcurrency', { required: true, min: 1, max: 5 })} />
                <p className="mt-2 text-xs text-slate-400">Descriptions are still fetched one at a time per site.</p>
              </div>
            </div>
          </Card>

          <Card
            className="mt-6"
            title="Applying"
            description="When forms are filled, who presses Submit, and how the app types."
            actions={
              <Button type="submit" size="sm" variant="primary" loading={save.isPending} disabled={!form.formState.isDirty || conflict}>
                Save changes
              </Button>
            }
          >
            <fieldset className="space-y-3">
              <legend className="mb-1 text-sm font-medium text-slate-200">Filling jobs I mark Interested</legend>
              {FILL_MODES.map((m) => (
                <label key={m.value} className="flex items-start gap-2 text-sm text-slate-200">
                  <input type="radio" value={m.value} className="mt-1" {...form.register('fillMode')} />
                  <span>
                    {m.label}
                    <span className="block text-xs text-slate-400">{m.help}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {fillMode === 'immediate' && !conflict && (
              <p className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100">
                Every Interested swipe will queue a fill with no confirmation. The daily cap and spacing below still apply.
              </p>
            )}
            {conflict && (
              <p role="alert" className="mt-3 rounded-md border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
                Automatic submit needs every fill confirmed by you. Pick “Ask me first” for fills, or another submit mode.
              </p>
            )}
            <div className="mt-4 mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="daily-fill-cap" hint="1–100">Fills per day</Label>
                <Input id="daily-fill-cap" type="number" min={1} max={100} step={1} {...form.register('dailyFillCap', { required: true, min: 1, max: 100 })} />
                <p className="mt-1 text-xs text-slate-400">At most this many fills start in a day (your computer's local day). The rest wait; nothing wakes up on its own at midnight.</p>
              </div>
              <div>
                <Label htmlFor="fill-spacing" hint="0–600 seconds">Seconds between fills</Label>
                <Input id="fill-spacing" type="number" min={0} max={600} step={1} {...form.register('fillSpacingSeconds', { required: true, min: 0, max: 600 })} />
                <p className="mt-1 text-xs text-slate-400">The next fill waits this long after the previous one finished. You can cancel it while it waits.</p>
              </div>
            </div>
            <fieldset className="space-y-3" aria-describedby="submit-warning">
              <legend className="mb-1 text-sm font-medium text-slate-200">Submitting</legend>
              {SUBMIT_MODES.map((m) => (
                <label key={m.value} className="flex items-start gap-2 text-sm text-slate-200">
                  <input type="radio" value={m.value} className="mt-1" {...form.register('submitMode')} />
                  <span>
                    {m.label}
                    <span className="block text-xs text-slate-400">{m.help}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <p id="submit-warning" className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100">
              When the app clicks Submit, sites may detect the automation: you may see more CAPTCHAs, an emailed code (Greenhouse), or a
              refused application (Lever: “There was an error verifying your application”). Some employers flag or block automated
              applications. You are responsible for every answer sent in your name. CAPTCHAs are never solved by the app: they open the
              window for you.
            </p>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="auto-cap" hint="automatic mode only">Automatic submits per day</Label>
                <Input id="auto-cap" type="number" min={1} max={50} step={1} readOnly={submitMode !== 'auto'} className={submitMode !== 'auto' ? 'opacity-60' : undefined} aria-describedby="auto-cap-help" {...form.register('autoSubmitDailyCap', { required: true, min: 1, max: 50 })} />
                <p id="auto-cap-help" className="mt-1 text-xs text-slate-400">{submitMode === 'auto' ? 'The most applications the app submits by itself in a day. It also applies to a company at most once every 30 days.' : 'Used only when “Submit automatically” is picked.'}</p>
              </div>
              <div className="sm:col-span-2">
                <label className="flex items-center gap-2 text-sm text-slate-200">
                  <input type="checkbox" {...form.register('humanInput')} /> Type and move the mouse like a person
                </label>
                <p className="mt-1 text-xs text-slate-400">
                  Types at a fast typist’s pace with natural pauses, moves the mouse along curved paths and reads each question first, so a
                  form takes about 2–4 minutes instead of seconds. Answers are always read back and corrected.
                </p>
              </div>
              <div className="sm:col-span-2">
                <label className="flex items-center gap-2 text-sm text-slate-200">
                  <input type="checkbox" {...form.register('contextualAnswers')} /> AI suggestions for situational multiple-choice questions
                </label>
                <p className="mt-1 text-xs text-slate-400">
                  Adds a Suggest with AI button. One model call (your apply model) picks an option for questions like “Which of these
                  locations are you in?”, using only your city, state, country, relocation and remote answers, graduation and start dates,
                  target terms and student status. Never your name, contact details, links, school, GPA, work authorization or EEO answers,
                  and never for sensitive questions, statements or written answers. Each pick is marked “AI-chosen, review”.
                </p>
              </div>
              <div className="sm:col-span-2">
                <label className="flex items-center gap-2 text-sm text-slate-200">
                  <input type="checkbox" {...form.register('autoSubmitAiChosen')} /> Automatic submit may send AI-chosen answers
                </label>
                <p className="mt-1 text-xs text-slate-400">Off: a form with an AI-chosen answer you haven’t replaced is handed to you instead of submitted.</p>
              </div>
            </div>
          </Card>
        </form>

        <EmailConnection />

        <Card title="Environment" description="Set in .env; restart the server after changing it.">
          <dl className="grid grid-cols-[10rem_1fr] gap-y-2 text-sm">
            <dt className="text-slate-400">Gemini API key</dt>
            <dd>{v.keys.gemini ? <Badge color="green">set</Badge> : <Badge>not set</Badge>}</dd>
            <dt className="text-slate-400">TAMU chat API key</dt>
            <dd>{v.keys.tamu ? <Badge color="green">set</Badge> : <Badge>not set</Badge>}</dd>
            <dt className="text-slate-400">Anthropic API key</dt>
            <dd>{v.keys.anthropic ? <Badge color="green">set</Badge> : <Badge>not set</Badge>}</dd>
            {v.missingKeys.map((m) => (
              <dd key={m} className="col-span-2 text-amber-200">{m}</dd>
            ))}
            <dt className="text-slate-400">Data folder</dt>
            <dd className="font-mono text-xs break-all text-slate-300">{v.dataDir}</dd>
          </dl>
        </Card>

        <Card title="Model cost so far" description="Every model call is logged with its tokens and cost.">
          {v.costs.length === 0 ? (
            <p className="text-sm text-slate-400">No model calls yet.</p>
          ) : (
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-400">
                  <th className="pb-2 font-medium">Action</th>
                  <th className="pb-2 text-right font-medium">Calls</th>
                  <th className="pb-2 text-right font-medium">Input tokens</th>
                  <th className="pb-2 text-right font-medium">Output tokens</th>
                  <th className="pb-2 text-right font-medium">Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800 tabular-nums">
                {v.costs.map((c) => (
                  <tr key={c.action}>
                    <td className="py-1.5">{c.action}</td>
                    <td className="py-1.5 text-right">{c.calls}</td>
                    <td className="py-1.5 text-right">{c.inputTokens.toLocaleString()}</td>
                    <td className="py-1.5 text-right">{c.outputTokens.toLocaleString()}</td>
                    <td className="py-1.5 text-right">{usd(c.costUsd)}</td>
                  </tr>
                ))}
                <tr className="font-medium">
                  <td className="py-1.5">Total</td>
                  <td colSpan={3} />
                  <td className="py-1.5 text-right">{usd(v.totalCostUsd)}</td>
                </tr>
              </tbody>
            </table></div>
          )}
        </Card>

        <Appearance />
      </div>
    </div>
  );
}
