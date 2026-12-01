import type { JobRow, UserStatus } from './job';
import { compareRecommended } from './rank';

/** Swipe right marks a job "interested", swipe left marks it "skipped". */
export type SwipeDecision = 'interested' | 'skipped';

/** all: every undecided job (ineligible ones last). eligible: no blocker (overridden ones count). overridden: only those. */
export const DECK_ELIGIBILITY = ['all', 'eligible', 'overridden'] as const;
export type DeckEligibility = (typeof DECK_ELIGIBILITY)[number];
export type DeckSort = 'recommended' | 'newest';

export type DeckOptions = {
  /** Only jobs in this category ('' = all). */
  category?: string;
  eligibility?: DeckEligibility;
  /** Recommended (default): the tiers in src/shared/rank.ts. Newest: posting date. */
  sort?: DeckSort;
  /** Older name for eligibility: 'eligible'. */
  hideIneligible?: boolean;
};

export function matchesEligibility(j: Pick<JobRow, 'eligibility' | 'eligibilityOverride'>, e: DeckEligibility): boolean {
  if (e === 'eligible') return j.eligibility.blockers.length === 0;
  if (e === 'overridden') return Boolean(j.eligibilityOverride) && j.eligibility.blockers.length === 0 && (j.eligibility.overridden?.length ?? 0) > 0;
  return true;
}

/**
 * The swipe deck: open jobs you haven't decided on yet, in the Recommended order (best tier first, ineligible
 * last), or newest first.
 */
export function buildDeck(jobs: JobRow[], opts: DeckOptions = {}): JobRow[] {
  const elig = opts.eligibility ?? (opts.hideIneligible ? 'eligible' : 'all');
  const list = jobs
    .filter((j) => j.active && j.userStatus === 'new')
    .filter((j) => !opts.category || j.category === opts.category)
    .filter((j) => matchesEligibility(j, elig));
  return opts.sort === 'newest' ? list.sort((a, b) => b.datePosted - a.datePosted || a.id - b.id) : list.sort(compareRecommended);
}

/** One deck's place, kept across page changes, list reloads and page reloads (web/src/pages/swipe-store.ts). */
export type DeckState = {
  /** The card on top. Pinned: a score landing never swaps it out from under you. */
  current: number | null;
  /** Cards you've swiped in this deck, in order (also the undo history). */
  seen: { id: number; decision: SwipeDecision }[];
};

export const EMPTY_DECK: DeckState = { current: null, seen: [] };

/** Separate decks per filter choice and for practice, so each keeps its own place. */
export function deckSignature(o: { category: string; eligibility: DeckEligibility; sort: DeckSort; practice: boolean }): string {
  return [o.sort, o.eligibility, o.practice ? 'practice' : 'live', o.category].join('|');
}

/**
 * What the deck shows now. Cards you've swiped stay out (also in practice, where the status doesn't change). The
 * card on top stays on top while it's still undecided and in the deck. Everything below it is the live order, so
 * scores that land re-rank only the cards you haven't reached; they never reorder what you've passed.
 */
export function deckView(jobs: JobRow[], opts: DeckOptions, state: DeckState): { current: JobRow | null; upcoming: JobRow[]; done: number; total: number } {
  const seen = new Set(state.seen.map((s) => s.id));
  const rest = buildDeck(jobs, opts).filter((j) => !seen.has(j.id));
  const pinned = state.current !== null ? rest.findIndex((j) => j.id === state.current) : -1;
  if (pinned > 0) rest.unshift(...rest.splice(pinned, 1));
  return { current: rest[0] ?? null, upcoming: rest.slice(1), done: state.seen.length, total: state.seen.length + rest.length };
}

/** After a swipe: the card is seen, and the next one (what was showing behind it) is pinned on top. */
export function afterSwipe(state: DeckState, view: { current: JobRow | null; upcoming: JobRow[] }, decision: SwipeDecision): DeckState {
  if (!view.current) return state;
  return { current: view.upcoming[0]?.id ?? null, seen: [...state.seen, { id: view.current.id, decision }].slice(-2000) };
}

/** Undo: the last swiped card comes back on top. */
export function afterUndo(state: DeckState): { state: DeckState; undone: DeckState['seen'][number] | null } {
  const last = state.seen[state.seen.length - 1];
  if (!last) return { state, undone: null };
  return { state: { current: last.id, seen: state.seen.slice(0, -1) }, undone: last };
}

/** Job counts by status across the whole board (open jobs only). */
export function pipelineCounts(jobs: JobRow[]): Record<UserStatus, number> {
  const out: Record<UserStatus, number> = { new: 0, interested: 0, skipped: 0, applied: 0 };
  for (const j of jobs) if (j.active) out[j.userStatus]++;
  return out;
}
