import { describe, expect, it } from 'vitest';
import type { JobRow } from '../src/shared/job';
import { compareRecommended, needsScore, prefFit, rankGroup, rankWhy } from '../src/shared/rank';
import { afterSwipe, afterUndo, buildDeck, deckSignature, deckView, EMPTY_DECK, type DeckState } from '../src/shared/swipe';
import { SCORE_CONFIG } from '../src/config';
import { fakeProfile } from './helpers';

/** The Recommended order and the Swipe deck's place, in shared code. Offline. */

const blocker = { rule: 'term', detail: 'Wrong term' };
let seq = 0;
function job(over: Partial<JobRow> & { score?: number | null; kw?: number; prefs?: boolean } = {}): JobRow {
  const { score = null, kw, prefs = false, ...rest } = over;
  const id = ++seq;
  return {
    id, company: `Company ${id}`, title: 'Intern', locations: ['Remote'], terms: ['Summer 2027'], category: 'Software', degrees: [], sponsorship: '',
    url: `https://example.test/${id}`, atsType: 'greenhouse', datePosted: 1_800_000_000, active: true, userStatus: 'new', notes: '', isNew: false, hasDescription: true,
    match: score === null ? null : { score, status: 'scored', verdict: score >= 80 ? 'strong' : score >= 65 ? 'good' : score >= 50 ? 'stretch' : 'weak', stale: false },
    eligibility: { blockers: [], unknown: 0, usedDescription: true },
    estimate: { prefFit: prefs, skillHits: 0 },
    keyword: kw === undefined ? null : { pct: kw, matched: [], missing: [], required: { matched: 0, total: 0 }, preferred: { matched: 0, total: 0 } },
    ...rest,
  };
}

describe('Recommended tiers', () => {
  it('places each job in its tier, with thresholds from SCORE_CONFIG', () => {
    const t = SCORE_CONFIG.verdicts;
    expect(rankGroup(job({ score: t.strong }))).toBe('strong');
    expect(rankGroup(job({ score: t.strong - 1 }))).toBe('good');
    expect(rankGroup(job({ score: t.good }))).toBe('good');
    expect(rankGroup(job({ score: t.good - 1 }))).toBe('stretch');
    expect(rankGroup(job({ score: t.stretch }))).toBe('stretch');
    expect(rankGroup(job({ score: t.stretch - 1 }))).toBe('weak');
    expect(rankGroup(job({ prefs: true }))).toBe('likely');
    expect(rankGroup(job())).toBe('unscored');
    expect(rankGroup(job({ score: 95, eligibility: { blockers: [blocker], unknown: 0, usedDescription: true } }))).toBe('ineligible');
    expect(rankGroup(job({ score: 95, eligibilityOverride: true, eligibility: { blockers: [], overridden: [blocker], unknown: 0, usedDescription: true } }))).toBe('overridden');
  });

  it('orders Strong, Good, Likely fit, Stretch, Not scored, Weak, Overridden, Ineligible', () => {
    const jobs = [
      job({ eligibility: { blockers: [blocker], unknown: 0, usedDescription: true } }),
      job({ eligibilityOverride: true, eligibility: { blockers: [], overridden: [blocker], unknown: 0, usedDescription: true } }),
      job({ score: 30 }),
      job(),
      job({ score: 55 }),
      job({ prefs: true }),
      job({ score: 70 }),
      job({ score: 90 }),
    ];
    expect([...jobs].sort(compareRecommended).map(rankGroup)).toEqual(['strong', 'good', 'likely', 'stretch', 'unscored', 'weak', 'overridden', 'ineligible']);
  });

  it('breaks ties by AI score, then keyword match, then newest', () => {
    const a = job({ score: 85 });
    const b = job({ score: 92 });
    expect([a, b].sort(compareRecommended)).toEqual([b, a]);
    const lo = job({ prefs: true, kw: 40 });
    const hi = job({ prefs: true, kw: 80 });
    const none = job({ prefs: true });
    expect([lo, none, hi].sort(compareRecommended)).toEqual([hi, lo, none]);
    const old = job({ datePosted: 1 });
    const recent = job({ datePosted: 2 });
    expect([old, recent].sort(compareRecommended)).toEqual([recent, old]);
  });

  it('a keyword match never lifts an unscored job above a real Strong or Good score', () => {
    const good = job({ score: 65, kw: 0 });
    const perfect = job({ prefs: true, kw: 100 });
    expect([perfect, good].sort(compareRecommended)[0]).toBe(good);
    expect(rankGroup(perfect)).toBe('likely');
  });

  it('a stale score keeps its tier', () => {
    const j = job({ score: 88 });
    j.match!.stale = true;
    expect(rankGroup(j)).toBe('strong');
    expect(rankWhy(j)).toContain('rescore');
  });

  it('prefFit: role, term and location or remote', () => {
    const p = fakeProfile({ preferences: { terms: ['Summer 2027'], locations: ['Chicago'], remoteOk: false, targetRoles: ['Software'] } as never });
    expect(prefFit({ category: 'Software', terms: ['Summer 2027'], locations: ['Chicago, IL'] }, p)).toBe(true);
    expect(prefFit({ category: 'Hardware', terms: ['Summer 2027'], locations: ['Chicago, IL'] }, p)).toBe(false);
    expect(prefFit({ category: 'Software', terms: ['Fall 2031'], locations: ['Chicago, IL'] }, p)).toBe(false);
    expect(prefFit({ category: 'Software', terms: ['Summer 2027'], locations: ['Remote'] }, p)).toBe(false);
  });

  it('needsScore: eligible or overridden, open, no current AI score, description fetch not failed', () => {
    expect(needsScore(job())).toBe(true);
    expect(needsScore(job({ score: 70 }))).toBe(false);
    expect(needsScore(job({ userStatus: 'skipped' }))).toBe(false);
    expect(needsScore(job({ eligibility: { blockers: [blocker], unknown: 0, usedDescription: true } }))).toBe(false);
    expect(needsScore(job({ hasDescription: false, descriptionError: 'HTTP 404' }))).toBe(false);
    const wasIneligible = job({ eligibilityOverride: true, eligibility: { blockers: [], overridden: [blocker], unknown: 0, usedDescription: true } });
    wasIneligible.match = { score: null, status: 'scored', verdict: 'ineligible', stale: false };
    expect(needsScore(wasIneligible)).toBe(true);
  });
});

