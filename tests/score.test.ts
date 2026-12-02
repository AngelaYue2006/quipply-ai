import { describe, expect, it } from 'vitest';
import { assemble, computeScore, verdictFor } from '../src/match/score';
import type { Eligibility } from '../src/match/eligibility';
import type { CheckedFit, CheckedRequirement } from '../src/shared/match';

const req = (kind: CheckedRequirement['kind'], met: CheckedRequirement['met'], category: CheckedRequirement['category'] = 'skill', text = 'thing'): CheckedRequirement => ({
  text,
  kind,
  category,
  met,
  jobQuote: text,
  evidenceIds: met === 'yes' || met === 'partial' ? ['S1'] : [],
  profileEvidence: met === 'yes' || met === 'partial' ? text : null,
});
const fit = (requirements: CheckedRequirement[], hardRequirements: CheckedFit['hardRequirements'] = []): CheckedFit => ({
  requirements,
  hardRequirements,
  summary: 'ok',
});
const elig: Eligibility = { eligible: true, blockers: [], warnings: [], checks: [], handled: new Set() };

describe('computeScore', () => {
  it('weights required 3 and preferred 1; partial counts half; unclear is left out', () => {
    // required yes (3) + required partial (1.5) + preferred no (0) = 4.5 / 7
    const r = computeScore(fit([req('required', 'yes'), req('required', 'partial'), req('preferred', 'no'), req('required', 'unclear')]));
    expect(r).toEqual({ score: Math.round((100 * 4.5) / 7), judged: 3, cap: null });
  });

  it('caps the score at 59 when two or more required items are missing, and says so', () => {
    const items = [...Array(8)].map(() => req('required', 'yes'));
    expect(computeScore(fit(items))).toMatchObject({ score: 100, cap: null });
    // 24 / 30 = 80 before the cap
    expect(computeScore(fit([...items, req('required', 'no'), req('required', 'no')]))).toMatchObject({
      score: 59,
      cap: { limit: 59, requiredMissing: 2, uncapped: 80 },
    });
  });

  it('reports no cap when the score is already at or below the limit', () => {
    expect(computeScore(fit([req('required', 'yes'), req('required', 'no'), req('required', 'no')]))).toMatchObject({ score: 33, cap: null });
  });

  it('returns null when nothing could be judged', () => {
    expect(computeScore(fit([req('required', 'unclear')]))).toEqual({ score: null, judged: 0, cap: null });
  });

  it('maps scores to verdicts at 80 / 65 / 50', () => {
    expect([80, 79, 65, 64, 50, 49].map((s) => verdictFor(s))).toEqual(['strong', 'good', 'good', 'stretch', 'stretch', 'weak']);
  });
});

describe('assemble', () => {
  it('builds strengths, gaps (required first), skills and warnings', () => {
    const r = assemble(
      elig,
      fit(
        [
          req('preferred', 'no', 'skill', 'Kubernetes'),
          req('required', 'yes', 'skill', 'Python'),
          req('required', 'no', 'experience', '2 years industry'),
          req('required', 'partial', 'skill', 'Go'),
        ],
        [{ text: 'Must be located in Austin', jobQuote: 'based in Austin, TX' }],
      ),
      { quoteFailures: 1, truncated: false },
    );
    expect(r.status).toBe('scored');
    expect(r.strengths.map((s) => s.point)).toEqual(['Python']);
    expect(r.gaps.map((g) => g.severity)).toEqual(['required', 'required', 'preferred']);
    expect(r.skills.required).toEqual([
      { skill: 'Python', have: true },
      { skill: 'Go', have: false, partial: true },
    ]);
    expect(r.skills.preferred).toEqual([{ skill: 'Kubernetes', have: false }]);
    expect(r.warnings.join('\n')).toMatch(/1 item\(s\) had a posting quote/);
    expect(r.modelChecks).toContainEqual(expect.objectContaining({ rule: 'model_flag', label: 'Location', status: 'warn', quote: 'based in Austin, TX', source: 'model' }));
  });

  it('turns field-of-study items into model checks that never block', () => {
    const major = (met: CheckedRequirement['met']) =>
      assemble(elig, fit([req('required', 'yes'), { ...req('required', met, 'field_of_study', 'Degree in CS or related field') }]), { quoteFailures: 0, truncated: false });
    expect(major('yes').modelChecks![0]).toMatchObject({ rule: 'field_of_study', status: 'pass', source: 'model' });
    expect(major('no').modelChecks![0]).toMatchObject({ rule: 'field_of_study', status: 'warn' });
    expect(major('unclear').modelChecks![0]).toMatchObject({ rule: 'field_of_study', status: 'unknown' });
    expect(major('no').eligibility.eligible).toBe(true);
    expect(major('no').gaps.map((g) => g.point)).toContain('Degree in CS or related field'); // it still counts toward the score
    const none = assemble(elig, fit([req('required', 'yes')]), { quoteFailures: 0, truncated: false });
    expect(none.modelChecks![0]).toMatchObject({ rule: 'field_of_study', status: 'not_mentioned' });
  });

  it('adds "low confidence" with fewer than 3 judged items', () => {
    const r = assemble(elig, fit([req('required', 'yes'), req('required', 'unclear')]), { quoteFailures: 0, truncated: false });
    expect(r.warnings).toContain('low confidence');
  });

  it('reports how many requirements the score rests on', () => {
    const r = assemble(elig, fit([req('required', 'yes'), req('required', 'unclear'), req('preferred', 'no')]), { quoteFailures: 0, truncated: false });
    expect(r.basis).toEqual({ judged: 2, total: 3 });
  });

  it('does not repeat a hard requirement that an eligibility rule already handled', () => {
    const handled = { ...elig, handled: new Set(['sponsorship'] as const) };
    const r = assemble(handled, fit([req('required', 'yes')], [{ text: 'No visa sponsorship', jobQuote: 'unable to sponsor' }]), {
      quoteFailures: 0,
      truncated: false,
    });
    expect(r.modelChecks!.some((c) => c.rule === 'model_flag')).toBe(false);
  });
});
