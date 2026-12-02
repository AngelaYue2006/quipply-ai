import { useEffect, useState } from 'react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { Badge, Button, Card, Input, Label, Select } from '../components/ui';
import { useToast } from '../components/toast';
import { timeAgo, usd } from '../format';

type Settings = { matchModel: string; importModel: string; listingsUrl: string; pullWindowDays: number };
type SettingsView = {
  settings: Settings;
  dataDir: string;
  apiKeySet: boolean;
  keys: { anthropic: boolean; gemini: boolean; tamu: boolean };
  missingKeys: string[];
  costs: { action: string; calls: number; costUsd: number; inputTokens: number; outputTokens: number }[];
  totalCostUsd: number;
};

type ModelCatalog = {
  groups: { provider: string; label: string; keyName: string; keySet: boolean; models: { id: string; label: string }[] }[];
  tamuFetchedAt: number | null;
};

const OTHER = '__other__';

/** A dropdown of known models, grouped by provider; "Other…" switches to a text box for any model ID. */
function ModelField({ form, name, id, label, catalog }: { form: UseFormReturn<Settings>; name: 'matchModel' | 'importModel'; id: string; label: string; catalog?: ModelCatalog }) {
  const value = form.watch(name) ?? '';
  const known = catalog?.groups.some((g) => g.models.some((m) => m.id === value)) ?? true;
  const [typing, setTyping] = useState(false);

  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {typing ? (
        <div className="flex gap-2">
          <Input id={id} placeholder="e.g. gemini-3.5-flash-lite or tamu:protected.gpt-5.4" {...form.register(name, { required: true })} />
          <Button type="button" size="sm" variant="ghost" onClick={() => setTyping(false)}>
            List
          </Button>
        </div>
      ) : (
        <Select
          id={id}
          value={value}
          onChange={(e) => {
            if (e.target.value === OTHER) {
              setTyping(true);
              return;
            }
            form.setValue(name, e.target.value, { shouldDirty: true });
          }}
        >
          {!known && value && <option value={value}>{value} (current)</option>}
          {catalog?.groups.map((g) => (
            <optgroup key={g.provider} label={g.keySet ? g.label : `${g.label} (${g.keyName} not set)`}>
              {g.models.length === 0 && (
                <option disabled value="">
                  {g.provider === 'tamu' ? 'Click "Load TAMU models" below' : 'No models'}
                </option>
              )}
              {g.models.map((m) => (
                <option key={m.id} value={m.id} disabled={!g.keySet && m.id !== value}>
                  {m.label}
                </option>
              ))}
            </optgroup>
          ))}
          <option value={OTHER}>Other… (type a model ID)</option>
        </Select>
      )}
    </div>
  );
}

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
  const models = useQuery({ queryKey: ['settings', 'models'], queryFn: () => api<ModelCatalog>('/settings/models') });
  const loadTamu = useMutation({
    mutationFn: () => api<ModelCatalog>('/settings/models/tamu', { method: 'POST' }),
    onSuccess: (c) => {
      qc.setQueryData(['settings', 'models'], c);
      const n = c.groups.find((g) => g.provider === 'tamu')?.models.length ?? 0;
      toast(`Loaded ${n} TAMU AI models.`, 'success');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const form = useForm<Settings>();
  useEffect(() => {
    if (q.data) form.reset(q.data.settings);
  }, [q.data, form]);
  const save = useMutation({
    mutationFn: (s: Settings) => api<SettingsView>('/settings', { method: 'PUT', body: { ...s, pullWindowDays: Number(s.pullWindowDays) } }),
    onSuccess: (v) => {
      qc.setQueryData(['settings'], v);
      toast('Settings saved.', 'success');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  if (!q.data) return <div className="p-6 text-sm text-slate-400">{q.error ? (q.error as Error).message : 'Loading…'}</div>;
  const v = q.data;

  return (
    <div className="content-page">
      <div className="content-container max-w-4xl space-y-6">
        <div className="page-heading"><div><p className="eyebrow">MAKE YOURSELF AT HOME</p><h1>Workspace settings.</h1><p className="page-description">Manage your job source, model preferences, and usage in one place.</p></div></div>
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
              <ModelField form={form} name="matchModel" id="match-model" label="Match model" catalog={models.data} />
              <ModelField form={form} name="importModel" id="import-model" label="Resume import model" catalog={models.data} />              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400 sm:col-span-2">
                <Button type="button" size="sm" loading={loadTamu.isPending} disabled={!v.keys.tamu} onClick={() => loadTamu.mutate()}>
                  {models.data?.tamuFetchedAt ? 'Refresh TAMU models' : 'Load TAMU models'}
                </Button>
                <span>
                  {v.keys.tamu
                    ? models.data?.tamuFetchedAt
                      ? `TAMU list loaded ${timeAgo(models.data.tamuFetchedAt)}.`
                      : 'Asks TAMU AI once which models your key can use.'
                    : 'Set TAMU_API_KEY in .env to use TAMU AI models.'}{' '}
                  TAMU AI calls show $0 cost here; they count against your TAMU daily allowance instead.
                </span>
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="listings-url" hint="the repo name changes each recruiting season">Listings source URL</Label>
                <Input id="listings-url" type="url" {...form.register('listingsUrl', { required: true })} />
              </div>
              <div>
                <Label htmlFor="pull-window">Default pull window</Label>
                <Input id="pull-window" type="number" min={0} max={3650} step={1} {...form.register('pullWindowDays', { required: true, min: 0, max: 3650 })} />
                <p className="mt-2 text-xs text-slate-400">Number of days to pull. Enter 0 for all dates.</p>
              </div>
            </div>
          </Card>
        </form>

        <Card title="Environment" description="Set in .env; restart the server after changing it.">
          <dl className="grid grid-cols-[10rem_1fr] gap-y-2 text-sm">
            <dt className="text-slate-400">Gemini API key</dt>
            <dd>{v.keys.gemini ? <Badge color="green">set</Badge> : <Badge>not set</Badge>}</dd>
            <dt className="text-slate-400">Anthropic API key</dt>
            <dd>{v.keys.anthropic ? <Badge color="green">set</Badge> : <Badge>not set</Badge>}</dd>
            <dt className="text-slate-400">TAMU AI key</dt>
            <dd>{v.keys.tamu ? <Badge color="green">set</Badge> : <Badge>not set</Badge>}</dd>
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
      </div>
    </div>
  );
}
