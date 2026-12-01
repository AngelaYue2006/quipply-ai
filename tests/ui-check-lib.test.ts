import { describe, expect, it } from 'vitest';
import { groupFindings, summarize, type StepResult } from '../scripts/ui-check-lib';

const step = (viewport: string, name: string, findings: StepResult['findings']): StepResult => ({ viewport, step: name, findings, screenshot: `${viewport}/${name}.png` });

describe('UI check summary', () => {
  it('lists a repeated problem once, with every screen it showed up on', () => {
    const groups = groupFindings([
      step('desktop', 'jobs', [{ kind: 'console', detail: 'boom' }]),
      step('desktop', 'swipe', [{ kind: 'console', detail: 'boom' }]),
      step('mobile', 'jobs', [{ kind: 'console', detail: 'boom' }, { kind: 'a11y', detail: 'no accessible name: button' }]),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toEqual({ kind: 'console', detail: 'boom', where: ['desktop/jobs', 'desktop/swipe', 'mobile/jobs'] });
  });

  it('fails on console errors, failed or external requests, overflow and broken interactions, not on warnings', () => {
    const warnOnly = summarize([step('mobile', 'jobs', [{ kind: 'target', detail: '20×20px tap target' }, { kind: 'clipped', detail: 'text cut off' }])], { base: 'http://127.0.0.1:5273', pass: 't' });
    expect(warnOnly.failed).toBe(false);
    expect(warnOnly.markdown).toContain('0 failing · 2 warnings');
    for (const kind of ['console', 'request', 'external', 'overflow', 'scroll', 'primary-target', 'step'] as const) {
      expect(summarize([step('desktop', 'jobs', [{ kind, detail: 'x' }])], { base: 'b', pass: 't' }).failed).toBe(true);
    }
  });

  it('puts failing findings before warnings and says when a screen was clean', () => {
    const { markdown } = summarize(
      [step('desktop', 'jobs', [{ kind: 'a11y', detail: 'unnamed' }, { kind: 'overflow', detail: 'page is 500px wide' }]), step('desktop', 'swipe', [])],
      { base: 'b', pass: 't' },
    );
    expect(markdown.indexOf('Horizontal overflow')).toBeLessThan(markdown.indexOf('Unnamed control'));
    expect(markdown).toContain('desktop/swipe: clean');
  });
});
