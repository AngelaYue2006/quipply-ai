/** Pure helpers for scripts/ui-check.ts, kept apart so they can be unit-tested without a browser. */

export type FindingKind = 'console' | 'request' | 'external' | 'overflow' | 'scroll' | 'scroll-classic' | 'primary-target' | 'step' | 'a11y' | 'covered' | 'clipped' | 'target';
export type Finding = { kind: FindingKind; detail: string };
export type StepResult = { viewport: string; step: string; findings: Finding[]; screenshot: string };

/** These fail the check. The rest are warnings to look at. */
export const FAILING: readonly FindingKind[] = ['console', 'request', 'external', 'overflow', 'scroll', 'primary-target', 'step'];

const LABEL: Record<FindingKind, string> = {
  console: 'Console error',
  request: 'Failed request',
  external: 'External request',
  overflow: 'Horizontal overflow',
  scroll: 'Document scrolls',
  'scroll-classic': 'Document scrolls (classic theme, as before the restyle)',
  'primary-target': 'Primary control too small',
  step: 'Interaction failed',
  a11y: 'Unnamed control',
  covered: 'Covered control',
  clipped: 'Clipped text',
  target: 'Small tap target',
};

/** The same problem on every step (a console error on load, say) is listed once, with where it happened. */
export function groupFindings(results: StepResult[]): { kind: FindingKind; detail: string; where: string[] }[] {
  const groups = new Map<string, { kind: FindingKind; detail: string; where: string[] }>();
  for (const r of results) {
    for (const f of r.findings) {
      const key = `${f.kind}\u0000${f.detail}`;
      const g = groups.get(key) ?? { kind: f.kind, detail: f.detail, where: [] };
      const at = `${r.viewport}/${r.step}`;
      if (!g.where.includes(at)) g.where.push(at);
      groups.set(key, g);
    }
  }
  const rank = (k: FindingKind) => (FAILING.includes(k) ? 0 : 1);
  return [...groups.values()].sort((a, b) => rank(a.kind) - rank(b.kind) || a.kind.localeCompare(b.kind) || a.detail.localeCompare(b.detail));
}

export function summarize(results: StepResult[], meta: { base: string; pass: string }): { markdown: string; failed: boolean } {
  const groups = groupFindings(results);
  const failing = groups.filter((g) => FAILING.includes(g.kind));
  const warnings = groups.filter((g) => !FAILING.includes(g.kind));
  const line = (g: (typeof groups)[number]) => `- **${LABEL[g.kind]}:** ${g.detail} _(${g.where.slice(0, 4).join(', ')}${g.where.length > 4 ? `, +${g.where.length - 4} more` : ''})_`;
  const md = [
    `# UI check: ${meta.pass}`,
    '',
    `${meta.base} · ${results.length} screens checked · ${failing.length} failing · ${warnings.length} warnings`,
    '',
    '## Failing',
    '',
    ...(failing.length ? failing.map(line) : ['None.']),
    '',
    '## Warnings',
    '',
    ...(warnings.length ? warnings.map(line) : ['None.']),
    '',
    '## Screens',
    '',
    ...results.map((r) => `- ${r.viewport}/${r.step}: ${r.findings.length ? `${r.findings.length} finding(s)` : 'clean'} · ${r.screenshot || 'no screenshot'}`),
    '',
  ].join('\n');
  return { markdown: md, failed: failing.length > 0 };
}
