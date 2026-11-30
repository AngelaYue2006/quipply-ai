import { describe, expect, it } from 'vitest';
import type { JobRow } from '../src/shared/job';
import { buildDeck, pipelineCounts } from '../src/shared/swipe';

const job = (id: number, score: number | null, overrides: Partial<JobRow> = {}): JobRow => ({
  id, company: 'Example Company', title: 'Engineering Intern', locations: ['Chicago'], terms: ['Summer 2027'],
  category: 'Software', degrees: ["Bachelor's"], sponsorship: 'Other', url: 'https://example.test/job',
  atsType: 'greenhouse', datePosted: 1_800_000_000, active: true, userStatus: 'new', notes: '',
  isNew: false, hasDescription: true, match: score === null ? null : { score, status: 'scored', verdict: 'good', stale: false },
  eligibility: { blockers: [], unknown: 0, usedDescription: true }, ...overrides,
});
const blocked = { blockers: [{ rule: 'degree', detail: 'Needs a PhD' }], unknown: 0, usedDescription: true } as unknown as JobRow['eligibility'];

describe('swipe deck', () => {
  const jobs = [
    job(1, 60),
    job(2, 90),
    job(3, null, { datePosted: 1_800_000_500 }),
    job(4, null),
    job(5, 99, { eligibility: blocked }),
    job(6, 95, { userStatus: 'interested' }),
    job(7, 95, { active: false }),
    job(8, 70, { category: 'Hardware' }),
  ];

  it('holds only open, undecided jobs: eligible first, then by score, then newest', () => {
    expect(buildDeck(jobs).map((j) => j.id)).toEqual([2, 8, 1, 3, 4, 5]);
  });

  it('filters by category and can hide ineligible jobs', () => {
    expect(buildDeck(jobs, { category: 'Hardware' }).map((j) => j.id)).toEqual([8]);
    expect(buildDeck(jobs, { hideIneligible: true }).map((j) => j.id)).not.toContain(5);
  });

  it('counts the pipeline over open jobs', () => {
    expect(pipelineCounts(jobs)).toEqual({ new: 6, interested: 1, skipped: 0, applied: 0 });
  });
});