describe('the Swipe deck keeps its place', () => {
  const opts = { sort: 'recommended' as const, eligibility: 'all' as const };
  const ids = (v: { current: JobRow | null; upcoming: JobRow[] }) => [v.current, ...v.upcoming].filter(Boolean).map((j) => j!.id);

  it('opens on the highest-scored eligible card; ineligible ones last', () => {
    const top = job({ score: 91 });
    const deck = [job({ score: 99, eligibility: { blockers: [blocker], unknown: 0, usedDescription: true } }), job({ score: 70 }), top, job()];
    expect(deckView(deck, opts, EMPTY_DECK).current).toBe(top);
    expect(buildDeck(deck, { eligibility: 'eligible' })).toHaveLength(3);
  });

  it('swiped cards never come back or reorder; a new score re-ranks only the cards not yet seen', () => {
    const jobs = [job({ score: 90 }), job({ score: 80 }), job({ score: 70 }), job({ score: 60 }), job(), job()];
    let state: DeckState = EMPTY_DECK;
    let view = deckView(jobs, opts, state);
    const order = ids(view);
    // Practice-style swipes (statuses unchanged): two cards seen.
    state = afterSwipe(state, view, 'skipped');
    view = deckView(jobs, opts, state);
    state = afterSwipe(state, view, 'interested');
    view = deckView(jobs, opts, state);
    expect(view.current!.id).toBe(order[2]);
    expect(view.done).toBe(2);
    // A score lands on the last unscored card (now the best): it jumps ahead of the cards below the top one,
    // but the card on top stays, and the two seen cards stay out.
    const landed = jobs.map((j) => (j.id === order[5] ? { ...j, match: { score: 99, status: 'scored' as const, verdict: 'strong' as const, stale: false } } : j));
    const after = deckView(landed, opts, state);
    expect(after.current!.id).toBe(order[2]);
    expect(after.upcoming[0]!.id).toBe(order[5]);
    expect(ids(after)).not.toContain(order[0]);
    expect(ids(after)).not.toContain(order[1]);
  });

  it('a list reload without changes shows the same next card; undo brings the last card back on top', () => {
    const jobs = [job({ score: 90 }), job({ score: 80 }), job({ score: 70 })];
    let state = afterSwipe(EMPTY_DECK, deckView(jobs, opts, EMPTY_DECK), 'interested');
    const next = deckView(jobs, opts, state).current!.id;
    // A refetch returns new objects for the same jobs.
    expect(deckView(jobs.map((j) => ({ ...j })), opts, state).current!.id).toBe(next);
    const { state: undone, undone: last } = afterUndo(state);
    state = undone;
    expect(deckView(jobs, opts, state).current!.id).toBe(last!.id);
  });

  it('has a separate deck per filter choice and for practice', () => {
    const a = deckSignature({ category: '', eligibility: 'all', sort: 'recommended', practice: false });
    expect(deckSignature({ category: '', eligibility: 'all', sort: 'recommended', practice: false })).toBe(a);
    expect(deckSignature({ category: '', eligibility: 'all', sort: 'recommended', practice: true })).not.toBe(a);
    expect(deckSignature({ category: 'Software', eligibility: 'all', sort: 'recommended', practice: false })).not.toBe(a);
    expect(deckSignature({ category: '', eligibility: 'overridden', sort: 'recommended', practice: false })).not.toBe(a);
  });

  it('the Overridden filter keeps only jobs you marked eligible anyway', () => {
    const over = job({ eligibilityOverride: true, eligibility: { blockers: [], overridden: [blocker], unknown: 0, usedDescription: true } });
    const deck = [job({ score: 80 }), over, job({ eligibility: { blockers: [blocker], unknown: 0, usedDescription: true } })];
    expect(buildDeck(deck, { eligibility: 'overridden' })).toEqual([over]);
    expect(buildDeck(deck, { eligibility: 'all' }).map(rankGroup)).toEqual(['strong', 'overridden', 'ineligible']);
  });
});
